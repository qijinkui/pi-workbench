import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {readFile} from 'node:fs/promises'
import {createServer as plain} from 'node:http'
import {createServer as secure} from 'node:https'
import {connect,type Socket} from 'node:net'
import {join} from 'node:path'
import {setTimeout as pause} from 'node:timers/promises'
import {InMemoryCredentialStore} from '@earendil-works/pi-ai'
import {ModelRuntime} from '@earendil-works/pi-coding-agent'
import {bindModelNetwork} from '../apps/server/model-network'

/**
 * 两个并行 SDK runtime 使用相同的保留域名、不同的回环代理和临时身份。握手和 SSE 请求是真实的，
 * OAuth 刷新端和推理端均是本进程的 HTTPS 服务。实际交换通过 SDK 的过期检查和凭据锁，不访问真实账户。
 */
const home=process.env.HOME!
assert.match(home,/workbench-pi-[\w-]+$/);assert.equal(process.env.NODE_EXTRA_CA_CERTS,join(home,'test.pem'))
const tls={cert:await readFile(join(home,'test.pem')),key:await readFile(join(home,'test.key'))}
const arrivals=[Promise.withResolvers<void>(),Promise.withResolvers<void>()]
const release=Promise.withResolvers<void>()

/** 每一路代理只转发到自己的 HTTPS 服务，若异步作用域串线，首个身份或隧道计数断言就会失败。 */
async function exercise(lane:0|1){
  const id='mock',account=randomUUID(),rotated=randomUUID(),controller=new AbortController()
  const access=`mock.${Buffer.from(JSON.stringify({'https://api.openai.com/auth':{chatgpt_account_id:account}})).toString('base64')}.local`
  const tunnels:string[]=[],sockets=new Set<Socket>()
  let refreshed=0,posted=0
  const upstream=secure(tls,async(req,res)=>{
    assert.equal(req.method,'POST');assert(!req.headers['proxy-authorization'])
    const data:Buffer[]=[];for await(const chunk of req)data.push(chunk)
    if(req.headers.host==='auth.invalid'){
      refreshed++;assert.equal(req.url,'/refresh');assert(!req.headers.authorization&&Buffer.concat(data).toString()===account)
      arrivals[lane].resolve();await release.promise
      res.end(rotated);return
    }
    assert.equal(req.headers.host,'model.invalid');assert.equal(req.url,'/codex/responses')
    assert(req.headers.authorization===`Bearer ${access}`&&req.headers['chatgpt-account-id']===account)
    posted++;res.writeHead(403,{'content-type':'application/json'});res.end('{"error":{"message":"offline"}}')
  })
  const proxy=plain((_,res)=>{res.writeHead(400);res.end()})
  const credentials=new InMemoryCredentialStore()
  await credentials.modify(id,async()=>({type:'oauth',expires:0,access:'old',refresh:account}))
  const runtime=await ModelRuntime.create({credentials,modelsPath:null,allowModelNetwork:false,refreshOnCreate:false})
  let network:ReturnType<typeof bindModelNetwork>
  try{
    upstream.listen(0,'127.0.0.1');await once(upstream,'listening')
    const addr=upstream.address();assert(addr&&typeof addr!=='string')
    proxy.on('connect',(req,client,head)=>{
      assert(['auth.invalid:443','model.invalid:443'].includes(req.url!)&&!req.headers.authorization)
      tunnels.push(req.url!)
      const peer=connect(addr.port,'127.0.0.1',()=>{
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if(head.length)peer.write(head)
        peer.pipe(client);client.pipe(peer)
      })
      sockets.add(peer);peer.once('close',()=>{sockets.delete(peer);client.destroy()})
      client.once('close',()=>peer.destroy());client.on('error',()=>peer.destroy());peer.on('error',()=>client.destroy())
    })
    proxy.listen(0,'127.0.0.1');await once(proxy,'listening')
    const address=proxy.address();assert(address&&typeof address!=='string')
    const source=runtime.getProvider('openai-codex')!
    const model={...source.getModels()[0],provider:id,baseUrl:'https://model.invalid'}
    assert.equal(model.api,'openai-codex-responses')
    runtime.registerNativeProvider({id,name:id,getModels:()=>[model],stream:source.stream,streamSimple:source.streamSimple,
      auth:{oauth:{name:id,async login(){throw new Error('本夹具不允许登录')},async toAuth(c){return {apiKey:c.access}},
        async refresh(c,signal){
          const response=await fetch('https://auth.invalid/refresh',{method:'POST',body:c.refresh,signal,redirect:'error'})
          assert(response.ok&&await response.text()===rotated)
          return {...c,access,refresh:rotated,expires:Date.now()+3600000}
        }}}})
    network=bindModelNetwork(runtime,controller.signal,`http://127.0.0.1:${address.port}`)
    let status=0
    const result=runtime.completeSimple(model,{messages:[{role:'user',content:'offline',timestamp:1}]},
      {signal:controller.signal,maxRetries:0,onResponse:r=>{status=r.status}})
    // 两路必须同时进到凭据刷新，第一路在等待期间取消；SDK 应保存已轮换的凭据，但不得启动该轮推理。
    await Promise.race([Promise.all(arrivals.map(a=>a.promise)),result.then(()=>{throw new Error('并发刷新未到齐就结束请求')})])
    if(lane===0){controller.abort();release.resolve()}
    const response=await result
    await runtime.dispose();await network?.destroy();network=undefined
    const saved=await credentials.read(id)
    assert(saved?.type==='oauth'&&saved.refresh===rotated&&saved.access===access)
    assert.equal(refreshed,1);assert.equal(posted,lane);assert.equal(status,lane?403:0)
    assert.equal(response.stopReason,lane?'error':'aborted')
    assert.deepEqual(tunnels,lane?['auth.invalid:443','model.invalid:443']:['auth.invalid:443'])
    for(let i=0;i<40&&sockets.size;i++)await pause(20)
    assert.equal(sockets.size,0)
  }finally{
    release.resolve();controller.abort()
    try{await runtime.dispose()}finally{await network?.destroy()}
    for(const s of sockets)s.destroy()
    proxy.close();proxy.closeAllConnections();upstream.close();upstream.closeAllConnections()
  }
}
await Promise.all([exercise(0),exercise(1)])
console.log('model-dual-proxy-ok')
