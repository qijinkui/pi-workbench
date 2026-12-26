import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { appendFile, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as pause } from 'node:timers/promises'
import { promisify } from 'node:util'

/**
 * 安装包验收。输入为本项目生成的 .app；先验证签名与离屏 WebKit，再直接使用包内运行时
 * 启动真实 SDK。临时 HOME、白名单环境和随机回环供应商使测试不依赖用户凭证或开发依赖。
 */
assert(process.argv[2]?.endsWith('.app'),'请传入待验证的 .app 路径')
const app=resolve(process.argv[2]), resources=join(app,'Contents/Resources')
const home=await mkdtemp(join(tmpdir(),'pw-install-'))
const agent=join(home,'agent'), project=join(home,'demo project')
const env={HOME:home,USERPROFILE:home,PI_CODING_AGENT_DIR:agent,PI_SKIP_VERSION_CHECK:'1',TSX_DISABLE_CACHE:'1',
  PATH:`/usr/bin:/bin:/usr/sbin:/sbin:${join(resources,'bin')}`}
let requests=0,sessionId
const nonce=randomUUID()
const upstream=createServer(async(req,res)=>{
  if (req.url==='/api/agent/running') {
    assert.equal(req.method,'GET');assert.equal(req.headers.cookie,undefined)
    res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({runningSessionIds:[sessionId]}));return
  }
  let body=''
  for await(const chunk of req)body+=chunk
  requests++
  const model=JSON.parse(body).model
  const valid=body.includes('reply-to-bundle') && !body.includes('默认模型草稿') && (requests===1?model==='offline':
    model===nonce && body.includes('桌面派生验证') && body.includes('bundle-response') && body.includes('外部追加'))
  res.writeHead(200,{'content-type':'text/event-stream'})
  for(const text of [valid?(requests===1?'bundle-response':'fork-response'):'unexpected','']) {
    const event={id:'fixture',model,object:'chat.completion.chunk',created:1,
      choices:[{index:0,delta:{role:'assistant',content:text},finish_reason:text?null:'stop'}]}
    res.write(`data: ${JSON.stringify(event)}\n\n`)
  }
  res.end('data: [DONE]\n\n')
})

/** 每轮启动使用不同票据。管道 EOF 后必须正常退出，不能仅凭页面关闭判定服务回收。 */
async function verify(restarted) {
  const ticket=randomUUID()+randomUUID()
  const child=spawn(join(resources,'bin/node'),['--import','tsx','apps/server/main.ts','--port','0','--desktop','--history','--workspace',project],
    {env,cwd:join(resources,'runtime'),stdio:['pipe','pipe','inherit']})
  const exited=once(child,'exit')
  const lines=createInterface({input:child.stdout})
  const deadline=setTimeout(()=>child.kill('SIGKILL'),20000)
  try {
    const marker=once(lines,'line')
    child.stdin.write(ticket+'\n')
    const [line]=await Promise.race([marker,exited])
    assert.match(String(line),/^PW_READY:[0-9]+$/)
    const origin=`http://127.0.0.1:${line.slice(9)}`
    assert.equal((await fetch(origin+'/')).status,403)
    const headers={origin,'x-workbench':'1',cookie:`pw_session=${ticket}`}
    const get=async path=>{
      const response=await fetch(`${origin}/api/${path}`,{headers,signal:AbortSignal.timeout(3000)})
      assert.equal(response.status,200)
      return response.json()
    }
    const {projects,threads,instance,models}=await get('state')
    assert.equal(projects[0].name,'demo project')
    assert.equal(models.find(m=>m.provider==='fixture')?.id,'fixture/offline')
    headers['x-workbench-instance']=instance
    let id
    if(restarted) {
      assert.equal(threads.length,1)
      id=threads[0].id
    } else {
      assert.equal(threads.length,0)
      const sent=await fetch(origin+'/api/prompt',{method:'POST',headers:{...headers,'content-type':'application/json'},
        body:JSON.stringify({project:projects[0].id,text:'reply-to-bundle',model:'fixture/offline',access:'chat',level:'off',requestId:randomUUID()})})
      assert.equal(sent.status,202);id=(await sent.json()).id
    }
    const state=()=>get(`state?thread=${encodeURIComponent(id)}`)
    let snapshot=await state()
    for(let i=0;i<80 && snapshot.selected.runId;i++){await pause(80);snapshot=await state()}
    assert.equal(snapshot.selected.phase,'done')
    assert.deepEqual(snapshot.selected.messages.map(m=>m.text),['reply-to-bundle','bundle-response'])
    assert.equal(requests,1)
  } finally {
    child.stdin.end()
    const [code]=await exited
    clearTimeout(deadline); lines.close()
    assert.equal(code,0,'关闭父管道后子进程应自动正常退出')
  }
}
try {
  const exec=promisify(execFile)
  await exec('codesign',['--verify','--strict','--deep',app],{env,timeout:30000})
  const {stdout}=await exec(join(app,'Contents/MacOS/Workbench'),['--smoke-test'],{env,cwd:home,timeout:40000})
  assert(stdout.includes('desktop-webkit-smoke-ok'))
  console.log('desktop-management-dock-side-draft-ok')
  await mkdir(agent);await mkdir(project)
  upstream.listen(0,'127.0.0.1');await once(upstream,'listening')
  await writeFile(join(agent,'models.json'),JSON.stringify({providers:{fixture:{apiKey:'fixture',api:'openai-completions',
    baseUrl:`http://127.0.0.1:${upstream.address().port}/v1`,models:[{id:'offline'},{id:nonce}]}}}))
  await verify(false);await verify(true)
  // 以刚才真实 SDK 落盘的记录作为外部会话。WebKit 必须识别运行状态、选择随机模型并派生，
  // 最终复核请求数、原文件和新文件，避免仅凭页面文案误判成功。
  const folder=join(agent,'sessions',(await readdir(join(agent,'sessions')))[0])
  const original=join(folder,(await readdir(folder))[0])
  const before=await readFile(original,'utf8')
  sessionId=JSON.parse(before.split('\n')[0]).id
  const live=exec(join(app,'Contents/MacOS/Workbench'),['--fixture-test'],{
    env:{...env,PW_FIXTURE_ID:nonce,PW_FIXTURE_PORT:String(upstream.address().port)},cwd:home,timeout:40000})
  // 用 WebKit 的固定阶段标记替代延时猜测。只有测试进程能改本次临时目录，应用只能通过真实同步察觉变动。
  const changes=async()=>{
    const lines=createInterface({input:live.child.stdout})
    let expected=before,moved=false
    for await (const stage of lines) {
      if (stage==='fixture-update') {
        assert.equal(requests,1);assert.equal(await readFile(original,'utf8'),before)
        const prev=JSON.parse(before.trimEnd().split('\n').at(-1))
        const entry={type:'message',id:randomUUID().slice(0,8),parentId:prev.id,timestamp:new Date().toISOString(),
          message:{role:'user',content:'外部追加',timestamp:Date.now()}}
        const extra=JSON.stringify(entry)+'\n'
        expected+=extra;await appendFile(original,extra)
        const config=join(agent,'models.json'),settings=JSON.parse(await readFile(config,'utf8'))
        settings.providers.fixture.models=[{id:nonce}]
        await writeFile(config+'.next',JSON.stringify(settings));await rename(config+'.next',config)
      } else if (stage==='fixture-remove') {
        assert.equal(requests,2);assert.equal(await readFile(original,'utf8'),expected)
        assert.equal((await readdir(folder)).filter(name=>name.endsWith('.jsonl')).length,2)
        await rename(original,original+'.moved');moved=true
      }
    }
    assert(moved && expected!==before);assert.equal(await readFile(original+'.moved','utf8'),expected)
  }
  try {
    const [result]=await Promise.all([live,changes()])
    assert(result.stdout.includes('desktop-webkit-smoke-ok'))
  } finally {
    if (live.child.exitCode===null && live.child.signalCode===null) live.child.kill('SIGTERM')
    await live.catch(()=>{})
  }
  assert.equal(requests,2)
  console.log('desktop-draft-revision-recovery-ok')
  console.log('desktop-live-model-fork-ok')
  console.log('desktop-webkit-sdk-restart-ok')
} finally {
  upstream.closeAllConnections();upstream.close()
  await rm(home,{recursive:true,force:true})
}
