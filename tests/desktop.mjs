import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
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
let requests=0
const upstream=createServer(async(req,res)=>{
  let body=''
  for await(const chunk of req)body+=chunk
  requests++
  const valid=body.includes('reply-to-bundle')
  res.writeHead(200,{'content-type':'text/event-stream'})
  for(const text of [valid?'bundle-response':'unexpected','']) {
    const event={id:'fixture',model:'offline',object:'chat.completion.chunk',created:1,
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
  await mkdir(agent);await mkdir(project)
  upstream.listen(0,'127.0.0.1');await once(upstream,'listening')
  await writeFile(join(agent,'models.json'),JSON.stringify({providers:{fixture:{apiKey:'fixture',api:'openai-completions',
    baseUrl:`http://127.0.0.1:${upstream.address().port}/v1`,models:[{id:'offline'}]}}}))
  await verify(false);await verify(true)
  console.log('desktop-webkit-sdk-restart-ok')
} finally {
  upstream.closeAllConnections();upstream.close()
  await rm(home,{recursive:true,force:true})
}
