import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdir,readFile,realpath,stat,writeFile,symlink} from 'node:fs/promises'
import {createServer} from 'node:http'
import {join,resolve} from 'node:path'
import {setTimeout as pause} from 'node:timers/promises'
import {randomUUID} from 'node:crypto'
import {defaults,type Preferences,type ServerSpec} from '../packages/protocol'
import {piDriver} from '../apps/server/pi'
import {Workbench} from '../apps/server/workbench'
import {gatewayId} from '../apps/server/gateways'
import {signedToken} from '../apps/server/signin'
import {PreferenceStore} from '../apps/server/preferences'
import {mcpTools} from '../apps/server/mcp'
import {server} from '../apps/server/http'

/** 隔离 HOME 与两个项目；OAuth 仅模拟注册、回调和令牌端点，真实 SDK 负责发现、PKCE、协议请求与持久化。 */
const home=process.env.HOME!,agent=join(home,'agent')
assert.match(home,/workbench-pi-[\w-]+$/);assert.equal(process.env.PI_CODING_AGENT_DIR,agent)
const path=await realpath(home),root=join(path,'main'),other=join(path,'other')
await mkdir(root);await mkdir(other);await mkdir(join(agent,'skills','local'),{recursive:true})
await writeFile(join(agent,'skills','local','SKILL.md'),'---\nname: local\ndescription: catalog-marker\n---\nbody-marker')
await symlink(other,join(root,'outside'))
const before=JSON.stringify({servers:[],snippets:[{name:'old',description:'legacy',body:'unchanged'}],disabledSkills:[],disabledModels:[],depths:{}})
await writeFile(join(agent,'workbench.json'),before)
const secret=randomUUID(),bearer=randomUUID(),grant=randomUUID(),sent:string[]=[],actions:string[]=[],mcp:string[]=[]
process.env.PW_MODEL_FIXTURE=secret;process.env.PW_MCP_FIXTURE=bearer
let url='',exchange=0,holdHandshake=false
const reached=Promise.withResolvers<void>(),release=Promise.withResolvers<void>()
const peer=createServer(async(req,res)=>{
  const route=req.url!,auth=req.headers.authorization
  let body='';for await(const chunk of req)body+=chunk
  const json=(obj:unknown,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(obj))}
  actions.push(route)
  if(route.startsWith('/.well-known/oauth-protected-resource'))return json({resource:url+'/oauth',authorization_servers:[url]})
  if(route.startsWith('/.well-known/'))return json({issuer:url,authorization_endpoint:url+'/authorize',registration_endpoint:url+'/register',token_endpoint:url+'/token',response_types_supported:['code'],code_challenge_methods_supported:['S256'],grant_types_supported:['authorization_code'],token_endpoint_auth_methods_supported:['none']})
  if(route==='/register')return json({...JSON.parse(body),client_id:'fixture-client'},201)
  if(route==='/token'){
    const params=new URLSearchParams(body);assert(params.get('code_verifier'));assert.equal(params.get('code'),'fixture-code');exchange++
    return json({token_type:'Bearer',access_token:grant,expires_in:3600})
  }
  const data=JSON.parse(body)
  if(route==='/mcp'||route==='/oauth'){
    assert(auth==='Bearer '+(route==='/mcp'?bearer:grant))
    if(route==='/mcp'){assert.equal(req.headers['x-test'],'fixture');assert(req.headers['x-value']===bearer)}
    mcp.push(data.method)
    if(holdHandshake&&data.method==='initialize'){reached.resolve();await release.promise}
    if(!data.id){res.writeHead(202);res.end();return}
    return json({jsonrpc:'2.0',id:data.id,result:data.method==='initialize'?{protocolVersion:data.params.protocolVersion,serverInfo:{name:'peer',version:'1'},capabilities:{tools:{}}}:{tools:[{name:'echo',inputSchema:{type:'object'}}]}})
  }
  assert.equal(route,'/v1/chat/completions');assert(auth==='Bearer '+secret);assert(!body.includes(secret));sent.push(body)
  res.writeHead(200,{'content-type':'text/event-stream'})
  for(const [delta,finish_reason] of [[{role:'assistant',content:'OK'},null],[{},'stop']])res.write(`data: ${JSON.stringify({id:'local',model:'test',created:1,object:'chat.completion.chunk',choices:[{index:0,delta,finish_reason}],usage:{prompt_tokens:20,completion_tokens:1,total_tokens:21}})}\n\n`)
  res.end('data: [DONE]\n\n')
})
peer.listen(0,'127.0.0.1');await once(peer,'listening')
const address=peer.address();assert(address&&typeof address!=='string');url=`http://127.0.0.1:${address.port}`
try {
  const driver=await piDriver([root,other],true,true,{resources:true}),project=driver.projects[0].id,manager=driver.management!,base=manager.read(project)
  assert.equal(base.config.snippets[0].body,'unchanged')
  const web:ServerSpec={name:'web',enabled:true,transport:'http',target:url+'/mcp',args:[],headers:{'X-Test':'fixture','X-Value':'$PW_MCP_FIXTURE'},bearerEnv:'PW_MCP_FIXTURE',project}
  const oauth:ServerSpec={name:'login',enabled:true,transport:'http',target:url+'/oauth',args:[],oauth:'dcr'}
  const stdio:ServerSpec={name:'env',transport:'stdio',enabled:true,target:process.execPath,cwd:'mcp-project',args:[resolve('tests/mcp-peer.mjs')],variables:{MODE:'testing',SAMPLE:'$PW_MCP_ALIAS'}}
  const gateway={name:'lab',baseUrl:url+'/v1',keyEnv:'PW_MODEL_FIXTURE',api:'openai-completions' as const,models:[{id:'test',reasoning:false,contextWindow:8192,maxTokens:1024}]}
  const ui={...defaults,theme:'dark' as const,language:'en' as const,chatSize:19,sendKey:'modifier' as const}
  const config:Preferences={...base.config,ui,servers:[oauth,stdio,{...stdio,name:'linked',cwd:'outside'}],packs:[{name:'tools',version:'2',enabled:true,servers:[web],skills:[{name:'sample',description:'sample',body:'pack-marker'}]}],
    gateways:[gateway],disabledTools:['edit','bash'],instructions:'instructions-marker'}
  manager.save(project,base.revision,config)
  assert.equal((await stat(join(agent,'workbench-v2.json'))).mode&0o777,0o600)
  const bench=new Workbench(driver,()=>{});await bench.refresh(true)
  try {
    const state=manager.read(project),provider=gatewayId(gateway),model=provider+'/test'
    assert.deepEqual(actions,[]);assert.equal(state.catalog[0]?.id,model);assert.deepEqual(bench.snapshot().ui,ui)
    assert.deepEqual(manager.detail!(project,'local'),{body:'body-marker'})
    assert.throws(()=>manager.detail!(project,'../local'))
    if(process.argv.includes('--interactive')){
      const app=await server(driver);console.log(await app.listen({host:'127.0.0.1',port:0}))
      await new Promise<void>(r=>{process.once('SIGTERM',r);process.once('SIGINT',r)});await app.close()
    }else{
      // 链接目录和缺失的专用变量都应在拉起进程之前失败。子进程自行验证工作目录及实际收到的环境。
      await mkdir(join(root,'mcp-project'))
      await assert.rejects(bench.testServer(project,state.revision,'linked'),/真实目录/)
      await assert.rejects(bench.testServer(project,state.revision,'env'),/变量/)
      process.env.PW_MCP_ALIAS='permitted'
      assert.deepEqual(await bench.testServer(project,state.revision,'env'),{count:1,tools:['double']})
      assert.equal((await readFile(join(root,'mcp-project','events'),'utf8')).trim().split('\n').length,3)
      await assert.rejects(bench.testServer(driver.projects[1].id,state.revision,'web'),/保存/)
      assert.deepEqual(await bench.testServer(project,state.revision,'web'),{count:1,tools:['echo']});assert.equal(mcp.length,3)
      await manager.check!(state.revision,provider,'test',new AbortController().signal)
      assert.equal(sent.length,1);assert(!sent[0].includes('marker'));assert(!JSON.parse(sent[0]).tools?.length)
      const run=async(text:string)=>{
        const id=bench.start({project,level:'off',model,access:'coding',text})
        for(let i=0;i<150&&bench.snapshot(id).selected?.runId;i++)await pause(15)
        return bench.snapshot(id).selected!
      }
      const first=await run('/skill:sample create');assert.equal(first.phase,'done',JSON.stringify(first.messages))
      const body=sent.at(-1)!
      assert(body.includes('instructions-marker'));assert(body.includes('pack-marker'));assert(body.includes('catalog-marker'))
      assert(body.includes('wb_read')&&body.includes('wb_write')&&body.includes('wb_mcp'));assert(!body.includes('wb_edit')&&!body.includes('wb_bash'))
      const next={...config,hiddenSkills:['local'],packs:config.packs!.map(p=>({...p,enabled:false}))}
      manager.save(project,state.revision,next)
      assert.equal((await run('/skill:sample')).phase,'failed');assert.equal((await run('/skill:local')).phase,'done')
      assert(sent.at(-1)!.includes('body-marker'));assert(!sent.at(-1)!.includes('catalog-marker'));assert(!sent.at(-1)!.includes(', web.'))
      let rev=manager.read(project).revision
      await assert.rejects(bench.testServer(project,rev,'web'));await assert.rejects(bench.testServer(project,rev,'login'),/登录/)
      const sign=(action:string,id?:string)=>manager.oauth!(project,rev,'login',action,id)
      const begin=async()=>{
        const result=await sign('login').catch(e=>{console.error('OAuth stages',actions);throw e})
        assert('url'in result&&result.url&&result.id)
        const pending=manager.read(project).pendingLogins
        assert.deepEqual(pending,[{id:result.id,name:'login'}]);assert(!JSON.stringify(pending).includes('redirect_uri'))
        const resumed=await sign('status',result.id);assert('url'in resumed&&resumed.url===result.url)
        const params=new URL(result.url).searchParams
        assert(params.get('code_challenge'));const callback=new URL(params.get('redirect_uri')!);assert.equal(callback.hostname,'127.0.0.1')
        // 只向 SDK 分配的本机临时端口和固定回调路径发请求；不跟随元数据中任意重定向。
        assert.equal(callback.protocol,'http:');assert.equal(callback.pathname,'/callback');assert(Number(callback.port)>=1024)
        const target=new URL(`http://127.0.0.1:${Number(callback.port)}/callback`)
        target.searchParams.set('state',params.get('state')!);target.searchParams.set('code','fixture-code')
        return ()=>fetch(new Request(target,{redirect:'error',signal:AbortSignal.timeout(2000)}))
      }
      // 两个服务共享同一个本地测试端点，但任务按服务名和请求 ID 区分。恢复第二项和取消第一项不能互相干扰。
      const twin={...oauth,name:'twin'}
      manager.save(project,rev,{...next,servers:[...next.servers,twin]});rev=manager.read(project).revision
      const a=await sign('login'),b=await manager.oauth!(project,rev,twin.name,'login')
      assert(a.id&&b.id&&a.id!==b.id);assert.equal(manager.read(project).pendingLogins?.length,2)
      const recovered=await manager.oauth!(project,rev,twin.name,'status',b.id)
      assert('url'in recovered&&'url'in b&&recovered.url===b.url)
      await assert.rejects(sign('cancel',b.id),/已变化/);await sign('cancel',a.id)
      assert.deepEqual(manager.read(project).pendingLogins,[{name:twin.name,id:b.id}])
      await manager.oauth!(project,rev,twin.name,'cancel',b.id);assert.equal(exchange,0)
      manager.save(project,rev,next);rev=manager.read(project).revision
      const abandoned=await begin();const attempt=manager.read(project).pendingLogins![0].id
      await assert.rejects(sign('cancel',randomUUID()),/已变化/);await sign('cancel',attempt);await assert.rejects(abandoned());assert.equal(exchange,0)
      // 两个独立驱动共享隔离的用户目录。撤权后立即恢复原文，仍然不得复用原登录，且不得先兑换授权码。
      const second=(await piDriver([root],true,true,{resources:true})).management!
      const revoked=await begin()
      second.save(project,rev,{...next,disabledTools:['mcp']})
      second.save(project,second.read(project).revision,next)
      const previous=rev;rev=second.read(project).revision;assert.notEqual(rev,previous)
      await revoked().catch(()=>{});assert.deepEqual(manager.read(project).pendingLogins,[])
      const loggedOut=await begin();await second.oauth!(project,rev,'login','logout');await loggedOut().catch(()=>{})
      assert.deepEqual(manager.read(project).pendingLogins,[]);assert.equal(exchange,0)
      const paused=await begin();manager.save(project,rev,{...next,servers:next.servers.map(s=>({...s,enabled:false}))})
      assert.deepEqual(manager.read(project).pendingLogins,[]);await paused().catch(()=>{});assert.equal(exchange,0)
      manager.save(project,manager.read(project).revision,next);rev=manager.read(project).revision
      const callback=await begin();await callback()
      for(let n=0;n<60&&(await sign('status')).status==='waiting';n++)await pause(20)
      assert.equal(exchange,1);assert.equal((await sign('status')).status,'authorized')
      const saved=manager.read(project);assert.deepEqual(saved.signedIn,['login'])
      const restart=await piDriver([root],true,true,{resources:true})
      assert.deepEqual(restart.ui,ui);assert.equal(restart.models[0].id,model)
      await restart.management!.probe(project,rev,'login',new AbortController().signal);assert.equal(mcp.length,6)
      await restart.management!.close!()
      const visible=JSON.stringify([bench.snapshot(),saved,await readFile(join(agent,'workbench-v2.json'),'utf8')])
      for(const value of [secret,bearer,grant])assert(!visible.includes(value))
      // 审批等待期间模拟第二客户端注销与重新登录，即使测试端点返回相同的令牌值，旧卡也不能复用。
      const gate=Promise.withResolvers<boolean>(),pending=Promise.withResolvers<void>()
      const control=new AbortController(),command=mcpTools(root,{id:'fixture',signal:control.signal,append:()=>{},
        input:{project,model,level:'off',access:'coding',text:'test'},approve:async()=>{pending.resolve();return gate.promise}},new PreferenceStore(join(agent,'workbench-v2.json')))[0]
      const execution=command.execute('check',{server:'login'},control.signal,undefined,{} as Parameters<typeof command.execute>[4])
      await pending.promise;await second.oauth!(project,rev,'login','logout');assert.equal((await sign('status')).status,'idle')
      await (await begin())()
      for(let n=0;n<60&&(await sign('status')).status==='waiting';n++)await pause(20)
      assert.equal((await sign('status')).status,'authorized');assert.equal(exchange,2)
      gate.resolve(true);await assert.rejects(execution,/登录身份已变更/);assert.equal(mcp.length,6)
      // 连接测试同样可能横跨注销。阻塞 initialize 返回，在另一驱动注销，旧身份不能再发 tools/list。
      holdHandshake=true
      const probe=bench.testServer(project,rev,'login')
      await reached.promise
      try{await second.oauth!(project,rev,'login','logout')}finally{release.resolve()}
      await assert.rejects(probe);assert.deepEqual(mcp.slice(6),['initialize'])
      await second.close!();await sign('logout');assert.equal(signedToken(saved.config.servers[0]),undefined)
      await assert.rejects(bench.testServer(project,rev,'login'),/登录/)
      const disabled={...next,gateways:[],disabledSkills:['local']};manager.save(project,rev,disabled)
      assert.equal((await run('stale')).phase,'failed');assert.equal(sent.length,3)
      await bench.refresh(true);assert.equal(driver.models.length,0)
      assert.equal(await readFile(join(agent,'workbench.json'),'utf8'),before)
      console.log('settings-runtime-ok')
    }
  }finally{await bench.close()}
}finally{peer.closeAllConnections();peer.close()}
