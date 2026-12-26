import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, Check, ChevronDown, FileText, GitBranch, Laptop, ListPlus, MessageCirclePlus, ArrowRight, ArrowUpFromLine, Paperclip, Plus, Search, Shield, SlidersHorizontal, Square } from 'lucide-react'
import { busy, levels, type Access, type Level, type Model, type Phase, type Project, type Prompt, type Snapshot } from '../../../packages/protocol'
import { Choice, Divider, Label, Modal, Popup } from './components'
import {useText} from './locale'
import {sends} from './interface'
import {pair,type Feedback} from './feedback'

export const levelsCN:Record<Level,string> = { off: '关闭', minimal:'极低', low: '低', medium: '中', high: '高', xhigh:'超高', max:'最高' }

/** 大目录按供应商和模型 ID 联合搜索；同名模型不共享选择状态，也不会把整份上游配置送给浏览器。 */
function ModelPicker({data,current,pick,close}:{data:Snapshot;current?:Model;pick:(m:Model)=>void;close:()=>void}) {
  const {t,text,locale}=useText()
  const [query,search]=useState('')
  const matches=data.models.filter(m=>m.id.toLowerCase().includes(query.toLowerCase().trim()))
  return <Modal title={data.demo?text('演示模型','Demo models'):text('选择模型','Choose model')} close={close}>
    <div className="search"><Search size={16}/><input autoFocus placeholder={text('搜索模型或供应商','Search models or providers')} value={query} onChange={e=>search(e.target.value)}
      onKeyDown={e=>{if(e.key==='Enter' && !e.nativeEvent.isComposing && matches.length===1) pick(matches[0])}}/></div>
    <div className="results model-list">{matches.map(m=><button key={m.id} data-model={m.id} title={`${m.id}${m.context?` · ${text('上下文','Context')} ${m.context.toLocaleString(locale)} tokens`:''}`}
      aria-pressed={current?.id===m.id} onClick={()=>pick(m)}>{current?.id===m.id && <Check size={15}/>}<span className="ellipsis">{m.name}</span><small className="ellipsis">{m.provider}</small></button>)}
      {!matches.length && <p className="empty">{text('没有匹配的模型','No matching models')}</p>}</div>
    <p className="muted">{data.demo?text('离线演示，不访问供应商','Offline demo. No provider requests.'):`${data.models.length} ${t('models')} · ${new Set(data.models.map(m=>m.provider)).size} ${t('providers')}`}</p>
  </Modal>
}
interface Props {
  selected:{model:string;level:Level}; stale:boolean; choose:(model:string,level:Level)=>void; revision?:string
  data: Snapshot; project: Project; id?: string; phase?: Phase; text: string; pending: boolean
  runId?: string; currentAccess?:Access; files:()=>void; skills:()=>void; manageModels:()=>void; shortcut:'steer'|'followUp'
  edit: (value: string) => void; send: (input: Prompt,side?:boolean) => void; stop: () => void; change: (id: string) => void
}

/**
 * 输入区只负责组装请求。草稿在上层按项目/线程隔离，提交失败不清空；权限默认对话，
 * 即使后端允许工具也需要用户在当前会话显式切换。附件先插入可编辑正文而非静默上传。
 */
export function Composer({ data, selected, stale, choose, revision, project, id, phase, text, pending, edit, send, stop, change, runId, currentAccess, files, skills, manageModels, shortcut }: Props) {
  const {t,text:tr,ui,show,locale}=useText()
  const steer=tr('引导','Steer'),followUp=tr('排队','Follow-up')
  const keyHint=ui.sendKey==='modifier'||ui.sendKey==='multiline'&&text.includes('\n')?'⌘ / Ctrl + ↵':'↵'
  const area = useRef<HTMLTextAreaElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const [picking,showModels]=useState(false)
  const [access, setAccess] = useState<Access>('chat')
  const [error, fail] = useState<Feedback>('')
  const [loading, setLoading] = useState(false)
  const model = data.models.find(m => m.id === selected.model)
  const allowed:readonly Level[]=model?.levels ?? levels
  const level=selected.level
  // 配置更新可能只改变同名模型的档位。不能把已有草稿静默改为更高成本的默认档位。
  const unsupported=!!model && !allowed.includes(level)
  const running = busy(phase)
  function pick(m:Model) {
    const next=m.id===selected.model && !unsupported?level:m.preferred??'medium'
    choose(m.id,next);showModels(false)
  }
  // 权限按轮次重选。服务端快照仅用于显示当前操作，不影响下一次提交的权限。
  useLayoutEffect(()=>{ if(running)setAccess('chat') },[running,runId])
  const disabled = stale || pending || loading || !model || unsupported || !text.trim() || text.length > 60000
  useLayoutEffect(() => {
    const el = area.current!
    el.style.height = '0px'
    el.style.height = Math.min(210, Math.max(40, el.scrollHeight)) + 'px'
  }, [text,ui.chatSize,ui.width,ui.uiFont,ui.uiWeight])
  const thread=data.selected?.id===id?data.selected:undefined
  const queue=thread?.followUps??[]
  const canSteer=thread?.canSteer && thread.model===model?.id && thread.level===level && !text.trimStart().startsWith('/')
  function submit(mode:'send'|'side'|'steer'|'followUp'='send') {
    if (disabled || (running && (!runId || phase==='stopping' || mode==='send'))) return
    if (mode==='steer'&&!canSteer) {fail(pair('当前无法引导，请检查模型、档位或待交付的引导。斜杠指令请用“排队”。','Check the current model, reasoning and pending steer. Use Follow-up for commands.'));return}
    if (mode==='followUp' && queue.length>=8) {fail(pair('后续队列已满，请等待当前任务完成。','Queue full. Wait for the current task to finish.'));return}
    fail('')
    const delivery=mode==='steer'||mode==='followUp'?mode:undefined
    send({project:project.id,thread:id,revision,text:text.trim(),level,model:model.id,access:running?'chat':access,
      after:delivery?runId:undefined,delivery},mode==='side')
  }
  async function insert(attachment: File) {
    fail(''); setLoading(true)
    try {
      if (attachment.size > 48000) return fail(pair('请选择不超过 48 KB 的文本文件','Choose a text file up to 48 KB.'))
      const content = new TextDecoder('utf-8', { fatal: true }).decode(await attachment.arrayBuffer())
      if (content.includes('\0')) return fail(pair('文件不是普通文本','Not a plain text file.'))
      const next = `${text}${text ? '\n' : ''}${attachment.name}\n\`\`\`\n${content}\n\`\`\`\n`
      if (next.length > 60000) return fail(pair('加入文件后消息过长','Adding this file would exceed the message limit.'))
      if (area.current) edit(next)
    } catch (e) { fail(e instanceof TypeError ? pair('只支持 UTF-8 文本文件','Only UTF-8 text files are supported.') : pair('无法读取文件。','Could not read the file.')) }
    finally { setLoading(false) }
  }
  return <div className="composer-wrap column">
    {picking && <ModelPicker data={data} current={model} pick={pick} close={()=>showModels(false)}/>}
    {(error || !model || text.length > 60000) && <p className="notice" role="alert">{show(error) || (!model ? data.models.length?tr('原模型不可用，请重新选择后发送。','Previous model unavailable. Select a model before sending.'):tr('未发现模型，请在 Pi CLI 登录供应商后刷新。','No available models. Check your provider or sign in with Pi CLI and refresh.') : tr('消息过长，请缩短到 60,000 字符以内。','Limit the message to 60,000 characters.'))}</p>}
    {unsupported && <p className="notice" role="alert">{tr('原思考深度已不可用，请重新选择后发送。','Previous reasoning level unavailable. Choose another before sending.')}</p>}
    {thread?.steering && <div className="queue ellipsis" title={thread.steering}>{steer} · {tr('待交付：','Pending: ')}{thread.steering}</div>}
    {!!queue.length && <details className="queue"><summary>{followUp} · {queue.length}/8 <span className="ellipsis">{queue[0]}</span><ChevronDown size={12}/></summary>
      <div>{queue.map((v,i)=><p key={i}>{i+1}. {v}</p>)}</div></details>}
    <div className="context-row">
      {id ? <span className="chip"><Laptop size={14}/>{t('local')}</span> : <Popup label={tr('选择项目','Choose project')} className="chip" trigger={<><Laptop size={14}/>{project.name}<ChevronDown size={12}/></>}>
        <Label>{tr('本地工作区','Local workspace')}</Label>{data.projects.map(p => <Choice key={p.id} checked={p.id === project.id} onPick={() => change(p.id)}>{p.name}</Choice>)}
      </Popup>}
      {revision && <span className="source-note ellipsis" title={tr('仅同步已保存的消息。发送将把现有上下文交给所选模型，派生新会话，不改写来源。','Sending shares saved context with the selected model and creates a copy. The source stays unchanged.')}>{tr('Pi 同步 · 发送将派生副本','Pi sync · Sending creates a copy')}</span>}
      {running && <small className="current-access">{tr('当前','Now')}: {t(currentAccess==='coding'?'ask':'chat')}</small>}
      {ui.showContext&&model?.context&&<small className="context-limit ellipsis" title={t('showContext')}>{model.context.toLocaleString(locale)} tokens</small>}
      {project.branch && <span className="chip branch" title={project.branch}><GitBranch size={14}/><span className="ellipsis">{project.branch}</span></span>}
    </div>
    <div className={`composer ${running?'operating':''}`}>
      <div className="write-row"><textarea id="prompt" dir="auto" aria-label={t('message')} spellCheck={ui.spellcheck} rows={1} ref={area} value={text} readOnly={pending || loading}
        placeholder={t(running?'running':id?'more':'input')}
        onChange={e => { fail(''); edit(e.target.value) }}
        onKeyDown={e => {
          // 中文选词的 Enter 在部分 WebKit 上只设置 229，不能把确认候选词误判为发送。
          if (sends(e,text,ui.sendKey)) {
            e.preventDefault()
            if (!e.repeat) submit(!running?'send':e.altKey?(shortcut==='steer'?'followUp':'steer'):shortcut)
          }
        }}/>
      {running && <div className="run-actions">
        <button className="side-action" aria-label={tr('发起侧边聊天','Start side chat')} title={tr('独立发送，不带主对话上下文，不影响主任务','Separate chat without main thread context or permissions')} disabled={disabled||phase==='stopping'} onClick={()=>submit('side')}><MessageCirclePlus size={16}/></button>
        <button className="steer-action" disabled={disabled||!canSteer||phase==='stopping'} title={tr('使用当前模型和权限，在工具执行后引导下一步；不会跳过审批','Keeps current model and permissions. Does not skip approvals.')} onClick={()=>submit('steer')}><ArrowRight size={16}/>{steer}</button>
        <button className="follow-action" disabled={disabled||queue.length>=8||phase==='stopping'} title={tr('成功完成后，仅对话发送','Chat only after success')} onClick={()=>submit('followUp')}><ArrowUpFromLine size={16}/>{followUp}</button>
      </div>}</div>
      <div className="composer-bar">
        <input hidden type="file" ref={file} onChange={e => { const f=e.target.files?.[0]; e.target.value=''; if (f) void insert(f) }}/>
        <Popup label={tr('添加内容','Add content')} trigger={<Plus size={19}/>} side="top">
          <Choice disabled={project.discovered} onPick={files}><FileText size={15}/>{tr('引用项目文件','Reference project file')}</Choice>
          <Choice onPick={skills}><ListPlus size={15}/>{tr('使用技能','Use skill')}</Choice>
          <Choice onPick={manageModels}><SlidersHorizontal size={15}/>{tr('管理模型','Manage models')}</Choice>
          <Choice disabled={pending || loading} onPick={() => file.current?.click()}><Paperclip size={15}/>{tr('插入文本文件','Insert text file')}</Choice>
          <Choice disabled={pending || loading} onPick={() => edit(text + tr('请先分析需求并列出实施计划，暂不修改代码。','Analyze the requirements and propose a plan. Do not modify code yet.'))}><FileText size={15}/>{tr('插入规划提示','Insert planning prompt')}</Choice>
        </Popup>
        {running ? <span className="chip permission" title={tr('引导沿用当前轮权限；排队和侧聊仅对话','Steer keeps this turn’s access; follow-ups and side chats are chat only')}><Shield size={15}/><span>{keyHint} {shortcut==='steer'?steer:followUp}</span></span> : <Popup label={tr('工具权限','Tool access')} className={`chip permission ${access}`} side="top" trigger={<><Shield size={15}/><span>{t(access==='chat'?'chat':'ask')}</span><ChevronDown size={12}/></>}>
          <Choice checked={access==='chat'} onPick={() => setAccess('chat')}>{t('chat')}</Choice>
          <Choice disabled={!data.coding} checked={access==='coding'} onPick={() => setAccess('coding')}>{tr('编码','Coding')} · {t('ask')}</Choice>
          {!data.coding && <Label>{project.discovered?tr('请打开可信项目并启用编码工具','Open a trusted project and enable coding tools'):tr('启动时未启用 --tools','Not started with --tools')}</Label>}
        </Popup>}
        <span className="spacer"/>
        <button className="chip model" aria-label={tr('选择模型','Choose model')} title={model?.id??tr('选择模型','Choose model')} onClick={()=>showModels(true)}>
          <span className="ellipsis">{model && data.models.some(m=>m.name===model.name && m.provider!==model.provider)?model.id:model?.name ?? tr('选择模型','Choose model')}</span><ChevronDown size={12}/></button>
        <Popup label={tr('思考深度','Reasoning')} align="end" side="top" className="chip level" trigger={<><SlidersHorizontal size={14}/>{tr(levelsCN[level],level)}<ChevronDown size={12}/></>}>
          <Label>{allowed.length===1?tr('当前模型仅支持此档位','Only supported level'):tr('思考深度','Reasoning')}</Label><Divider/>{allowed.map(l => <Choice key={l} disabled={!model} checked={l===level} onPick={() => {if(model)choose(model.id,l)}}>{tr(levelsCN[l],l)}</Choice>)}
        </Popup>
        {running ? <button className="stop-action" aria-label={t('stop')} disabled={phase==='stopping'} onClick={stop}><Square size={11} fill="currentColor"/>{t('stop')}</button> :
          <button className="send" aria-label={t('send')} title={`${t('send')} ${keyHint}`} disabled={disabled} onClick={()=>submit()}><ArrowUp size={18} strokeWidth={2.4}/></button>}
      </div>
    </div>
  </div>
}
