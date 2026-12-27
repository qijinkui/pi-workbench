import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { STATELESS_PROTOCOL_VERSION } from '@earendil-works/pi-mcp'
import { expect,it,vi } from 'vitest'
import { ProcessMeter } from '../apps/server/metrics'
import { Workbench } from '../apps/server/workbench'
import { PreferenceStore } from '../apps/server/preferences'
import { demoDriver } from '../apps/server/demo'
import { probe } from '../apps/server/mcp'
import { server } from '../apps/server/http'
import type { Message, Prompt, ServerSpec } from '../packages/protocol'

const prompt:Prompt={model:'GPT-5.4',level:'medium',access:'chat',project:'atlas',text:'hello'}
const usage=(total:number)=>({input:10,output:2,cacheRead:7,cacheWrite:3,cost:{total}})

/** 用固定时间和人为分开的工具、压缩、回复价格，避免把纯最终回答算进过程或把工具结果当作调用。 */
it('折叠过程与已知总额分开，保留截断回答，排除工具等待之外的停顿',()=>{
  const meter=new ProcessMeter(1,1000)
  meter.observe({role:'user',timestamp:800})
  meter.observe({role:'assistant',content:[{type:'toolCall'},{type:'toolCall'}],timestamp:1010,durationMs:100,usage:usage(0.2)})
  meter.observe({role:'toolResult',timestamp:1200,usage:usage(0.3)})
  meter.observe({role:'assistant',timestamp:1300,durationMs:100,content:'步骤',usage:usage(0.1),stopReason:'stop'})
  meter.observe({role:'custom',display:true,timestamp:1800})
  meter.observe({role:'compaction',usage:usage(0.5)})
  meter.observe({role:'assistant',timestamp:2400,durationMs:400,stopReason:'length',content:[{type:'thinking',thinking:''},{type:'text',text:'正文'}],usage:usage(0.9)})
  const rows:Message[]=[{role:'user',text:'q'},{role:'tool',text:'one'},{role:'tool',text:'two'},{role:'assistant',text:'步骤'},{role:'assistant',text:'正文'},{role:'notice',text:'已截断'}]
  meter.finish(rows)
  const m=rows[4].metrics!
  expect(m).toMatchObject({messages:3,calls:2,span:3,answer:true,input:50,output:10,cacheRead:35,cacheWrite:15,durationMs:800})
  expect(m.totalCost).toBeCloseTo(2);expect(m.cost).toBeCloseTo(0.3);expect(rows[5].metrics).toBeUndefined()
})

it('混合缺测与无时间旧记录显式标记，只有思考块的费用不泄露原文',()=>{
  const meter=new ProcessMeter(0)
  meter.observe({role:'assistant',content:[{type:'thinking',thinking:'hidden'}],usage:usage(0.1)})
  meter.observe({role:'assistant',content:'answer'})
  const rows:Message[]=[{role:'assistant',text:'answer'}];meter.finish(rows)
  expect(rows[0].metrics).toMatchObject({messages:1,totalCost:0.1,cost:0.1,partialCost:true,partialTokens:true,answer:true})
  expect(rows[0].metrics?.durationMs).toBeUndefined();expect(JSON.stringify(rows)).not.toContain('hidden')
})

/** 仿真 SDK 已取出队列但取消压缩后才发出用户事件。取消不撤回已交付引导，未取出则必须可找回。 */
it.each([true,false])('Steer 取消边界以真实 user 事件为准：交付=%s',async delivered=>{
  const driver=demoDriver(),ready=Promise.withResolvers<void>()
  driver.run=async t=>{
    t.onSteer?.(async()=>{});ready.resolve();await once(t.signal,'abort')
    if(delivered)t.steered?.()
  }
  const bench=new Workbench(driver,vi.fn()),id=bench.start(prompt)
  await ready.promise
  const after=bench.snapshot(id).selected!.runId!
  const input:Prompt={...prompt,thread:id,after,text:'same',delivery:'steer',requestId:randomUUID()}
  expect(()=>bench.start({...input,text:'/skill:noop'})).toThrow('引导')
  expect(()=>bench.start({...input,level:'off'})).toThrow('引导')
  expect(()=>bench.start({...input,after:randomUUID()})).toThrow('追加')
  bench.start(input);bench.start(input)
  for(let n=0;n<8;n++)bench.start({...input,requestId:randomUUID(),delivery:'followUp',text:`f${n}`})
  expect(()=>bench.start({...input,requestId:randomUUID(),delivery:'followUp'})).toThrow('已满')
  await bench.close()
  const rows=bench.snapshot(id).selected!.messages
  expect(rows.filter(m=>m.text.includes('same'))).toEqual([delivered?{role:'user',text:'same'}:
    {role:'notice',text:'未交付的引导：same',display:{kind:'steer',start:'未交付的引导：'.length}}])
  expect(rows.filter(m=>m.text.includes('未执行'))).toHaveLength(8)
})

it('强刷演示设置不能替换审批中的本地运行轮次',async()=>{
  const bench=new Workbench(demoDriver(),()=>{})
  const id=bench.start({...prompt,thread:'0',access:'coding'})
  await Promise.resolve();const before=bench.snapshot(id).selected!
  expect(before.approval).toBeDefined();await bench.refresh(true)
  expect(bench.snapshot(id).selected).toMatchObject({phase:'running',runId:before.runId,approval:before.approval})
  expect(()=>bench.start({...prompt,thread:id})).toThrow('正在运行');await bench.close()
})

it('关服要等待连接测试完成清理，不仅是发送 abort',async()=>{
  const driver=demoDriver();driver.demo=false
  const gate=Promise.withResolvers<void>(),aborted=Promise.withResolvers<void>()
  driver.management!.probe=async(_project,_rev,_name,signal)=>{await once(signal,'abort');aborted.resolve();await gate.promise;return {count:0,tools:[]}}
  const bench=new Workbench(driver,()=>{}),test=bench.testServer('atlas','','')
  let closed=false
  const closing=bench.close().then(()=>{closed=true})
  await aborted.promise;await Promise.resolve();expect(closed).toBe(false)
  gate.resolve();await Promise.all([closing,test]);expect(closed).toBe(true)
})

it('损坏、链接或锁冲突不能改写设置；拒绝远程明文 HTTP、内嵌认证和未知档位',async()=>{
  const root=await mkdtemp(join(tmpdir(),'pw-config-'))
  try {
    const path=join(root,'workbench.json'),store=new PreferenceStore(path),{revision,config}=store.read()
    for(const target of ['http://example.org/','https://a@example.org/','http://127.0.0.1:80/mcp','http://user@127.0.0.1:1234/mcp','http://127.0.0.1:1234/mcp?key=bad']) {
      expect(()=>store.save(revision,{...config,servers:[{target,transport:'http',enabled:true,name:'test',args:[]}]},[],[])).toThrow('本机')
    }
    expect(()=>store.save(revision,{...config,depths:{unknown:'max'}},[],[])).toThrow('不可用')
    const lock=`${path}.lock`
    await writeFile(lock,'fixture');expect(()=>store.save(revision,config,[],[])).toThrow('锁定')
    await rm(lock);await writeFile(path,'bad')
    expect(()=>store.save(revision,config,[],[])).toThrow('不可读')
    expect(await readFile(path,'utf8')).toBe('bad')
    await symlink(path,join(root,'link'));expect(()=>new PreferenceStore(join(root,'link')).read()).toThrow('不可读')
  } finally {await rm(root,{recursive:true,force:true})}
})

/** 使用真实 HTTP 会话。只要服务发出 session id，取消业务后就应通过独立短时限的 DELETE 回收。 */
it('HTTP MCP 取消后仍释放会话；拒绝会自动重发工具请求的无状态协议',async()=>{
  const listed=Promise.withResolvers<void>(),calls:string[]=[],deletes:string[]=[],versions:string[]=[]
  const app=createServer(async(req,res)=>{
    if(req.method==='DELETE'){deletes.push(String(req.headers['mcp-session-id']));res.writeHead(204);res.end();return}
    let body='';for await(const chunk of req)body+=chunk
    const data=JSON.parse(body);calls.push(data.method)
    // 只记录回环握手的客户端版本，不能以本地配置替代真实对端收到的身份，也不保存请求正文。
    if(data.method==='initialize')versions.push(data.params.clientInfo.version)
    if(!data.id){res.writeHead(202);res.end();return}
    if(data.method==='tools/list'){listed.resolve();return}
    const stateless=req.url==='/stateless'
    const result=data.method==='server/discover'?{supportedVersions:[STATELESS_PROTOCOL_VERSION],capabilities:{tools:{}}}:
      {protocolVersion:stateless?STATELESS_PROTOCOL_VERSION:data.params.protocolVersion,serverInfo:{name:'test',version:'1'},capabilities:{tools:{}}}
    res.writeHead(200,{'content-type':'application/json',...(stateless?{}:{'mcp-session-id':'session-local'})})
    res.end(JSON.stringify({jsonrpc:'2.0',id:data.id,result}))
  })
  app.listen(0,'127.0.0.1');await once(app,'listening')
  try {
    const addr=app.address();if (!addr||typeof addr==='string') throw Error()
    const base=`http://127.0.0.1:${addr.port}`
    const spec:ServerSpec={target:`${base}/wait`,name:'peer',args:[],transport:'http',enabled:true}
    const c=new AbortController(),pending=probe(spec,tmpdir(),c.signal)
    await listed.promise;c.abort();await expect(pending).rejects.toThrow('取消')
    expect(deletes).toEqual(['session-local']);calls.length=0
    await expect(probe({...spec,target:`${base}/stateless`},tmpdir(),new AbortController().signal)).rejects.toThrow('无状态')
    expect(calls).toEqual(['initialize','server/discover'])
    const {version}=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'))
    expect(versions).toEqual([version,version])
  } finally {app.closeAllConnections();app.close()}
})

it('管理接口隔离快照和版本，连接测试必须确认且演示模式不能执行',async()=>{
  const app=await server(demoDriver(),false),origin=await app.listen({host:'127.0.0.1',port:0})
  try {
    const {instance}=await (await fetch(`${origin}/api/state`,{headers:{'x-workbench':'1'}})).json()
    const headers={origin,'x-workbench':'1','x-workbench-instance':instance,'content-type':'application/json'}
    const send=(path:string,body?:object)=>fetch(`${origin}/api/${path}`,{headers,method:body?'POST':'GET',body:JSON.stringify(body)})
    const path='settings/atlas',state=await (await send(path)).json()
    state.config.snippets=[{name:'local',description:'说明',body:'isolated-body'}]
    state.config.disabledModels=['GPT-5.4']
    expect((await send(path,state)).status).toBe(200);expect((await send(path,state)).status).toBe(409)
    const snapshot=await (await send('state')).json()
    expect(snapshot.models).toHaveLength(1);expect(JSON.stringify(snapshot)).not.toContain('isolated-body')
    expect((await send('mcp/atlas',{})).status).toBe(403)
    expect((await send('mcp/atlas',{confirm:true})).status).toBe(403)
  } finally {await app.close()}
})
