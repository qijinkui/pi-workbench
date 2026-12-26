import {createHash} from 'node:crypto'
import {ModelRuntime} from '@earendil-works/pi-coding-agent'
import {InMemoryCredentialStore} from '@earendil-works/pi-ai'
import {clampThinkingLevel,getSupportedThinkingLevels} from '@earendil-works/pi-ai/compat'
import type {Gateway,Model} from '../../packages/protocol'
import {UserError} from './workbench'

/** 端点和协议属于选择的一部分。改址后旧草稿、历史和 Follow-up 不能被同名新服务接收。 */
export function gatewayId(g:Gateway) {
  const identity=[g.api,g.baseUrl,g.keyEnv,g.models.map(m=>[m.id,m.reasoning,m.contextWindow,m.maxTokens])]
  return `wb-${g.name}-${createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0,20)}`
}
/**
 * 网关 SDK 客户端有自己的重试和 fetch 默认值。按请求绑定保存的源及路径，移除环境注入的组织信息，
 * 禁止跟随任何重定向；不替换全局 fetch，避免并行的其他供应商、MCP 或 Pi 同步共用此策略。
 */
function transport(g:Gateway|undefined,signal:AbortSignal,authorize:()=>void):typeof fetch {
  return async(input,init)=>{
    if(!g)throw new Error('Unregistered gateway')
    const request=new Request(input,init),target=new URL(request.url),base=new URL(g.baseUrl)
    if(target.origin!==base.origin||!target.pathname.startsWith(base.pathname.replace(/\/$/,'')+'/')||request.method!=='POST')throw new Error('Unexpected gateway endpoint')
    const headers=new Headers(request.headers)
    for(const name of ['openai-organization','openai-project','cookie','proxy-authorization','x-api-key','authorization'])headers.delete(name)
    const key=g.keyEnv?process.env[g.keyEnv]:'workbench-local-placeholder'
    if(!key?.trim())throw new Error('Gateway unavailable')
    if(g.api==='anthropic-messages')headers.set('x-api-key',key)
    else headers.set('authorization','Bearer '+key)
    // Steer 入队和真正投递之间可能经历很长的工具审批。只在 SDK 回调处检查会漏掉队内撤权，
    // 所以在每个实际网络请求（含后续工具循环和压缩）前再读一次可用状态，不复用过期凭据。
    signal.throwIfAborted();authorize()
    return fetch(new Request(request,{signal:AbortSignal.any([signal,request.signal]),headers,redirect:'error',credentials:'omit'}))
  }
}
/** 不读用户 models.json、认证文件或插件，也不把密钥值当作 Pi 可执行的配置表达式。调用者负责 dispose。 */
export async function gatewayRuntime(gateways:Gateway[],signal:AbortSignal,authorize:()=>void) {
  const runtime=await ModelRuntime.create({credentials:new InMemoryCredentialStore(),modelsPath:null,refreshOnCreate:false,allowModelNetwork:false,signal})
  try {
    for(const g of gateways) {
      signal.throwIfAborted()
      const id=gatewayId(g)
      if(g.keyEnv && !process.env[g.keyEnv]?.trim())continue
      // Pi 1.12 将裸变量名视为字面值；只拼接经过校验的引用，不把变量内容作为二次模板解析。
      runtime.registerProvider(id,{baseUrl:g.baseUrl,api:g.api,apiKey:g.keyEnv?'$'+g.keyEnv:'workbench-local-placeholder',
        models:g.models.map(m=>({...m,name:m.id,input:['text'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0}}))})
    }
    // 固定 SDK 版本中 complete 和 completeSimple 分别委托给两个 stream 入口。测试和会话必须同路由，
    // 不能仅保护按钮发出的探测请求，而漏掉普通消息、工具循环、压缩和摘要。
    const allowed=new Map(gateways.map(g=>[gatewayId(g),g]))
    const stream=runtime.stream.bind(runtime),simple=runtime.streamSimple.bind(runtime)
    const policy=(id:string)=>({fetch:transport(allowed.get(id),signal,authorize),maxRetries:0})
    runtime.stream=(model,ctx,opts)=>stream(model,ctx,Object.assign({},opts,policy(model.provider)))
    runtime.streamSimple=(model,ctx,opts)=>simple(model,ctx,{...opts,...policy(model.provider)})
    if(runtime.getError())throw new UserError('供应商配置无效，请检查模型规格')
    return runtime
  }catch(error){await runtime.dispose();throw error}
}

/** 仅从注册的供应商合并目录；空配置时不启动额外 SDK。专用命名空间不可被外部 Pi 目录接管。 */
export async function gatewayCatalog(gateways:Gateway[],signal:AbortSignal):Promise<Model[]> {
  if(!gateways.length)return []
  const runtime=await gatewayRuntime(gateways,signal,()=>{throw new Error('Offline catalog')})
  try {
    const models:Model[]=[]
    for(const g of gateways) {
      const id=gatewayId(g)
      if(!runtime.getRegisteredProviderIds().includes(id))continue
      for(const m of await runtime.getAvailable(id,{signal})) if(m.provider===id)models.push({
        id:`${id}/${m.id}`,name:m.id,provider:id,levels:getSupportedThinkingLevels(m),context:m.contextWindow,preferred:clampThinkingLevel(m,'medium')})
    }
    return models
  }finally{await runtime.dispose()}
}

/** 只在确认后发送一条固定短消息，完全不加载工作区内容。仅返回是否收到有效文本，禁止返回上游错误或密钥。 */
export async function checkGateway(g:Gateway,model:string,signal:AbortSignal,authorize:()=>void) {
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(10000)])
  const runtime=await gatewayRuntime([g],deadline,authorize)
  try {
    const selected=(await runtime.getAvailable(gatewayId(g),{signal:deadline})).find(m=>m.id===model)
    if(!selected)throw new UserError('模型不可用，请核对密钥环境变量',409)
    const reply=await runtime.completeSimple(selected,{messages:[{role:'user',content:'Reply with OK.',timestamp:Date.now()}]},
      {maxTokens:16,signal:deadline,maxRetries:0})
    if(reply.stopReason!=='stop'||!reply.content.some(c=>c.type==='text'&&c.text.trim()))throw new Error()
    return {ok:true}
  }catch(error){if(error instanceof UserError)throw error;throw new UserError('未收到完整测试回复，请检查供应商设置和网络',422)}
  finally{await runtime.dispose()}
}
