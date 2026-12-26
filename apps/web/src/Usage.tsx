import type { Metrics } from '../../../packages/protocol'
import {useText} from './locale'
import type {Translate} from './feedback'

/** Pi Web 的折叠行只列过程费用；展开后再区分含最终回答的费用，零估价不等于免费。 */
export function summary(m:Metrics,tr:Translate,fallback=tr('查看用量','View usage')) {
  const parts:string[]=[]
  if (m.messages || m.calls) parts.push(tr(`${m.messages} 条消息`,`${m.messages} message${m.messages===1?'':'s'}`),
    tr(`${m.calls} 次工具调用`,`${m.calls} tool call${m.calls===1?'':'s'}`))
  if (m.durationMs!==undefined) {
    const seconds=Math.floor(m.durationMs/1000),minutes=Math.floor(seconds/60)
    parts.push(tr(`用时 ${minutes?`${minutes} 分 `:''}${seconds%60} 秒`,`took ${minutes?`${minutes}m `:''}${seconds%60}s`))
  }
  if (m.cost>0) parts.push(`$${m.cost.toFixed(4)}`)
  return parts.join(' · ')||fallback
}

/** 用量来自 SDK 消息记录，不保存原始思考或工具输出，不用价格表推算供应商账单。 */
export function Usage({data:m}:{data:Metrics}) {
  const {t,text,locale}=useText()
  return <div className="usage"><span>{summary(m,text,t('usage'))}</span>
    <span>{text('含最终回答','Including final answer')} · {m.totalCost>0?`${m.partialCost?text('部分已知 ','Partial '):''}$${m.totalCost.toFixed(4)}`:text('费用未知','Unknown cost')}</span>
    {m.partialTokens && !(m.input+m.output+m.cacheRead+m.cacheWrite)?<span>{text('Token 与缓存用量未知','Token and cache usage unknown')}</span>:<>
      <span>{m.partialTokens?text('已知 ','Known '):''}Token · {text('输入','Input')} {m.input.toLocaleString(locale)} · {text('输出','Output')} {m.output.toLocaleString(locale)}</span>
      <span>{text('缓存 · 读取','Cache · Read')} {m.cacheRead.toLocaleString(locale)} · {text('写入','Write')} {m.cacheWrite.toLocaleString(locale)}</span></>}
    <small>{text('仅统计当前段可归属的记录，不含已移出上下文的历史。费用为 SDK 估算。','SDK estimates for this segment only. Excludes history removed from context.')}</small></div>
}
