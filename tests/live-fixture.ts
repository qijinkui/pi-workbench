import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { appendFile, mkdir, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { SessionManager } from '@earendil-works/pi-coding-agent'
import { piDriver } from '../apps/server/pi'
import { server } from '../apps/server/http'
import { Workbench } from '../apps/server/workbench'
import type { Prompt } from '../packages/protocol'

/**
 * 由父进程提供独立 HOME。外部写入者与 Workbench 不共享 SessionManager；只模拟 Pi Web 状态
 * 与供应商协议。交互模式用于真实浏览器回归，同样不读取开发者会话和凭据。
 */
const home=process.env.HOME!,agent=join(home,'agent')
assert.match(home,/workbench-pi-[\w-]+$/)
assert.equal(process.env.PI_CODING_AGENT_DIR,agent)
const root=await realpath(home),a=join(root,'one','shared'),b=join(root,'two','shared')
await mkdir(agent);await mkdir(a,{recursive:true});await mkdir(b,{recursive:true})
const settings=JSON.stringify({defaultProvider:'fixture',defaultModel:'deep',defaultThinkingLevel:'high'})
await writeFile(join(agent,'settings.json'),settings)
const calls:Array<{path:string;model:string;body:string}>=[]
let status=200,running:string[]=[],waiting:string[]=[],children:string[]=[]
const delayed=Promise.withResolvers<void>()
const upstream=createServer(async(req,res)=>{
  if (req.url==='/api/agent/running') {
    assert.equal(req.method,'GET');assert.equal(req.headers.cookie,undefined);assert.equal(req.headers.authorization,undefined)
    res.writeHead(status,{'content-type':'application/json'})
    res.end(JSON.stringify({runningSessionIds:running,awaitingInputSessionIds:waiting,subagentsActiveSessionIds:children}));return
  }
  let body=''
  for await (const chunk of req) body+=chunk
  const {model}=JSON.parse(body)
  calls.push({path:req.url!,model,body})
  res.writeHead(200,{'content-type':'text/event-stream'})
  for (const content of ['收到：',model,'']) {
    const delta={role:'assistant',content}
    res.write(`data: ${JSON.stringify({id:'local',model,created:1,object:'chat.completion.chunk',choices:[{index:0,delta,finish_reason:content?null:'stop'}]})}\n\n`)
    if (content==='收到：' && body.includes('hold-live')) await delayed.promise
  }
  res.end('data: [DONE]\n\n')
})
upstream.listen(0,'127.0.0.1');await once(upstream,'listening')
const address=upstream.address()
assert(address && typeof address!=='string')
const port=address.port,base=`http://127.0.0.1:${port}`
const config=join(agent,'models.json')
const provider=(name:string,ids:string[])=>({api:'openai-completions',apiKey:'local-only-fixture',baseUrl:`${base}/${name}`,
  models:ids.map(id=>({id,reasoning:id==='deep'}))})
async function models(names=['plain','deep'],other=true) {
  const providers={...(names.length?{fixture:provider('first',names)}:{}),...(other?{other:provider('second',['plain'])}:{})}
  await writeFile(config,JSON.stringify({providers}))
}
function user(manager:SessionManager,content:string) {manager.appendMessage({role:'user',content,timestamp:Date.now()})}
function external(cwd:string,title:string) {
  const manager=SessionManager.create(cwd)
  manager.appendModelChange('fixture','plain');manager.appendThinkingLevelChange('off')
  user(manager,title);return manager
}
try {
  await models()
  const first=external(a,'第一份订单'),source=first.getSessionFile()!
  const second=external(b,'第二份订单')
  running=[first.getSessionId()];waiting=[second.getSessionId()]
  const options={discover:true,piWebPort:port}
  const driver=await piDriver([],false,true,options)
  if (process.argv.includes('--interactive')) {
    const app=await server(driver)
    const origin=await app.listen({host:'127.0.0.1',port:0})
    console.log(origin)
    // 可从另一个回环端口验证外链导航。仅在本地交互夹具中增加入口，绝不在产品中注册测试控制接口。
    const entry=createServer((_req,res)=>{res.setHeader('content-type','text/html');res.end(`<a href="${origin}/">Workbench</a>`)})
    entry.listen(0,'127.0.0.1');await once(entry,'listening')
    const addr=entry.address();assert(addr && typeof addr!=='string')
    console.log(`http://127.0.0.1:${addr.port}`)
    await new Promise<void>(done=>{process.once('SIGTERM',done);process.once('SIGINT',done)})
    entry.closeAllConnections();entry.close();await app.close()
  } else {
    let notices=0
    const bench=new Workbench(driver,()=>{notices++})
    async function wait(id:string,stream=false) {
      for(let i=0;i<300;i++) {
        const t=bench.snapshot(id).selected!
        if (stream?t.messages.at(-1)?.text==='收到：':!t.runId) return t
        await pause(15)
      }
      throw new Error('模型流未到达预期状态')
    }
    try {
      const initial=bench.snapshot()
      assert.equal(initial.sync?.bridge,'connected');assert.equal(initial.demo,false)
      assert.equal(initial.projects.length,2);assert.notEqual(initial.projects[0].name,initial.projects[1].name)
      assert(initial.projects.every(p=>p.discovered && !p.skills && !p.branch))
      assert.equal(initial.models.length,3);assert.equal(initial.defaultModel,'fixture/deep')
      assert.equal(initial.models.find(m=>m.id==='fixture/deep')?.preferred,'high')
      assert.deepEqual(initial.models.find(m=>m.id==='fixture/plain')?.levels,['off'])
      assert.equal(calls.length,0);assert(!JSON.stringify(initial).includes('local-only-fixture'));assert(!JSON.stringify(initial).includes(root))
      const t=initial.threads.find(t=>t.title==='第一份订单')!,id=t.id
      assert.equal(t.external,'running');assert(!t.runId && !t.waiting)
      assert.equal(initial.threads.find(t=>t.title==='第二份订单')?.external,'waiting')
      assert.equal(bench.snapshot(id).selected!.messages.length,1)
      const ask:Prompt={project:t.project,thread:id,text:'继续订单',model:'fixture/plain',access:'chat',level:'off',revision:t.revision}
      assert.throws(()=>bench.start({...ask,access:'coding'}));assert.throws(()=>bench.start({...ask,level:'high'}))
      await assert.rejects(driver.files(t.project),/可信项目/);await assert.rejects(driver.review(t.project),/可信项目/)
      await assert.rejects(piDriver([],true,true,options),/不能混用/)
      const scoped=await piDriver([a],false,true)
      assert.equal(scoped.history.length,1);assert.equal(scoped.history[0].title,t.title)
      assert.equal((await piDriver([a],false,false)).history.length,0)
      await bench.refresh();assert.equal(notices,0,'无变化时不应反复广播目录')
      // 已打开会话的追加、重命名及新项目都必须在同一进程可见，旧版本请求不能被悄悄重定向。
      user(first,'外部追加');first.appendSessionInfo('重命名订单')
      assert.throws(()=>bench.start(ask),/来源会话已更新/)
      const third=external(root,'临时记录');children=[third.getSessionId()];running.push(randomUUID())
      await Promise.all([bench.refresh(),bench.refresh(),bench.refresh(true)])
      const current=bench.snapshot(id)
      assert.equal(current.sync?.unmatched,1);assert.equal(current.projects.length,3)
      assert.equal(current.threads.find(s=>s.title==='临时记录')?.external,'subagents')
      assert.equal(current.selected?.title,'重命名订单');assert.equal(current.selected?.messages.at(-1)?.text,'外部追加')
      assert.throws(()=>bench.page(id,1,undefined,t.revision),/版本已变化/);assert.throws(()=>bench.start(ask),/来源会话已更新/)
      // 损坏半行和软链均不得成为有效记录，修复后应自动恢复。桥接授权失效不允许沿用过时状态。
      const file=third.getSessionFile()!,prior=await readFile(file,'utf8')
      await appendFile(file,'{"type":');await symlink(source,join(dirname(file),'link.jsonl'));status=401
      await bench.refresh();assert.equal(bench.snapshot().sync?.bridge,'unavailable');assert(bench.snapshot().sync?.warning)
      assert.equal(bench.snapshot().threads.length,2);assert.equal(bench.snapshot(id).selected?.external,undefined)
      await writeFile(file,prior);status=200;await bench.refresh();assert.equal(bench.snapshot().threads.length,3)
      await rm(file);await bench.refresh();assert.equal(bench.snapshot().threads.length,2)
      const before=await readFile(source,'utf8')
      const request={...ask,revision:current.selected!.revision,model:'other/plain',requestId:randomUUID()}
      const fork=bench.start(request);assert.notEqual(fork,id);assert.equal(bench.start(request),fork)
      assert.equal((await wait(fork)).phase,'done');assert.equal(calls.length,1)
      assert(calls[0].body.includes('外部追加'));assert(!calls[0].body.includes('第二份订单'));assert.match(calls[0].path,/^\/second\//)
      assert.equal(await readFile(source,'utf8'),before);await bench.refresh()
      assert.equal(bench.snapshot().threads.length,3,'派生文件不应再出现为外部历史')
      assert.equal(bench.snapshot(id).selected?.messages.length,2);assert.equal(bench.receipt(request.requestId).id,fork)
      // 真实切换必须写回模型和档位元数据；在途请求不受目录变化影响，撤权后新提交必须阻止。
      const follow:Prompt={...ask,thread:fork,revision:undefined,model:'fixture/deep',level:'high',text:'hold-live'}
      bench.start(follow);await wait(fork,true)
      await models(['plain','added'],false);await bench.refresh()
      assert.equal(bench.snapshot(fork).selected?.phase,'running');assert.equal(bench.snapshot(fork).selected?.model,'fixture/deep')
      assert(driver.models.some(m=>m.id==='fixture/added'));assert(!driver.models.some(m=>m.id==='fixture/deep'))
      assert.equal(bench.start(request),fork,'目录撤权不影响原回执')
      delayed.resolve();assert.equal((await wait(fork)).phase,'done');assert.equal(calls[1].model,'deep')
      assert.throws(()=>bench.start(follow),/模型/)
      const derived=(await SessionManager.list(a)).find(info=>info.path!==source)!
      const entries=(await readFile(derived.path,'utf8')).trim().split('\n').map(line=>JSON.parse(line))
      assert.equal(entries.findLast(e=>e.type==='model_change').modelId,'deep')
      assert.equal(entries.findLast(e=>e.type==='thinking_level_change').thinkingLevel,'high')
      assert.equal(await readFile(join(agent,'settings.json'),'utf8'),settings)
      await models([],false)
      const denied=bench.start({...follow,model:'fixture/added',level:'off'})
      assert.equal((await wait(denied)).phase,'failed');assert.equal(calls.length,2,'发送时应重新检查授权，不能仅信任缓存')
      await bench.refresh();assert.equal(driver.models.length,0)
      await writeFile(config,'{');await bench.refresh();assert(bench.snapshot().sync?.warning)
      await models();await bench.refresh();assert.equal(driver.models.length,3);assert(!bench.snapshot().sync?.warning)
      const restarted=await piDriver([],false,true,options)
      assert(restarted.history.some(h=>h.model==='fixture/deep' && h.level==='high'))
      // 原子替换同一路径时刷新正文；随后删除，客户端仍能拿到目录，原派生对话不受影响。
      const swap=source+'.swap';await writeFile(swap,before.replace('外部追加','替换记录'));await rename(swap,source)
      await bench.refresh();assert.equal(bench.snapshot(id).selected?.messages.at(-1)?.text,'替换记录')
      await rm(source);await bench.refresh();assert.equal(bench.snapshot(id).selected,undefined)
      assert(bench.snapshot(fork).selected?.messages.some(m=>m.text==='外部追加'))
      const flat=join(root,'flat');await mkdir(flat)
      await writeFile(join(agent,'settings.json'),JSON.stringify({sessionDir:flat}))
      user(SessionManager.create(a,flat),'平铺目录')
      const unrelated=SessionManager.create(b,flat);user(unrelated,'其他项目')
      await bench.refresh()
      assert.equal(driver.history.length,2,'无需重启即可切换 sessionDir')
      // 非目标项目只读头，不解析无关正文。即使正文损坏，也不会产生本项目的错误提示。
      await appendFile(unrelated.getSessionFile()!,'{')
      const limited=await piDriver([a],false,true)
      assert.deepEqual(limited.history.map(s=>s.title),['平铺目录']);assert(!limited.sync?.warning)
      const custom=join(root,'override');await mkdir(custom)
      process.env.PI_CODING_AGENT_SESSION_DIR=custom
      // 旧记录没有节点 ID 且末行无换行。预览、迁移和真实派生后必须保留原始字节和旧上下文。
      const legacy=join(custom,'old.jsonl'),timestamp=new Date().toISOString()
      const raw=[{type:'session',version:1,id:randomUUID(),timestamp,cwd:a},
        {type:'message',timestamp,message:{role:'user',content:'旧格式上下文',timestamp:Date.now()}}].map(e=>JSON.stringify(e)).join('\n')
      await writeFile(legacy,raw);await bench.refresh(true)
      assert.equal(driver.history.length,1)
      const original=driver.history[0]
      assert.equal(bench.snapshot(original.id).selected?.messages[0].text,'旧格式上下文')
      const reply=bench.start({...ask,thread:original.id,revision:original.revision})
      assert.equal((await wait(reply)).phase,'done');assert(calls.at(-1)?.body.includes('旧格式上下文'))
      assert.equal(await readFile(legacy,'utf8'),raw)
      assert.equal((await SessionManager.list(a,custom)).length,2)
      assert.equal(await readFile(legacy,'utf8'),raw)
      delete process.env.PI_CODING_AGENT_SESSION_DIR
      console.log('live-sync-ok')
    } finally {delayed.resolve();await bench.close()}
  }
} finally {upstream.closeAllConnections();upstream.close()}
