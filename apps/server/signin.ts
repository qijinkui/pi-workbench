import {createHash,randomUUID} from 'node:crypto'
import {closeSync,constants,fstatSync,mkdirSync,openSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {getAgentDir} from '@earendil-works/pi-coding-agent'
import {completeMcpSignIn,listenForLoopbackSignIn,MemoryOAuthStateStore,startMcpSignIn,waitForLoopbackSignIn} from '@earendil-works/pi-mcp/oauth'
import type {ServerSpec} from '../../packages/protocol'
import type {PreferenceStore} from './preferences'
import {UserError} from './workbench'

/** 身份只属于明确的服务定义，地址、项目、认证或头部变更均不能沿用旧令牌。 */
function location(server:ServerSpec) {
  const digest=createHash('sha256').update(JSON.stringify({...server,enabled:true})).digest('hex')
  return join(getAgentDir(),`workbench-mcp-${digest}.json`)
}
interface Credential {generation:string;token?:string;expires?:number}
/** 同一个文件描述符读取身份代次与访问令牌。缺失、过期和损坏不能混淆：损坏时不允许开始或提交新登录。 */
function read(server:ServerSpec):Credential {
  let fd:number
  try {fd=openSync(location(server),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)}
  catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return {generation:'none'};throw e}
  try {
    const stat=fstatSync(fd)
    if(!stat.isFile()||stat.size>32768||(stat.mode&0o077)!==0)throw new Error()
    const data=JSON.parse(readFileSync(fd,'utf8'))
    if(typeof data.generation!=='string'||!/^[a-f0-9-]{36}$/.test(data.generation))throw new Error()
    if(data.expires>Date.now()+5000&&typeof data.token==='string'&&/^[\x21-\x7e]{1,24000}$/.test(data.token))return data
    return {generation:data.generation}
  }finally{closeSync(fd)}
}
/** 审批只绑定进程内部的随机代次。令牌不进普通快照、审批卡或模型上下文。 */
export function credential(server:ServerSpec) {
  if(!server.oauth)return
  try {const data=read(server);if(data.token)return {token:data.token,generation:data.generation}}catch{/* 不返回凭据文件错误。 */}
}
export const signedToken=(server:ServerSpec)=>credential(server)?.token

/** 调用者必须持有工作台写锁。注销留下无令牌的新代次而非删除文件，令首次登录的迟到回调也失效。 */
function replace(server:ServerSpec,grant?:{token:string;expires:number}) {
  if(grant&&(!/^[\x21-\x7e]{1,24000}$/.test(grant.token)||!Number.isFinite(grant.expires)||grant.expires<=Date.now()+5000))throw new Error()
  const path=location(server),tmp=path+'.'+randomUUID()
  mkdirSync(getAgentDir(),{recursive:true,mode:0o700})
  const fd=openSync(tmp,'wx',0o600)
  try {
    try {writeFileSync(fd,JSON.stringify({generation:randomUUID(),...grant}))}finally{closeSync(fd)}
    renameSync(tmp,path)
  }finally{rmSync(tmp,{force:true})}
}
/** 仅接受确认过的源。若服务委托其他身份站点，必须先明确保存并确认该 HTTPS 源。 */
function approvedUrl(value:string|URL,server:ServerSpec) {
  const url=new URL(value),allowed=new Set([new URL(server.target).origin])
  if(server.issuerOrigin?.startsWith('https://'))allowed.add(server.issuerOrigin)
  if(url.username||url.password||!allowed.has(url.origin)||!['https:','http:'].includes(url.protocol))throw new Error()
  return url
}
/** 限制实际解压后的字节数，不能依赖可能缺失或不准确的 Content-Length；超限立即取消上游。 */
async function bounded(response:Response) {
  if(!response.body)return response
  const reader=response.body.getReader(),parts:Buffer[]=[]
  let size=0
  try {
    for(;;){
      const {done,value}=await reader.read();if(done)break
      if((size+=value.length)>262144)throw new Error('OAuth response too large')
      parts.push(Buffer.from(value))
    }
    return new Response(Buffer.concat(parts),{status:response.status,headers:response.headers})
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock()}
}
interface Attempt {id:string;project:string;name:string;url?:string;cancel:AbortController;done:Promise<void>;current:()=>boolean}

/**
 * 一个服务在本实例只允许一个登录。每次登录持有配置版本和凭据代次，但不跨网络持锁。
 * 多个 Web / 桌面进程可以同时等待，最先成功的提交或注销会使其余旧回调失效。
 * 登录 URL 仅在原项目按请求 ID 恢复，不写入磁盘。取消、超时和关服均等待 SDK 释放回调端口。
 */
export class SignIns {
  private active=new Map<string,Attempt>()
  private closed=false
  constructor(private readonly preferences:PreferenceStore){}

  /** 配置保存后立即取消；其他进程触发的变化由定时复核、状态查询及每次网络请求前的检查共同拦截。 */
  invalidate(){for(const task of this.active.values())if(!task.current())task.cancel.abort()}
  pending(project:string){
    this.invalidate()
    return [...this.active.values()].filter(t=>t.project===project&&!t.cancel.signal.aborted).map(({id,name})=>({id,name}))
  }
  /** 仅返回状态、请求 ID 和当前登录链接。取消必须匹配具体任务，不能用旧页面取消另一个窗口的新登录。 */
  async action(project:string,server:ServerSpec,action:string,valid:()=>boolean,id?:string) {
    if(this.closed||!server.oauth)throw new UserError('该服务未配置 OAuth',409)
    const key=location(server),existing=this.active.get(key)
    this.invalidate()
    if(action==='status'){
      if(existing&&existing.project===project&&!existing.cancel.signal.aborted&&(!id||id===existing.id))return {status:'waiting',id:existing.id,url:id?existing.url:undefined}
      return {status:signedToken(server)?'authorized':'idle'}
    }
    if(action==='cancel'||action==='logout') {
      if(action==='cancel'&&(!id||existing?.id!==id||existing.project!==project))throw new UserError('登录请求已变化，请重新载入',409)
      if(action==='logout')this.preferences.exclusive(()=>{
        if(!valid())throw new UserError('授权设置已变化',409)
        this.forget(server)
      })
      existing?.cancel.abort();await existing?.done
      return {status:'idle'}
    }
    if(existing?.cancel.signal.aborted)await existing.done
    if(action!=='login'||this.closed||this.active.has(key)||this.active.size>=4||!valid())throw new UserError('登录操作无效或已在进行，请重新载入',409)
    const generation=read(server).generation
    const cancel=new AbortController(),signal=AbortSignal.any([cancel.signal,AbortSignal.timeout(300000)])
    const current=()=>{try{return !signal.aborted&&valid()&&read(server).generation===generation}catch{return false}}
    const ready=Promise.withResolvers<{status:string;id:string;url:string}>()
    const task:Attempt={id:randomUUID(),name:server.name,project,cancel,current,done:Promise.resolve()}
    const timer=setInterval(()=>{if(!current())cancel.abort()},1000)
    task.done=this.login(server,signal,current,url=>{
      task.url=url;ready.resolve({status:'waiting',id:task.id,url})
    }).catch(()=>{ready.reject(new UserError('OAuth 登录未完成，请检查地址和注册方式',422))})
      .finally(()=>{clearInterval(timer);this.active.delete(key)})
    this.active.set(key,task)
    return ready.promise
  }
  /** 仅由已持有配置写锁的保存或注销流程调用。保留无凭据的代次，避免删除再添加后恢复旧身份。 */
  forget(server:ServerSpec) {
    if(!server.oauth)return
    this.active.get(location(server))?.cancel.abort();replace(server)
  }
  async close(){this.closed=true;for(const task of this.active.values())task.cancel.abort();await Promise.all([...this.active.values()].map(t=>t.done))}

  /** SDK 在内存中完成 PKCE 和授权码交换。交换前及写锁内再校验，已在途的响应不得恢复旧权限。 */
  private async login(server:ServerSpec,signal:AbortSignal,current:()=>boolean,ready:(url:string)=>void) {
    const store=Object.assign(new MemoryOAuthStateStore(),{withRefreshLock:<T>(fn:()=>Promise<T>)=>fn()})
    const clientMetadataDocuments=server.metadataBase?{baseUrl:server.metadataBase,listsRedirectUrl:(v:string)=>/^http:\/\/127\.0\.0\.1:\d+\/callback$/.test(v)}:undefined
    const options={serverUrl:server.target,store,clientName:'Pi Workbench',settings:{clientRegistration:server.oauth},clientMetadataDocuments,signal,
      fetch:async(input:string|URL,init?:RequestInit)=>{
        if(!current())throw new Error()
        const target=approvedUrl(input,server)
        const deadline=AbortSignal.any([signal,AbortSignal.timeout(8000),...(init?.signal?[init.signal]:[])])
        return bounded(await fetch(new Request(target,{...init,redirect:'error',credentials:'omit',signal:deadline})))
      }}
    const {callback,redirectUrl}=await listenForLoopbackSignIn(options)
    try {
      const authorization=await startMcpSignIn({...options,redirectUrl,signal:AbortSignal.any([signal,AbortSignal.timeout(12000)])})
      if(authorization.kind!=='redirect'||!current())throw new Error()
      const link=approvedUrl(authorization.authorizationUrl,server).href
      const waiting=waitForLoopbackSignIn({callback,authorization,signal})
      ready(link)
      const response=await waiting
      if(!current())throw new Error()
      await completeMcpSignIn({...options,redirectUrl,authorization,response})
      const data=store.load(),token=data?.tokens?.access_token
      if(!token)throw new Error()
      this.preferences.exclusive(()=>{
        if(!current())throw new Error()
        replace(server,{token,expires:data.tokensExpireAt??Date.now()+3600000})
      })
    }finally{await callback.close()}
  }
}
