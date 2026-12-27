import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdir,readFile,realpath,writeFile} from 'node:fs/promises'
import {createServer,type ServerResponse} from 'node:http'
import {connect,type Socket} from 'node:net'
import {join} from 'node:path'
import {setTimeout as pause} from 'node:timers/promises'
import {zstdDecompressSync} from 'node:zlib'
import {SessionManager} from '@earendil-works/pi-coding-agent'
import {server} from '../apps/server/http'
import {piDriver} from '../apps/server/pi'
import {Workbench} from '../apps/server/workbench'

/**
 * 只允许 pi.test.ts 的独立 HOME。使用不可能解析的保留域名、合成身份和本地 CONNECT 代理；
 * 代理只接到本夹具，不解析目标、也不转发到公网。必须真的通过 SDK 发出请求并拼出两段 SSE。
 */
const home=process.env.HOME!,agent=join(home,'agent')
assert.match(home,/workbench-pi-[\w-]+$/);assert.equal(process.env.PI_CODING_AGENT_DIR,agent)
await mkdir(agent)
const secret=randomUUID(),account=randomUUID()
const key=`fixture.${Buffer.from(JSON.stringify({'https://api.openai.com/auth':{chatgpt_account_id:account}})).toString('base64')}.offline`
const model='test-codex',calls:string[]=[],tunnels:string[]=[],sockets=new Set<Socket>()
let bridge=0,local=0,redirected=0,steerSent=0,expired=false
const blocked=Promise.withResolvers<void>(),bodyStarted=Promise.withResolvers<void>()
const ready=Promise.withResolvers<void>(),release=Promise.withResolvers<void>()
/** 输出最小 Responses 事件序列；既校验增量，又校验最终完整消息不会重复显示。 */
function reply(res:ServerResponse){
  res.writeHead(200,{'content-type':'text/event-stream'})
  let sequence=0
  const send=(type:string,fields:object)=>res.write(`data: ${JSON.stringify({type,sequence_number:sequence++,...fields})}\n\n`)
  const response={id:'resp_qa',object:'response',created_at:1,model,status:'in_progress',output:[]}
  const item={id:'msg_qa',type:'message',role:'assistant',status:'in_progress',content:[]}
  const part={type:'output_text',text:'',annotations:[]},at={output_index:0,content_index:0,item_id:item.id}
  send('response.created',{response})
  send('response.output_item.added',{output_index:0,item})
  send('response.content_part.added',{...at,part})
  for(const delta of ['via-','proxy'])send('response.output_text.delta',{...at,delta})
  const text='via-proxy',completed={...item,status:'completed',content:[{...part,text}]}
  send('response.output_text.done',{...at,text});send('response.content_part.done',{...at,part:{...part,text}})
  send('response.output_item.done',{output_index:0,item:completed})
  send('response.completed',{response:{...response,status:'completed',output:[completed],usage:{input_tokens:12,output_tokens:2,total_tokens:14}}})
  res.end()
}
const peer=createServer(async(req,res)=>{
  if(req.url==='/unexpected'){redirected++;res.writeHead(400);res.end();return}
  if(req.url==='/api/agent/running'){
    bridge++;assert.equal(req.method,'GET');assert(!req.headers.authorization)
    res.writeHead(200,{'content-type':'application/json'});res.end('{"runningSessionIds":[]}');return
  }
  const chunks:Buffer[]=[];for await(const c of req)chunks.push(c)
  const bytes=Buffer.concat(chunks),raw=req.headers['content-encoding']==='zstd'?zstdDecompressSync(bytes):bytes
  if(req.url==='/v1/chat/completions'){
    local++;res.writeHead(200,{'content-type':'text/event-stream'})
    res.end('data: {"choices":[{"index":0,"delta":{"content":"direct"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');return
  }
  assert.equal(req.url,'/backend-api/codex/responses');assert.equal(req.method,'POST')
  assert(req.headers.authorization===`Bearer ${key}`&&req.headers['chatgpt-account-id']===account&&!req.headers['proxy-authorization'])
  const body=JSON.parse(raw.toString());assert(body.stream&&body.model===model)
  const input=JSON.stringify(body.input)
  if(input.includes('held-steer')){steerSent++;reply(res);return}
  const last=['qa-hello','qa-denied','qa-recover','qa-stop','qa-redirect','qa-hung','qa-limit','qa-steering','qa-overflow',
    'ui-success','ui-denied','ui-limit','ui-steering','ui-stop'].find(v=>input.includes(v)&&!calls.includes(v))
  assert(last);calls.push(last);assert(!input.includes(secret)&&!input.includes('never-deliver')&&!input.includes('model-failure-v1'))
  if(last==='qa-stop'){blocked.resolve();return}
  if(last==='ui-stop'){res.writeHead(401,{'content-type':'application/json'});res.write('{');return}
  if(last==='qa-redirect'){
    res.writeHead(307,{location:`http://127.0.0.1:${req.socket.localPort}/unexpected`});res.end();return
  }
  if(last==='qa-hung'){
    // 已写错误响应头但故意不结束正文。兜底断开只用于产生有限红测，正常取消必须先回收连接。
    res.writeHead(401,{'content-type':'application/json'});res.write('{');bodyStarted.resolve()
    const deadline=setTimeout(()=>{expired=true;res.destroy()},1800)
    res.once('close',()=>clearTimeout(deadline));return
  }
  if(last==='qa-overflow'){
    res.writeHead(400,{'content-type':'application/json'});res.end(JSON.stringify({error:{message:'context_length_exceeded'}}));return
  }
  if(last==='qa-steering'){ready.resolve();await release.promise}
  if(last==='ui-steering')await pause(2500)
  if(last.endsWith('-denied')||last.endsWith('-limit')||last.endsWith('-steering')){
    // 401 正文没有分类线索，429 会被 Codex 适配器改写。必须只用对应请求的状态与有界证据。
    const limited=last.endsWith('-limit')
    res.writeHead(limited?429:401,{'content-type':'application/json'})
    res.end(JSON.stringify({error:{message:`opaque ${secret}`,...(limited&&{code:'rate_limit_exceeded'})}}));return
  }
  reply(res)
})
peer.listen(0,'127.0.0.1');await once(peer,'listening')
const address=peer.address();assert(address&&typeof address!=='string')
const proxy=createServer((_,res)=>{res.writeHead(400);res.end()})
proxy.on('connect',(req,socket,head)=>{
  tunnels.push(req.url??'');assert(!req.headers.authorization)
  if(req.url!=='codex.invalid:80'){socket.destroy();return}
  const upstream=connect(address.port,'127.0.0.1',()=>{
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    if(head.length)upstream.write(head)
    socket.pipe(upstream);upstream.pipe(socket)
  })
  sockets.add(upstream);upstream.once('close',()=>{sockets.delete(upstream);socket.destroy()})
  socket.once('close',()=>upstream.destroy());socket.on('error',()=>upstream.destroy());upstream.on('error',()=>socket.destroy())
})
proxy.listen(0,'127.0.0.1');await once(proxy,'listening')
const listener=proxy.address();assert(listener&&typeof listener!=='string')
const uri=`http://127.0.0.1:${listener.port}`,settings=join(agent,'settings.json')
const start=async()=>new Workbench(await piDriver([home],false,true,{piWebPort:address.port}),()=>{})
async function wait(bench:Workbench,id:string){
  for(let i=0;i<250;i++){
    const t=bench.snapshot(id).selected!
    if(!t.runId)return t
    await pause(15)
  }
  throw new Error('模型请求没有按期结束')
}
let bench:Workbench|undefined
try{
  // 设置中保留一个关闭的端口，验证环境覆盖优先；不得把代理地址、密钥或服务端原文发到浏览器。
  process.env.HTTP_PROXY=uri;process.env.HTTPS_PROXY=uri
  delete process.env.NO_PROXY
  await writeFile(settings,JSON.stringify({httpProxy:'http://127.0.0.1:1',defaultProvider:'sandbox',defaultModel:model}))
  // 模拟旧版磁盘记录：没有工作台元数据，没有可见正文，包含一条不应优先于最终超时的回退诊断。
  const source=SessionManager.create(await realpath(home))
  source.appendModelChange('sandbox',model);source.appendMessage({role:'user',content:'qa-old-timeout',timestamp:1})
  source.appendMessage({role:'assistant',api:'openai-codex-responses',model,provider:'sandbox',content:[],stopReason:'error',timestamp:2,
    diagnostics:[{type:'provider_transport_failure',timestamp:2,error:{message:`unauthorized ${secret}`},details:{fallbackTransport:'sse'}}],
    errorMessage:`fetch failed (Connect Timeout Error: ${secret} 10000ms UND_ERR_CONNECT_TIMEOUT)`,
    usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}})
  const original=await readFile(source.getSessionFile()!,'utf8')
  await writeFile(join(agent,'models.json'),JSON.stringify({providers:{
    sandbox:{api:'openai-codex-responses',apiKey:key,baseUrl:'http://codex.invalid/backend-api',models:[{id:model}]},
    local:{api:'openai-completions',apiKey:'fixture',baseUrl:`http://127.0.0.1:${address.port}/v1`,models:[{id:'test'}]},
  }}))
  bench=await start()
  const history=bench.snapshot().threads.find(t=>t.title==='qa-old-timeout')!
  assert.equal(history.phase,'failed');assert.equal(calls.length,0)
  const saved=bench.snapshot(history.id).selected!
  assert.equal(saved.messages.length,2);assert.match(saved.messages[1].text,/连接模型服务超时/);assert(!JSON.stringify(saved).includes(secret))
  const project=bench.snapshot().projects[0].id,base={project,access:'chat' as const,level:'off' as const,model:`sandbox/${model}`}
  const task=bench.start({...base,text:'qa-hello'}),other=bench.start({...base,text:'local',model:'local/test'})
  const good=await wait(bench,task)
  assert.equal(good.phase,'done',`Codex 未完成，CONNECT 次数 ${tunnels.length}`)
  assert.deepEqual(good.messages.map(m=>m.text),['qa-hello','via-proxy'])
  assert.equal((await wait(bench,other)).phase,'done');assert.equal(local,1);assert(bridge>0)
  assert.deepEqual(calls,['qa-hello']);assert.deepEqual(tunnels,['codex.invalid:80'])
  const denied=bench.start({...base,text:'qa-denied'})
  bench.start({...base,thread:denied,after:bench.snapshot(denied).selected!.runId,delivery:'followUp',text:'never-deliver'})
  const error=await wait(bench,denied)
  assert.equal(error.phase,'failed');assert.match(error.messages.at(-2)!.text,/认证/)
  assert.match(error.messages.at(-1)!.text,/未执行.*never-deliver/)
  for(const value of [key,secret,account,uri])assert(!JSON.stringify(bench.snapshot(denied)).includes(value))
  assert.deepEqual(calls,['qa-hello','qa-denied']);await bench.close()
  // 重启后先只读恢复错误。新一轮改用全局 Pi 代理，旧错误展示保留，但不得混进模型上下文或新终态。
  delete process.env.HTTP_PROXY;delete process.env.HTTPS_PROXY
  const config=JSON.stringify({httpProxy:uri});await writeFile(settings,config)
  bench=await start()
  const previous=bench.snapshot().threads.find(t=>t.title==='qa-denied')!
  const old=bench.snapshot(previous.id).selected!
  assert.equal(old.phase,'failed');assert.equal(old.messages.filter(m=>m.role==='notice').length,1)
  assert.equal(old.messages.at(-1)?.text,error.messages.at(-2)?.text);assert(!JSON.stringify(old).includes(secret))
  const next=bench.start({...base,thread:old.id,revision:old.revision,text:'qa-recover'})
  assert.equal((await wait(bench,next)).phase,'done');assert.deepEqual(calls,['qa-hello','qa-denied','qa-recover'])
  assert.equal(tunnels.length,3);assert.equal(await readFile(settings,'utf8'),config)
  await bench.close();bench=await start()
  assert(bench.snapshot().threads.some(t=>t.forked&&t.phase==='done'))
  assert.equal(calls.length,3)
  // 运行中已发出 POST 但尚无任何响应头；取消须释放隧道并保留未送队列，不能自动重发。
  const active=bench.start({...base,text:'qa-stop'}),after=bench.snapshot(active).selected!.runId!
  await blocked.promise
  bench.start({...base,thread:active,after,delivery:'followUp',text:'never-deliver'})
  bench.stop(active,after)
  const stopped=await wait(bench,active)
  assert.equal(stopped.phase,'stopped');assert(!stopped.messages.some(m=>m.display?.kind==='problem'))
  assert.match(stopped.messages.at(-1)!.text,/never-deliver/);assert.equal(calls.length,4)
  for(let i=0;i<40&&sockets.size;i++)await pause(20)
  assert.equal(sockets.size,0)
  // 通配排除不应经过模拟代理；无效代理必须闭锁，不能退回更低优先级的全局配置。
  process.env.no_proxy='*'
  const excluded=await wait(bench,bench.start({...base,text:'qa-direct'}))
  assert.equal(excluded.phase,'failed');assert.equal(tunnels.length,4)
  delete process.env.no_proxy
  process.env.http_proxy=`not-a-url-${secret}`
  const invalid=await wait(bench,bench.start({...base,text:'qa-invalid'}))
  assert.match(invalid.messages.at(-1)!.text,/代理配置无效/);assert(!JSON.stringify(invalid).includes(secret))
  delete process.env.http_proxy
  assert.equal(calls.length,4);assert.equal(tunnels.length,4);assert.equal(await readFile(source.getSessionFile()!,'utf8'),original)
  // 整组先收集事实再比对，避免前面一个错误掩盖独立的取消、队列或恢复故障。
  const redirect=await wait(bench,bench.start({...base,text:'qa-redirect'}))
  const hung=bench.start({...base,text:'qa-hung'})
  await bodyStarted.promise;await pause(60);bench.stop(hung,bench.snapshot(hung).selected!.runId!)
  const cancelled=await wait(bench,hung)
  const rate=await wait(bench,bench.start({...base,text:'qa-limit'}))
  const steering=bench.start({...base,text:'qa-steering'})
  await ready.promise
  bench.start({...base,thread:steering,after:bench.snapshot(steering).selected!.runId,delivery:'steer',text:'held-steer'})
  await pause(0);release.resolve()
  const steered=await wait(bench,steering)
  const overflow=await wait(bench,bench.start({...base,text:'qa-overflow'}))
  await bench.close();bench=await start()
  const cold=(title:string)=>bench!.snapshot(bench!.snapshot().threads.find(t=>t.title===title)!.id).selected!
  const restored=cold('qa-overflow'),prior=cold('qa-steering')
  assert.deepEqual({redirected,redirect:redirect.phase,expired,cancel:cancelled.phase,steerSent,steer:steered.phase,
    recalled:steered.messages.at(-1)?.display?.kind,auth:prior.messages.at(-1)?.text.includes('认证'),
    rate:rate.messages.at(-1)?.text.includes('请求受限'),overflow:overflow.phase,restored:restored.phase,context:restored.messages.at(-1)?.text.includes('上下文')},
    {redirected:0,redirect:'failed',expired:false,cancel:'stopped',steerSent:0,steer:'failed',recalled:'steer',auth:true,
      rate:true,overflow:'failed',restored:'failed',context:true})
  assert.equal(calls.length,9);assert.equal(tunnels.length,9)
  assert.equal(cold('qa-limit').messages.at(-1)?.text,rate.messages.at(-1)?.text)
  assert.equal(prior.phase,'failed');assert.equal(steered.messages.at(-2)?.text,prior.messages.at(-1)?.text)
  assert.match(steered.messages.at(-1)!.text,/held-steer/)
  assert.equal(restored.messages.length,2);assert.equal(restored.messages[1].text,overflow.messages.at(-1)?.text)
  assert.equal(await readFile(source.getSessionFile()!,'utf8'),original)
  assert(!JSON.stringify([restored,prior,cold('qa-limit')]).includes(secret))
  await bench.close();bench=undefined
  if(process.argv.includes('--interactive')){
    await writeFile(settings,JSON.stringify({httpProxy:uri,defaultProvider:'sandbox',defaultModel:model}))
    const app=await server(await piDriver([],false,true,{discover:true,piWebPort:address.port}))
    console.log(await app.listen({host:'127.0.0.1',port:0}))
    await new Promise<void>(done=>{process.once('SIGTERM',done);process.once('SIGINT',done)})
    await app.close();console.log({calls:calls.length,tunnels:tunnels.length,steerSent,redirected})
  }
  console.log('model-proxy-recovery-ok')
}finally{
  await bench?.close();for(const s of sockets)s.destroy();proxy.close();proxy.closeAllConnections();peer.close();peer.closeAllConnections()
}
