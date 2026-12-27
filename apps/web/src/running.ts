import type {InterfaceOptions,Level,Prompt,Thread} from '../../../packages/protocol'
import {pair,type Feedback} from './feedback'

export type SendMode='send'|'blank'|NonNullable<Prompt['delivery']>
export type QueueSlot=number|'steer'

/** 撤回前与落草稿时统一计算换行和 UTF-16 长度。不按文本内容匹配重复消息，索引只在队列同一代有效。 */
export function recallPlan(thread:Pick<Thread,'steering'|'followUps'>,draft:string,slot?:QueueSlot){
  const list=thread.followUps??[]
  let text:string
  if(slot==='steer')text=thread.steering??''
  else if(slot!==undefined)text=list[slot]??''
  else text=[thread.steering,...list].filter(Boolean).join('\n\n')
  return {text,fits:!!text&&text.length+draft.length+(draft?2:0)<=60000}
}

/** 侧聊的隐藏背景会随 SDK 历史继续发送，重启后也一样。跨模型续聊和排队须再次确认，空白侧聊不共享。 */
export function sharesContext(mode:SendMode,thread:Thread|undefined,model:string){
  if(mode==='side')return !!thread?.external||thread?.model!==model
  return !!thread?.side&&(mode==='send'||mode==='followUp')&&thread.model!==model
}

/** 只计算本轮附加限制；草稿、字数、模型可用性与输入法仍走输入框公共校验。不可用时不降级成其他动作。 */
export function deliveryState(thread:Thread|undefined,run:string|undefined,model:string,level:Level,text:string){
  const external=!!thread?.external&&!!thread.revision
  let inactive:Feedback=''
  if(external)inactive=pair('外部任务请在原 Pi Web 窗口引导或排队。','Use the original Pi Web window to steer or queue messages.')
  else if(thread?.phase==='stopping')inactive=pair('正在停止，未送出的消息会保留。','Stopping. Unsent messages will be kept.')
  else if(!run||thread?.runId!==run||thread.phase!=='running')inactive=pair('运行轮次不可用，请刷新。','Turn unavailable. Refresh to check.')
  const mismatch=thread?.model!==model||thread?.level!==level
  let steer:Feedback=inactive
  if(!inactive){
    if(mismatch)steer=pair('引导须使用当前任务的模型和思考深度。','Steer requires the running model and reasoning level.')
    else if(text.trimStart().startsWith('/'))steer=pair('斜杠指令不能引导，请用“排队”。','Use Follow-up for slash commands.')
    else if(thread?.steering)steer=pair('上一条引导仍待交付。','The previous steer is still pending.')
    else if(!thread?.canSteer)steer=pair('当前任务尚未准备好接收引导。','This turn is not ready for steering yet.')
  }
  const followUp:Feedback=inactive||((thread?.followUps?.length??0)>=8?pair('后续队列已满，请等待或撤回。','Queue full. Wait or recall the queue.'):'')
  const side:Feedback=(!external&&inactive)||(thread?.canSide?'':pair('暂时没有可用于侧聊的会话背景。','No conversation context available yet.'))
  return {external,steer,followUp,side,inactive,mismatch}
}

/** 与 sends 一致：Alt 只切换投递目标，不绕过多行保护；快捷键名称同时适用于 macOS 和其他平台。 */
export function runKeys(ui:InterfaceOptions,text:string,action:InterfaceOptions['shortcut']){
  const modifier=ui.sendKey==='modifier'||ui.sendKey==='multiline'&&text.includes('\n')
  const alt=ui.shortcut===action?'':'Alt+'
  const aria=[...modifier?[]:[`${alt}Enter`],`Control+${alt}Enter`,`Meta+${alt}Enter`].join(' ')
  return {aria,hint:`${modifier?'⌘/Ctrl + ':''}${alt?'⌥/Alt + ':''}Enter`}
}
