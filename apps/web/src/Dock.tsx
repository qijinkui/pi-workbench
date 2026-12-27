import { useEffect, useLayoutEffect, useRef, useState } from 'react'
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
import {failure,heading,pair,type Feedback} from './feedback'
import {levelsCN} from './Composer'
import {sends} from './interface'

import {Conversation} from './Deferred'
const tools={activity:Activity,usage:ChartNoAxesColumn,review:FileDiff,files:FileIcon,search:Search,terminal:SquareTerminal,web:Globe,side:MessageCirclePlus} as const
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
    function toggle(){
      if(state.visible)hide()
      else if(state.active)update({...state,visible:true})
      else open('activity')
    }
    return {...state,open,close,hide,toggle}
  }
  return layout
}

type Props={inert?:boolean;companion:ReturnType<typeof useNavigation>['companion'];layout:ReturnType<ReturnType<typeof useDock>>;project:Project;data:Snapshot;current?:Thread;open:(target:Location)=>void;
  insert:(name:string,text:string)=>void;pending:boolean;pick?:()=>void}

/** 只订阅当前标签的独立线程；切回时以服务器快照恢复运行和审批，绝不重发或自动批准。 */
function Companion({data,id,project,open,terminal,companion}:{data:Snapshot;id:string;project:string;open:Props['open'];terminal:boolean;companion:Props['companion']}) {
  const {snapshot,error,refresh,restarted}=useWorkspace(id,data)
  const t=snapshot.selected
  const side=t && !terminal && t.id===id && t.project===project && !t.terminal?companion(t):undefined
  const draft=side?.entry,writing=side?.writing||restarted
  const [problem,warn]=useState<Feedback>('')
  const positions=useRef(new Map<string,Position>()).current
  useEffect(()=>{
    if (draft?.attempted) void side?.submit(true).catch(()=>warn(pair('无法核对侧聊回执，草稿已保留。','Side chat receipt unavailable. Draft kept.')))
  },[id,draft?.requestId,draft?.attempted])
  const {ui,text,show}=useText()
  if (!t || t.id!==id || t.project!==project || Boolean(t.terminal)!==terminal) return <p className="empty">{show(error)||text('正在读取任务…','Loading task…')}</p>
  const model=snapshot.models.find(m=>m.id===t.model)
  const allowed=model && t.level && (!model.levels||model.levels.includes(t.level))
  async function stop() {
    if (!t?.runId) return
    try {await api(`stop/${encodeURIComponent(id)}/${t.runId}`,{});refresh()} catch {warn(pair('停止未确认，请检查该任务。','Stop unconfirmed. Check the task.'))}
  }
  // 续聊只提交明确选择的这个线程，不使用主输入框的模型或权限。丢包时保留原键，重试仍由后端去重。
  async function send() {
    if (!allowed || !t || busy(t.phase) || writing || !draft?.text.trim() || side?.changed) return
    warn('')
    try {await side?.submit()} catch(e) {warn(failure(e,'请核对消息，草稿已保留。','Check the message. Your draft is preserved.'))} finally {refresh()}
  }
  let hint=text('独立会话 · 仅对话','Separate chat · no tools')
  if(t.side)hint=text('背景已冻结 · 仅对话','Frozen context · no tools')
  else if(t.access==='coding')hint=text('当前轮逐次审批 · 侧聊发送仅对话','Current turn asks each time · side messages are chat only')
  return <div className="companion stage">
    <header><strong className="ellipsis">{data.threads.find(item=>item.id===id)?.title??heading(t,text)}</strong><span className="spacer"/><button type="button" className="chip" onClick={()=>open({project,id})}>{text('在主区打开','Open in main pane')}<ExternalLink size={13}/></button></header>
    {restarted&&<div className="notice">{text('服务已重启。收起面板，在主区取回草稿。','Service restarted. Collapse this panel to recover drafts in the main pane.')}</div>}
    {!restarted&&(problem||error) && <div className="notice">{show(problem||error)}</div>}
    {terminal?<Terminal thread={t} refresh={refresh} stop={stop}/>:<>
      <small className="side-hint">{hint} · {allowed&&t.level?`${t.model} · ${text(levelsCN[t.level],t.level)}`:text('请在主区重新选择模型','Choose a model in the main pane')}</small>
      {t.waiting && <div className="banner">{text('有操作待审批，请在主区打开此会话处理。','Open this chat in the main pane to review a pending action.')}</div>}
      <Conversation thread={t} positions={positions}/>
      {draft && side?.changed && <div className="banner stale">{text('原草稿：','Draft: ')}{draft.choice.model} · {text(levelsCN[draft.choice.level],draft.choice.level)}
        <button type="button" disabled={!allowed||writing} onClick={()=>side.update(draft.text,true)}>{text('确认使用当前模型和档位','Use current model and reasoning')}</button></div>}
      <div className="side-compose"><textarea rows={1} aria-label={text('侧聊消息','Side message')} spellCheck={ui.spellcheck} dir="auto" placeholder={text('继续侧聊','Continue side chat')} readOnly={writing} maxLength={60000} value={draft?.text??''}
        onChange={e=>side?.update(e.target.value)} onKeyDown={e=>{
          if (sends(e,draft?.text??'',ui.sendKey)) {e.preventDefault();if(!e.repeat)void send()}
        }}/>
        {busy(t.phase)?<button type="button" className="send" aria-label={text('停止侧聊','Stop side chat')} disabled={t.phase==='stopping'} onClick={stop}><Square size={12}/></button>:
          <button type="button" className="send" aria-label={text('发送侧聊','Send side message')} disabled={!allowed||writing||side?.changed||!draft?.text.trim()} onClick={send}><ArrowUp size={16}/></button>}</div>
    </>}
    {terminal && t.approval && <Approval key={t.approval.id} thread={t} demo={snapshot.demo} refresh={refresh}/>}
  </div>
}

/** 只在用户输入并确认后请求 HTTPS 页面。禁止脚本、表单、弹窗和顶层导航，不代理或绕过网站嵌入限制。 */
function BrowserPane() {
  const {text}=useText()
  const [value,edit]=useState(''),[url,load]=useState(''),[bad,fail]=useState(false)
  return <div className="web-pane"><form onSubmit={e=>{
    e.preventDefault()
    try {
      const target=new URL(value)
      if (target.protocol!=='https:' || target.username || target.password) throw new Error()
      load(target.href);fail(false)
    } catch {fail(true)}
  }}><Globe size={15}/><input aria-label={text('网页地址','Web address')} value={value} onChange={e=>edit(e.target.value)} placeholder="https://…" autoComplete="off"/><button type="submit" className="secondary">{text('打开','Open')}</button></form>
    {bad && <p className="notice">{text('请输入不含账号密码的 HTTPS 地址。','Enter an HTTPS URL without credentials.')}</p>}
    <small>{text('只读预览，禁用脚本。网站可能拒绝嵌入。','Read-only preview. Scripts are disabled. Sites may block embedding. ')}{url && <a href={url} target="_blank" rel="noreferrer noopener">{text('在外部打开','Open externally')}</a>}</small>
    {url && <iframe sandbox="" referrerPolicy="no-referrer" title={text('网页预览','Web preview')} src={url}/>}</div>
}

/** 右侧工作区在自动发现模式也可用。受信项目以外只显示授权说明，不提前请求文件、Git 或终端。 */
export function Dock({layout,project,data,current,open,insert,pending,pick,companion,inert}:Props) {
  const {t:label,text:tr,locale}=useText()
  const title=(kind:Pane)=>kind==='search'?tr('查找文件','Find file'):label(kind==='review'?'changes':kind)
  const [width,resize]=usePreference('dock-width',460)
  const tab=layout.tabs.find(t=>t.id===layout.active)
  const active=useRef<HTMLButtonElement>(null)
  useLayoutEffect(()=>{active.current?.scrollIntoView({block:'nearest',inline:'nearest'})},[tab?.id,locale])
  const terminal=data.threads.find(t=>t.project===project.id && t.terminal)
  const list=data.threads.filter(t=>t.project===project.id && (!t.terminal||t.updated))
  const running=list.filter(t=>busy(t.phase)||t.external)
  if (!tab) return null
  const close=()=>layout.close(tab.id)
  const kind=tab.kind
  const locked=project.discovered && ['files','review','search'].includes(kind) || kind==='terminal' && !terminal
  const usage=current?.messages.flatMap(m=>m.metrics?[m.metrics]:[])??[]
  const trusted=data.demo?label('demo'):tr('可信项目','Trusted project')
  const scope=project.discovered?tr('同步历史，仅对话','Synced history, chat only'):trusted
  function status(item:Snapshot['threads'][number]){
    if(item.external)return tr('外部 · 只读','External · read only')
    if(item.waiting)return tr('待审批','Awaiting approval')
    return item.phase==='stopping'?tr('正在停止','Stopping'):tr('运行中','Running')
  }
  return <aside inert={inert} className="dock" style={{width}} aria-label={tr('右侧工作区','Right panel')}>
    <hr className="grip" aria-label={tr('调整右侧工作区','Resize right panel')} aria-orientation="vertical" onPointerDown={e=>e.currentTarget.setPointerCapture(e.pointerId)}
      onPointerMove={e=>{if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(Math.min(900,Math.max(330,document.dir==='rtl'?e.clientX:window.innerWidth-e.clientX)))}}/>
    <header className="dock-head"><div className="tabs">{layout.tabs.map(t=>{
      const name=title(t.kind),Icon=tools[t.kind],selected=t.id===tab.id
      return <div key={t.id} className={selected?'tab selected':'tab'}><button type="button" ref={selected?active:undefined} aria-pressed={selected} onClick={()=>layout.open(t.kind,t.thread)}><Icon size={14}/>{name}</button>
        <button type="button" className="icon" aria-label={tr(`关闭${name}标签`,`Close ${name} tab`)} onClick={()=>layout.close(t.id)}><X size={12}/></button></div>
    })}</div>
    <Popup label={tr('新建标签页','New tab')} trigger={<Plus size={17}/>} align="end">{(Object.keys(tools) as Pane[]).filter(k=>k!=='side').map(k=>{
      const name=title(k),Icon=tools[k];return <Choice key={k} onPick={()=>layout.open(k)}><Icon size={15}/>{name}</Choice>
    })}</Popup><button type="button" className="icon" aria-label={tr('收起右侧工作区','Collapse right panel')} onClick={layout.hide}><PanelRightClose size={16}/></button></header>
    <div className="dock-content" key={tab.id}>
      {locked&&<div className="dock-body"><h2>{title(kind)}</h2><p>{tr(`请先打开可信项目${kind==='terminal'?'并启用本地终端':''}。历史记录不会授予目录访问权限。`,`Open a trusted project${kind==='terminal'?' and enable the terminal':''}. History does not grant directory access.`)}</p>
        {pick&&<button type="button" className="secondary" onClick={pick}>{tr('打开项目','Open project')}</button>}</div>}
      {/* 受限面板只渲染授权引导，不能挂载触发读取的组件。终端 ID 由服务端目录提供。 */}
      {!locked&&(kind==='files'||kind==='search')&&<Files project={project} close={close} pending={pending} insert={insert} focusSearch={kind==='search'}/>}
      {!locked&&kind==='review'&&<Review project={project} close={close} demo={data.demo} sequence={data.changeSeq?.[project.id]??0}/>}
      {kind==='web'&&<BrowserPane/>}
      {kind==='terminal'&&terminal&&<Companion companion={companion} data={data} id={terminal.id} project={project.id} open={open} terminal/>}
      {kind==='side'&&tab.thread&&<Companion companion={companion} data={data} id={tab.thread} project={project.id} open={open} terminal={false}/>}
      {kind==='usage'&&<div className="dock-body"><h2>{tr('会话用量','Chat usage')}</h2>
          <p>{current?list.find(item=>item.id===current.id)?.title??heading(current,tr):tr('选择一条会话查看用量','Select a chat to see usage')} · {tr('最近载入的消息','Recently loaded messages')}</p>
          {!usage.length && <small>{tr('还没有已记录的轮次数据。','No usage recorded yet.')}</small>}
          {usage.slice().reverse().map((m,i)=><div className="usage-row" key={i}><strong>{i?tr(`之前第 ${i} 轮`,`${i} turn${i===1?'':'s'} ago`):tr('最近一轮','Latest turn')}</strong><Usage data={m}/></div>)}</div>}
      {kind==='activity'&&<div className="dock-body"><h2>{tr('工作区活动','Workspace activity')}</h2><p>{project.name} · {scope} · {list.length} {tr('个会话',list.length===1?'chat':'chats')}</p>
          <div className="quick-tools">{(['review','files','terminal','web','usage'] as const).map(k=>{const name=title(k),Icon=tools[k];return <button type="button" className="secondary" key={k} onClick={()=>layout.open(k)}><Icon size={14}/>{name}</button>})}</div>
          <h3>{tr('进行中','In progress')} · {running.length}</h3>{!running.length && <small>{!data.demo&&data.sync?.bridge!=='connected'?tr('没有工作台任务，外部状态未知。','No Workbench tasks. External status unknown.'):tr('当前没有运行中的任务。','No running tasks.')}</small>}
          {running.map(t=><button type="button" key={t.id} className="row" onClick={()=>open(t)}><Activity size={14}/><span className="ellipsis">{t.title}</span><small>{status(t)}</small></button>)}
          <h3>{tr('最近会话','Recent chats')}</h3>{list.slice(0,30).map(t=><button type="button" className="row" key={t.id} onClick={()=>open(t)}><span className="ellipsis">{t.title}</span></button>)}</div>}
    </div>
  </aside>
}
