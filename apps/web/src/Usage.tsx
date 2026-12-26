import type { Metrics } from '../../../packages/protocol'

/** Pi Web 的折叠行只列过程费用；展开后再区分含最终回答的费用，零估价不等于免费。 */
export function summary(m:Metrics) {
  const parts:string[]=[]
  if (m.messages || m.calls) parts.push(`${m.messages} messages`,`${m.calls} tool calls`)
  if (m.durationMs!==undefined) {
    const seconds=Math.floor(m.durationMs/1000)
    parts.push(`took ${seconds>=60?`${Math.floor(seconds/60)}m `:''}${seconds%60}s`)
  }
  if (m.cost>0) parts.push(`$${m.cost.toFixed(4)}`)
  return parts.join(' · ')||'查看用量'
}

/** 用量来自 SDK 消息记录，不保存原始思考或工具输出，不用价格表推算供应商账单。 */
export function Usage({data:m}:{data:Metrics}) {
  return <div className="usage"><span>{summary(m)}</span>
    <span>含最终回答 · {m.totalCost>0?`${m.partialCost?'部分已知 ':''}$${m.totalCost.toFixed(4)}`:'费用未知'}</span>
    {m.partialTokens && !(m.input+m.output+m.cacheRead+m.cacheWrite)?<span>Token 与缓存用量未知</span>:<>
      <span>{m.partialTokens?'已知 ':''}Token · 输入 {m.input.toLocaleString()} · 输出 {m.output.toLocaleString()}</span>
      <span>缓存 · 读取 {m.cacheRead.toLocaleString()} · 写入 {m.cacheWrite.toLocaleString()}</span></>}
    <small>仅统计当前段可归属的记录，不含已移出上下文的历史。费用为 SDK 估算。</small></div>
}
