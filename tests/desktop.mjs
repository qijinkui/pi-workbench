import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { appendFile, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { connect } from 'node:net'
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
const nonce=randomUUID(),mcpCalls=[]
let storedConfig,modelCalls=0
const upstream=createServer(async(req,res)=>{
  if (req.url==='/api/agent/running') {
    assert.equal(req.method,'GET');assert.equal(req.headers.cookie,undefined)
    res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({runningSessionIds:[sessionId]}));return
  }
  let body=''
  for await(const chunk of req)body+=chunk
  // 资源冷启动单独计数。保存或开机自动连接、重复请求、漏掉指令或恢复禁用工具都应让验收失败。
  if(req.url==='/settings/mcp'){
    const message=JSON.parse(body);mcpCalls.push(message.method)
    assert(req.headers.authorization===`Bearer ${nonce}`)
    if(!message.id){res.writeHead(202);res.end();return}
    const result=message.method==='initialize'?{protocolVersion:message.params.protocolVersion,serverInfo:{name:'cold',version:'1'},capabilities:{tools:{}}}:{tools:[{name:'echo',inputSchema:{type:'object'}}]}
    res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({jsonrpc:'2.0',id:message.id,result}));return
  }
  if(req.url==='/settings/v1/chat/completions'){
    modelCalls++
    const request=JSON.parse(body)
    assert(req.headers.authorization===`Bearer ${nonce}`);assert.equal(request.model,'cold')
    assert(body.includes('cold-skill-body')&&body.includes('cold-instruction')&&body.includes('wb_read')&&body.includes('wb_mcp')&&!body.includes('wb_bash'))
    res.writeHead(200,{'content-type':'text/event-stream'})
    for(const [delta,finish_reason] of [[{role:'assistant',content:'cold-result'},null],[{},'stop']]){
      res.write(`data: ${JSON.stringify({id:'cold',model:'cold',object:'chat.completion.chunk',created:1,choices:[{index:0,delta,finish_reason}]})}\n\n`)
    }
    res.end('data: [DONE]\n\n');return
  }
  requests++
  assert(!body.includes('UND_ERR_CONNECT_TIMEOUT')&&!body.includes('连接模型服务超时'))
  const model=JSON.parse(body).model
  const valid=body.includes('reply-to-bundle') && !body.includes('默认模型草稿') && (requests===1?model==='offline':
    model===nonce && body.includes('桌面派生验证') && body.includes('bundle-response') && body.includes('外部追加'))
  res.writeHead(200,{'content-type':'text/event-stream'})
  const reply=requests===1?'bundle-response':'fork-response'
  for(const text of [valid?reply:'unexpected','']) {
    const event={id:'fixture',model,object:'chat.completion.chunk',created:1,
      choices:[{index:0,delta:{role:'assistant',content:text},finish_reason:text?null:'stop'}]}
    res.write(`data: ${JSON.stringify(event)}\n\n`)
  }
  res.end('data: [DONE]\n\n')
})

/** 只连接同一夹具的回环端口。桌面冷启动后既要直连活动桥，又要经环境代理访问保留域名。 */
const proxy=createServer((_,res)=>{res.writeHead(400);res.end()}),tunnels=[]
proxy.on('connect',(req,client,head)=>{
  tunnels.push(req.url);assert.equal(req.url,'desktop.invalid:80');assert(!req.headers.authorization)
  const peer=connect(upstream.address().port,'127.0.0.1',()=>{
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    if(head.length)peer.write(head)
    peer.pipe(client);client.pipe(peer)
  })
  client.on('error',()=>peer.destroy());peer.on('error',()=>client.destroy())
  client.once('close',()=>peer.destroy());peer.once('close',()=>client.destroy())
})

/** 首个服务只负责保存；第二个服务使用全新实例、随机票据和相同临时目录，必须能实际解析插件、连接并发出模型请求。 */
async function verifyResources(step,projectId,get,post) {
  const path=`settings/${projectId}`,state=await get(path),base=`http://127.0.0.1:${upstream.address().port}/settings`
  assert.equal(modelCalls,0);assert.deepEqual(mcpCalls,[])
  if(step==='write'){
    const pack={name:'sample',version:'1',enabled:true,skills:[{name:'cold-demo',body:'cold-skill-body',description:'demo'}],
      servers:[{name:'cold',enabled:true,transport:'http',target:`${base}/mcp`,bearerEnv:'PW_MCP_COLD',project:projectId,args:[]}]}
    const gateway={name:'test',api:'openai-completions',baseUrl:`${base}/v1`,keyEnv:'PW_MODEL_COLD',models:[{id:'cold',contextWindow:8192,maxTokens:1024,reasoning:false}]}
    const added=await post(path,{revision:state.revision,config:{...state.config,packs:[pack],gateways:[gateway],instructions:'cold-instruction',disabledTools:['bash']}})
    const id=added.catalog.find(m=>m.name==='cold').id
    storedConfig=(await post(path,{revision:added.revision,config:{...added.config,defaultModel:id,depths:{[id]:'off'},disabledModels:[`fixture/${nonce}`]}})).config
    assert.equal(modelCalls,0);assert.deepEqual(mcpCalls,[]);return
  }
  assert.deepEqual(state.config,storedConfig)
  const snap=await get('state');assert.equal(snap.models.length,1);assert.equal(snap.defaultModel,storedConfig.defaultModel)
  assert.equal(snap.models[0].preferred,'off');assert(!JSON.stringify(snap).includes('cold-instruction'))
  assert.deepEqual(await post(`mcp/${projectId}`,{name:'cold',revision:state.revision,confirm:true}),{tools:['echo'],count:1})
  assert.deepEqual(mcpCalls,['initialize','notifications/initialized','tools/list'])
  const {id}=await post('prompt',{project:projectId,access:'coding',model:snap.defaultModel,level:'off',text:'/skill:cold-demo test',requestId:randomUUID()})
  for(let n=0;n<80;n++){
    const {selected}=await get(`state?thread=${encodeURIComponent(id)}`)
    if(!selected.runId){assert.equal(selected.phase,'done');assert.equal(selected.messages.at(-1).text,'cold-result');assert.equal(modelCalls,1);return}
    await pause(80)
  }
  assert.fail('冷启动模型未按期返回')
}

/** 每轮启动使用不同票据。管道 EOF 后必须正常退出，不能仅凭页面关闭判定服务回收。 */
async function verify(restarted,step) {
  const ticket=randomUUID()+randomUUID()
  const child=spawn(join(resources,'bin/node'),['--import','tsx','apps/server/main.ts','--port','0','--desktop','--history','--workspace',project,...(step?['--tools']:[])],
    {env:step?{...env,PW_MODEL_COLD:nonce,PW_MCP_COLD:nonce}:env,cwd:join(resources,'runtime'),stdio:['pipe','pipe','inherit']})
  const exited=once(child,'exit')
  const lines=createInterface({input:child.stdout})
  const deadline=setTimeout(()=>child.kill('SIGKILL'),20000)
  try {
    const marker=once(lines,'line')
    child.stdin.write(`${ticket}\n`)
    const [line]=await Promise.race([marker,exited])
    assert.match(String(line),/^PW_READY:[0-9]+$/)
    const origin=`http://127.0.0.1:${line.slice(9)}`
    assert.equal((await fetch(`${origin}/`)).status,403)
    const headers={origin,'x-workbench':'1',cookie:`pw_session=${ticket}`}
    const get=async path=>{
      const response=await fetch(`${origin}/api/${path}`,{headers,signal:AbortSignal.timeout(3000)})
      assert.equal(response.status,200)
      return response.json()
    }
    const {projects,threads,instance,models}=await get('state')
    assert.equal(projects[0].name,'demo project')
    headers['x-workbench-instance']=instance
    if(step){
      const post=async(path,data)=>{
        const response=await fetch(`${origin}/api/${path}`,{method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify(data),signal:AbortSignal.timeout(5000)})
        assert(response.ok,`${path} ${response.status}`);return response.json()
      }
      await verifyResources(step,projects[0].id,get,post);return
    }
    assert.equal(models.find(m=>m.provider==='fixture')?.id,'fixture/offline')
    let id
    if(restarted) {
      assert.equal(threads.length,1)
      id=threads[0].id
    } else {
      assert.equal(threads.length,0)
      const sent=await fetch(`${origin}/api/prompt`,{method:'POST',headers:{...headers,'content-type':'application/json'},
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
  console.log('desktop-language-mounted-approval-ok')
  // 只有同一次离线 WebKit 自测完成背景展开、双快捷键、撤回与轮次保护后才会收到成功标记。
  console.log('desktop-running-side-recall-ok')
  // 同一离线流程在审批期间完成按槽位撤回，最后切换会话、按正文定位并引用；不使用剪贴板或真实账户。
  console.log('desktop-selective-recall-search-quote-ok')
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
  proxy.listen(0,'127.0.0.1');await once(proxy,'listening')
  const live=exec(join(app,'Contents/MacOS/Workbench'),['--fixture-test'],{
    env:{...env,PW_FIXTURE_ID:nonce,PW_FIXTURE_PORT:String(upstream.address().port),
      NODE_USE_ENV_PROXY:'1',HTTP_PROXY:`http://127.0.0.1:${proxy.address().port}`},cwd:home,timeout:40000})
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
        const error={...entry,id:randomUUID().slice(0,8),parentId:entry.id,message:{role:'assistant',model:'offline',provider:'fixture',
          api:'openai-completions',stopReason:'error',errorMessage:'fetch failed UND_ERR_CONNECT_TIMEOUT',timestamp:Date.now(),content:[],
          usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}}}
        const extra=`${JSON.stringify(entry)}\n${JSON.stringify(error)}\n`
        expected+=extra;await appendFile(original,extra)
        const config=join(agent,'models.json'),settings=JSON.parse(await readFile(config,'utf8'))
        settings.providers.fixture.models=[{id:nonce}];settings.providers.fixture.baseUrl='http://desktop.invalid/v1'
        await writeFile(`${config}.next`,JSON.stringify(settings));await rename(`${config}.next`,config)
      } else if (stage==='fixture-remove') {
        assert.equal(requests,2);assert.equal(await readFile(original,'utf8'),expected)
        assert.equal((await readdir(folder)).filter(name=>name.endsWith('.jsonl')).length,2)
        await rename(original,`${original}.moved`);moved=true
      }
    }
    assert(moved && expected!==before);assert.equal(await readFile(`${original}.moved`,'utf8'),expected)
  }
  try {
    const [result]=await Promise.all([live,changes()])
    assert(result.stdout.includes('desktop-webkit-smoke-ok'))
  } finally {
    if (live.child.exitCode===null && live.child.signalCode===null) live.child.kill('SIGTERM')
    await live.catch(()=>{})
  }
  assert.equal(requests,2);assert.deepEqual(tunnels,['desktop.invalid:80'])
  console.log('desktop-proxy-timeout-history-ok')
  // 两种语言各自保存、冷启动复验。四个进程仅共享测试 HOME，不复用端口、WebKit 存储或 HTTP 票据。
  // 启动自检还核对来自主框架的语言消息、菜单树标题与快捷键，不能只看 DOM 的 lang。
  let saved
  for(const step of ['save','check','restore','verify']) {
    const language=step==='restore'||step==='verify'?'zh-CN':'en'
    const result=await exec(join(app,'Contents/MacOS/Workbench'),['--fixture-test'],{
      env:{...env,PW_FIXTURE_ID:nonce,PW_FIXTURE_PORT:String(upstream.address().port),PW_PREFERENCES_TEST:step},cwd:home,timeout:40000})
    assert(result.stdout.includes('desktop-webkit-smoke-ok'))
    const file=join(agent,'workbench-v2.json'),body=await readFile(file,'utf8'),{ui}=JSON.parse(body)
    // 只比正文不能发现同内容原子替换；代次变化会让其他窗口的设置 revision 失效。
    const {dev,ino,ctimeNs}=await stat(file,{bigint:true})
    // 明暗配色必须分别落盘。页面另核对深色生效值、字体、快捷键和隐藏状态；仅凭文件存在不能判定成功。
    assert.deepEqual(ui,{language,theme:'dark',palette:'sand',darkPalette:'pine',uiSize:16,chatSize:19,codeSize:16,width:900,
      uiWeight:500,codeWeight:600,uiFont:'Menlo',codeFont:'Monaco',spellcheck:false,showContext:false,expanded:true,
      sendKey:'modifier',shortcut:'followUp',reducedMotion:true,completion:'always',attention:'background',systemAlerts:false})
    if(step==='check'||step==='verify')assert.deepEqual({body,dev,ino,ctimeNs},saved)
    saved={body,dev,ino,ctimeNs}
    assert.equal(requests,2)
  }
  console.log('desktop-settings-cold-restart-ok')
  console.log('desktop-language-menu-roundtrip-ok')
  await verify(false,'write');await verify(true,'read');assert.equal(requests,2)
  console.log('desktop-resources-cold-restart-ok')
  console.log('desktop-draft-revision-recovery-ok')
  console.log('desktop-live-model-fork-ok')
  console.log('desktop-webkit-sdk-restart-ok')
} finally {
  proxy.closeAllConnections();proxy.close();upstream.closeAllConnections();upstream.close()
  await rm(home,{recursive:true,force:true})
}
