import { useEffect, useRef, useState } from 'react'
import { ArrowUp, Square, SquareTerminal } from 'lucide-react'
import { busy, type Thread } from '../../../packages/protocol'
import { api } from './state'

/**
 * 独立的单次命令输入区。发起请求只生成审批，不执行命令；不把命令作为普通消息发给模型。
 * 命令和输出可能含敏感数据，不进入会话草稿、Markdown 或持久化存储。离开页面不取消进程。
 */
export function Terminal({thread,stop,refresh}:{thread:Thread;stop:()=>void;refresh:()=>void}) {
  const [text,setText]=useState('')
  const [pending,setPending]=useState(false)
  const [problem,warn]=useState('')
  const requestId=useRef('')
  const log=useRef<HTMLDivElement>(null)
  const follow=useRef(true)
  const running=busy(thread.phase)
  useEffect(()=>{
    if (follow.current && log.current) log.current.scrollTop=log.current.scrollHeight
  },[thread])
  async function submit() {
    if(running||pending||!text.trim())return
    setPending(true);warn('')
    try {
      await api(`terminal/${encodeURIComponent(thread.id)}`,{text,requestId:requestId.current})
      follow.current=true;setText('')
    } catch(e) {warn(`${(e as Error).message}。请核对当前命令；重复提交相同请求不会重复执行。`)}
    finally {setPending(false);refresh()}
  }
  return <>
    <div className="terminal-log" ref={log} onScroll={e=>{
      const el=e.currentTarget;follow.current=el.scrollHeight-el.clientHeight-el.scrollTop<48
    }}>
      <div className="column">
        <small>每次从项目目录启动新的 Bash，最长 120 秒。输出仅保留最近一次，不发送给模型。</small>
        {thread.messages.map(({role,text},i)=><pre key={i} className={role==='notice'?'red':role==='status'?'green':''}>{role==='user'?'$ ':''}{text}</pre>)}
        {running && <small>{thread.waiting?'等待确认…':thread.phase==='stopping'?'正在停止…':'正在运行…'}</small>}
        {thread.phase==='stopped' && <small>命令已停止</small>}
      </div>
    </div>
    <div className="terminal-input column">
      {problem && <div role="alert" className="notice">{problem}</div>}
      <form onSubmit={e=>{e.preventDefault();void submit()}}>
        <SquareTerminal size={17}/>
        <input aria-label="本地命令" placeholder="输入命令，回车后逐次审批" autoComplete="off" spellCheck={false}
          value={text} maxLength={8192} readOnly={pending||running} onChange={e=>{setText(e.target.value);requestId.current=crypto.randomUUID();warn('')}}
          onKeyDown={e=>{if(e.key==='Enter' && (e.repeat||e.nativeEvent.isComposing||e.nativeEvent.keyCode===229))e.preventDefault()}}/>
        {running?<button type="button" className="send" aria-label="停止命令" disabled={thread.phase==='stopping'} onClick={stop}><Square size={12} fill="currentColor"/></button>:
          <button className="send" aria-label="请求运行" disabled={pending||!text.trim()}><ArrowUp size={17}/></button>}
      </form>
    </div>
  </>
}
