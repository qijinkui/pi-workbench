import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile, realpath, stat, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { piDriver } from '../apps/server/pi'
import { Workbench } from '../apps/server/workbench'
import { server } from '../apps/server/http'
import type { Prompt, ServerSpec } from '../packages/protocol'

/**
 * 隔离 HOME 的真实 SDK + stdio/HTTP MCP 夹具。模拟供应商仅选择固定工具，断言必须落到协议请求、
 * 真实子进程或磁盘内容上。测试进程环境不带个人凭据，项目脚本及全局 Pi MCP 配置均不可自动启动。
 */
const home=process.env.HOME!,agent=join(home,'agent')
assert.match(home,/workbench-pi-[\w-]+$/);assert.equal(process.env.PI_CODING_AGENT_DIR,agent)
const root=join(await realpath(home),'mcp-project'),file=join(root,'events')
await mkdir(root);await mkdir(join(agent,'skills','manual'),{recursive:true})
await writeFile(join(agent,'skills','manual','SKILL.md'),'---\nname: manual\ndescription: fixture-manual\n---\nmanual-instruction-712')
// 链接目录和超大文件都不得进入管理清单，手动调用也不能让 SDK 再次直接打开它们。
await mkdir(join(home,'outside'))
await writeFile(join(home,'outside','SKILL.md'),'---\nname: linked\ndescription: linked\n---\nnot-public')
await symlink(join(home,'outside'),join(agent,'skills','linked'))
await writeFile(join(agent,'skills','large.md'),'---\nname: large\ndescription: large\n---\n'+'x'.repeat(262144))
const log=()=>existsSync(file)?readFileSync(file,'utf8').trim().split('\n'):[]
const peer:ServerSpec={name:'lab',transport:'stdio',target:process.execPath,args:[resolve('tests/mcp-peer.mjs')],enabled:true}
const original=JSON.stringify({mcpServers:{ignored:{command:peer.target,args:peer.args}}})
await writeFile(join(agent,'mcp.json'),original)
const requests:string[]=[],http:string[]=[]
const upstream=createServer(async(req,res)=>{
  let body=''
  for await (const chunk of req) body+=chunk
  const data=JSON.parse(body)
  if (req.url==='/mcp') {
    http.push(data.method)
    if (!data.id) {res.writeHead(202);res.end();return}
    const result=data.method==='initialize'?{protocolVersion:data.params.protocolVersion,serverInfo:{name:'peer',version:'1'},capabilities:{tools:{}}}:
      {tools:[{name:'hello',inputSchema:{type:'object'}}]}
    res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({jsonrpc:'2.0',id:data.id,result}));return
  }
  requests.push(body)
  const tools=data.messages.filter((m:{role:string})=>m.role==='tool')
  const list=body.includes('discover-and-call') && !tools.length
  const call=(body.includes('discover-and-call') && tools.length===1 || body.includes('direct-call') && !tools.length)
  const params=list?{server:'lab'}:call?{server:'lab',tool:'double',argumentsJson:JSON.stringify({n:21,wait:body.includes('hang-peer')})}:undefined
  const delta=params?{role:'assistant',tool_calls:[{index:0,id:`call_${requests.length}`,type:'function',function:{name:'wb_mcp',arguments:JSON.stringify(params)}}]}:{role:'assistant',content:'完成-'+requests.length}
  res.writeHead(200,{'content-type':'text/event-stream'})
  for (const [d,reason] of [[delta,null],[{},params?'tool_calls':'stop']]) {
    res.write(`data: ${JSON.stringify({id:`local-${requests.length}`,model:data.model,created:1,object:'chat.completion.chunk',choices:[{index:0,delta:d,finish_reason:reason}],usage:{prompt_tokens:100,completion_tokens:15,total_tokens:115}})}\n\n`)
  }
  res.end('data: [DONE]\n\n')
})
upstream.listen(0,'127.0.0.1');await once(upstream,'listening')
try {
  const address=upstream.address();assert(address && typeof address!=='string')
  const endpoint=`http://127.0.0.1:${address.port}`
  const providers={local:{baseUrl:endpoint+'/v1',api:'openai-completions',apiKey:'fixture',models:[{id:'extra'},{id:'primary',cost:{input:1,output:1,cacheRead:0,cacheWrite:0}}]}}
  await writeFile(join(agent,'models.json'),JSON.stringify({providers}))
  const driver=await piDriver([root],true,true,{terminal:true})
  const project=driver.projects[0].id,manager=driver.management!,base=manager.read(project)
  assert.deepEqual(base.skills.map(s=>s.name),['manual']);assert.equal(base.config.servers.length,0)
  assert.deepEqual(base.externalServers,[{name:'ignored',source:'用户'}]);assert(!JSON.stringify(base).includes(peer.args[0]))
  const config={...base.config,defaultModel:'local/primary',disabledModels:['local/extra'],depths:{'local/primary':'off' as const},
    snippets:[{name:'own',description:'仅手动',body:'my-instruction-557'}],servers:[peer,{name:'web',target:endpoint+'/mcp',args:[],transport:'http' as const,enabled:true}]}
  manager.save(project,base.revision,config)
  assert.equal((await stat(join(agent,'workbench-v2.json'))).mode&0o777,0o600)
  assert.throws(()=>manager.save(project,base.revision,base.config),/其他窗口/)
  const secondary=await piDriver([],false,true,{discover:true})
  assert.equal(secondary.defaultModel,'local/primary');assert.equal(secondary.models.length,1)
  assert.deepEqual(secondary.management!.read(secondary.projects[0].id).config,config)
  const locked=new Workbench(secondary,()=>{})
  await assert.rejects(locked.testServer(secondary.projects[0].id,base.revision,'lab'),/授权/);await locked.close()
  assert.deepEqual(log(),[]);assert.deepEqual(http,[])
  const bench=new Workbench(driver,()=>{});await bench.refresh(true)
  const prompt:Prompt={project,level:'off',model:'local/primary',access:'chat',text:'test'}
  const state=(id:string)=>bench.snapshot(id).selected!
  async function wait(id:string) {
    for(let i=0;i<250;i++) {
      const t=state(id)
      if(t.approval||!t.runId)return t
      await pause(15)
    }
    throw new Error('没有收到预期的审批或结束事件')
  }
  async function approve(id:string,action:string,allowed=true) {
    const t=await wait(id)
    assert.equal(t.approval?.name,`MCP · ${action}`,JSON.stringify(t.messages))
    const shown=JSON.parse(t.approval!.params)
    assert.deepEqual(shown.server,peer);assert.equal(shown.action,action)
    if(action==='tools/call')assert.equal(shown.arguments.n,21)
    bench.decide(id,t.runId!,t.approval!.id,allowed)
  }
  try {
    if(process.argv.includes('--interactive')) {
      const app=await server(driver)
      console.log(await app.listen({host:'127.0.0.1',port:0}))
      await new Promise<void>(r=>{process.once('SIGTERM',r);process.once('SIGINT',r)})
      await app.close()
    } else {
      const {revision}=manager.read(project)
      await assert.rejects(bench.testServer(project,base.revision,'lab'),/先保存/)
      assert.deepEqual(await bench.testServer(project,revision,'web'),{count:1,tools:['hello']})
      assert.deepEqual(http,['initialize','notifications/initialized','tools/list'])
      const testing=bench.testServer(project,revision,'lab')
      assert.throws(()=>bench.start({...prompt,access:'coding'}),/已有编码任务/)
      assert.deepEqual(await testing,{count:1,tools:['double']})
      assert.equal(log().length,3)
      assert.throws(()=>bench.start({...prompt,model:'local/extra'}),/模型/)
      const first=bench.start({...prompt,text:'/skill:manual task'})
      assert.equal((await wait(first)).phase,'done');assert(requests.at(-1)!.includes('manual-instruction-712'))
      const own=bench.start({...prompt,text:'/skill:own task'})
      assert.equal((await wait(own)).phase,'done');assert(requests.at(-1)!.includes('my-instruction-557'))
      assert(!requests.at(-1)!.includes('wb_mcp'))
      manager.save(project,revision,{...config,disabledSkills:['manual','own']})
      for(const name of ['manual','own','linked','large']) assert.equal((await wait(bench.start({...prompt,text:'/skill:'+name}))).phase,'failed')
      assert.equal(requests.length,2)
      const denied=bench.start({...prompt,access:'coding',text:'direct-call'})
      await approve(denied,'tools/call',false);await wait(denied);assert.equal(log().length,3)
      // 已经受理的同轮引导不能抢过工具审批；侧聊和 Follow-up 均不得带 wb_mcp 或源线程的工具授权。
      const id=bench.start({...prompt,access:'coding',text:'discover-and-call'})
      const current=await wait(id)
      assert(current.canSteer);assert(current.approval)
      const steer={...prompt,thread:id,after:current.runId,delivery:'steer' as const,requestId:randomUUID(),text:'steering-123'}
      assert.equal(bench.start(steer),id);assert.equal(bench.start(steer),id)
      assert.equal(state(id).steering,steer.text);assert.equal(state(id).approval?.id,current.approval.id)
      for(const text of ['follow-A','follow-B']) bench.start({...prompt,thread:id,after:current.runId,delivery:'followUp',text})
      const other=bench.start({...prompt,text:'side-123'})
      assert.equal((await wait(other)).phase,'done');assert(!requests.at(-1)!.includes('steering-123'));assert(!requests.at(-1)!.includes('wb_mcp'))
      await approve(id,'tools/list');await approve(id,'tools/call')
      const done=await wait(id)
      assert.equal(done.phase,'done',JSON.stringify(done.messages));assert(!done.runId)
      assert.deepEqual(done.messages.filter(m=>m.role==='user').map(m=>m.text),['discover-and-call','steering-123','follow-A','follow-B'])
      const afterList=requests.find(t=>t.includes('fixture-double')&&t.includes('steering-123'))
      assert(afterList);assert(!afterList.includes('side-123'));assert(requests.some(t=>t.includes('double-result:42')))
      assert.equal(log().filter(s=>s.endsWith('tools/call')).length,1)
      assert(requests.at(-1)!.includes('follow-B'));assert(!JSON.parse(requests.at(-1)!).tools?.length)
      const metrics=done.messages.flatMap(m=>m.metrics?[m.metrics]:[])
      assert.equal(metrics.reduce((n,m)=>n+m.calls,0),2);assert(metrics.every(m=>m.input>0 && m.totalCost>0 && m.durationMs!==undefined))
      // 等审批期间撤销服务，旧卡即使确认也不得执行。停止已经在等待响应的 MCP 则必须回收真实子进程。
      const changed=bench.start({...prompt,text:'direct-call',access:'coding'})
      await wait(changed);const old=manager.read(project)
      manager.save(project,old.revision,{...config,servers:[]})
      await approve(changed,'tools/call');await wait(changed);assert.equal(log().filter(s=>s.endsWith('tools/call')).length,1)
      manager.save(project,manager.read(project).revision,config)
      const hanging=bench.start({...prompt,text:'direct-call hang-peer',access:'coding'})
      await approve(hanging,'tools/call')
      for(let i=0;i<100 && log().filter(s=>s.endsWith('tools/call')).length<2;i++)await pause(20)
      assert.equal(log().filter(s=>s.endsWith('tools/call')).length,2)
      bench.stop(hanging,state(hanging).runId!);assert.equal((await wait(hanging)).phase,'stopped')
      for(const pid of new Set(log().map(s=>Number(s.split(' ')[0]))))assert.throws(()=>process.kill(pid,0),{code:'ESRCH'})
      assert.equal(await readFile(join(agent,'mcp.json'),'utf8'),original)
      const history=await piDriver([root],false,true)
      const saved=history.history.find(t=>t.title==='discover-and-call')!
      const rows=history.load(saved.id)
      assert.equal(rows.reduce((n,m)=>n+(m.metrics?.calls??0),0),2)
      assert.equal(rows.filter(m=>m.text==='steering-123').length,1)
      console.log('management-steer-mcp-ok')
    }
  } finally {await bench.close()}
} finally {upstream.closeAllConnections();upstream.close()}
