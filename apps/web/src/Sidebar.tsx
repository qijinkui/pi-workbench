import { useMemo, useState } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight, Ellipsis, Folder, FolderOpen, ListFilter, LoaderCircle, Languages, PanelLeft, Pencil, Pi, Pin, PinOff, Plus, Search, Settings, SquarePen } from 'lucide-react'
import { busy, type Snapshot, type Summary } from '../../../packages/protocol'
import { Choice, Modal, Popup } from './components'
import {languageNames,useText} from './locale'

/** 同一语言的列表复用格式化器，不在每次流式更新时逐条创建 Intl 实例。 */
function elapsed(ms:number,clock:Intl.RelativeTimeFormat) {
  const min=Math.floor(Math.max(0,Date.now()-ms)/60000)
  return min<1?clock.format(0,'second'):min<60?clock.format(-min,'minute'):min<1440?clock.format(-Math.floor(min/60),'hour'):clock.format(-Math.floor(min/1440),'day')
}

type Navigation = { id?: string; project: string }
interface Props {
  data: Snapshot; active: Navigation; open: (target: Navigation) => void
  back?: () => void; next?: () => void; collapse: () => void; search: () => void; preferences: () => void; language: () => void
  drafts: number; listDrafts: () => void; skills: () => void
  resize: (x: number) => void; pins: string[]; toggle: (id: string) => void; rename: (id: string, name: string) => void
}

/** 项目折叠、运行筛选和置顶只影响导航视图，不改变底层会话或执行顺序。 */
export function Sidebar({ data, active, open, back, next, collapse, search, preferences, language, resize, pins, toggle, rename, drafts, listDrafts, skills }: Props) {
  const {t,text,locale}=useText()
  const clock=useMemo(()=>new Intl.RelativeTimeFormat(locale,{numeric:'auto',style:'narrow'}),[locale])
  const [folded, fold] = useState<string[]>([])
  const [running, filter] = useState(false)
  const [editing, edit] = useState<Summary>()
  const activeCount=data.threads.filter(t=>busy(t.phase)||t.external).length
  const visible = data.threads.filter(t => (!t.terminal || t.updated>0) && (!running || busy(t.phase) || t.external))
  const pinned = visible.filter(t => pins.includes(t.id))
  function row(t: Summary) {
    return <div className={`thread row ${t.id===active.id?'active':''}`} key={t.id}>
      <button className="thread-link" onClick={() => open(t)} title={t.title} aria-current={active.id===t.id?'page':undefined}>
        <span className="ellipsis">{pins.includes(t.id) && <small>{data.projects.find(p=>p.id===t.project)?.name} · </small>}{t.side?<small>{text('侧聊','Side chat')} · </small>:t.forked && <small>{text('副本','Copy')} · </small>}{t.title}</span>
        {t.external ? <small className="live" title={text('由 Pi Web 管理，工作台只读跟随','Managed by Pi Web · read only')}>{t.external==='waiting'?text('待输入','Waiting'):t.external==='subagents'?text('子代理','Subagents'):text('Pi 运行中','Pi active')}</small> : t.waiting ? <small className="waiting">{text('待审批','Approval')}</small> : busy(t.phase) ? <LoaderCircle size={13} className="spin"/> : t.phase==='failed' ? <span className="red">!</span> : <time>{elapsed(t.updated,clock)}</time>}
      </button>
      <Popup label={`${text('管理','Manage')} ${t.title}`} className="icon manage" align="end" trigger={<Ellipsis size={15}/>}>
        <Choice onPick={() => toggle(t.id)}>{pins.includes(t.id)? <><PinOff size={14}/>{text('取消置顶','Unpin')}</>:<><Pin size={14}/>{text('置顶','Pin')}</>}</Choice>
        <Choice onPick={() => edit(t)}><Pencil size={14}/>{text('重命名','Rename')}</Choice>
      </Popup>
    </div>
  }
  return <aside className="sidebar" aria-label={text('侧边栏','Sidebar')}>
    <header className="rail"><button className="icon" aria-label={text('收起侧边栏','Collapse sidebar')} onClick={collapse}><PanelLeft size={17}/></button>
      <span className="spacer"/><button className="icon" disabled={!back} aria-label={text('返回','Back')} onClick={back}><ChevronLeft size={17}/></button>
      <button className="icon" disabled={!next} aria-label={text('前进','Forward')} onClick={next}><ChevronRight size={17}/></button></header>
    <div className="brand"><Pi size={19} strokeWidth={2.4}/>Pi Workbench{data.demo ? <small>{t('demo')}</small> : <small title={data.sync?.bridge==='connected'?text('已连接本机 Pi Web 运行状态','Connected to Pi Web'):text('同步 Pi 会话文件','Syncing saved Pi chats')}>{data.sync?.bridge==='connected'?text('Pi 已连接','Pi connected'):text('本机 Pi','Local Pi')}</small>}</div>
    <button className="row action" onClick={() => open({project:active.project})}><SquarePen/>{t('newChat')}<kbd>⌘ N</kbd></button>
    <button className="row action" onClick={search}><Search/>{t('search')}<kbd>⌘ K</kbd></button>
    <button className="row action" onClick={skills}><Folder size={16}/>{t('skills')}</button>
    {drafts>0 && <button className="row action" onClick={listDrafts}><Pencil size={16}/>{t('draft')}<span className="spacer"/><small>{drafts}</small></button>}
    <nav>
      {!!pinned.length && <><div className="section-label"><Pin size={12}/>{text('置顶','Pinned')}</div>{pinned.map(row)}</>}
      <div className="section-label">{t('projects')}<span className="spacer"/>
        {activeCount>0 && <button className="active-count" aria-pressed={running} onClick={()=>filter(!running)}>{activeCount} {text('运行中','active')}</button>}
        <Popup align="end" label={text('筛选会话','Filter chats')} className={`icon ${running?'active':''}`} trigger={<ListFilter size={15}/>}>
          <Choice checked={!running} onPick={() => filter(false)}>{text('所有会话','All chats')}</Choice>
          <Choice checked={running} onPick={() => filter(true)}>{text('正在运行','Active')}</Choice>
        </Popup>
      </div>
      {running && !visible.length && <p className="empty">{data.sync?.bridge==='unavailable'?text('未连接 Pi Web，无法确认外部运行状态','Pi Web offline. External status unknown.'):text('没有正在运行的会话','No active chats')}</p>}
      {data.projects.map(p => {
        const closed = folded.includes(p.id)
        const items = visible.filter(t => t.project===p.id && !pins.includes(t.id))
        if (running && !items.length) return null
        return <section key={p.id}>
          <div className="row folder"><button aria-expanded={!closed} onClick={() => fold(closed ? folded.filter(id => id!==p.id) : [...folded,p.id])}>
            {closed ? <Folder size={16}/> : <FolderOpen size={16}/>}<span className="ellipsis">{p.name}</span>{!closed && <ChevronDown size={12}/>}</button>
            <button className="icon" aria-label={text(`在 ${p.name} 新建对话`,`New chat in ${p.name}`)} onClick={() => open({project:p.id})}><Plus size={16}/></button>
          </div>
          {!closed && items.map(row)}
        </section>
      })}
    </nav>
    <footer><button className="row action" onClick={preferences}><Settings/>{t('settings')}<kbd>⌘ ,</kbd></button>
      <button className="chip language-entry" title={t('language')} aria-label={`${t('language')} · ${languageNames[locale]}`} onClick={language}><Languages size={15}/>{languageNames[locale]}</button></footer>
    <div className="grip" role="separator" aria-label={text('调整侧边栏','Resize sidebar')} aria-orientation="vertical"
      onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)}
      onPointerMove={e => { if(e.currentTarget.hasPointerCapture(e.pointerId)) resize(document.dir==='rtl'?innerWidth-e.clientX:e.clientX) }}/>
    {editing && <Modal title={text('重命名会话','Rename chat')} close={() => edit(undefined)}><form onSubmit={event => {
      event.preventDefault()
      const name=String(new FormData(event.currentTarget).get('name')).trim()
      if (name) { rename(editing.id,name); edit(undefined) }
    }}><input name="name" defaultValue={editing.title} maxLength={80} aria-label={text('会话名称','Chat title')} required/>
      <p className="muted">{text('在当前标签页中保存，不修改 Pi 原始记录。','Only in this tab. The Pi record is unchanged.')}</p><button className="primary">{text('保存','Save')}</button></form></Modal>}
  </aside>
}
