import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowRight, ChevronDown, FileDiff, Files as FileIcon, Folder, MessageSquare, PanelLeft, PanelRight, RefreshCw, Search, SquarePen, SquareTerminal, Trash2 } from 'lucide-react'
import type { Snapshot } from '../../../packages/protocol'
import { api, bootstrap, usePreference, useSessionValue, useWorkspace } from './state'
import { selection, useNavigation, type Location } from './navigation'
import type { Position } from './Conversation'
import { Composer } from './Composer'
import { Sidebar } from './Sidebar'
import { Dock, useDock, type Pane } from './Dock'
import { Approval } from './Approval'
import { Terminal } from './Terminal'
import { Choice, Modal, Popup } from './components'
import './style.css'
import './workspace.css'
import './workbench.css'
import { Settings, type Section } from './Settings'

// 新对话首屏不加载 Markdown 解析器，等实际打开会话时才请求。
const Conversation = lazy(async () => ({ default: (await import('./Conversation')).Conversation }))
const mobile = () => matchMedia('(max-width: 760px)').matches
// 仅原生容器注入这个无参数的目录选择入口；页面无法指定磁盘路径或继承之前的勾选项。
const picker=(window as Window & {webkit?:{messageHandlers?:{openWorkspace?:{postMessage:(action:'choose')=>void}}}}).webkit?.messageHandlers?.openWorkspace

/** 工作台视图仅协调面板、导航及当前快照。未匹配的旧响应不会参与消息或审批渲染。 */
function App({initial}:{initial:Snapshot}) {
  const dock=useDock()
  const navigation=useNavigation(initial,(project,id)=>dock(project).open('side',id))
  const {target,nav,drafts,draft,key,choices,problem,warn,pending}=navigation
  const id=target.id
  const {snapshot,error,connected,refresh}=useWorkspace(id,initial)
  const [hidden,hide]=useState(mobile)
  const [syncing,setSyncing]=useState(false)
  /** 只重读会话与模型；保留草稿、选择、审批与当前轮次，不触发重新发送。 */
  async function sync() {
    if (syncing) return
    setSyncing(true)
    try {await api('refresh',{});refresh()} catch {warn('无法同步 Pi，请检查本地服务。')}
    finally {setSyncing(false)}
  }
  const [width,resize]=usePreference<number|null>('width',null)
  const [theme,chooseTheme]=usePreference<'system'|'light'|'dark'>('theme','system')
  const layout=dock(target.project)
  const panel=layout.visible?layout.active:undefined
  const panelTo=(kind?:Pane)=>kind?layout.open(kind):layout.hide()
  const [shortcut,setShortcut]=usePreference<'steer'|'followUp'>('running-enter','steer')
  const [dialog,show]=useState<Section|'search'|'drafts'>()
  const [query,search]=useState('')
  const [pins,pin]=useSessionValue<string[]>('pins',[])
  const [aliases,rename]=useSessionValue<Record<string,string>>('aliases',{})
  const positions=useRef(new Map<string,Position>()).current
  const project=snapshot.projects.find(p=>p.id===target.project)!
  const current=snapshot.selected?.id===id ? snapshot.selected : undefined
  const selected=selection({...snapshot,selected:current},draft?.choice??choices[key])
  const stale=!!draft && draft.revision!==current?.revision
  function edit(text:string) {
    // 切换中侧栏技能或文件面板仍可能可见。只有收到目标快照后，才知道该草稿应绑定哪个版本和模型。
    if (id && !current) {warn('请等待会话加载后再插入内容。');return}
    navigation.edit(text,selected,current?.revision)
  }
  const threads=snapshot.threads.map(t=>aliases[t.id]?{...t,title:aliases[t.id]}:t)
  const terminal=threads.find(t=>t.project===project.id && t.terminal)
  const inTerminal=!!id && id===terminal?.id
  const title=id?threads.find(t=>t.id===id)?.title:'新对话'
  const removed=id && !threads.some(t=>t.id===id) && !pending
  const matches=threads.filter(t=>t.title.toLowerCase().includes(query.trim().toLowerCase()))
  const projectName=(key:string)=>snapshot.projects.find(p=>p.id===key)?.name
  function dismiss() {
    show(undefined)
    if(mobile()){hide(true);panelTo(undefined)}
  }
  function open(to:Location) { navigation.open(to);dismiss() }
  function newChat(project:string){open({project})}
  function beginSearch(){search('');show('search')}
  function addFile(name:string,content:string) {
    const text=`${draft?.text??''}\n${name}\n\`\`\`\n${content}\n\`\`\`\n`
    if(text.length>60000){warn('引用后超过 60,000 字符，请缩短草稿');panelTo(undefined);return}
    edit(text);panelTo(undefined)
  }
  useEffect(()=>{document.documentElement.dataset.theme=theme},[theme])
  // 当前项目变化时重绑监听器；收起只影响当前项目，不修改其他项目已保存的标签。
  useEffect(()=>{
    const media=matchMedia('(max-width: 760px)')
    const update=()=>{hide(media.matches);if(media.matches)panelTo(undefined)}
    media.addEventListener('change',update)
    return ()=>media.removeEventListener('change',update)
  },[target.project])
  useEffect(()=>{
    function onKey(e:KeyboardEvent) {
      if(dialog||e.defaultPrevented||e.isComposing) return
      if(e.key==='Escape'){panelTo(undefined);if(mobile())hide(true);return}
      if(!(e.metaKey||e.ctrlKey)||e.altKey) return
      switch(e.key.toLowerCase()) {
        case 'k':beginSearch();break
        case 'n':newChat(project.id);break
        case 'b':hide(!hidden);break
        case ',':show('general');break
        case 'j':layout.toggle();break
        default:return
      }
      e.preventDefault()
    }
    window.addEventListener('keydown',onKey)
    return ()=>window.removeEventListener('keydown',onKey)
  })
  async function stop() {
    if(!id||!current?.runId)return
    try {await api(`stop/${encodeURIComponent(id)}/${current.runId}`,{});refresh()}
    catch {warn('停止未确认，请刷新查看运行状态。')}
  }
  const closeDialog=()=>show(undefined)
  const showSkills=()=>show('skills')
  return <div className={`app ${hidden?'collapsed':''} ${panel?'reviewing':''}`} style={width?{'--side':`${width}px`} as CSSProperties:undefined}>
    {!hidden && <><button className="scrim" aria-label="关闭侧边栏" onClick={()=>hide(true)}/>
      <Sidebar data={{...snapshot,threads}} active={target} open={open}
        back={nav.index?()=>{navigation.jump(nav.index-1);dismiss()}:undefined}
        next={nav.index+1<nav.history.length?()=>{navigation.jump(nav.index+1);dismiss()}:undefined}
        collapse={()=>hide(true)} search={beginSearch} preferences={()=>show('general')} skills={showSkills}
        drafts={Object.keys(drafts).length} listDrafts={()=>show('drafts')}
        resize={x=>resize(Math.max(236,Math.min(480,x)))} pins={pins}
        toggle={item=>pin(pins.includes(item)?pins.filter(p=>p!==item):[...pins,item])} rename={(item,value)=>rename({...aliases,[item]:value})}/></>}
    <main>
      <header className="bar">
        {hidden && <><button className="icon" aria-label="展开侧边栏" onClick={()=>hide(false)}><PanelLeft size={17}/></button>
          <button className="icon" aria-label="新对话" onClick={()=>newChat(project.id)}><SquarePen size={16}/></button></>}
        <strong className="ellipsis">{title}</strong>{id && <span className="bar-project ellipsis">{project.name}</span>}
        <span className="spacer"/>
        {picker && <button className="chip open-project" title="打开项目 ⌘O" onClick={()=>picker.postMessage('choose')}><Folder size={15}/>打开项目</button>}
        {!connected && <small className="muted">正在重连…</small>}
        {snapshot.sync && <button className="icon" title="同步 Pi 会话与模型" aria-label="同步 Pi 会话与模型" disabled={syncing} onClick={sync}><RefreshCw size={16} className={syncing?'spin':''}/></button>}
        {terminal && <button className={`icon ${panel==='terminal'?'active':''}`} aria-label="本地终端" title="本地终端" onClick={()=>panelTo('terminal')}><SquareTerminal size={17}/></button>}
        {!project.discovered && <><button className={`icon ${panel==='files'?'active':''}`} aria-label="项目文件" aria-pressed={panel==='files'} title="项目文件" onClick={()=>panelTo(panel==='files'?undefined:'files')}><FileIcon size={17}/></button>
        <button className={`icon ${panel==='review'?'active':''}`} aria-label="查看变更" aria-pressed={panel==='review'} title="查看变更" onClick={()=>panelTo(panel==='review'?undefined:'review')}><FileDiff size={17}/></button></>}
        <button className={`icon ${panel?'active':''}`} aria-label="右侧工作区" aria-expanded={!!panel} title="右侧工作区 ⌘J" onClick={layout.toggle}><PanelRight size={17}/></button>
      </header>
      {snapshot.sync?.warning && <div className="sync-progress" role="status">{snapshot.sync.warning}</div>}
      {!!(problem||error) && <div role="alert" className="banner">{problem||error}<button disabled={pending} onClick={()=>{warn('');void navigation.reconcile();refresh()}}>{draft?.attempted?'核对回执':'刷新'}</button></div>}
      <div className={`stage ${!id?'welcome':''}`}>
        {!id ? <div className="heading">
          <h1>接下来做什么？</h1>
          <Popup label="切换工作区" className="project-picker" trigger={<><Folder size={17}/><span className="ellipsis">{project.name}</span><ChevronDown size={15}/></>}>
            {snapshot.projects.map(p=><Choice key={p.id} checked={p.id===project.id} onPick={()=>newChat(p.id)}>{p.name}</Choice>)}
          </Popup>
        </div> : current?.terminal ? <Terminal key={current.id} thread={current} refresh={refresh} stop={stop}/> : current ? <Suspense key={`conversation:${id}`} fallback={<div className="startup">正在载入…</div>}>
          <Conversation thread={current} positions={positions}/>
        </Suspense> : <div className="startup column missing-source">{error?'无法打开会话':removed?'会话已移除或暂时不可读。':'正在载入…'}
          {(removed||error) && draft && <><small>草稿仍然保留，可选择并拷贝全文。</small><textarea aria-label="保留的草稿" readOnly value={draft.text}/></>}
        </div>}
        {current?.approval && <Approval key={current.approval.id} thread={current} refresh={refresh} demo={snapshot.demo}/>}
        {/* 线程与输入使用不同 key；重新挂载时只恢复模型和草稿，绝不静默恢复授权。 */}
        {stale && current?.revision && <div className="banner stale" role="alert">来源已更新，请先核对最新消息。<button disabled={pending} onClick={()=>navigation.confirm(current.revision!)}>确认使用新上下文</button></div>}
        {(!id||current) && !current?.terminal && <Composer key={`composer:${key}`} selected={selected} stale={stale} choose={navigation.choose} revision={current?.revision}
          data={snapshot} project={project} id={id} phase={current?.phase} runId={current?.runId} currentAccess={current?.access} pending={pending} shortcut={shortcut} manageModels={()=>show('models')}
          text={draft?.text??''} edit={edit} send={(input,side)=>navigation.send(input,refresh,side)} stop={stop} change={newChat} files={()=>panelTo('files')} skills={showSkills}/>}
        {!id && <div className="shortcuts column">
          <button onClick={beginSearch}><MessageSquare size={15}/>继续之前的对话<ArrowRight size={14}/></button>
          {project.discovered ? picker ? <button onClick={()=>picker.postMessage('choose')}><Folder size={15}/>打开可信项目并启用编码工具<ArrowRight size={14}/></button> : <small>使用 --workspace 与 --tools 打开可信项目以启用编码。</small> :
            <button onClick={()=>panelTo('review')}><FileDiff size={15}/>审查工作区变更<ArrowRight size={14}/></button>}
        </div>}
      </div>
    </main>
    {panel && <Dock key={project.id} companion={navigation.companion} layout={layout} project={project} data={snapshot} current={current} open={to=>{layout.hide();open(to)}} insert={addFile}
      pending={pending||inTerminal||Boolean(id&&!current)} pick={picker?()=>picker.postMessage('choose'):undefined}/>}
    {dialog==='search' && <Modal title="搜索会话" close={closeDialog}>
      <div className="search"><Search size={17}/><input placeholder="搜索会话标题" value={query} onChange={e=>search(e.target.value)} onKeyDown={e=>{
        if(e.key==='Enter'&&!e.nativeEvent.isComposing&&matches.length===1)open(matches[0])
      }}/></div>
      <div className="results">{!matches.length && <p className="empty">没有找到会话</p>}
      {matches.map(t=><button key={t.id} className="row" onClick={()=>open(t)}><MessageSquare size={15}/><span className="ellipsis">{t.title}</span><small>{projectName(t.project)}</small></button>)}</div>
    </Modal>}
    {dialog==='drafts' && <Modal title="草稿箱" close={closeDialog}>
      <small>草稿仅保存在当前标签页，服务重启后不会自动恢复。</small>
      <div className="results">{Object.entries(drafts).map(([k,item])=><div key={k} className="draft-row">
        <button className="row" onClick={()=>{
          if (!k.startsWith('side:')) {open(item.target);return}
          // 侧聊标签可能已经关闭。先定位项目，再从草稿目标恢复原线程，不把正文带入主对话。
          if (item.target.project!==project.id) newChat(item.target.project)
          show(undefined);if(mobile())hide(true)
          dock(item.target.project).open('side',item.target.id)
        }}><span className="ellipsis">{k.startsWith('side:')?'侧聊 · ':''}{item.text}</span><small>{projectName(item.target.project)}</small></button>
        <button className="icon" disabled={pending} title="丢弃草稿" aria-label="丢弃草稿" onClick={()=>navigation.discard(k)}><Trash2 size={14}/></button>
      </div>)}</div>
    </Modal>}
    {dialog && dialog!=='drafts' && dialog!=='search' && <Settings key={project.id} initial={dialog} close={closeDialog} refresh={refresh}
      data={snapshot} project={project} pick={picker?()=>picker.postMessage('choose'):undefined} theme={theme} chooseTheme={chooseTheme} reset={()=>resize(null)} shortcut={shortcut} setShortcut={setShortcut}
      insert={pending||inTerminal||Boolean(id&&!current)?undefined:name=>{
        edit(`/skill:${name} ${draft?.text?.replace(/^\/skill:\S+\s*/, '')??''}`);dismiss()
      }}/> }
  </div>
}

/** 首次请求失败时允许手工重连；旧页面不会自动把授权带到新服务实例。 */
function Root() {
  const [initial,set]=useState<Snapshot>()
  const [failed,fail]=useState(false)
  useEffect(()=>{bootstrap().then(set).catch(()=>fail(true))},[])
  if(initial)return <App initial={initial}/>
  return <main className="startup">{failed?<button className="primary" onClick={()=>location.reload()}>连接失败，重新载入</button>:'正在连接 Pi Workbench…'}</main>
}
createRoot(document.getElementById('root')!).render(<Root/>)
