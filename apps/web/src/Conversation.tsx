import { memo, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, ChevronRight, LoaderCircle, Wrench } from 'lucide-react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { busy, type Thread } from '../../../packages/protocol'

/** 只渲染普通 Markdown。禁止 HTML 和自动远程图片加载，链接仅允许显式访问 HTTP(S)。 */
const Answer = memo(function Answer({ text }: { text: string }) {
  return <div className="answer"><Markdown skipHtml remarkPlugins={[remarkGfm]} components={{
    img: ({ alt }) => <span>{alt || '图片'}</span>,
    a: ({ href, children }) => href && /^https?:\/\//i.test(href) ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>,
  }}>{text}</Markdown></div>
})

/** 按首次调用聚合连续工具，保留回答与调用的实际顺序。 */
function groupTools(thread: Thread) {
  const items: { role: string; lines: string[] }[] = []
  for (const { role, text } of thread.messages) {
    const previous = items.at(-1)
    if (role === 'tool' && previous?.role === 'tool') previous.lines.push(text)
    else items.push({ role, lines: [text] })
  }
  return items
}

/**
 * 只有接近底部时才跟随流式内容。父级按会话 id 重新挂载组件，离开时记录偏移；
 * 记为底部的会话回来后定位最新消息，不打断正在翻阅历史的会话。
 */
export function Conversation({ thread, positions }: { thread: Thread; positions: Map<string, number> }) {
  const viewport = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const [away, setAway] = useState(false)
  useLayoutEffect(() => {
    const el = viewport.current!
    const saved = positions.get(thread.id)
    follow.current = saved === undefined
    if (saved !== undefined) el.scrollTop = saved
    return () => { if (follow.current) positions.delete(thread.id); else positions.set(thread.id, el.scrollTop) }
  }, [thread.id, positions])
  useLayoutEffect(() => {
    const el = viewport.current!
    if (follow.current) el.scrollTop = el.scrollHeight
  }, [thread])
  return <div className="conversation">
    <div className="scroll" ref={viewport} onScroll={e => {
      const el = e.currentTarget
      follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 52
      setAway(!follow.current)
    }}>
      <article className="column">
        {thread.messages.length >= 200 && <p className="muted">仅显示最近 200 条记录</p>}
        {groupTools(thread).map(({role, lines}, i) => {
          if (role === 'user') return <div className="question" key={i}>{lines[0]}</div>
          if (role === 'tool') return <details className="tools" key={i}><summary><Wrench size={14}/>工具调用 · {lines.length}<ChevronRight size={13}/></summary>{lines.map((line,k) => <div key={k}>{line}</div>)}</details>
          if (role === 'notice') return <p className="notice" key={i}>{lines[0]}</p>
          return <Answer text={lines[0]} key={i}/>
        })}
        {busy(thread.phase) && <div className="activity"><LoaderCircle className="spin" size={15}/>{thread.phase === 'stopping' ? '正在停止…' : '正在处理…'}</div>}
        {thread.phase === 'stopped' && <div className="activity">已停止</div>}
      </article>
    </div>
    {away && <button className="jump" aria-label="跳至最新消息" onClick={() => { const el = viewport.current!; el.scrollTop = el.scrollHeight }}><ArrowDown size={16}/></button>}
  </div>
}
