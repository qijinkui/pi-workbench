import type {Background,Message} from '../../packages/protocol'

/**
 * 展示行与 SDK 消息不是一一对应。工具或提示会拆开一条回答，而失败行又必须能在原会话查看。
 * 用弱引用把同一条完整回答归到最后一行；空值表示流式、未完成或已由末行代表。标记不进入快照、
 * 不暴露给浏览器，历史 LRU 淘汰后也不单独持有正文。未标记的普通历史行按单条完整正文处理。
 */
const groups=new WeakMap<Message,readonly Message[]|null>()

/** 新展示行在 SDK 确认前不可共享；失败、停止或无结束事件时一直保持此状态。 */
export function hold(row:Message){groups.set(row,null)}

/** 历史加载和实时事件共用相同的终止原因判定。一次性确认全部片段，不能让尾段单独通过预算。 */
export function finishText(rows:Message[],reason?:string){
  const last=rows.at(-1)
  if(!last)return
  for(const row of rows)hold(row)
  // 用户行和旧历史可以没有终态。已声明但还在等待、延迟或失败的回答一律不当成可分享正文。
  if(reason!==undefined&&reason!=='stop'&&reason!=='toolUse')return
  if(rows.length===1)groups.delete(last)
  else groups.set(last,rows)
}

/** 从新到旧取完整问答，预算按 UTF-16 码元计算。受理时复制文本值而非可变的消息对象。 */
export function frozenText(rows:Message[]):Background {
  const items:Background['items']=[]
  let remaining=60000,omitted=false
  for(let i=rows.length-1;i>=0;i--){
    const row=rows[i],{role}=row
    if(role!=='user'&&role!=='assistant')continue
    const parts=groups.get(row)
    if(parts===null)continue
    const size=parts?parts.reduce((n,p)=>n+p.text.length,0):row.text.length
    if(items.length===100||size>remaining){omitted=true;break}
    items.push({role,text:parts?parts.map(p=>p.text).join(''):row.text});remaining-=size
  }
  return {items:items.reverse(),omitted}
}
