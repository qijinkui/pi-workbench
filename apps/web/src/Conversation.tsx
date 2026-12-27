import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, ChevronRight, LoaderCircle, Wrench } from 'lucide-react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { busy, type Anchor, type Background, type Page, type Thread, type Message } from '../../../packages/protocol'
import {CodeBlock,MessageActions} from './MessageActions'
import { api } from './state'
import { Usage, summary } from './Usage'
import {useText} from './locale'
import {line} from './feedback'

/** 只渲染普通 Markdown。禁止 HTML 和自动远程图片加载，链接仅允许显式访问 HTTP(S)。
 * 只传递图片的缺省标签，避免订阅整个偏好对象；流式快照即使重建配置也不应重新解析历史回答。
 */
const Answer = memo(function Answer({ text,image }: { text: string;image:string }) {
  return <div className="answer"><Markdown skipHtml remarkPlugins={[remarkGfm]} components={{
    pre:CodeBlock,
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
    {open&&!data&&<small>{failed?text('读取失败，重新展开可重试。','Could not load. Reopen to retry.'):text('正在读取…','Loading…')}</small>}
    {open&&data&&<>
      {data.omitted&&<small>{text('更早的内容未带入。','Earlier messages were not included.')}</small>}
      {data.items.map((item,i)=><p key={i}><strong>{item.role==='user'?text('你','You'):'Pi'}</strong> · <bdi>{item.text}</bdi></p>)}
    </>}
  </details>
}

/** 实际工具状态独立于模型是否正常回复。失败与之后的重测并列保留，不能让最后一条绿色结果遮掉红测。 */
function Executions({rows}:{rows:Message[]}){
  const {text}=useText()
  const labels={waiting:text('待审批','Waiting'),running:text('执行中','Running'),denied:text('未批准','Denied'),stopped:text('已停止','Stopped'),
    ok:text('已执行','Executed'),failed:text('执行失败','Failed'),unknown:text('结果未知','Unknown')}
  const colors:Partial<Record<keyof typeof labels,string>>={ok:'green',failed:'red'}
  return <>{rows.map(({execution:r,text:value},i)=>r&&<div key={i} className="execution" data-result={r.state}>
    <code dir="ltr">{value}</code><small className={colors[r.state]??'muted'}>{r.history&&text('历史记录 · ','Recorded · ')}{labels[r.state]}
      {r.exit!==undefined&&text(` · 退出码 ${r.exit}`,` · Exit code ${r.exit}`)}{r.elapsed!==undefined&&` · ${r.elapsed} ms`}</small>
    {r.tests&&<small>{text(`输出统计：通过 ${r.tests.pass}，失败 ${r.tests.fail}`,`Reported: ${r.tests.pass} passed, ${r.tests.fail} failed`)}</small>}
  </div>)}</>
}

type Actions={insert?:(value:string)=>void;match?:number}
type Row=Message&{index:number}
/** 在折叠和提示重排之前固定消息绝对位置，不能把工具行合并后的数组下标用于搜索定位。 */
function Rows({messages,insert,match}:{messages:Row[]}&Actions) {
  const {text:tr}=useText(),items:Row[][]=[]
  for(const m of messages){
    const last=items.at(-1)
    if(m.role==='tool'&&last?.[0].role==='tool'&&!!last[0].execution===!!m.execution)last.push(m)
    else items.push([m])
  }
  return <>{items.map(group=>{
    const m=group[0],{role,index}=m,value=line(m,tr)
    if(m.execution)return <Executions rows={group} key={index}/>
    if(role==='tool')return <details className="tools" key={index}><summary><Wrench size={14}/>{tr('工具调用','Tool calls')} · {group.length}<ChevronRight size={13}/></summary>{group.map(item=><div key={item.index}>{line(item,tr)}</div>)}</details>
    return <div className={`turn-row row-${role}${match===index?' located':''}`} key={index} data-row={index}>
      {role==='user'&&<div className="question">{value}</div>}
      {role==='notice'&&<p className="notice">{value}</p>}
      {role==='assistant'&&<Answer text={value} image={tr('图片','Image')}/>}
      <MessageActions message={m} insert={insert}/>
    </div>
  })}</>
}

/** 先依照服务端原始行跨度分段，再聚合工具。跨页时只收起当前页的过程，不吞掉错误、待取回输入或最终回答。 */
function Timeline({page,live,...actions}:{page:Page;live:boolean}&Actions) {
  const {ui,text}=useText()
  let start=0
  const rows=[]
  const messages=page.messages.map((m,i)=>({...m,index:page.offset+i}))
  for (const [i,message] of messages.entries()) {
    const m=message.metrics
    if (!m || (live && i===messages.length-1)) continue
    const end=i+Number(!m.answer),from=Math.max(start,end-m.span)
    const process=messages.slice(from,end)
    const alerts=process.filter(line=>line.role==='notice')
    rows.push(<Rows {...actions} key={`leading:${page.offset+i}`} messages={messages.slice(start,from)}/>,
      <details className="process" open={ui.expanded||process.some(m=>m.index===actions.match)} key={`meter:${page.offset+i}`}><summary><ChevronRight size={14}/>{summary(m,text)}</summary>
        <Usage data={m}/>{end-m.span<0 && <small>{text('前面的过程见上一页','Earlier steps on the previous page')}</small>}
        <Rows {...actions} messages={process.filter(line=>line.role!=='notice'&&!line.execution)}/></details>,
      <Executions key={`results:${page.offset+i}`} rows={process}/>,
      <Rows {...actions} key={`end:${page.offset+i}`} messages={[...alerts,...(m.answer?[message]:[])]}/>)
    start=i+1
  }
  return <>{rows}<Rows {...actions} messages={messages.slice(start)}/></>
}

/** 只固定阅读范围，不冻结内容。工具回执、统计和流式回答都会原地更新，页内重叠行以同一来源的最新快照为准。 */
export function livePage(page:Page|undefined,thread:Page):Page {
  if(!page)return thread
  const end=page.offset+page.messages.length
  if(end<=thread.offset||page.offset>=thread.offset+thread.messages.length)return page
  return {offset:page.offset,messages:page.messages.map((m,i)=>thread.messages[page.offset+i-thread.offset]??m)}
}

/**
 * 一次通知可能同时移走整页并结束轮次。top 仅在用户停留于实时窗口且没有手动翻页时传入，
 * 取自换页前最近的滚动事件。固定阅读范围和标记需要补读是两个独立决定，不能互斥。
 */
export function readingChange(last:Pick<Thread,'revision'|'runId'|'offset'>,next:Pick<Thread,'revision'|'runId'|'offset'>,top?:number){
  const same=last.revision===next.revision
  const pin=same&&top!==undefined&&last.offset<next.offset?{from:last.offset,top}:undefined
  return {pin,ended:same&&!!last.runId&&last.runId!==next.runId}
}

/** 只保存页边界、像素偏移和来源版本。非跟随状态的实时窗口也必须有绝对起点，其他线程的正文不缓存。 */
export interface Position { before?:number; from?:number; live?:number; top:number; revision?:string }

/**
 * 只有接近底部时才跟随流式内容。父级按会话 id 重新挂载组件，离开时记录偏移；
 * 记为底部的会话回来后定位最新消息，不打断正在翻阅历史的会话。
 */
export function Conversation({ thread, positions,anchor,insert }: { thread: Thread; positions: Map<string, Position>;anchor?:Anchor;insert?:Actions['insert'] }) {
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
  const restore=useRef<number|undefined>(undefined)
  const latest=useRef(thread)
  const readingTop=useRef(0),refreshOnCommit=useRef(false)
  const [match,highlight]=useState<number>()
  const locate=useRef<number|undefined>(undefined)
  const [outdated,stale]=useState(false)
  /** 用户翻页总能抢占补读。后台补读不得取消在途导航或清除高亮，成功时沿用响应到达时的实际滚动位置。 */
  async function read(before?: number,forward=false,top=0,background=false) {
    if(background&&previous.current)return
    previous.current?.abort();previous.current=null
    refreshOnCommit.current=false
    fail(false);stale(false)
    if(!background&&locate.current===undefined)highlight(undefined)
    if (before===undefined) {follow.current=true;cursor.current=undefined;restore.current=undefined;setAway(false);setPage(undefined);return}
    const c=new AbortController()
    previous.current=c
    try {
      const version=thread.revision?`&revision=${thread.revision}`:''
      const next=await api<Page>(`history/${encodeURIComponent(thread.id)}?${forward?'from':'before'}=${before}${version}`,undefined,c.signal)
      if(!c.signal.aborted){
        follow.current=false;restore.current=background?viewport.current?.scrollTop:top
        // 短尾页必须按起点恢复，否则倒取 200 条会重复上一页的消息。
        cursor.current=forward ? {from:next.offset,top} : {before:next.offset+next.messages.length,top}
        setPage(latest.current===thread?next:livePage(next,latest.current))
      }
    } catch { if(!c.signal.aborted){locate.current=undefined;fail(true)} }
    finally {if(previous.current===c)previous.current=null}
  }
  // 外部文件可能切换分支或被压缩；旧页的绝对游标不能用于新版本。正常底部跟随无需重挂载。
  useLayoutEffect(()=>{
    if (version.current===thread.revision) return
    version.current=thread.revision;refreshOnCommit.current=false
    previous.current?.abort();previous.current=null;restore.current=undefined
    if(match!==undefined||locate.current!==undefined){highlight(undefined);locate.current=undefined;stale(true)}
    if (cursor.current || page) {cursor.current=undefined;follow.current=true;setPage(undefined);setAway(false)}
    fail(false)
  },[thread.revision])
  // 将已看到的回执沉淀到当前页；某行移出实时窗口后，不能再退回最初请求时的 waiting。
  // 阅读实时窗口前部时若窗口起点向前推进，固定之前的 200 行，避免同一 scrollTop 悄然对应另一条消息。
  useLayoutEffect(()=>{
    const last=latest.current;latest.current=thread
    if(last===thread||last.revision!==thread.revision)return
    // 此时新窗口已经替换 DOM，若长回答被移出，浏览器会把 scrollTop 钳到 0。不能再从 DOM 采样旧位置。
    const paused=!page&&!follow.current&&!previous.current
    const {pin,ended}=readingChange(last,thread,paused?readingTop.current:undefined)
    if(ended&&(page||pin||previous.current))refreshOnCommit.current=true
    if(page)setPage(old=>old&&livePage(old,thread))
    else if(pin){
      cursor.current=pin;restore.current=pin.top
      setPage(livePage({offset:last.offset,messages:last.messages},thread))
    }
  },[thread])
  // 等固定页或用户正在翻往的目标页提交后再消费终态；同一次渲染中 setPage 尚不可见。
  // 在途导航优先，补读只发一次；回到最新、切换来源或手动翻页会清除旧意图。
  useLayoutEffect(()=>{
    if(!refreshOnCommit.current||previous.current||!page||!cursor.current)return
    refreshOnCommit.current=false
    if(page.offset>=thread.offset)return
    const {from,before}=cursor.current
    void read(from??before,from!==undefined,0,true)
  },[thread,page])
  const visible=page??thread
  const end=visible.offset+visible.messages.length
  // 命中当前窗口直接定位，保留审批与增量推送。翻页只在页对象切换后滚动，不因正文刷新重复定位。
  useLayoutEffect(()=>{
    if(locate.current===undefined&&restore.current===undefined)return
    if(!page&&(match===undefined||match<thread.offset||match>=end))return
    const el=viewport.current!,index=locate.current,top=restore.current??0
    locate.current=undefined;restore.current=undefined
    const node=index===undefined?null:el.querySelector<HTMLElement>(`[data-row="${index}"]`)
    if(node)el.scrollTop+=node.getBoundingClientRect().top-el.getBoundingClientRect().top-38
    else {el.scrollTop=top;if(index!==undefined)stale(true)}
    readingTop.current=el.scrollTop
  },[page,match])
  useLayoutEffect(() => {
    const el = viewport.current!
    const saved = cursor.current
    follow.current = saved === undefined
    if(anchor&&anchor.revision===thread.revision&&Number.isSafeInteger(anchor.index)&&anchor.index>=0){
      follow.current=false;cursor.current=undefined
      locate.current=anchor.index;highlight(anchor.index)
      if(anchor.index<thread.offset||anchor.index>=thread.offset+thread.messages.length)void read(Math.floor(anchor.index/200)*200,true)
    }else if(anchor){stale(true);follow.current=true;cursor.current=undefined}
    else if (saved?.from!==undefined) void read(saved.from,true,saved.top)
    else if (saved?.before!==undefined) void read(saved.before,false,saved.top)
    else if (saved?.live!==undefined&&saved.live!==thread.offset) void read(saved.live,true,saved.top)
    else if (saved) {cursor.current=undefined;el.scrollTop=saved.top;readingTop.current=el.scrollTop}
    return () => {
      previous.current?.abort()
      if (follow.current && !cursor.current?.before && cursor.current?.from===undefined) positions.delete(thread.id)
      else positions.set(thread.id,{...cursor.current??{live:latest.current.offset},top:el.scrollTop,revision:version.current})
    }
  }, [thread.id, positions])
  useLayoutEffect(() => {
    const el = viewport.current!
    if (!page && follow.current) el.scrollTop = el.scrollHeight
  }, [thread,page])
  const more=end<thread.offset+thread.messages.length
  const next=()=>void read(end,true)
  return <div className="conversation">
    {(outdated||error)&&<small className="reading-warning" role="status">{outdated?text('来源已变化，请重新搜索。','The source changed. Search again.'):text('读取历史失败，请重试','Could not read history. Try again.')}</small>}
    <div className="scroll" ref={viewport} onScroll={e => {
      const el = e.currentTarget
      readingTop.current=el.scrollTop
      follow.current = !page && el.scrollHeight - el.scrollTop - el.clientHeight < 52
      setAway(!follow.current)
    }}>
      <article className="column">
        {(visible.offset>0 || page || error) && <div className="pagination">
          <button type="button" disabled={!visible.offset} onClick={()=>read(visible.offset,false,Number.MAX_SAFE_INTEGER)}>{text('上一页','Previous')}</button>
          <small>{visible.offset+1} – {visible.offset+visible.messages.length}</small>
          {page && <><button type="button" disabled={!more} onClick={next}>{text('下一页','Next')}</button>
            <button type="button" onClick={()=>read()}>{text('最新','Latest')}</button></>}
        </div>}
        {thread.hasBackground&&!visible.offset&&<FrozenContext key={thread.id} id={thread.id}/>}
        <Timeline page={visible} live={!page && !!thread.external} match={match} insert={insert}/>
        {page&&<div className="pagination page-end"><button type="button" onClick={more?next:()=>void read()}>
          {more?text('继续阅读下一页','Continue to next page'):text('回到最新消息','Back to latest')}</button></div>}
        {!page && thread.external && <div className="activity"><LoaderCircle size={15} className="spin"/>Pi Web · {({waiting:text('等待输入','Waiting for input'),subagents:text('子代理运行中','Subagents active'),running:text('运行中','Active')})[thread.external]} · {text('跟随已保存消息，操作请回原窗口','Saved messages only. Use the original window for controls.')}</div>}
        {!page && !thread.waiting && busy(thread.phase) && <div className="activity"><LoaderCircle className="spin" size={15}/>{thread.phase === 'stopping' ? text('正在停止…','Stopping…') : text('正在处理…','Working…')}</div>}
        {!page && thread.phase === 'stopped' && <div className="activity">{text('已停止','Stopped')}</div>}
      </article>
    </div>
    {(away || page) && <button type="button" className="jump" aria-label={text('跳至最新消息','Jump to latest')} onClick={() => { void read(); const el = viewport.current!; el.scrollTop = el.scrollHeight }}><ArrowDown size={16}/></button>}
  </div>
}
