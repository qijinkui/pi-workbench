import { AsyncLocalStorage } from 'node:async_hooks'
import { EventEmitter } from 'node:events'
import { Agent, Client, EnvHttpProxyAgent, getGlobalDispatcher, Pool, setGlobalDispatcher, type Dispatcher } from 'undici'
import type { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { UserError } from './workbench'

const routes=new AsyncLocalStorage<Dispatcher|undefined>()
let installed=false

/**
 * 部分 Node 只初始化旧版调度器，载入 SDK 的 Undici 8 后默认代理会丢失。只装一个无状态分流器，
 * 不能在每轮设置/还原全局代理：并发会话会串线。除固定回环直连外，无模型作用域时委托原调度器。
 * 不替换 fetch、环境变量或认证头。即使 SDK 在 prepareRequest 中直接 fetch 刷新 OAuth 也在作用域内。
 * 必须早于首次状态同步：新版 Node 的环境代理若缺 NO_PROXY，连本机活动桥都可能走代理。
 */
export function installRouter(){
  if(installed)return
  const original=getGlobalDispatcher()
  // 同原调度器一样与进程同寿命，仅服务本机连接。只检查 URL 已规范化的字面主机，不做额外 DNS 查询。
  const local=observed(new Agent({keepAliveTimeout:1000,keepAliveMaxTimeout:4000}))
  setGlobalDispatcher(original.compose(next=>(options,handler)=>{
    const host=options.origin&&new URL(options.origin).hostname
    if(host&&/^(?:localhost\.?|127(?:\.\d+){3}|\[::1\]|\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\])$/.test(host))return local.dispatch(options,handler)
    const route=routes.getStore()
    return route?route.dispatch(options,handler):next(options,handler)
  }))
  installed=true
}

/** 与 Pi CLI 一致：断流通过请求或 reader 的拒绝传播，不能让内部连接的无人监听 error 终止整个服务。 */
function observed<T extends Dispatcher>(dispatcher:T):T {
  EventEmitter.prototype.on.call(dispatcher,'error',()=>{})
  return dispatcher
}

/**
 * 小写、再大写环境变量优先于 Pi 全局 httpProxy，空串尊重显式覆盖；不读项目设置。
 * 地址无效就拒绝发送，不能带上模型凭据改走直连或回显代理 URL。
 */
function proxyForTurn(configured?:string){
  const env=process.env
  if(configured!==undefined&&typeof configured!=='string')throw new UserError('模型代理配置无效。请检查 HTTP_PROXY、HTTPS_PROXY 或 Pi 全局 httpProxy。')
  const fallback=configured?.trim()??''
  const httpProxy=env.http_proxy??env.HTTP_PROXY??fallback,httpsProxy=env.https_proxy??env.HTTPS_PROXY??fallback
  if(!httpProxy&&!httpsProxy)return
  try{
    for(const value of [httpProxy,httpsProxy]){
      if(!value)continue
      const url=new URL(value)
      if(!/^https?:$/.test(url.protocol)||url.pathname!=='/'||url.search||url.hash)throw new Error()
    }
    installRouter()
    return observed(new EnvHttpProxyAgent({
      httpProxy,httpsProxy,noProxy:env.no_proxy??env.NO_PROXY??'',
      proxyTunnel:true,allowH2:false,
      clientFactory:(origin,opts)=>observed(new Client(origin,opts)),
      factory:(origin,opts)=>observed(new Pool(origin,{...opts,factory:(url,options)=>observed(new Client(url,options))})),
    }))
  }catch{throw new UserError('模型代理配置无效。请检查 HTTP_PROXY、HTTPS_PROXY 或 Pi 全局 httpProxy。')}
}

/**
 * SDK 在收到响应头后解除组合信号；401 正文如果一直不结束，单靠 SDK 的 header 信号无法停止。
 * 将工作台轮次、SDK 操作和请求信号同时绑定到实际 fetch，直至正文消费结束。拒绝所有重定向，
 * 特别是会重发 POST 正文和部分自定义账号头的 307/308。此策略只用于普通 Codex 的 SSE 路径。
 */
function codexFetch(turn:AbortSignal,operation?:AbortSignal):typeof fetch {
  return (input,init)=>{
    const request=new Request(input,init)
    const signal=AbortSignal.any(operation?[turn,operation,request.signal]:[turn,request.signal])
    return fetch(request,{signal,redirect:'error',credentials:'omit'})
  }
}

/**
 * 绑定一轮独占的 Pi runtime，返回需要释放的代理池（无代理时为空）。调用者先等待 runtime.dispose()
 * 完成凭据落盘，再销毁本轮连接；不得将工作台的独立网关 runtime 传入此函数。
 */
export function bindModelNetwork(runtime:ModelRuntime,turn:AbortSignal,configured?:string){
  const agent=proxyForTurn(configured)
  // SDK 1.12 在这两个同步入口启动异步鉴权和流，complete 及摘要也会委托到这里。
  // 只在模型调用链内传播上下文，不能包住整个 prompt，否则工具执行和 MCP 也会继承代理。
  // Codex 的原生 WebSocket 不接收 fetch 选项；有代理时从首个字节起使用 SSE，不先直连再重发。
  const stream=runtime.stream.bind(runtime),simple=runtime.streamSimple.bind(runtime)
  const policy=(api:string,operation?:AbortSignal)=>api==='openai-codex-responses'?
    {fetch:codexFetch(turn,operation),...(agent&&{transport:'sse' as const})}:{}
  runtime.stream=(model,ctx,opts)=>routes.run(agent,()=>stream(model,ctx,Object.assign({},opts,policy(model.api,opts?.signal))))
  runtime.streamSimple=(model,ctx,opts)=>routes.run(agent,()=>simple(model,ctx,{...opts,...policy(model.api,opts?.signal)}))
  return agent
}
