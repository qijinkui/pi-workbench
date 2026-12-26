import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Activity, ArrowUp, ChartNoAxesColumn, ExternalLink, FileDiff, Files as FileIcon, Globe, MessageCirclePlus, PanelRightClose, Plus, Search, Square, SquareTerminal, X } from 'lucide-react'
import { busy, type Project, type Snapshot, type Thread } from '../../../packages/protocol'
import { api, usePreference, useSessionValue, useWorkspace } from './state'
import { Choice, Popup } from './components'
import { Files } from './Files'
import { Review } from './Review'
import { Approval } from './Approval'
import { Terminal } from './Terminal'
import type { Location, useNavigation } from './navigation'
import type { Position } from './Conversation'
import { Usage } from './Usage'
import {useText} from './locale'
import {sends} from './interface'

const Conversation=lazy(async()=>({default:(await import('./Conversation')).Conversation}))
const tools={activity:['活动',Activity],usage:['用量',ChartNoAxesColumn],review:['变更',FileDiff],files:['文件',FileIcon],search:['查找文件',Search],terminal:['终端',SquareTerminal],web:['浏览器',Globe],side:['侧聊',MessageCirclePlus]} as const
export type Pane=keyof typeof tools
interface Tab {id:string;kind:Pane;thread?:string}
interface Layout {tabs:Tab[];active:string;visible:boolean}

/** 标签只保存项目内的工具标识，不跨项目带出路径、网页、审批或侧聊正文。面板收起不等于关闭任务。 */
export function useDock() {
  const [projects,save]=useSessionValue<Record<string,Layout>>('dock',{})
  function layout(project:string) {
    const state=projects[project]??{tabs:[],active:'',visible:false}
    const update=(next:Layout)=>save(old=>({...old,[project]:next}))
    function open(kind:Pane,thread?:string) {
      const id=thread?`${kind}:${thread}`:kind
      save(old=>{
        const tabs=old[project]?.tabs??[]
        return {...old,[project]:{active:id,visible:true,tabs:tabs.some(t=>t.id===id)?tabs:[...tabs,{id,kind,thread}]}}
      })
    }
    function close(id:string) {
      const tabs=state.tabs.filter(t=>t.id!==id)
      const active=id===state.active?tabs.at(-1)?.id??'':state.active
      update({tabs,active,visible:!!active})
    }
    // 媒体查询可能在关闭标签和新建侧聊之间触发，仅读取最新状态的 visible，不能写回过期标签快照。
    const hide=()=>save(old=>old[project]?.visible?{...old,[project]:{...old[project],visible:false}}:old)
    return {...state,open,close,hide,toggle:()=>state.visible?hide():state.active?update({...state,visible:true}):open('activity')}
  }
  return layout
}

type Props={companion:ReturnType<typeof useNavigation>['companion'];layout:ReturnType<ReturnType<typeof useDock>>;project:Project;data:Snapshot;current?:Thread;open:(target:Location)=>void;
  insert:(name:string,text:string)=>void;pending:boolean;pick?:()=>void}

/** 只订阅当前标签的独立线程；切回时以服务器快照恢复运行和审批，绝不重发或自动批准。 */
function Companion({data,id,project,open,terminal,companion}:{data:Snapshot;id:string;project:string;open:Props['open'];terminal:boolean;companion:Props['companion']}) {
  const {snapshot,error,refresh}=useWorkspace(id,data)
  const t=snapshot.selected
  const side=t && !terminal && t.id===id && t.project===project && !t.terminal?companion(t):undefined
  const draft=side?.entry,writing=side?.writing
  const [problem,warn]=useState('')
  const positions=useRef(new Map<string,Position>()).current
  useEffect(()=>{
    if (draft?.attempted) void side?.submit(true).catch(()=>warn(text('无法核对侧聊回执，草稿已保留。','Side chat receipt unavailable. Draft kept.')))
  },[id,draft?.requestId,draft?.attempted])
  const {ui,text}=useText()
  if (!t || t.id!==id || t.project!==project || Boolean(t.terminal)!==terminal) return <p className="empty">{error||'正在读取任务…'}</p>
  const model=snapshot.models.find(m=>m.id===t.model)
  const allowed=model && t.level && (!model.levels||model.levels.includes(t.level))
  async function stop() {
    if (!t?.runId) return
    try {await api(`stop/${encodeURIComponent(id)}/${t.runId}`,{});refresh()} catch {warn(text('停止未确认，请检查该任务。','Stop unconfirmed. Check the task.'))}
  }
  // 续聊只提交明确选择的这个线程，不使用主输入框的模型或权限。丢包时保留原键，重试仍由后端去重。
  async function send() {
    if (!allowed || !t || busy(t.phase) || writing || !draft?.text.trim() || side?.changed) return
    warn('')
    try {await side?.submit()} catch(e) {warn((e as Error).message)} finally {refresh()}
  }
  return <div className="companion stage">
    <header><strong className="ellipsis">{t.title}</strong><span className="spacer"/><button className="chip" onClick={()=>open({project,id})}>{text('在主区打开','Open in main pane')}<ExternalLink size={13}/></button></header>
    {(problem||error) && <div className="notice">{problem||error}</div>}
    {terminal?<Terminal thread={t} refresh={refresh} stop={stop}/>:<>
      <small className="side-hint">{t.access==='coding'?text('当前轮逐次审批 · 侧聊发送仅对话','Current turn asks each time · side messages are chat only'):text('独立会话 · 仅对话','Separate chat · no tools')} · {allowed?`${t.model} · ${t.level}`:text('请在主区重新选择模型','Choose a model in the main pane')}</small>
      {t.waiting && <div className="banner">{text('有操作待审批，请在主区打开此会话处理。','Open this chat in the main pane to review a pending action.')}</div>}
      <Suspense fallback={<div className="startup">加载中…</div>}><Conversation thread={t} positions={positions}/></Suspense>
      {draft && side?.changed && <div className="banner stale">{text('原草稿：','Draft: ')}{draft.choice.model} · {draft.choice.level}
        <button disabled={!allowed||writing} onClick={()=>side.update(draft.text,true)}>{text('确认使用当前模型和档位','Use current model and reasoning')}</button></div>}
      <div className="side-compose"><textarea rows={1} aria-label={text('侧聊消息','Side message')} spellCheck={ui.spellcheck} dir="auto" placeholder={text('继续侧聊','Continue side chat')} readOnly={writing} maxLength={60000} value={draft?.text??''}
        onChange={e=>side?.update(e.target.value)} onKeyDown={e=>{
          if (sends(e,draft?.text??'',ui.sendKey)) {e.preventDefault();if(!e.repeat)void send()}
        }}/>
        {busy(t.phase)?<button className="send" aria-label="停止侧聊" disabled={t.phase==='stopping'} onClick={stop}><Square size={12}/></button>:
          <button className="send" aria-label="发送侧聊" disabled={!allowed||writing||side?.changed||!draft?.text.trim()} onClick={send}><ArrowUp size={16}/></button>}</div>
    </>}
    {terminal && t.approval && <Approval key={t.approval.id} thread={t} demo={snapshot.demo} refresh={refresh}/>}
  </div>
}

/** 只在用户输入并确认后请求 HTTPS 页面。禁止脚本、表单、弹窗和顶层导航，不代理或绕过网站嵌入限制。 */
function BrowserPane() {
  const [value,edit]=useState(''),[url,load]=useState(''),[bad,fail]=useState(false)
  return <div className="web-pane"><form onSubmit={e=>{
    e.preventDefault()
    try {
      const target=new URL(value)
      if (target.protocol!=='https:' || target.username || target.password) throw new Error()
      load(target.href);fail(false)
    } catch {fail(true)}
  }}><Globe size={15}/><input aria-label="网页地址" value={value} onChange={e=>edit(e.target.value)} placeholder="https://…" autoComplete="off"/><button className="secondary">打开</button></form>
    {bad && <p className="notice">请输入不含账号密码的 HTTPS 地址。</p>}
    <small>只读预览，禁用脚本。网站可能拒绝嵌入。{url && <a href={url} target="_blank" rel="noreferrer noopener">在外部打开</a>}</small>
    {url && <iframe sandbox="" referrerPolicy="no-referrer" title="网页预览" src={url}/>}</div>
}

/** 右侧工作区在自动发现模式也可用。受信项目以外只显示授权说明，不提前请求文件、Git 或终端。 */
export function Dock({layout,project,data,current,open,insert,pending,pick,companion}:Props) {
  const {t:label,text:tr}=useText()
  const title=(kind:Pane)=>kind==='search'?tr('查找文件','Find file'):label(kind==='review'?'changes':kind)
  const [width,resize]=usePreference('dock-width',460)
  const tab=layout.tabs.find(t=>t.id===layout.active)
  const active=useRef<HTMLButtonElement>(null)
  useLayoutEffect(()=>{active.current?.scrollIntoView({block:'nearest',inline:'nearest'})},[tab?.id])
  const terminal=data.threads.find(t=>t.project===project.id && t.terminal)
  const list=data.threads.filter(t=>t.project===project.id && (!t.terminal||t.updated))
  const running=list.filter(t=>busy(t.phase)||t.external)
  if (!tab) return null
  const close=()=>layout.close(tab.id)
  const kind=tab.kind
  const locked=project.discovered && ['files','review','search'].includes(kind) || kind==='terminal' && !terminal
  const usage=current?.messages.flatMap(m=>m.metrics?[m.metrics]:[])??[]
  return <aside className="dock" style={{width}} aria-label="右侧工作区">
    <div className="grip" role="separator" aria-label="调整右侧工作区" aria-orientation="vertical" onPointerDown={e=>e.currentTarget.setPointerCapture(e.pointerId)}
      onPointerMove={e=>{if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(Math.min(900,Math.max(330,document.dir==='rtl'?e.clientX:window.innerWidth-e.clientX)))}}/>
    <header className="dock-head"><div className="tabs">{layout.tabs.map(t=>{
      const name=title(t.kind),Icon=tools[t.kind][1],selected=t.id===tab.id
      return <div key={t.id} className={selected?'tab selected':'tab'}><button ref={selected?active:undefined} aria-pressed={selected} onClick={()=>layout.open(t.kind,t.thread)}><Icon size={14}/>{name}</button>
        <button className="icon" aria-label={`关闭${name}标签`} onClick={()=>layout.close(t.id)}><X size={12}/></button></div>
    })}</div>
    <Popup label="新建标签页" trigger={<Plus size={17}/>} align="end">{(Object.keys(tools) as Pane[]).filter(k=>k!=='side').map(k=>{
      const name=title(k),Icon=tools[k][1];return <Choice key={k} onPick={()=>layout.open(k)}><Icon size={15}/>{name}</Choice>
    })}</Popup><button className="icon" aria-label="收起右侧工作区" onClick={layout.hide}><PanelRightClose size={16}/></button></header>
    <div className="dock-content" key={tab.id}>
      {locked?<div className="dock-body"><h2>{title(kind)}</h2><p>{tr(`请先打开可信项目${kind==='terminal'?'并启用本地终端':''}。历史记录不会授予目录访问权限。`,`Open a trusted project${kind==='terminal'?' and enable the terminal':''}. History does not grant directory access.`)}</p>
        {pick?<button className="secondary" onClick={pick}>打开项目</button>:<code>corepack pnpm start --workspace /path/to/project{kind==='terminal'?' --terminal':''}</code>}</div>:
        kind==='files'||kind==='search'?<Files project={project} close={close} pending={pending} insert={insert} focusSearch={kind==='search'}/>:
        kind==='review'?<Review project={project} close={close} demo={data.demo}/>:
        kind==='web'?<BrowserPane/>:
        kind==='terminal'||kind==='side'?<Companion companion={companion} data={data} id={tab.thread??terminal!.id} project={project.id} open={open} terminal={kind==='terminal'}/>:
        kind==='usage'?<div className="dock-body"><h2>会话用量</h2><p>{current?.title??'选择一条会话查看用量'} · 最近载入的消息</p>
          {!usage.length && <small>还没有已记录的轮次数据。</small>}
          {usage.slice().reverse().map((m,i)=><div className="usage-row" key={i}><strong>{i?`之前第 ${i} 轮`:'最近一轮'}</strong><Usage data={m}/></div>)}</div>:
        <div className="dock-body"><h2>工作区活动</h2><p>{project.name} · {project.discovered?'同步历史，仅对话':data.demo?'离线演示':'可信项目'} · {list.length} 个会话</p>
          <div className="quick-tools">{(['review','files','terminal','web','usage'] as const).map(k=>{const name=title(k),Icon=tools[k][1];return <button className="secondary" key={k} onClick={()=>layout.open(k)}><Icon size={14}/>{name}</button>})}</div>
          <h3>进行中 · {running.length}</h3>{!running.length && <small>{data.sync?.bridge!=='connected'?'没有工作台任务，外部状态未知。':'当前没有运行中的任务。'}</small>}
          {running.map(t=><button key={t.id} className="row" onClick={()=>open(t)}><Activity size={14}/><span className="ellipsis">{t.title}</span><small>{t.external?'外部 · 只读':t.waiting?'待审批':'运行中'}</small></button>)}
          <h3>最近会话</h3>{list.slice(0,30).map(t=><button className="row" key={t.id} onClick={()=>open(t)}><span className="ellipsis">{t.title}</span></button>)}</div>}
    </div>
  </aside>
}
