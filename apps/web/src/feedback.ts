import type { Message, Summary, SyncInfo } from '../../../packages/protocol'
import { reasons, type Problem } from '../../../packages/protocol/feedback'

/** 异步状态存两种文案而非当时选中的译文。切换时只重新渲染，不重发请求或重置表单。 */
export const pair=(zh:string,en:string)=>({zh,en})
export type Feedback=''|ReturnType<typeof pair>
export type Translate=(zh:string,en:string)=>string

/** 仅给前端自己产生的校验失败与服务端公开错误使用；不把 JSON 解析片段或异常栈显示在提示中。 */
export class UiError extends Error {
  constructor(readonly zh:string,readonly en:string,readonly status?:number){super(en)}
}
function reason(value:string){return Object.hasOwn(reasons,value)?reasons[value as Problem]:value}
/** 保留 HTTP 状态以区分服务端拒绝和结果不明；既有展示与中英文映射不依赖状态码。 */
export function responseError(value:unknown,status?:number){
  return typeof value==='string'&&value?new UiError(value,reason(value),status):new UiError('请求失败','Request failed.',status)
}
/** 返回值可附带独立的恢复建议。未知网络错误不推断请求是否已受理。 */
export function failure(error:unknown,zh='',en=''){
  const detail=error instanceof UiError?error:pair('无法确认本地服务响应，请检查连接。','Could not verify the local response. Check your connection.')
  return pair([detail.zh,zh].filter(Boolean).join(' '),[detail.en,en].filter(Boolean).join(' '))
}

/** 只翻译有明确服务端标记的展示行。旧记录、未知标记与正文一律原样返回，尤其不把终端输出当退出码。 */
export function line(message:Message,tr:Translate):string {
  const {text,role,display}=message
  if(!display)return text
  if(display.kind==='demo'&&role==='tool')return tr(text,display.en)
  if(display.kind==='exit'&&(role==='status'||role==='notice'))return tr(text,`Exit code ${display.code}`)
  if(role!=='notice')return text
  switch(display.kind){
    case 'problem':return tr(text,reason(text))
    case 'steer':case 'followUp':{
      // 只认生成方提供的边界；旧版或异常偏移保留完整原文，不能丢掉用户输入。
      if(!Number.isSafeInteger(display.start)||display.start<=0||display.start>=text.length)return text
      return tr(text,(display.kind==='steer'?'Undelivered steer: ':'Unsent follow-up: ')+text.slice(display.start))
    }
    case 'denied':return tr(text,`${display.value} was not approved and did not run.`)
    case 'incomplete':return tr(text,`${display.value} did not complete.`)
    default:return text
  }
}
/** 只替换系统占位标题，命名会话与手工别名优先级更高。 */
export function heading(thread:Summary,tr:Translate){
  if(thread.terminal)return tr('本地终端','Local terminal')
  return thread.untitled?tr('Pi 会话','Pi chat'):thread.title
}
/** 两种警告可能同时存在。旧服务仅有拼好的文本时安全回显，不按空格拆分。 */
export function syncWarning(sync:SyncInfo,tr:Translate){
  const {skipped,issue,warning}=sync
  if(!warning)return ''
  const english=[skipped?`Temporarily unable to read ${skipped} chat or directory entries. Retrying automatically.`:'',issue?reason(issue):''].filter(Boolean).join(' ')
  return tr(warning,english||warning)
}
