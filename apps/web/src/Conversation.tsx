import { memo, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, ChevronRight, LoaderCircle, Wrench } from 'lucide-react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { busy, type Page, type Thread } from '../../../packages/protocol'
import { api } from './state'

/** 只渲染普通 Markdown。禁止 HTML 和自动远程图片加载，链接仅允许显式访问 HTTP(S)。 */
const Answer = memo(function Answer({ text }: { text: string }) {
  return <div className="answer"><Markdown skipHtml remarkPlugins={[remarkGfm]} components={{
    img: ({ alt }) => <span>{alt || '图片'}</span>,
    a: ({ href, children }) => href && /^https?:\/\//i.test(href) ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>,
  }}>{text}</Markdown></div>
})

/** 按首次调用聚合连续工具，保留回答与调用的实际顺序。 */
function groupTools(thread: Page) {
  const items: { role: string; lines: string[] }[] = []
  for (const { role, text } of thread.messages) {
    const previous = items.at(-1)
    if (role === 'tool' && previous?.role === 'tool') previous.lines.push(text)
    else items.push({ role, lines: [text] })
  }
  return items
}

/** 线程切走时只保存绝对页尾与页内像素位置，不在浏览器缓存其他线程的消息正文。 */
export interface Position { before?:number; from?:number; top:number; revision?:string }

/**
 * 只有接近底部时才跟随流式内容。父级按会话 id 重新挂载组件，离开时记录偏移；
 * 记为底部的会话回来后定位最新消息，不打断正在翻阅历史的会话。
 */
export function Conversation({ thread, positions }: { thread: Thread; positions: Map<string, Position> }) {
  const viewport = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const [away, setAway] = useState(false)
  const [page,setPage]=useState<Page>()
  const [error,fail]=useState('')
  const previous=useRef<AbortController | null>(null)
  const savedPosition=positions.get(thread.id)
  const version=useRef(thread.revision)
  const cursor=useRef<Position | undefined>(thread.revision===savedPosition?.revision ? savedPosition : undefined)
  const restore=useRef(0)
  // 回看只渲染一页。增量到达时页边界不变，不把用户拖回最新一条。
  async function read(before?: number,forward=false,top=0) {
    previous.current?.abort()
    const c=new AbortController()
    previous.current=c
    fail('')
    if (before===undefined) {follow.current=true;cursor.current=undefined;setAway(false);setPage(undefined);return}
    try {
      const version=thread.revision?`&revision=${thread.revision}`:''
      const next=await api<Page>(`history/${encodeURIComponent(thread.id)}?${forward?'from':'before'}=${before}${version}`,undefined,c.signal)
      if(!c.signal.aborted){
        follow.current=false;restore.current=top
        // 短尾页必须按起点恢复，否则倒取 200 条会重复上一页的消息。
        cursor.current=forward ? {from:next.offset,top} : {before:next.offset+next.messages.length,top}
        setPage(next)
      }
    } catch { if(!c.signal.aborted)fail('读取历史失败，请重试') }
  }
  // 外部文件可能切换分支或被压缩；旧页的绝对游标不能用于新版本。正常底部跟随无需重挂载。
  useLayoutEffect(()=>{
    if (version.current===thread.revision) return
    version.current=thread.revision
    previous.current?.abort()
    if (cursor.current || page) {cursor.current=undefined;follow.current=true;setPage(undefined);setAway(false)}
    fail('')
  },[thread.revision])
  const visible=page??thread
  const end=visible.offset+visible.messages.length
  useLayoutEffect(()=>{if(page)viewport.current!.scrollTop=restore.current},[page])
  useLayoutEffect(() => {
    const el = viewport.current!
    const saved = cursor.current
    follow.current = saved === undefined
    if (saved?.from!==undefined) void read(saved.from,true,saved.top)
    else if (saved?.before!==undefined) void read(saved.before,false,saved.top)
    else if (saved) el.scrollTop = saved.top
    return () => {
      previous.current?.abort()
      if (follow.current && !cursor.current?.before && cursor.current?.from===undefined) positions.delete(thread.id)
      else positions.set(thread.id,{...cursor.current,top:el.scrollTop,revision:version.current})
    }
  }, [thread.id, positions])
  useLayoutEffect(() => {
    const el = viewport.current!
    if (!page && follow.current) el.scrollTop = el.scrollHeight
  }, [thread,page])
  return <div className="conversation">
    <div className="scroll" ref={viewport} onScroll={e => {
      const el = e.currentTarget
      follow.current = !page && el.scrollHeight - el.scrollTop - el.clientHeight < 52
      setAway(!follow.current)
    }}>
      <article className="column">
        {(visible.offset>0 || page) && <div className="pagination">
          <button disabled={!visible.offset} onClick={()=>read(visible.offset)}>上一页</button>
          <small>{visible.offset+1} – {visible.offset+visible.messages.length}</small>
          {page && <><button disabled={end>=thread.offset+thread.messages.length} onClick={()=>read(end===thread.offset ? undefined : end,true)}>下一页</button>
            <button onClick={()=>read()}>最新</button></>}
          {error && <small>{error}</small>}
        </div>}
        {groupTools(visible).map(({role, lines}, i) => {
          if (role === 'user') return <div className="question" key={i}>{lines[0]}</div>
          if (role === 'tool') return <details className="tools" key={i}><summary><Wrench size={14}/>工具调用 · {lines.length}<ChevronRight size={13}/></summary>{lines.map((line,k) => <div key={k}>{line}</div>)}</details>
          if (role === 'notice') return <p className="notice" key={i}>{lines[0]}</p>
          return <Answer text={lines[0]} key={i}/>
        })}
        {!page && thread.external && <div className="activity"><LoaderCircle size={15} className="spin"/>{thread.external==='waiting'?'Pi Web 等待输入':thread.external==='subagents'?'Pi Web 子代理运行中':'Pi Web 运行中'} · 跟随已保存消息，操作请回原窗口</div>}
        {!page && !thread.waiting && busy(thread.phase) && <div className="activity"><LoaderCircle className="spin" size={15}/>{thread.phase === 'stopping' ? '正在停止…' : '正在处理…'}</div>}
        {!page && thread.phase === 'stopped' && <div className="activity">已停止</div>}
      </article>
    </div>
    {(away || page) && <button className="jump" aria-label="跳至最新消息" onClick={() => { void read(); const el = viewport.current!; el.scrollTop = el.scrollHeight }}><ArrowDown size={16}/></button>}
  </div>
}
