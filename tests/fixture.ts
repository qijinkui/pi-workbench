import assert from 'node:assert/strict'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { once } from 'node:events'
import { piDriver } from '../apps/server/pi'
import { Workbench } from '../apps/server/workbench'
import { setTimeout as pause } from 'node:timers/promises'
import { SessionManager } from '@earendil-works/pi-coding-agent'

/**
 * 只在 pi.test.ts 创建的临时用户目录运行。模拟兼容端点返回 SSE 分片，SDK、消息持久化、
 * 会话恢复和分支均使用真实实现。没有授权的真实供应商请求，也不在仓库中生成会话。
 */
const home = process.env.HOME!
const dir = join(home, 'agent')
assert.match(home,/workbench-pi-[\w-]+$/)
assert.equal(process.env.PI_CODING_AGENT_DIR,dir)
await mkdir(dir)
const requests: string[] = []
const upstream = createServer(async (req,res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  requests.push(body)
  res.writeHead(200,{'content-type':'text/event-stream'})
  for (const text of ['fixture','-answer','']) {
    const event = { id:'fixture', model:'offline', object:'chat.completion.chunk', created:1,
      choices:[{index:0,delta:{role:'assistant',content:text},finish_reason:text?null:body.includes('cut-short')?'length':'stop'}] }
    res.write(`data: ${JSON.stringify(event)}\n\n`)
  }
  res.end('data: [DONE]\n\n')
})
upstream.listen(0,'127.0.0.1')
await once(upstream,'listening')
try {
  const address = upstream.address()
  assert(address && typeof address !== 'string')
  await writeFile(join(dir,'models.json'),JSON.stringify({ providers:{ fixture:{
    baseUrl:`http://127.0.0.1:${address.port}/v1`, api:'openai-completions', apiKey:'local-test', models:[{ id:'offline' }],
  } } }))
  const driver = await piDriver([home],false,true)
  const model = driver.models.find(m=>m.provider==='fixture')
  assert(model, '未发现隔离供应商')
  const output:string[]=[]
  const turn = { id:'initial', input:{project:driver.projects[0].id, text:'first-question', level:'off' as const, access:'chat' as const, model:model.id},
    signal:new AbortController().signal, append:(role:string,text:string)=>{ if(role==='assistant') output.push(text) } }
  await driver.run(turn)
  assert.equal(output.join(''),'fixture-answer')
  assert.equal(JSON.parse(requests[0]).tools?.length ?? 0,0)
  // macOS 的临时目录可能经过 /var 链接，列表与驱动必须使用相同的真实 cwd。
  const original = (await SessionManager.list(await realpath(home)))[0]
  assert(original)
  const before = await readFile(original.path,'utf8')
  const restored = await piDriver([home],false,true)
  assert.equal(restored.history.length,1)
  const id = restored.history[0].id
  assert.deepEqual(restored.load(id).map(m=>m.text),['first-question','fixture-answer'])
  await restored.run({...turn, id, input:{...turn.input,thread:id,text:'second-question'}})
  assert.equal(requests.length,2)
  assert(requests[1].includes('first-question') && requests[1].includes('second-question'))
  assert.equal(await readFile(original.path,'utf8'),before)
  assert.equal((await SessionManager.list(original.cwd)).length,2)
  // 输出被截断时保留模型已经返回的正文，但不能把它当成功并继续发送队列。
  const bench=new Workbench(driver,()=>{})
  try {
    const thread=bench.start({...turn.input,text:'cut-short'})
    bench.start({...turn.input,thread,after:bench.snapshot(thread).selected!.runId,text:'must-not-send'})
    for(let i=0;i<250 && bench.snapshot(thread).selected?.runId;i++) await pause(20)
    const selected=bench.snapshot(thread).selected!
    assert.equal(selected.phase,'failed')
    assert(selected.messages.some(m=>m.text.includes('已截断')))
    assert(selected.messages.at(-1)?.text.includes('未执行的追加消息'))
    assert.equal(requests.length,3)
    assert(!requests.some(body=>body.includes('must-not-send')))
  } finally { await bench.close() }
  console.log('pi-fixture-ok')
} finally { upstream.closeAllConnections(); upstream.close() }
