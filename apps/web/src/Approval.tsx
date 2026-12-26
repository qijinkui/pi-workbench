import { useState } from 'react'
import { ShieldQuestion } from 'lucide-react'
import type { Thread } from '../../../packages/protocol'
import { api } from './state'
import {useText} from './locale'

/**
 * 只提交卡片所属线程、轮次和随机审批 ID。拒绝不等于停止任务；停止也不会隐式批准。
 * 展示完整 JSON 而非摘要，命令、文件路径、修改前后内容均可核对，避免只显示第一行命令。
 */
export function Approval({ thread, refresh, demo }: {thread:Thread; refresh:()=>void; demo:boolean}) {
  const [pending,setPending]=useState(false)
  const [error,fail]=useState(false)
  const {t,text}=useText()
  const ticket=thread.approval!
  // 固定的演示和终端前缀来自工作台；工具标识、MCP 操作名及完整授权参数不翻译。
  const name=thread.terminal&&ticket.name==='终端 · bash'?`${t('terminal')} · bash`:
    demo&&ticket.name==='演示 · read'?text('演示 · read','Demo · read'):ticket.name
  async function decide(allow:boolean) {
    if (pending) return
    setPending(true)
    try { await api(`approval/${encodeURIComponent(thread.id)}/${thread.runId}/${ticket.id}`,{allow}) }
    catch { fail(true) }
    finally { refresh(); setPending(false) }
  }
  return <section className="approval column" aria-label={t('attention')}>
    <strong><ShieldQuestion size={16}/>{text(`允许这次 ${name} 操作？`,`Allow this ${name} operation?`)}</strong>
    {ticket.escaped && <p className="notice">{text('参数包含不可见或方向控制字符，已显示为 Unicode 转义。请仔细核对。','Invisible or bidirectional controls are shown as Unicode escapes. Check the arguments carefully.')}</p>}
    <pre dir="ltr">{ticket.params}</pre>
    <small>{demo?t('demo'):text('操作以当前系统用户执行，不限于项目目录。请检查完整参数；两分钟未确认将拒绝。','Runs as your system user, not confined to the project. Check all parameters. Expires in two minutes.')}</small>
    {error && <div role="alert" className="notice">{text('审批结果未确认，请先刷新核对。','Approval unconfirmed. Refresh and check the task first.')}</div>}
    <footer><button disabled={pending} className="secondary" onClick={()=>decide(false)}>{t('deny')}</button>
      <button className="primary" disabled={pending} onClick={()=>decide(true)}>{t('allow')}</button></footer>
  </section>
}
