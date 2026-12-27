import type { SessionManager } from '@earendil-works/pi-coding-agent'
import type { Problem } from '../../packages/protocol'

/** 只有枚举值能进入工作台新增的历史元数据，只有固定双语提示能进入快照。绝不插入供应商返回的参数。 */
export const problems={
  connectTimeout:'连接模型服务超时。请检查网络、代理和 NO_PROXY 设置。',
  timeout:'等待模型回复超时。请先核对已收到的内容。',
  network:'无法连接模型服务。请检查服务地址、网络和代理。',
  certificate:'模型连接的证书验证失败。请检查服务地址和受信任证书。',
  proxy:'模型代理连接失败。请检查代理地址和代理认证。',
  auth:'模型服务认证失败。请检查供应商密钥或在 Pi 中重新登录。',
  forbidden:'模型服务拒绝访问。请核对账号的模型使用权限。',
  rate:'模型请求受限。请稍后再试，或检查供应商的频率和额度限制。',
  quota:'模型使用额度已达上限。请检查供应商额度或重置时间。',
  unavailable:'模型服务暂时不可用。请稍后检查服务状态。',
  context:'对话超过模型上下文上限。请缩短输入或新建对话。',
  interrupted:'模型回复中断。请核对已收到的内容。',
  incomplete:'未收到完整的模型回复。请核对对话和供应商状态。',
  length:'回复达到模型输出上限，内容已截断。请确认上下文后再继续。',
} as const satisfies Record<string,Problem>
export type ModelIssue=keyof typeof problems
export const failureMarker='pi-workbench:model-failure-v1'

/**
 * SDK 有时只保留 errorMessage，另一些适配器通过 onResponse 提供状态码。优先本次 HTTP 状态，
 * 再在有界的错误文本和 cause 内找明确特征。不能扫描正文、错误栈或此前 WebSocket 回退的 diagnostics；
 * 临时传输失败后 SSE 仍可能成功或返回完全不同的错误。未知错误不推断账号过期。
 */
export function classify(cause:unknown,responseStatus?:number):ModelIssue {
  let raw='',error=cause,status=responseStatus
  for(let depth=0;depth<3&&error!=null;depth++){
    if(typeof error==='string'){raw+=error.slice(0,4096);break}
    if(typeof error!=='object')break
    const e=error as {status?:unknown;code?:unknown;message?:unknown;cause?:unknown}
    if(typeof e.status==='number')status??=e.status
    if(typeof e.code==='string')raw+=`${e.code.slice(0,80)} `
    if(typeof e.message==='string')raw+=`${e.message.slice(0,4096)} `
    error=e.cause
  }
  const code=status??Number(raw.match(/^\s*(?:HTTP(?:\/\d(?:\.\d)?)?\s+|status(?: code)?[: ]+)?([45]\d\d)\b/i)?.[1])
  if(code===401)return 'auth'
  if(code===403)return 'forbidden'
  if(code===407)return 'proxy'
  if(code===408||code===504)return 'timeout'
  if(code>=500&&code<600)return 'unavailable'
  // Codex 会把普通 429 也改写为 “ChatGPT usage limit”。只有明确的额度证据才提示额度已用完。
  if(code===402||/insufficient_quota|usage_limit_reached|quota exceeded|exceeded your current quota/i.test(raw))return 'quota'
  if(code===429||/rate[ _-]limit|too many requests|usage limit/i.test(raw))return 'rate'
  if(/context_length_exceeded|maximum context length|context window exceeded|prompt is too long/i.test(raw))return 'context'
  if(/UND_ERR_CONNECT_TIMEOUT|connect(?:ion)? (?:timed out|timeout)|connect ETIMEDOUT/i.test(raw))return 'connectTimeout'
  if(/CERT_HAS_EXPIRED|ERR_TLS_CERT|CERT_NOT_YET_VALID|SELF_SIGNED_CERT|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT|self.signed certificate/i.test(raw))return 'certificate'
  if(/UND_ERR_(?:SECURE_)?PROXY|proxy (?:authentication|response|connection)|http tunneling/i.test(raw))return 'proxy'
  if(/UND_ERR_(?:HEADERS|BODY)_TIMEOUT|ETIMEDOUT|timed out|TimeoutError|request timeout/i.test(raw))return 'timeout'
  if(/ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|ECONN(?:RESET|REFUSED)|UND_ERR_SOCKET|fetch failed|network error|connection error/i.test(raw))return 'network'
  if(/unauthorized|invalid[ _-](?:api[ _-]?key|token|grant)|no api key|incorrect api key|failed to extract accountId|token refresh failed \(40[01]\)|authentication (?:failed|error)|provider is not configured/i.test(raw))return 'auth'
  if(/permission_denied|^forbidden\b/i.test(raw))return 'forbidden'
  return 'incomplete'
}

/** 正常 stop 清掉同一输入前面的失败。工具调用不是终态；实时收尾另行检查有没有最终 stop。 */
export function assistantIssue(message:{stopReason?:string;errorMessage?:unknown},status?:number):ModelIssue|undefined {
  switch(message.stopReason){
    case 'error':return classify(message.errorMessage,status)
    case 'length':return 'length'
    case 'aborted':return 'interrupted'
    case 'pending':case 'deferred':return 'incomplete'
  }
}

/**
 * 仅在本段最终失败时调用。不要为 SDK 同一输入的中间尝试创建标记，也不把失败挂到派生前的历史。
 * 若 SDK 保留了失败 assistant，只补足丢失的 HTTP 分类或非主动中断。上下文溢出时 SDK 可能先用
 * context_edit 隐藏失败回答，随后压缩失败，或请求在首个 assistant 前抛错；此时把枚举绑定到
 * 本轮实际落盘的 user，独立记录终态。custom 不参与上下文，不写入错误、凭据、消息内容或工具结果。
 */
export function rememberIssue(manager:SessionManager,issue:ModelIssue,previous:string|null){
  const leaf=manager.getLeafEntry()
  if(!leaf||leaf.id===previous)return
  if(leaf.type==='message'&&leaf.message.role==='assistant'&&leaf.message.stopReason!=='toolUse'){
    const m=leaf.message
    if(m.stopReason==='aborted'||m.stopReason==='error'&&assistantIssue(m)!==issue)manager.appendCustomEntry(failureMarker,issue)
    return
  }
  const branch=manager.getBranch()
  const index=branch.findLastIndex(e=>e.type==='message'&&e.message.role==='user')
  if(index<0||previous!==null&&index<=branch.findLastIndex(e=>e.id===previous))return
  manager.appendCustomEntry(failureMarker,{input:branch[index].id,issue})
}

/** 磁盘上的 custom 是非可信输入。只取当前可见段落的固定枚举，不能改变已经成功的回答。 */
function terminal(data:unknown,input:string):ModelIssue|undefined {
  if(!data||typeof data!=='object'||!('input' in data)||data.input!==input||!('issue' in data))return
  if(typeof data.issue==='string'&&Object.hasOwn(problems,data.issue))return data.issue as ModelIssue
}

/**
 * 先按 SDK 投影剔除隐藏条目、已压缩历史和其他分支，再给每段最后一条失败的 assistant 编索引。
 * 摘要和正文共用同一结果；空内容也有效。补充分类必须紧随目标，独立终态必须匹配可见输入，
 * 旧 aborted 默认显示已停止，只有工作台确认未主动取消时才报中断。visible 只供当前历史读取使用。
 */
export function modelOutcomes(manager:SessionManager){
  const visible=new Map(manager.buildSessionProjection().entries.map(e=>[e.sourceEntry.id,e.messages]))
  const notices=new Map<string,ModelIssue>()
  let input:string|undefined,last:string|undefined,issue:ModelIssue|'stopped'|undefined,complete=false
  const finish=()=>{if(last&&issue&&issue!=='stopped')notices.set(last,issue)}
  for(const entry of manager.getBranch()){
    const messages=visible.get(entry.id)
    if(!messages)continue
    if(entry.type==='custom'&&entry.customType===failureMarker){
      if(last&&entry.parentId===last&&issue&&typeof entry.data==='string'&&Object.hasOwn(problems,entry.data)){
        issue=entry.data as ModelIssue
      }else if(input&&!complete&&!issue){
        issue=terminal(entry.data,input)
        if(issue)last=entry.id
      }
    }
    for(const m of messages){
      if(m.role==='user'){
        finish();input=entry.id;last=undefined;issue=undefined;complete=false
      }else if(m.role==='assistant'){
        complete=m.stopReason==='stop'
        last=entry.id;issue=m.stopReason==='aborted'?'stopped':assistantIssue(m)
      }
    }
  }
  finish()
  let phase:'done'|'stopped'|'failed'='done'
  if(issue)phase=issue==='stopped'?'stopped':'failed'
  return {phase,notices,visible}
}
