import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowRight, FileDiff, Files as FileIcon, Folder, ListChecks, MessageSquare, PanelLeft, PanelRight, RefreshCw, SquarePen, SquareTerminal, Trash2 } from 'lucide-react'
import { defaults,type Snapshot } from '../../../packages/protocol'
import { Interface,messages,useSystemLanguage } from './locale'
import { heading,pair,syncWarning } from './feedback'
import { useAppearance,useAlerts } from './interface'
import { api, bootstrap, usePreference, useSessionValue, useWorkspace } from './state'
import { selection, useNavigation, type Location } from './navigation'
import type { Position } from './Conversation'
import { Composer } from './Composer'
import { Sidebar } from './Sidebar'
import { Dock, useDock, type Pane } from './Dock'
import { Approval } from './Approval'
import { Terminal } from './Terminal'
import { Modal } from './components'
import {SearchChats,allChats} from './SearchChats'
import {ProjectGuide} from './ProjectGuide'
import {Recovery} from './Recovery'
import './style.css'
import './workspace.css'
import './workbench.css'
import './product.css'
import type {Section} from './Settings'
import {Conversation,deferred} from './Deferred'

// 设置中心和 Markdown 解析器均不在首屏加载，避免拖慢首次输入。恢复草稿所需的组件不能依赖重启后的静态资源。
const Settings=deferred(async()=>({default:(await import('./Settings')).Settings}),props=>props.close)
const panelMedia='(max-width: 1100px)'
const mobile = () => matchMedia('(max-width: 760px)').matches
// 仅原生容器注入这个无参数的目录选择入口；页面无法指定磁盘路径或继承之前的勾选项。
const picker=(window as Window & {webkit?:{messageHandlers?:{openWorkspace?:{postMessage:(action:'choose')=>void}}}}).webkit?.messageHandlers?.openWorkspace

/** 工作台视图仅协调面板、导航及当前快照。未匹配的旧响应不会参与消息或审批渲染。 */
function App({initial}:{initial:Snapshot}) {
  const dock=useDock()
  const navigation=useNavigation(initial,(project,id)=>dock(project).open('side',id))
  const {target,nav,drafts,draft,key,choices,problem,warn,pending}=navigation
  const id=target.id
  const {snapshot,error,connected,refresh,restarted,offline}=useWorkspace(id,initial)
  const [hidden,hide]=useState(mobile)
  const [narrow,setNarrow]=useState(mobile)
  const drawer=narrow&&!hidden
  // 右面板从平板宽度就已经覆盖主区；不能复用左侧栏的手机断点。
  const [overlay,setOverlay]=useState(()=>matchMedia(panelMedia).matches)
  const restoreFocus=useRef(false)
  const opener=useRef<HTMLElement|null>(null)
  const restorePanel=useRef(false)
  const [syncing,setSyncing]=useState(false)
  /** 只重读会话与模型；保留草稿、选择、审批与当前轮次，不触发重新发送。 */
  async function sync() {
    if (syncing) return
    setSyncing(true)
    try {await api('refresh',{});refresh()} catch {warn(pair('无法同步 Pi，请检查本地服务。','Cannot sync Pi. Check the local service.'))}
    finally {setSyncing(false)}
  }
  const [width,resize]=usePreference<number|null>('width',null)
  const [theme]=usePreference<'system'|'light'|'dark'>('theme','system')
  const layout=dock(target.project)
  const panel=layout.visible?layout.active:undefined
  const covered=overlay&&!!panel&&!drawer
  const panelTo=(kind?:Pane)=>kind?layout.open(kind):layout.hide()
  const [previous]=usePreference<'steer'|'followUp'>('running-enter','steer')
  // 旧客户端偏好只在未迁移前读取。后续由进程快照同步，桌面换端口或新窗口不会恢复旧选项。
  // localStorage 可能来自旧格式或被手工编辑，不能让未知值进入下一次设置保存。
  const fallback=useMemo<typeof defaults>(()=>({...defaults,theme:theme==='light'||theme==='dark'?theme:'system',
    shortcut:previous==='followUp'?'followUp':'steer'}),[theme,previous])
  const ui=snapshot.ui??fallback
  useSystemLanguage(ui.language)
  const {t,text,show:feedback,locale}=messages(ui)
  // 系统语言切换时偏好仍为 system。只有偏好或实际语种变化才更新上下文，不让每次输入使 Markdown 缓存失效。
  const context=useMemo(()=>({...ui}),[ui,locale])
  useAppearance(ui)
  const alerts=useAlerts(snapshot,ui,t)
  const [dialog,show]=useState<Section|'search'|'drafts'|'language'|'guide'>()
  const [scope,search]=useState(allChats)
  const guide=()=>show('guide')
  const [pins,pin]=useSessionValue<string[]>('pins',[])
  const [aliases,rename]=useSessionValue<Record<string,string>>('aliases',{})
  const positions=useRef(new Map<string,Position>()).current
  const project=snapshot.projects.find(p=>p.id===target.project)!
  const current=snapshot.selected?.id===id ? snapshot.selected : undefined
  const selected=selection({...snapshot,selected:current},draft?.choice??choices[key])
  // 同一线程下一轮可能由其他窗口或 FIFO 启动。不能把为旧轮编写的引导自动变成新轮输入或普通发送。
  const changedRun=!!current&&!!draft&&draft.run!==current.runId
  const stale=!!draft && (draft.revision!==current?.revision||changedRun)
  // 待核对的撤回有两份原文，不能让附件或技能入口绕过只读态并误报插入成功。
  const draftLocked=pending||!!draft?.recall||restarted
  function edit(content:string) {
    // 切换中侧栏技能或文件面板仍可能可见。只有收到目标快照后，才知道该草稿应绑定哪个版本和模型。
    if (id && !current) {warn(pair('请等待会话加载后再插入内容。','Wait for the chat to load before inserting content.'));return}
    navigation.edit(content,selected,current?.revision,current?.runId)
  }
  // 语言只影响标题的展示副本。用户别名与普通会话原文优先，不回写到磁盘或草稿。
  const threads=snapshot.threads.map(item=>{
    const title=aliases[item.id]||heading(item,text)
    return title===item.title?item:{...item,title}
  })
  const terminal=threads.find(t=>t.project===project.id && t.terminal)
  const inTerminal=!!id && id===terminal?.id
  const title=id?threads.find(t=>t.id===id)?.title:t('newChat')
  const removed=id && !threads.some(t=>t.id===id) && !pending
  const recent=threads.filter(t=>t.project===project.id&&!t.terminal).slice(0,3)
  const projectName=(key:string)=>snapshot.projects.find(p=>p.id===key)?.name
  function dismiss() {
    show(undefined)
    if(narrow)hide(true)
    if(overlay)panelTo(undefined)
  }
  function open(to:Location) {
    navigation.open(to);dismiss()
    if(overlay&&to.project!==project.id)dock(to.project).hide()
  }
  function jump(index:number){
    navigation.jump(index);dismiss()
    if(overlay)dock(nav.history[index].project).hide()
  }
  function newChat(project:string){open({project})}
  function beginSearch(){show('search')}
  // 复用消息只追加到本页已确认的草稿。保留旧输入，回执未明或附件仍在读取时不创建另一份发送意图。
  function insertText(value:string,atCaret=false){
    const area=document.querySelector<HTMLTextAreaElement>('main #prompt')
    if(!area||area.readOnly||draftLocked||draft?.attempted){warn(pair('请先核对草稿和回执。','Check the draft and receipt first.'));return}
    const old=draft?.text??'',at=atCaret?area.selectionStart:old.length
    const left=old.slice(0,at),part=(!atCaret&&left?'\n\n':'')+value
    const next=left+part+old.slice(at)
    if(next.length>60000){warn(pair('插入后超过 60,000 字符，请先缩短草稿。','Shorten the draft before inserting. The limit is 60,000 characters.'));return}
    edit(next)
    requestAnimationFrame(()=>{if(area.isConnected){area.focus();area.setSelectionRange(at+part.length,at+part.length)}})
  }
  const plan=()=>insertText(text('请先分析需求并列出实施计划，暂不修改代码。','Analyze the requirements and propose a plan. Do not modify code yet.'),true)
  function addFile(name:string,content:string) {
    const combined=`${draft?.text??''}\n${name}\n\`\`\`\n${content}\n\`\`\`\n`
    if(combined.length>60000){warn(pair('引用后超过 60,000 字符，请缩短草稿','Shorten your draft to stay under 60,000 characters.'));panelTo(undefined);return}
    edit(combined);panelTo(undefined)
  }
  // 当前项目变化时重绑监听器；收起只影响当前项目，不修改其他项目已保存的标签。
  useEffect(()=>{
    const media=matchMedia('(max-width: 760px)'),right=matchMedia(panelMedia)
    const update=()=>{setNarrow(media.matches);hide(media.matches);if(media.matches)panelTo(undefined)}
    const updateRight=()=>setOverlay(right.matches)
    media.addEventListener('change',update);right.addEventListener('change',updateRight)
    return ()=>{media.removeEventListener('change',update);right.removeEventListener('change',updateRight)}
  },[target.project])
  // 遮罩只阻止鼠标；inert 同时挡住触摸、Tab 和程序聚焦。保留被覆盖组件，不能通过卸载重置审批或正在输入的命令。
  useLayoutEffect(()=>{
    if(dialog)return
    const frame=requestAnimationFrame(()=>{
      if(document.querySelector('[role=dialog],[role=menu]'))return
      if(drawer)document.querySelector<HTMLElement>('.rail button')?.focus()
      else if(narrow&&restoreFocus.current)document.querySelector<HTMLElement>('.bar button')?.focus()
      restoreFocus.current=drawer
    })
    return ()=>cancelAnimationFrame(frame)
  },[drawer,narrow,dialog])
  // 右侧抽屉会让主栏 inert。打开前在捕获阶段记录触发按钮；关闭后若它已卸载，则回到工作区开关。
  useLayoutEffect(()=>{
    if(!overlay){restorePanel.current=false;return}
    if(drawer||dialog)return
    function remember(event:Event){
      if(event.target instanceof Element)opener.current=event.target.closest<HTMLElement>('main button')
    }
    if(!panel){
      if(restorePanel.current){
        const button=opener.current
        if(button?.isConnected)button.focus()
        else document.querySelector<HTMLButtonElement>('.bar button:last-child')?.focus()
        restorePanel.current=false
      }
      document.addEventListener('click',remember,true)
      return ()=>document.removeEventListener('click',remember,true)
    }
    restorePanel.current=true
    const id=requestAnimationFrame(()=>{
      if(!document.querySelector('[role=dialog],[role=menu]')&&!document.activeElement?.closest('.dock'))document.querySelector<HTMLButtonElement>('.dock .selected button')?.focus()
    })
    return ()=>cancelAnimationFrame(id)
  },[overlay,drawer,panel,dialog])
  useEffect(()=>{
    function onKey(e:KeyboardEvent) {
      if(dialog||e.defaultPrevented||e.isComposing||e.keyCode===229||document.querySelector('[role=dialog],[role=menu]')) return
      if(e.key==='Escape'){if(mobile()&&!hidden)hide(true);else panelTo(undefined);return}
      if(!(e.metaKey||e.ctrlKey)||e.altKey) return
      switch(e.key.toLowerCase()) {
        case 'k':beginSearch();break
        case 'n':newChat(project.id);break
        case 'b':hide(!hidden);break
        case ',':show('general');break
        case 'j':
          if(drawer)hide(true)
          if(!panel&&overlay)opener.current=document.activeElement instanceof HTMLElement&&document.activeElement.closest('main')?document.activeElement:null
          layout.toggle();break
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
    catch {warn(pair('停止未确认，请刷新查看运行状态。','Stop unconfirmed. Refresh to check the task.'))}
  }
  const closeDialog=()=>show(undefined)
  const showSkills=()=>show('skills')
  let loadLabel=text('正在载入…','Loading…')
  if(error)loadLabel=text('无法打开会话','Cannot open chat')
  else if(removed)loadLabel=text('会话已移除或暂时不可读。','Chat removed or unavailable.')
  return <Interface.Provider value={context}><div className={`app ${hidden?'collapsed':''} ${panel?'reviewing':''}`} style={width?{'--side':`${width}px`} as CSSProperties:undefined}>
    {!hidden && <><button type="button" className="scrim" aria-label={text('关闭侧边栏','Close sidebar')} onClick={()=>hide(true)}/>
      <Sidebar inert={covered} data={{...snapshot,threads}} active={target} open={open}
        back={nav.index?()=>jump(nav.index-1):undefined}
        next={nav.index+1<nav.history.length?()=>jump(nav.index+1):undefined}
        collapse={()=>hide(true)} search={beginSearch} preferences={()=>show('general')} language={()=>show('language')} skills={showSkills}
        drafts={Object.keys(drafts).length} listDrafts={()=>show('drafts')}
        resize={x=>resize(Math.max(236,Math.min(480,x)))} pins={pins}
        toggle={item=>pin(pins.includes(item)?pins.filter(p=>p!==item):[...pins,item])} rename={(item,value)=>rename({...aliases,[item]:value})}/></>}
    {covered&&<button className="panel-scrim" type="button" tabIndex={-1} aria-label={text('收起右侧工作区','Collapse right panel')} onClick={layout.hide}/>}
    <main inert={drawer||covered}>
      <header className="bar">
        {hidden && <><button type="button" className="icon" aria-label={text('展开侧边栏','Expand sidebar')} onClick={()=>hide(false)}><PanelLeft size={17}/></button>
          <button type="button" className="icon" aria-label={t('newChat')} onClick={()=>newChat(project.id)}><SquarePen size={16}/></button></>}
        <strong className="ellipsis">{title}</strong>{id && <span className="bar-project ellipsis">{project.name}</span>}
        <span className="spacer"/>
        {(picker||!snapshot.demo)&&<button type="button" className="chip open-project" title={text('打开可信项目','Open trusted project')} aria-label={text('打开项目','Open project')} onClick={guide}><Folder size={15}/><span>{text('打开项目','Open project')}</span></button>}
        {!connected&&!restarted && <small className="muted">{text('正在重连…','Reconnecting…')}</small>}
        {snapshot.sync && <button type="button" className="icon" data-action="sync" title={text('同步 Pi 会话与模型','Sync Pi chats and models')} aria-label={text('同步 Pi 会话与模型','Sync Pi chats and models')} disabled={syncing} onClick={sync}><RefreshCw size={16} className={syncing?'spin':''}/></button>}
        {terminal && <button type="button" className={`icon ${panel==='terminal'?'active':''}`} aria-label={text('本地终端','Local terminal')} title={text('本地终端','Local terminal')} onClick={()=>panelTo('terminal')}><SquareTerminal size={17}/></button>}
        {!project.discovered && <><button type="button" className={`icon ${panel==='files'?'active':''}`} aria-label={text('项目文件','Project files')} aria-pressed={panel==='files'} title={text('项目文件','Project files')} onClick={()=>panelTo(panel==='files'?undefined:'files')}><FileIcon size={17}/></button>
        <button type="button" className={`icon ${panel==='review'?'active':''}`} aria-label={text('查看变更','View changes')} aria-pressed={panel==='review'} title={text('查看变更','View changes')} onClick={()=>panelTo(panel==='review'?undefined:'review')}><FileDiff size={17}/></button></>}
        <button type="button" className={`icon ${panel?'active':''}`} aria-label={text('右侧工作区','Right panel')} aria-expanded={!!panel} title={text('右侧工作区 ⌘J','Right panel ⌘J')} onClick={layout.toggle}><PanelRight size={17}/></button>
      </header>
      {snapshot.sync?.warning && <div className="sync-progress" role="status">{syncWarning(snapshot.sync,text)}</div>}
      <Recovery data={snapshot} drafts={drafts} restarted={restarted} offline={offline} failed={navigation.storageFailed} pending={navigation.busySaving} retry={navigation.retrySave}/>
      {!restarted&&!!(problem||error) && <div role="alert" className="banner">{feedback(problem||error)}<button type="button" disabled={pending} onClick={()=>{warn('');void navigation.reconcile();refresh()}}>{draft?.attempted?text('核对回执','Check receipt'):t('reload')}</button></div>}
      <div className={`stage ${id?'':'welcome'}`}>
        {!id && <div className="heading column"><h1>{t('welcome')}</h1></div>}
        {current?.terminal && <Terminal key={current.id} thread={current} refresh={refresh} stop={stop}/>}
        {current&&!current.terminal && <Conversation key={`${id}:${nav.index}`} thread={current} positions={positions} anchor={navigation.anchor} insert={draftLocked||draft?.attempted?undefined:insertText}/>}
        {id&&!current && <div className="startup column missing-source">{loadLabel}
          {(removed||error) && draft && <><small>{text('草稿仍然保留，可选择并拷贝全文。','Your draft is preserved. Select and copy it below.')}</small><textarea aria-label={text('保留的草稿','Saved draft')} readOnly value={draft.text}/></>}
        </div>}
        {current?.approval && <Approval key={current.approval.id} thread={current} refresh={refresh} demo={snapshot.demo}/>}
        {/* 线程与输入使用不同 key；重新挂载时只恢复模型和草稿，绝不静默恢复授权。 */}
        {draft?.recall && !pending && !restarted && <details className="recall-backup column" open><summary>{text('撤回未确认，请核对队列。以下是备份，不会自动发送。','Recall unconfirmed. Check the queue. This backup will not be sent.')}</summary>
          <textarea readOnly aria-label={text('撤回备份','Recall backup')} value={draft.recall.text}/>
          <button type="button" className="chip" disabled={navigation.checkingRecall} onClick={()=>void navigation.checkRecall()}>{text('核对撤回回执','Check recall receipt')}</button>
          <span role="status">{navigation.checkingRecall?text('核对中…','Checking…'):feedback(navigation.recallNotice)}</span>
          <button type="button" className="chip" disabled={navigation.checkingRecall} onClick={navigation.abandonRecall}>{text('放弃备份，保留原草稿','Discard backup and keep original draft')}</button></details>}
        {stale && current && !draft?.recall && !restarted && <div className="banner stale" role="alert">{changedRun?text('运行轮次已变化，请核对草稿和发送方式。','Turn changed. Check your draft and delivery mode.'):text('来源已更新，请先核对最新消息。','Source changed. Review the latest messages first.')}<button type="button" disabled={pending} onClick={()=>navigation.confirm(current.revision,current.runId)}>{text('确认使用新上下文','Use updated context')}</button></div>}
        {(!id||current) && !current?.terminal && <Composer key={`composer:${key}`} guide={guide} plan={plan} selected={selected} stale={stale} choose={navigation.choose} revision={current?.revision}
          data={snapshot} project={project} id={id} phase={current?.phase} runId={current?.runId} currentAccess={current?.access} pending={draftLocked} shortcut={ui.shortcut}
          recall={current&&!draft?.attempted?slot=>navigation.recall(current,selected,refresh,slot):undefined} manageModels={()=>show('models')}
          text={draft?.text??''} edit={edit} send={(input,side)=>navigation.send(input,refresh,side)} stop={stop} change={newChat} files={()=>panelTo('files')} skills={showSkills}/>}
        {!id&&<div className="home-actions column">
          <div className="quick-tools"><button className="secondary" type="button" onClick={plan} disabled={draftLocked||draft?.attempted}><ListChecks size={15}/>{text('先做计划','Plan first')}</button>
            {!project.discovered&&<button className="secondary" type="button" onClick={()=>panelTo('review')}><FileDiff size={15}/>{t('review')}</button>}
            {!snapshot.coding&&<button className="secondary" type="button" onClick={guide}><Folder size={15}/>{text('设置项目权限','Set up project access')}</button>}
            <button type="button" className="chip" onClick={beginSearch}>{t('search')} <kbd>⌘ K</kbd></button></div>
          {!!recent.length&&<div className="recent"><small>{t('resume')}</small>{recent.map(item=><button type="button" key={item.id} className="row" onClick={()=>open(item)}>
            <MessageSquare size={14}/><span className="ellipsis">{item.title}</span><span className="spacer"/>
            {item.waiting&&<small className="waiting">{t('attention')}</small>}{!item.external&&item.phase==='failed'&&<small className="red">{text('失败','Failed')}</small>}
            <ArrowRight size={14}/></button>)}</div>}
        </div>}
      </div>
    </main>
    {panel && <Dock inert={drawer} key={project.id} companion={navigation.companion} layout={layout} project={project} data={{...snapshot,threads}} current={current} open={to=>{layout.hide();open(to)}} insert={addFile}
      pending={draftLocked||inTerminal||Boolean(id&&!current)} pick={guide}/>}
    {dialog==='guide'&&<ProjectGuide close={closeDialog} choose={picker?()=>picker.postMessage('choose'):undefined}/>}
    {dialog==='search'&&<SearchChats threads={threads} projects={snapshot.projects} scope={scope} update={search} close={closeDialog}
      open={(item,anchor)=>open({id:item.id,project:item.project,anchor})}/>}
    {dialog==='drafts' && <Modal title={t('draft')} close={closeDialog}>
      <small>{text('草稿仅保存在当前标签页，服务重启后不会自动恢复。','Drafts stay in this tab and do not carry over to a restarted server.')}</small>
      <div className="results">{Object.entries(drafts).map(([k,item])=><div key={k} className="draft-row">
        <button type="button" className="row" onClick={()=>{
          if (!k.startsWith('side:')) {open(item.target);return}
          // 侧聊标签可能已经关闭。先定位项目，再从草稿目标恢复原线程，不把正文带入主对话。
          if (item.target.project!==project.id) newChat(item.target.project)
          show(undefined);if(mobile())hide(true)
          dock(item.target.project).open('side',item.target.id)
        }}><span className="ellipsis">{k.startsWith('side:')?`${t('side')} · `:''}{item.text||item.recall?.text}</span><small>{projectName(item.target.project)}</small></button>
        <button type="button" className="icon" disabled={restarted||pending||!!item.recall} title={text('丢弃草稿','Discard draft')} aria-label={text('丢弃草稿','Discard draft')} onClick={()=>navigation.discard(k)}><Trash2 size={14}/></button>
      </div>)}</div>
    </Modal>}
    {dialog && dialog!=='drafts' && dialog!=='search' && dialog!=='guide' && <Settings key={project.id} initial={dialog==='language'?'general':dialog} languageEntry={dialog==='language'} close={closeDialog} refresh={refresh}
      data={snapshot} project={project} pick={picker?()=>picker.postMessage('choose'):undefined} reset={()=>resize(null)}
      insert={draftLocked||inTerminal||Boolean(id&&!current)?undefined:name=>{
        edit(`/skill:${name} ${draft?.text?.replace(/^\/skill:\S+\s*/, '')??''}`);dismiss()
      }}/> }
    {alerts.last&&<div className="reminder" inert={drawer||covered} role="status"><button type="button" disabled={!!dialog} onClick={()=>{
      const thread=threads.find(item=>item.id===alerts.last?.thread)
      if(thread)open(thread);alerts.clear()
    }}>{alerts.last.label}</button><button type="button" className="icon" aria-label={t('close')} onClick={alerts.clear}>×</button></div>}
  </div></Interface.Provider>
}

/** 首次请求失败时允许手工重连；旧页面不会自动把授权带到新服务实例。 */
function Root() {
  const [initial,set]=useState<Snapshot>()
  const [failed,fail]=useState(false)
  useEffect(()=>{bootstrap().then(set).catch(()=>fail(true))},[])
  // 第一个快照前尚不知道用户偏好，只使用系统语言。成功后由 App 接管，避免旧页面缓存越过服务边界。
  const {locale,text}=messages({...defaults,language:'system'})
  useLayoutEffect(()=>{
    if(initial)return
    document.documentElement.lang=locale;document.documentElement.dir=locale==='ar'?'rtl':'ltr'
  },[initial,locale])
  if(initial)return <App initial={initial}/>
  return <main className="startup">{failed?<button type="button" className="primary" onClick={()=>location.reload()}>{text('连接失败，重新载入','Connection failed. Reload')}</button>:text('正在连接 Pi Workbench…','Connecting to Pi Workbench…')}</main>
}
createRoot(document.getElementById('root')!).render(<Root/>)
