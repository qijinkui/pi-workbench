import { useState } from 'react'
import { ShieldQuestion } from 'lucide-react'
import type { Thread } from '../../../packages/protocol'
import { api } from './state'

/**
 * 只提交卡片所属线程、轮次和随机审批 ID。拒绝不等于停止任务；停止也不会隐式批准。
 * 展示完整 JSON 而非摘要，命令、文件路径、修改前后内容均可核对，避免只显示第一行命令。
 */
export function Approval({ thread, refresh, demo }: {thread:Thread; refresh:()=>void; demo:boolean}) {
  const [pending,setPending]=useState(false)
  const [error,fail]=useState('')
  const ticket=thread.approval!
  async function decide(allow:boolean) {
    if (pending) return
    setPending(true)
    try { await api(`approval/${encodeURIComponent(thread.id)}/${thread.runId}/${ticket.id}`,{allow}) }
    catch { fail('审批结果未确认，请先刷新核对。') }
    finally { refresh(); setPending(false) }
  }
  return <section className="approval column" aria-label="操作审批">
    <strong><ShieldQuestion size={16}/>允许这次 {ticket.name} 操作？</strong>
    {ticket.escaped && <p className="notice">参数包含不可见或方向控制字符，已显示为 Unicode 转义。请仔细核对。</p>}
    <pre dir="ltr">{ticket.params}</pre>
    <small>{demo?'演示操作，不读写实际文件。':'操作以当前系统用户执行，不限于项目目录。请检查完整参数；两分钟未确认将拒绝。'}</small>
    {error && <div role="alert" className="notice">{error}</div>}
    <footer><button disabled={pending} className="secondary" onClick={()=>decide(false)}>拒绝</button>
      <button className="primary" disabled={pending} onClick={()=>decide(true)}>仅允许这次</button></footer>
  </section>
}
