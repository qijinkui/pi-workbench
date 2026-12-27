import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdir,readFile,realpath,writeFile} from 'node:fs/promises'
import {createServer} from 'node:http'
import {join} from 'node:path'
import {setTimeout as pause} from 'node:timers/promises'
import {SessionManager} from '@earendil-works/pi-coding-agent'
import {piDriver} from '../apps/server/pi'
import {Workbench} from '../apps/server/workbench'
import {server} from '../apps/server/http'
import type {Prompt,Thread} from '../packages/protocol'

/**
 * 空 HOME、合成来源、真实 SDK 与回环供应商。用未批准的 read 固定父轮次，检查实际模型请求及持久会话，
 * 不从 202、按钮状态或会话数推断交付。交互模式也只允许本夹具目录，供独立浏览器验收。
 */
const home=process.env.HOME!,agent=join(home,'agent')
assert.match(home,/workbench-pi-[\w-]+$/);assert.equal(process.env.PI_CODING_AGENT_DIR,agent)
const root=join(await realpath(home),'running-project')
await mkdir(root);await mkdir(agent)
await writeFile(join(root,'AGENTS.md'),'project-only-712')
await writeFile(join(root,'private.txt'),'tool-result-153')
const source=SessionManager.create(root)
source.appendModelChange('local','primary');source.appendMessage({role:'user',content:'saved-source',timestamp:Date.now()})
source.appendCustomMessageEntry('fixture','hidden-149',false)
// 磁盘上的失败回答仍需展示，但不可把这几类半条内容作为完整历史交给侧聊。
for(const stopReason of ['error','aborted','length','pending','deferred'] as const){
  source.appendMessage({role:'assistant',content:[{type:'text',text:`partial-${stopReason}`}],api:'openai-completions',provider:'local',model:'primary',
    timestamp:Date.now(),stopReason,usage:{input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}})
}
source.appendCustomEntry('pi-web:subagent-status',{status:'finished'})
const path=source.getSessionFile()!,original=await readFile(path,'utf8')
const calls:string[]=[]
const upstream=createServer(async(req,res)=>{
  if(req.url==='/api/agent/running'){
    assert.equal(req.method,'GET');assert(!req.headers.cookie&&!req.headers.authorization)
    res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({runningSessionIds:[source.getSessionId()]}));return
  }
  assert.equal(req.url,'/v1/chat/completions')
  let raw='';for await(const chunk of req)raw+=chunk
  calls.push(raw)
  const {model,tools,messages}=JSON.parse(raw)
  const ask=tools?.length&&!messages.some((m:{role:string})=>m.role==='tool')
  const delta=ask?{role:'assistant',tool_calls:[{index:0,type:'function',id:`read_${calls.length}`,function:{name:'wb_read',arguments:JSON.stringify({path:'private.txt'})}}]}:
    {role:'assistant',content:`reply-${calls.length}`}
  res.writeHead(200,{'content-type':'text/event-stream'})
  for(const [piece,finish_reason] of [[delta,null],[{},ask?'tool_calls':'stop']]){
    res.write(`data: ${JSON.stringify({id:'local',model,object:'chat.completion.chunk',created:1,choices:[{index:0,delta:piece,finish_reason}]})}\n\n`)
  }
  res.end('data: [DONE]\n\n')
})
upstream.listen(0,'127.0.0.1');await once(upstream,'listening')
try{
  const address=upstream.address();assert(address&&typeof address!=='string')
  const providers={local:{baseUrl:`http://127.0.0.1:${address.port}/v1`,api:'openai-completions',apiKey:'fixture',models:[{id:'primary'},{id:'other'}]}}
  await writeFile(join(agent,'models.json'),JSON.stringify({providers}))
  const start=()=>piDriver([root],true,true,{resources:true,piWebPort:address.port})
  const driver=await start()
  if(process.argv.includes('--interactive')){
    const app=await server(driver)
    console.log(await app.listen({host:'127.0.0.1',port:0}))
    await new Promise<void>(done=>{process.once('SIGTERM',done);process.once('SIGINT',done)})
    await app.close()
  }else{
    // 只有父任务注册工具。项目指令用于检测侧聊误继承；工作台全局指令仍遵循普通请求设置。
    const bench=new Workbench(driver,()=>{})
    const prompt:Prompt={project:driver.projects[0].id,level:'off',access:'chat',model:'local/primary',text:'parent-447'}
    const state=(id:string)=>bench.snapshot(id).selected!
    async function wait(work:Workbench,id:string,done:(t:Thread)=>boolean=t=>!t.runId){
      for(let i=0;i<250;i++){
        const t=work.snapshot(id).selected!
        if(done(t))return t
        await pause(15)
      }
      throw new Error('没有收到预期的审批或结束事件')
    }
    try{
      const parent=bench.start({...prompt,access:'coding'})
      const before=await wait(bench,parent,t=>!!t.approval)
      assert(before.canSide&&before.canSteer);assert(calls[0].includes('project-only-712'))
      const after=before.runId!,base={...prompt,thread:parent,after}
      for(const delivery of ['steer','followUp'] as const)bench.start({...base,delivery,text:`discard-${delivery}`})
      // 已入 Agent 队列后撤回，再次引导须恢复可用；拒绝把两组之一单独当作成功结果。
      await pause(0)
      const token=randomUUID(),revision=state(parent).queueRevision!
      bench.recall(parent,after,revision,token);assert.equal(bench.receipt(token).id,parent)
      assert(state(parent).canSteer&&!state(parent).followUps?.length)
      bench.start({...base,delivery:'steer',text:'real-steer'})
      for(const text of ['later-A','later-B'])bench.start({...base,delivery:'followUp',text})
      const side:Prompt={...base,delivery:'side',model:'local/other',text:'child-771',requestId:randomUUID()}
      const child=bench.start(side);assert.equal(bench.start(side),child)
      const sent=await wait(bench,child)
      assert.equal(sent.phase,'done');assert.equal(calls.length,2);assert(sent.side&&sent.hasBackground)
      assert.deepEqual(sent.messages.map(m=>m.text),['child-771','reply-2'])
      const request=JSON.parse(calls[1]);assert.equal(request.model,'other');assert(!request.tools?.length)
      assert.match(calls[1],/parent-447/);assert.match(calls[1],/child-771/);assert.match(calls[1],/frozen reference/)
      assert.doesNotMatch(calls[1],/discard-|real-steer|later-|private\.txt|project-only-712|wb_read/)
      assert.deepEqual(state(parent).approval,before.approval);assert.equal(state(parent).runId,after)
      bench.decide(parent,after,before.approval!.id,true)
      const done=await wait(bench,parent)
      assert.equal(done.phase,'done');assert.deepEqual(done.messages.filter(m=>m.role==='user').map(m=>m.text),['parent-447','real-steer','later-A','later-B'])
      assert.equal(calls.length,5);assert.match(calls[2],/tool-result-153/);assert.match(calls[2],/real-steer/)
      assert.doesNotMatch(calls.slice(2).join(''),/child-771|discard-/);assert(!JSON.parse(calls[4]).tools?.length)
      bench.start({...prompt,thread:child,model:'local/other',text:'continue-545'})
      assert.equal((await wait(bench,child)).phase,'done')
      assert.equal(calls[5].split('frozen reference').length,2);assert.match(calls[5],/parent-447/)
      assert.doesNotMatch(calls[5],/tool-result-153|real-steer|later-|project-only-712/)
      const saved=driver.history.find(t=>t.external)!
      assert.equal(state(saved.id).messages.filter(m=>m.text.startsWith('partial-')).length,5)
      const branch=bench.start({...prompt,thread:saved.id,revision:saved.revision,text:'side-on-source',delivery:'side'})
      assert.equal((await wait(bench,branch)).phase,'done');assert.match(calls[6],/saved-source/);assert.doesNotMatch(calls[6],/hidden-149|partial-/)
      assert.equal(await readFile(path,'utf8'),original)
    }finally{await bench.close()}
    // 重新构造目录和 SDK 管理器，只从磁盘恢复。工具权限不因重新打开或再次派生而增加。
    const cold=new Workbench(await start(),()=>{})
    try{
      const saved=cold.snapshot().threads.find(t=>t.title==='child-771')!
      assert(saved.side);assert(saved.revision)
      const next={...prompt,thread:saved.id,revision:saved.revision,text:'after-reopen',model:'local/other'}
      assert.throws(()=>cold.start({...next,access:'coding'}),/仅对话/)
      const id=cold.start(next),done=await wait(cold,id)
      assert.equal(done.phase,'done');assert(done.side);assert.equal(calls.length,8)
      assert.match(calls[7],/parent-447/);assert.match(calls[7],/continue-545/);assert.match(calls[7],/after-reopen/)
      assert.doesNotMatch(calls[7],/later-|project-only-712|discard-|real-steer|tool-result-153/)
      assert.equal(await readFile(path,'utf8'),original)
    }finally{await cold.close()}
    console.log('running-context-recall-ok')
  }
}finally{upstream.closeAllConnections();upstream.close()}
