import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowRight, Check, ChevronDown, FileDiff, Folder, Laptop, MessageSquare, Moon, PanelLeft, PanelRight, Search, SquarePen, Sun } from 'lucide-react'
import type { Level, Prompt } from '../../../packages/protocol'
import { api, usePreference, useWorkspace } from './state'
import { Composer } from './Composer'
import { Sidebar } from './Sidebar'
import { Review } from './Review'
import { Choice, Modal, Popup } from './components'
import './style.css'

// 新对话首屏不需要加载 Markdown 解析器，等实际打开会话时才请求。
const Conversation = lazy(async () => ({ default: (await import('./Conversation')).Conversation }))
const themes = { system: ['跟随系统', Laptop], light: ['浅色', Sun], dark: ['深色', Moon] } as const
type Location = { id?: string; project: string; draft?: string }
const blank: Location = { project: '', draft: crypto.randomUUID() }
const mobile = () => matchMedia('(max-width: 760px)').matches

/**
 * 工作台根组件：导航指向项目和线程，而非组件实例。发送回执只清理原草稿；
 * 用户若已切换会话，迟到的回执仅更新列表，绝不主动抢回当前视图。
 */
function App() {
  const [history, navigate] = useState<Location[]>([blank])
  const [index, move] = useState(0)
  const { id, project: target } = history[index]
  const { snapshot, error, connected, refresh } = useWorkspace(id)
  const [hidden, hide] = useState(mobile)
  const [width, resize] = usePreference<number | null>('width', null)
  const [theme, chooseTheme] = usePreference<keyof typeof themes>('theme', 'system')
  const [panel, showPanel] = useState(false)
  const [dialog, show] = useState<'settings'|'search'>()
  const [query, search] = useState('')
  const [pins, pin] = useState<string[]>([])
  const [aliases, rename] = useState<Record<string,string>>({})
  const [drafts, save] = useState<Record<string,string>>({})
  const [choices, setChoices] = useState<Record<string, { model: string; level: Level }>>({})
  const [pending, sending] = useState(false)
  const [problem, warn] = useState('')
  const navVersion = useRef(0)
  const positions = useRef(new Map<string, number>()).current
  const project = snapshot?.projects.find(p => p.id===target) ?? snapshot?.projects[0]
  const draftKey = id ?? `new:${history[index].draft}`
  const current = snapshot?.selected?.id===id ? snapshot?.selected : undefined
  const threads = snapshot?.threads.map(t => aliases[t.id] ? {...t, title:aliases[t.id]} : t) ?? []
  const title = id ? threads.find(t => t.id===id)?.title : '新对话'
  const matches = threads.filter(t => t.title.toLowerCase().includes(query.trim().toLowerCase()))
  function jump(position: number) {
    navVersion.current++; move(position); show(undefined); warn('')
    if (mobile()) { hide(true); showPanel(false) }
  }
  function open({ project, id }: Location) {
    // 新建会话和返回旧草稿语义不同。即使项目相同，新建也必须重新挂载默认权限的输入区。
    navigate([...history.slice(0,index+1), { project, id, draft: id ? undefined : crypto.randomUUID() }]); jump(index+1)
  }
  function beginSearch() { search(''); show('search') }
  useEffect(() => { document.documentElement.dataset.theme = theme }, [theme])
  useEffect(() => {
    const media = matchMedia('(max-width: 760px)')
    const update = () => { hide(media.matches); if (media.matches) showPanel(false) }
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (dialog || e.defaultPrevented || e.isComposing) return
      if (e.key==='Escape') { showPanel(false); if (mobile()) hide(true); return }
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return
      switch(e.key.toLowerCase()) {
        case 'k': beginSearch(); break
        case 'n': if (project) open({project: project.id}); break
        case 'b': hide(!hidden); break
        case ',': show('settings'); break
        default: return
      }
      e.preventDefault()
    }
    window.addEventListener('keydown',key)
    return () => window.removeEventListener('keydown',key)
  })
  async function send(input: Prompt) {
    if (pending) return
    const version = navVersion.current
    sending(true); warn('')
    try {
      const result = await api<{id:string}>('prompt',input)
      save(prev => ({...prev,[draftKey]:''}))
      setChoices(prev => ({ ...prev, [result.id]: { model: input.model, level: input.level } }))
      if (version===navVersion.current && !id) open({id: result.id,project: input.project})
      refresh()
    } catch (e) {
      if (version===navVersion.current) warn(`${(e as Error).message}。请先核对会话状态再重试。`)
      refresh()
    } finally { sending(false) }
  }
  async function stop() {
    if (!id || !current?.runId) return
    try { await api(`stop/${encodeURIComponent(id)}/${current.runId}`,{}); refresh() }
    catch { warn('停止未确认，请刷新查看运行状态。') }
  }
  if (!snapshot || !project) return <main className="startup">{error || '正在连接 Pi Workbench…'}{error && <button className="primary" onClick={refresh}>重试</button>}</main>
  const newChat = (p: string) => open({project:p})
  return <div className={`app ${hidden?'collapsed':''} ${panel?'reviewing':''}`} style={width ? {'--side':`${width}px`} as CSSProperties : undefined}>
    {!hidden && <><button className="scrim" aria-label="关闭侧边栏" onClick={() => hide(true)}/>
      <Sidebar data={{...snapshot,threads}} active={{ id,project:project.id }} open={open} back={index ? () => jump(index-1) : undefined}
        next={index+1 < history.length ? () => jump(index+1) : undefined} collapse={() => hide(true)} search={beginSearch} preferences={() => show('settings')}
        resize={x => resize(Math.max(236,Math.min(480,x)))} pins={pins}
        toggle={key => pin(pins.includes(key) ? pins.filter(p => p!==key) : [...pins,key])} rename={(key,value) => rename({...aliases,[key]:value})}/></>}
    <main>
      <header className="bar">
        {hidden && <><button className="icon" aria-label="展开侧边栏" onClick={() => hide(false)}><PanelLeft size={17}/></button>
          <button className="icon" aria-label="新对话" onClick={() => newChat(project.id)}><SquarePen size={16}/></button></>}
        <strong className="ellipsis">{title}</strong>{id && <span className="bar-project ellipsis">{project.name}</span>}
        <span className="spacer"/>
        {!connected && <small className="muted">重新连接中…</small>}
        <button className={`icon ${panel?'active':''}`} aria-label="查看变更" aria-pressed={panel} title="查看变更" onClick={() => showPanel(!panel)}><PanelRight size={17}/></button>
      </header>
      {!!(problem || error) && <div role="alert" className="banner">{problem || error}<button onClick={() => { warn(''); refresh() }}>刷新</button></div>}
      <div className={`stage ${!id?'welcome':''}`}>
        {!id ? <div className="heading">
          <h1>接下来做什么？</h1>
          <Popup label="切换工作区" className="project-picker" trigger={<><Folder size={17}/><span className="ellipsis">{project.name}</span><ChevronDown size={15}/></>}>
            {snapshot.projects.map(p => <Choice key={p.id} checked={p.id===project.id} onPick={() => newChat(p.id)}>{p.name}</Choice>)}
          </Popup>
        </div> : current ? <Suspense key={`conversation:${id}`} fallback={<div className="startup">正在载入…</div>}>
          <Conversation thread={current} positions={positions}/>
        </Suspense> : <div className="startup">{error ? '无法打开会话' : '正在载入…'}</div>}
        {/* 同一父级下的正文与输入区不能共用线程 ID 作为 key，否则切换时可能残留另一线程的 DOM。 */}
        {(!id || current) && <Composer key={`composer:${draftKey}`} initial={choices[draftKey]} data={snapshot} project={project} id={id} phase={current?.phase} pending={pending}
          text={drafts[draftKey] ?? ''} edit={value => save(prev => ({...prev,[draftKey]:value}))} send={send} stop={stop} change={newChat}/>}
        {!id && <div className="shortcuts column">
          <button onClick={beginSearch}><MessageSquare size={15}/>继续之前的对话<ArrowRight size={14}/></button>
          <button onClick={() => showPanel(true)}><FileDiff size={15}/>审查工作区变更<ArrowRight size={14}/></button>
        </div>}
      </div>
    </main>
    {panel && <Review key={project.id} project={project} demo={snapshot.demo} close={() => showPanel(false)}/>}
    {dialog==='search' && <Modal title="搜索会话" close={() => show(undefined)}>
      <div className="search"><Search size={17}/><input placeholder="搜索会话标题" value={query} onChange={e => search(e.target.value)} onKeyDown={e => {
        if (e.key==='Enter' && !e.nativeEvent.isComposing && matches.length) open(matches[0])
      }}/></div>
      <div className="results">{matches.length===0 && <p className="empty">没有找到会话</p>}
      {matches.map(t => <button key={t.id} className="row" onClick={() => open(t)}><MessageSquare size={15}/><span className="ellipsis">{t.title}</span><small>{snapshot.projects.find(p => p.id===t.project)?.name}</small></button>)}</div>
    </Modal>}
    {dialog==='settings' && <Modal title="设置" close={() => show(undefined)}>
      <h3>外观</h3><div className="themes">{(Object.keys(themes) as (keyof typeof themes)[]).map(k => {
        const [label,Icon] = themes[k]
        return <button aria-pressed={theme===k} className={theme===k?'active':''} key={k} onClick={() => chooseTheme(k)}><Icon size={16}/>{label}{theme===k && <Check size={13}/>}</button>
      })}</div>
      <h3>工作区</h3><p className="muted">{snapshot.demo ? '离线演示使用合成对话与差异，不读取本机项目或调用模型。' : '连接到本地 Pi。历史会话首次续聊时派生新记录，不修改来源文件。'}</p>
      <button className="secondary" onClick={() => resize(null)}>恢复默认侧边栏宽度</button>
    </Modal>}
  </div>
}

createRoot(document.getElementById('root')!).render(<App/>)
