import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdir,realpath,writeFile,readdir,readFile} from 'node:fs/promises'
import {createServer,type Server} from 'node:http'
import {join} from 'node:path'
import {setTimeout as pause} from 'node:timers/promises'
import {piDriver} from '../apps/server/pi'
import {gatewayId} from '../apps/server/gateways'
import {Workbench} from '../apps/server/workbench'
import type {Gateway} from '../packages/protocol'

/** 三种 SDK 适配器、探测和真实会话都必须拒绝重定向。两个端口仅绑定回环，收件端只计数，不记录请求内容。 */
const home=process.env.HOME!,agent=join(home,'agent')
assert.match(home,/workbench-pi-[\w-]+$/);assert.equal(process.env.PI_CODING_AGENT_DIR,agent)
const root=join(await realpath(home),'gateway'),sessions=join(root,'history'),settings=join(agent,'settings.json')
await mkdir(sessions,{recursive:true});await mkdir(agent)
const key=randomUUID();process.env.PW_MODEL_LAB=key
process.env.OPENAI_ORG_ID=randomUUID();process.env.OPENAI_PROJECT_ID=randomUUID()
async function listen(peer:Server) {
  peer.listen(0,'127.0.0.1');await once(peer,'listening')
  const addr=peer.address();assert(addr&&typeof addr!=='string');return `http://127.0.0.1:${addr.port}`
}
let forwarded=0,mode:'redirect'|'wait'='redirect'
const sink=createServer((_req,res)=>{forwarded++;res.writeHead(400);res.end()})
const other=await listen(sink),calls:string[]=[]
let held=Promise.withResolvers<void>(),ready=Promise.withResolvers<void>()
const source=createServer(async(req,res)=>{
  let body='';for await(const chunk of req)body+=chunk
  assert(!req.headers['openai-project']&&!req.headers['openai-organization'])
  assert(req.headers.authorization==='Bearer '+key||req.headers['x-api-key']===key)
  assert(!body.includes(key));calls.push(req.url!)
  if(mode==='redirect'){
    assert(body.includes(calls.length%2?'Reply with OK.':'private-fixture'))
    res.writeHead(calls.length%2?307:308,{location:other+'/unused'});res.end();return
  }
  ready.resolve();await held.promise
  res.writeHead(200,{'content-type':'text/event-stream'})
  for(const [delta,finish_reason] of [[{role:'assistant',content:'OK'},null],[{},'stop']])res.write(`data: ${JSON.stringify({id:'fake',model:'lab',created:1,object:'chat.completion.chunk',choices:[{index:0,delta,finish_reason}]})}\n\n`)
  res.end('data: [DONE]\n\n')
})
const origin=await listen(source)
const driver=await piDriver([root],true,true),bench=new Workbench(driver,()=>{}),manager=driver.management!,project=driver.projects[0].id
async function finish(id:string) {
  for(let i=0;i<200&&bench.snapshot(id).selected?.runId;i++)await pause(15)
  return bench.snapshot(id).selected!
}
try {
  const apis:Gateway['api'][]=['openai-completions','openai-responses','anthropic-messages']
  const gateways=apis.map((api,i)=>({name:'lab-'+i,api,keyEnv:'PW_MODEL_LAB',baseUrl:origin+(i===2?'':'/v1'),models:[{id:'lab',reasoning:false,contextWindow:32768,maxTokens:1024}]}))
  const initial=manager.read(project)
  manager.save(project,initial.revision,{...initial.config,gateways});await bench.refresh(true)
  const {revision}=manager.read(project)
  const input=(g:Gateway)=>({project,model:gatewayId(g)+'/lab',level:'off' as const,access:'chat' as const,text:'private-fixture'})
  for(const [i,g] of gateways.entries()){
    await assert.rejects(manager.check!(revision,gatewayId(g),'lab',new AbortController().signal),/测试回复/)
    const failed=await finish(bench.start(input(g)))
    assert.equal(failed.phase,'failed');assert.equal(forwarded,0);assert.equal(calls.length,2*(i+1),`${g.api}: first hop must receive exactly two requests`)
    assert(!JSON.stringify(failed).includes(key))
  }
  // 设置损坏时冷启动和热刷新都不得退回默认目录或允许独立网关；修复后只在指定的平铺目录创建新会话。
  await writeFile(settings,'{');await bench.refresh(true)
  const cold=await piDriver([root],true,true)
  assert.equal(cold.models.length,0);assert.equal(driver.models.length,0);assert.equal(manager.read(project).catalog.length,0)
  assert.throws(()=>bench.start(input(gateways[0])));await cold.management!.close!()
  await assert.rejects(manager.check!(revision,gatewayId(gateways[0]),'lab',new AbortController().signal),/核对/)
  assert.equal(calls.length,6);assert.deepEqual(await readdir(sessions),[])
  await writeFile(settings,JSON.stringify({sessionDir:sessions}));await bench.refresh(true);assert.equal(driver.models.length,3)
  mode='wait'
  const prompt=input(gateways[0]),id=bench.start(prompt)
  await ready.promise
  const active=bench.snapshot(id).selected!;assert(active.canSteer)
  // 故意不刷新当前驱动的内存目录：磁盘刚撤销时也不能向原会话排入新消息。
  manager.save(project,revision,initial.config)
  bench.start({...prompt,thread:id,text:'late-steer',after:active.runId,delivery:'steer'});await pause(0)
  assert(bench.snapshot(id).selected!.messages.some(m=>m.role==='notice'&&m.text.includes('late-steer')))
  held.resolve();assert.equal((await finish(id)).phase,'done')
  const files=(await readdir(sessions)).filter(f=>f.endsWith('.jsonl'));assert.equal(files.length,1)
  const body=await readFile(join(sessions,files[0]),'utf8');assert(body.includes('private-fixture')&&!body.includes('late-steer'))
  assert.equal(calls.length,7);assert.equal(forwarded,0)
  // 相反的竞态：SDK 已接受引导，首个回答仍被屏障阻塞。撤权后即使 SDK 取走引导也不得产生第二个 HTTP 请求。
  manager.save(project,manager.read(project).revision,{...initial.config,gateways});await bench.refresh(true)
  held=Promise.withResolvers<void>();ready=Promise.withResolvers<void>()
  const queued=bench.start(prompt);await ready.promise
  const t=bench.snapshot(queued).selected!;assert(t.canSteer)
  bench.start({...prompt,thread:queued,text:'queued-before-revocation',after:t.runId,delivery:'steer'});await pause(0)
  assert.equal(bench.snapshot(queued).selected!.steering,'queued-before-revocation')
  manager.save(project,manager.read(project).revision,initial.config);held.resolve()
  const stopped=await finish(queued)
  assert(stopped.messages.some(m=>m.role==='user'&&m.text==='queued-before-revocation'))
  assert.equal(stopped.phase,'failed');assert.equal(calls.length,8);assert.equal(forwarded,0)
  console.log('gateway-isolation-ok')
}finally{
  held.resolve();await bench.close()
  for(const peer of [source,sink]){peer.closeAllConnections();peer.close()}
}
