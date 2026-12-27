import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, ChevronRight, LoaderCircle, Wrench } from 'lucide-react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { busy, type Background, type Page, type Thread, type Message } from '../../../packages/protocol'
import { api } from './state'
import { Usage, summary } from './Usage'
import {useText} from './locale'
import {line} from './feedback'

/** 只渲染普通 Markdown。禁止 HTML 和自动远程图片加载，链接仅允许显式访问 HTTP(S)。
 * 只传递图片的缺省标签，避免订阅整个偏好对象；流式快照即使重建配置也不应重新解析历史回答。
 */
const Answer = memo(function Answer({ text,image }: { text: string;image:string }) {
  return <div className="answer"><Markdown skipHtml remarkPlugins={[remarkGfm]} components={{
    img: ({ alt }) => <span>{alt || image}</span>,
    a: ({ href, children }) => href && /^https?:\/\//i.test(href) ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>,
  }}>{text}</Markdown></div>
})

/** 仅点开展示时读取本侧聊的不可变背景。切线程、收起或卸载即取消，不能从现有父线程补写背景。 */
function FrozenContext({id}:{id:string}) {
  const {text}=useText()
  const [open,toggle]=useState(false),[data,set]=useState<Background>(),[failed,fail]=useState(false)
  useEffect(()=>{
    if(!open||data)return
    const controller=new AbortController()
    fail(false)
    void api<Background>(`background/${encodeURIComponent(id)}`,undefined,controller.signal)
      .then(value=>{if(!controller.signal.aborted)set(value)})
      .catch(()=>{if(!controller.signal.aborted)fail(true)})
    return ()=>controller.abort()
  },[open,id,data])
  return <details className="frozen-context" onToggle={e=>toggle(e.currentTarget.open)}>
    <summary><ChevronRight size={14}/>{text('查看侧聊开始时的背景','View context at the start of this side chat')}</summary>
    {open&&(!data?<small>{failed?text('读取失败，重新展开可重试。','Could not load. Reopen to retry.'):text('正在读取…','Loading…')}</small>:<>
      {data.omitted&&<small>{text('更早的内容未带入。','Earlier messages were not included.')}</small>}
      {data.items.map((item,i)=><p key={i}><strong>{item.role==='user'?text('你','You'):'Pi'}</strong> · <bdi>{item.text}</bdi></p>)}
    </>)}
  </details>
}

/** 按首次调用聚合连续工具，保留回答与调用的实际顺序。 */
function Rows({messages}:{messages:Message[]}) {
  const {text:tr}=useText()
  const items: { role: string; lines: string[] }[] = []
  for (const message of messages) {
    const {role}=message,text=line(message,tr)
    const previous = items.at(-1)
    if (role === 'tool' && previous?.role === 'tool') previous.lines.push(text)
    else items.push({ role, lines: [text] })
  }
  return <>{items.map(({role,lines},i)=>{
    if (role==='user') return <div className="question" key={i}>{lines[0]}</div>
    if (role==='tool') return <details className="tools" key={i}><summary><Wrench size={14}/>{tr('工具调用','Tool calls')} · {lines.length}<ChevronRight size={13}/></summary>{lines.map((line,k)=><div key={k}>{line}</div>)}</details>
    if (role==='notice') return <p className="notice" key={i}>{lines[0]}</p>
    return <Answer text={lines[0]} image={tr('图片','Image')} key={i}/>
  })}</>
}

/** 先依照服务端原始行跨度分段，再聚合工具。跨页时只收起当前页的过程，不吞掉错误、待取回输入或最终回答。 */
function Timeline({page,live}:{page:Page;live:boolean}) {
  const {ui,text}=useText()
  let start=0
  const rows=[]
  const messages=page.messages
  for (const [i,message] of messages.entries()) {
    const m=message.metrics
    if (!m || (live && i===messages.length-1)) continue
    const end=i+Number(!m.answer),from=Math.max(start,end-m.span)
    const process=messages.slice(from,end)
    const alerts=process.filter(line=>line.role==='notice')
    rows.push(<Rows key={`leading:${page.offset+i}`} messages={messages.slice(start,from)}/>,
      <details className="process" open={ui.expanded} key={`meter:${page.offset+i}`}><summary><ChevronRight size={14}/>{summary(m,text)}</summary>
        <Usage data={m}/>{end-m.span<0 && <small>{text('前面的过程见上一页','Earlier steps on the previous page')}</small>}
        <Rows messages={process.filter(line=>line.role!=='notice')}/></details>,
      <Rows key={`end:${page.offset+i}`} messages={[...alerts,...(m.answer?[message]:[])]}/>)
    start=i+1
  }
  return <>{rows}<Rows messages={messages.slice(start)}/></>
}

/** 线程切走时只保存绝对页尾与页内像素位置，不在浏览器缓存其他线程的消息正文。 */
export interface Position { before?:number; from?:number; top:number; revision?:string }

/**
 * 只有接近底部时才跟随流式内容。父级按会话 id 重新挂载组件，离开时记录偏移；
 * 记为底部的会话回来后定位最新消息，不打断正在翻阅历史的会话。
 */
export function Conversation({ thread, positions }: { thread: Thread; positions: Map<string, Position> }) {
  const {text}=useText()
  const viewport = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const [away, setAway] = useState(false)
  const [page,setPage]=useState<Page>()
  const [error,fail]=useState(false)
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
    fail(false)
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
    } catch { if(!c.signal.aborted)fail(true) }
  }
  // 外部文件可能切换分支或被压缩；旧页的绝对游标不能用于新版本。正常底部跟随无需重挂载。
  useLayoutEffect(()=>{
    if (version.current===thread.revision) return
    version.current=thread.revision
    previous.current?.abort()
    if (cursor.current || page) {cursor.current=undefined;follow.current=true;setPage(undefined);setAway(false)}
    fail(false)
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
          <button disabled={!visible.offset} onClick={()=>read(visible.offset)}>{text('上一页','Previous')}</button>
          <small>{visible.offset+1} – {visible.offset+visible.messages.length}</small>
          {page && <><button disabled={end>=thread.offset+thread.messages.length} onClick={()=>read(end===thread.offset ? undefined : end,true)}>{text('下一页','Next')}</button>
            <button onClick={()=>read()}>{text('最新','Latest')}</button></>}
          {error && <small>{text('读取历史失败，请重试','Could not read history. Try again.')}</small>}
        </div>}
        {thread.hasBackground&&!visible.offset&&<FrozenContext key={thread.id} id={thread.id}/>}
        <Timeline page={visible} live={!page && !!thread.external}/>
        {!page && thread.external && <div className="activity"><LoaderCircle size={15} className="spin"/>Pi Web · {thread.external==='waiting'?text('等待输入','Waiting for input'):thread.external==='subagents'?text('子代理运行中','Subagents active'):text('运行中','Active')} · {text('跟随已保存消息，操作请回原窗口','Saved messages only. Use the original window for controls.')}</div>}
        {!page && !thread.waiting && busy(thread.phase) && <div className="activity"><LoaderCircle className="spin" size={15}/>{thread.phase === 'stopping' ? text('正在停止…','Stopping…') : text('正在处理…','Working…')}</div>}
        {!page && thread.phase === 'stopped' && <div className="activity">{text('已停止','Stopped')}</div>}
      </article>
    </div>
    {(away || page) && <button className="jump" aria-label={text('跳至最新消息','Jump to latest')} onClick={() => { void read(); const el = viewport.current!; el.scrollTop = el.scrollHeight }}><ArrowDown size={16}/></button>}
  </div>
}
