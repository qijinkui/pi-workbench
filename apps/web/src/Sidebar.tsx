import { useState } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight, Ellipsis, Folder, FolderOpen, ListFilter, LoaderCircle, PanelLeft, Pencil, Pi, Pin, PinOff, Plus, Search, Settings, SquarePen } from 'lucide-react'
import { busy, type Snapshot, type Summary } from '../../../packages/protocol'
import { Choice, Modal, Popup } from './components'

function elapsed(ms: number) {
  const min = Math.floor(Math.max(0,Date.now() - ms) / 60000)
  return min < 1 ? '刚刚' : min < 60 ? min+'分' : min < 1440 ? Math.floor(min/60)+'时' : Math.floor(min/1440)+'天'
}

type Navigation = { id?: string; project: string }
interface Props {
  data: Snapshot; active: Navigation; open: (target: Navigation) => void
  back?: () => void; next?: () => void; collapse: () => void; search: () => void; preferences: () => void
  drafts: number; listDrafts: () => void; skills: () => void
  resize: (x: number) => void; pins: string[]; toggle: (id: string) => void; rename: (id: string, name: string) => void
}

/** 项目折叠、运行筛选和置顶只影响导航视图，不改变底层会话或执行顺序。 */
export function Sidebar({ data, active, open, back, next, collapse, search, preferences, resize, pins, toggle, rename, drafts, listDrafts, skills }: Props) {
  const [folded, fold] = useState<string[]>([])
  const [running, filter] = useState(false)
  const [editing, edit] = useState<Summary>()
  const activeCount=data.threads.filter(t=>busy(t.phase)||t.external).length
  const visible = data.threads.filter(t => (!t.terminal || t.updated>0) && (!running || busy(t.phase) || t.external))
  const pinned = visible.filter(t => pins.includes(t.id))
  function row(t: Summary) {
    return <div className={`thread row ${t.id===active.id?'active':''}`} key={t.id}>
      <button className="thread-link" onClick={() => open(t)} title={t.title} aria-current={active.id===t.id?'page':undefined}>
        <span className="ellipsis">{pins.includes(t.id) && <small>{data.projects.find(p=>p.id===t.project)?.name} · </small>}{t.forked && <small>副本 · </small>}{t.title}</span>
        {t.external ? <small className="live" title="由 Pi Web 管理，工作台只读跟随">{t.external==='waiting'?'待输入':t.external==='subagents'?'子代理':'Pi 运行中'}</small> : t.waiting ? <small className="waiting">待审批</small> : busy(t.phase) ? <LoaderCircle size={13} className="spin"/> : t.phase==='failed' ? <span className="red">!</span> : <time>{elapsed(t.updated)}</time>}
      </button>
      <Popup label={`管理 ${t.title}`} className="icon manage" align="end" trigger={<Ellipsis size={15}/>}>
        <Choice onPick={() => toggle(t.id)}>{pins.includes(t.id)? <><PinOff size={14}/>取消置顶</>:<><Pin size={14}/>置顶</>}</Choice>
        <Choice onPick={() => edit(t)}><Pencil size={14}/>重命名</Choice>
      </Popup>
    </div>
  }
  return <aside className="sidebar" aria-label="侧边栏">
    <header className="rail"><button className="icon" aria-label="收起侧边栏" onClick={collapse}><PanelLeft size={17}/></button>
      <span className="spacer"/><button className="icon" disabled={!back} aria-label="返回" onClick={back}><ChevronLeft size={17}/></button>
      <button className="icon" disabled={!next} aria-label="前进" onClick={next}><ChevronRight size={17}/></button></header>
    <div className="brand"><Pi size={19} strokeWidth={2.4}/>Pi Workbench{data.demo ? <small>离线演示</small> : <small title={data.sync?.bridge==='connected'?'已连接本机 Pi Web 运行状态':'同步 Pi 会话文件'}>{data.sync?.bridge==='connected'?'Pi 已连接':'本机 Pi'}</small>}</div>
    <button className="row action" onClick={() => open({project:active.project})}><SquarePen/>新对话<kbd>⌘ N</kbd></button>
    <button className="row action" onClick={search}><Search/>搜索<kbd>⌘ K</kbd></button>
    <button className="row action" onClick={skills}><Folder size={16}/>技能与项目指令</button>
    {drafts>0 && <button className="row action" onClick={listDrafts}><Pencil size={16}/>草稿箱<span className="spacer"/><small>{drafts}</small></button>}
    <nav>
      {!!pinned.length && <><div className="section-label"><Pin size={12}/>置顶</div>{pinned.map(row)}</>}
      <div className="section-label">项目<span className="spacer"/>
        {activeCount>0 && <button className="active-count" aria-pressed={running} onClick={()=>filter(!running)}>{activeCount} 运行中</button>}
        <Popup align="end" label="筛选会话" className={`icon ${running?'active':''}`} trigger={<ListFilter size={15}/>}>
          <Choice checked={!running} onPick={() => filter(false)}>所有会话</Choice>
          <Choice checked={running} onPick={() => filter(true)}>正在运行</Choice>
        </Popup>
      </div>
      {running && !visible.length && <p className="empty">{data.sync?.bridge==='unavailable'?'未连接 Pi Web，无法确认外部运行状态':'没有正在运行的会话'}</p>}
      {data.projects.map(p => {
        const closed = folded.includes(p.id)
        const items = visible.filter(t => t.project===p.id && !pins.includes(t.id))
        if (running && !items.length) return null
        return <section key={p.id}>
          <div className="row folder"><button aria-expanded={!closed} onClick={() => fold(closed ? folded.filter(id => id!==p.id) : [...folded,p.id])}>
            {closed ? <Folder size={16}/> : <FolderOpen size={16}/>}<span className="ellipsis">{p.name}</span>{!closed && <ChevronDown size={12}/>}</button>
            <button className="icon" aria-label={`在 ${p.name} 新建对话`} onClick={() => open({project:p.id})}><Plus size={16}/></button>
          </div>
          {!closed && items.map(row)}
        </section>
      })}
    </nav>
    <footer><button className="row action" onClick={preferences}><Settings/>设置<kbd>⌘ ,</kbd></button></footer>
    <div className="grip" role="separator" aria-label="调整侧边栏" aria-orientation="vertical"
      onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)}
      onPointerMove={e => { if(e.currentTarget.hasPointerCapture(e.pointerId)) resize(e.clientX) }}/>
    {editing && <Modal title="重命名会话" close={() => edit(undefined)}><form onSubmit={event => {
      event.preventDefault()
      const name=String(new FormData(event.currentTarget).get('name')).trim()
      if (name) { rename(editing.id,name); edit(undefined) }
    }}><input name="name" defaultValue={editing.title} maxLength={80} aria-label="会话名称" required/>
      <p className="muted">在当前标签页中保存，不修改 Pi 原始记录。</p><button className="primary">保存</button></form></Modal>}
  </aside>
}
