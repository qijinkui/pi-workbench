import { useEffect, useRef, useState } from 'react'
import { ArrowUp, Square, SquareTerminal } from 'lucide-react'
import { busy, type Thread } from '../../../packages/protocol'
import { api } from './state'
import {useText} from './locale'
import {failure,line,type Feedback} from './feedback'

/**
 * 独立的单次命令输入区。发起请求只生成审批，不执行命令；不把命令作为普通消息发给模型。
 * 命令和输出可能含敏感数据，不进入会话草稿、Markdown 或持久化存储。离开页面不取消进程。
 */
export function Terminal({thread,stop,refresh}:{thread:Thread;stop:()=>void;refresh:()=>void}) {
  const [text,setText]=useState('')
  const [pending,setPending]=useState(false)
  const {text:tr,show}=useText()
  const [problem,warn]=useState<Feedback>('')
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
    } catch(e) {warn(failure(e,'请核对当前命令；重复提交相同请求不会重复执行。','Check the current command. Resubmitting the same request will not run it twice.'))}
    finally {setPending(false);refresh()}
  }
  return <>
    <div className="terminal-log" ref={log} onScroll={e=>{
      const el=e.currentTarget;follow.current=el.scrollHeight-el.clientHeight-el.scrollTop<48
    }}>
      <div className="column">
        <small>{tr('每次从项目目录启动新的 Bash，最长 120 秒。输出仅保留最近一次，不发送给模型。','Each command runs in a new Bash process in the project directory for up to 120 seconds. Only the latest output is kept. Nothing is sent to the model.')}</small>
        {thread.messages.map((m,i)=><pre key={i} className={m.role==='notice'?'red':m.role==='status'?'green':''}>{m.role==='user'?'$ ':''}{line(m,tr)}</pre>)}
        {running && <small>{thread.waiting?tr('等待确认…','Waiting for approval…'):thread.phase==='stopping'?tr('正在停止…','Stopping…'):tr('正在运行…','Running…')}</small>}
        {thread.phase==='stopped' && <small>{tr('命令已停止','Command stopped')}</small>}
      </div>
    </div>
    <div className="terminal-input column">
      {problem && <div role="alert" className="notice">{show(problem)}</div>}
      <form onSubmit={e=>{e.preventDefault();void submit()}}>
        <SquareTerminal size={17}/>
        <input aria-label={tr('本地命令','Local command')} placeholder={tr('输入命令，回车后逐次审批','Enter a command, then press Enter to request approval')} autoComplete="off" spellCheck={false}
          value={text} maxLength={8192} readOnly={pending||running} onChange={e=>{setText(e.target.value);requestId.current=crypto.randomUUID();warn('')}}
          onKeyDown={e=>{if(e.key==='Enter' && (e.repeat||e.nativeEvent.isComposing||e.nativeEvent.keyCode===229))e.preventDefault()}}/>
        {running?<button type="button" className="send" aria-label={tr('停止命令','Stop command')} disabled={thread.phase==='stopping'} onClick={stop}><Square size={12} fill="currentColor"/></button>:
          <button className="send" aria-label={tr('请求运行','Request approval')} disabled={pending||!text.trim()}><ArrowUp size={17}/></button>}
      </form>
    </div>
  </>
}
