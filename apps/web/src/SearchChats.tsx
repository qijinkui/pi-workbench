import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {CornerDownLeft,MessageSquare,Search} from 'lucide-react'
import type {Anchor,Project,SearchHit,SearchPage,Summary} from '../../../packages/protocol'
import {Modal} from './components'
import {api} from './state'
import {useText} from './locale'

export interface SearchScope { query:string; project:string; body:boolean }
export const allChats:SearchScope={query:'',project:'',body:false}

/** 弹窗只保存当前搜索条件和当前批的可见片段，不把搜索词或命中正文写入导航、草稿或本地存储。 */
export function SearchChats({threads,projects,scope,update,open,close}:{threads:Summary[];projects:Project[];scope:SearchScope;
  update:(value:SearchScope)=>void;open:(thread:Summary,anchor?:Anchor)=>void;close:()=>void}){
  const {text}=useText(),{query,project,body}=scope
  // 冻结打开时的顺序，避免连续流式事件重启磁盘扫描或改变按下回车时的目标。版本变化时会话页拒绝旧定位。
  const [source]=useState(()=>threads.filter(t=>!t.terminal||t.updated>0))
  const [byId]=useState(()=>new Map(source.map(t=>[t.id,t])))
  const [attempt,retry]=useState(0)
  const [active,select]=useState(0),[limit,more]=useState(36),[scan,setScan]=useState<{scope:SearchScope;hits:SearchHit[];skipped:number;done:boolean;failed?:boolean}>()
  // 游标只在整批成功后推进；追加范围不删除已有选项，不重复解析前面的文件。切换条件或关闭弹窗立即丢弃。
  const cursor=useRef<{scope:SearchScope;hits:SearchHit[];skipped:number;offset:number}>(undefined)
  const current=useRef<HTMLButtonElement>(null),field=useRef<HTMLInputElement>(null)
  const name=(id:string)=>projects.find(p=>p.id===id)?.name??''
  const candidates=source.filter(t=>(!project||t.project===project)&&(!body||!t.terminal))
  const term=query.trim().toLowerCase(),searching=body&&!!term
  function change(patch:Partial<SearchScope>){select(0);more(36);update({...scope,...patch});field.current?.focus()}
  useEffect(()=>{
    if(cursor.current?.scope!==scope){cursor.current=undefined;setScan(undefined)}
    if(!searching)return
    const c=new AbortController(),ids=source.filter(t=>!t.terminal&&(!project||project===t.project)).slice(0,limit).map(t=>t.id)
    const start=cursor.current??{scope,hits:[],skipped:0,offset:0}
    setScan({...start,done:false})
    const timer=window.setTimeout(async()=>{
      let part=start
      try{
        while(part.offset<ids.length){
          const batch=ids.slice(part.offset,part.offset+6)
          const next=await api<SearchPage>('search',{ids:batch,query:query.trim()},c.signal)
          if(c.signal.aborted)return
          part={scope,hits:[...part.hits,...next.hits],skipped:part.skipped+next.skipped,offset:part.offset+batch.length}
          cursor.current=part;setScan({...part,done:false})
        }
        setScan({...part,done:true})
      }catch{if(!c.signal.aborted)setScan({...part,done:true,failed:true})}
    },start.offset?0:260)
    return ()=>{clearTimeout(timer);c.abort()}
  },[scope,source,project,searching,query,limit,attempt])
  const result=scan?.scope===scope?scan:undefined
  const rows:{item:Summary;hit?:SearchHit}[]=searching?(result?.hits??[]).map(hit=>({item:byId.get(hit.id)!,hit})):
    candidates.filter(t=>!term||`${t.title} ${name(t.project)}`.toLowerCase().includes(term)).map(item=>({item}))
  const amount=searching?candidates.length:rows.length,shown=rows.slice(0,limit)
  // 仅选中目标变化时主动定位。追加批次不能把已滚到末尾的阅读位置拉回第一行。
  const activeId=shown[active]?.item.id
  useLayoutEffect(()=>{current.current?.scrollIntoView({block:'nearest'})},[activeId,scope])
  function pick(i:number){const row=shown[i];if(row)open(row.item,row.hit&&{index:row.hit.index,revision:row.hit.revision})}
  return <Modal title={text('搜索会话','Search chats')} close={close}>
    <div className="chat-finder"><div className="search"><Search size={16}/><input ref={field} data-initial-focus role="combobox" aria-expanded="true" aria-controls="chat-matches"
      aria-label={text('搜索关键词','Search query')} aria-activedescendant={shown[active]?`chat-option-${active}`:undefined} maxLength={128}
      placeholder={body?text('在可见问答中搜索','Search visible messages'):text('搜索标题或项目','Search titles or projects')} value={query}
      onChange={e=>change({query:e.target.value})} onKeyDown={e=>{
        if(e.nativeEvent.isComposing||e.nativeEvent.keyCode===229||!shown.length)return
        if(e.key==='Enter'){e.preventDefault();if(!e.repeat)pick(active)}
        if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();select((active+(e.key==='ArrowDown'?1:-1)+shown.length)%shown.length)}
      }}/><CornerDownLeft size={14}/></div>
      <div className="scope"><button type="button" aria-pressed={!body} onClick={()=>change({body:false})}>{text('标题','Titles')}</button>
        <button type="button" aria-pressed={body} onClick={()=>change({body:true})}>{text('消息正文','Messages')}</button><span className="spacer"/>
        <select aria-label={text('筛选项目','Filter project')} value={project} onChange={e=>change({project:e.target.value})}><option value="">{text('所有项目','All projects')}</option>
          {projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
      <div className="results" id="chat-matches" role="listbox" aria-label={text('搜索结果','Results')}>{shown.map(({item,hit},i)=><button key={item.id} ref={active===i?current:null} type="button" role="option" aria-selected={active===i}
        id={`chat-option-${i}`} onClick={()=>pick(i)} onFocus={()=>select(i)}><MessageSquare size={15}/><span className="ellipsis">{item.title}</span><small className="ellipsis">{name(item.project)}</small>
        {hit&&<span className="snippet">{hit.role==='user'?text('你','You'):'Pi'} · <bdi>{hit.excerpt}</bdi></span>}</button>)}</div>
      {!shown.length&&!result?.failed&&(!searching||result?.done)&&<p className="empty">{text('没有找到会话','No matching chats')}</p>}
      {!body&&term&&<button type="button" className="chip" onClick={()=>change({body:true})}><Search size={14}/>{text('继续搜索消息正文','Search message text instead')}</button>}
      {searching&&<small role="status">{result?.done?text('每条会话显示最近的匹配。','Latest match per chat.'):text('正在搜索…','Searching…')}
        {!!result?.skipped&&text(` 已跳过 ${result.skipped} 条过大或不可读的会话。`,` Skipped ${result.skipped} large or unavailable chats.`)}
        {result?.failed&&text(' 搜索未完成。',' Search incomplete.')}</small>}
      {/* 失败不冒充无结果。只重试未完成的只读批次，保留已成功的命中、项目和键盘选择。 */}
      {result?.failed&&<button type="button" className="chip" onClick={()=>{retry(n=>n+1);field.current?.focus()}}>{text('重试搜索','Retry search')}</button>}
      {!result?.failed&&limit<amount&&<button type="button" className="chip" disabled={searching&&!result?.done} onClick={()=>more(v=>v+36)}>{text(`查看更多（剩余 ${amount-limit}）`,`Show more (${amount-limit} remaining)`)}</button>}
    </div>
  </Modal>
}
