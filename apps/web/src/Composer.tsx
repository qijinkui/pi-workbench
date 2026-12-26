import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, Check, ChevronDown, FileText, GitBranch, Laptop, ListPlus, MessageCirclePlus, ArrowRight, ArrowUpFromLine, Paperclip, Plus, Search, Shield, SlidersHorizontal, Square } from 'lucide-react'
import { busy, levels, type Access, type Level, type Model, type Phase, type Project, type Prompt, type Snapshot } from '../../../packages/protocol'
import { Choice, Divider, Label, Modal, Popup } from './components'

export const levelsCN:Record<Level,string> = { off: '关闭', minimal:'极低', low: '低', medium: '中', high: '高', xhigh:'超高', max:'最高' }

/** 大目录按供应商和模型 ID 联合搜索；同名模型不共享选择状态，也不会把整份上游配置送给浏览器。 */
function ModelPicker({data,current,pick,close}:{data:Snapshot;current?:Model;pick:(m:Model)=>void;close:()=>void}) {
  const [query,search]=useState('')
  const matches=data.models.filter(m=>m.id.toLowerCase().includes(query.toLowerCase().trim()))
  return <Modal title={data.demo?'演示模型':'选择模型'} close={close}>
    <div className="search"><Search size={16}/><input autoFocus placeholder="搜索模型或供应商" value={query} onChange={e=>search(e.target.value)}
      onKeyDown={e=>{if(e.key==='Enter' && !e.nativeEvent.isComposing && matches.length===1) pick(matches[0])}}/></div>
    <div className="results model-list">{matches.map(m=><button key={m.id} data-model={m.id} title={`${m.id}${m.context?` · 上下文 ${m.context.toLocaleString()} tokens`:''}`}
      aria-pressed={current?.id===m.id} onClick={()=>pick(m)}>{current?.id===m.id && <Check size={15}/>}<span className="ellipsis">{m.name}</span><small className="ellipsis">{m.provider}</small></button>)}
      {!matches.length && <p className="empty">没有匹配的模型</p>}</div>
    <p className="muted">{data.demo?'离线演示，不访问供应商':`Pi 可用模型 ${data.models.length} 个 · ${new Set(data.models.map(m=>m.provider)).size} 个供应商`}</p>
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
  const area = useRef<HTMLTextAreaElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const [picking,showModels]=useState(false)
  const [access, setAccess] = useState<Access>('chat')
  const [error, fail] = useState('')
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
  }, [text])
  const thread=data.selected?.id===id?data.selected:undefined
  const queue=thread?.followUps??[]
  const canSteer=thread?.canSteer && thread.model===model?.id && thread.level===level && !text.trimStart().startsWith('/')
  function submit(mode:'send'|'side'|'steer'|'followUp'='send') {
    if (disabled || (running && (!runId || phase==='stopping' || mode==='send'))) return
    if (mode==='steer'&&!canSteer) {fail('当前无法引导，请检查模型、档位或待交付的引导。斜杠指令请用 Follow-up。');return}
    if (mode==='followUp' && queue.length>=8) {fail('后续队列已满，请等待当前任务完成。');return}
    fail('')
    const delivery=mode==='steer'||mode==='followUp'?mode:undefined
    send({project:project.id,thread:id,revision,text:text.trim(),level,model:model.id,access:running?'chat':access,
      after:delivery?runId:undefined,delivery},mode==='side')
  }
  async function insert(attachment: File) {
    fail(''); setLoading(true)
    try {
      if (attachment.size > 48000) throw new Error('请选择不超过 48 KB 的文本文件')
      const content = new TextDecoder('utf-8', { fatal: true }).decode(await attachment.arrayBuffer())
      if (content.includes('\0')) throw new Error('文件不是普通文本')
      const next = `${text}${text ? '\n' : ''}${attachment.name}\n\`\`\`\n${content}\n\`\`\`\n`
      if (next.length > 60000) throw new Error('加入文件后消息过长')
      if (area.current) edit(next)
    } catch (e) { fail(e instanceof TypeError ? '只支持 UTF-8 文本文件' : (e as Error).message) }
    finally { setLoading(false) }
  }
  return <div className="composer-wrap column">
    {picking && <ModelPicker data={data} current={model} pick={pick} close={()=>showModels(false)}/>}
    {(error || !model || text.length > 60000) && <p className="notice" role="alert">{error || (!model ? data.models.length?'原模型不可用，请重新选择后发送。':'未发现模型，请在 Pi CLI 登录供应商后刷新。' : '消息过长，请缩短到 60,000 字符以内。')}</p>}
    {unsupported && <p className="notice" role="alert">原思考深度已不可用，请重新选择后发送。</p>}
    {thread?.steering && <div className="queue ellipsis" title={thread.steering}>Steer · 待交付：{thread.steering}</div>}
    {!!queue.length && <details className="queue"><summary>Follow-up · {queue.length}/8 <span className="ellipsis">{queue[0]}</span><ChevronDown size={12}/></summary>
      <div>{queue.map((v,i)=><p key={i}>{i+1}. {v}</p>)}</div></details>}
    <div className="context-row">
      {id ? <span className="chip"><Laptop size={14}/>本地</span> : <Popup label="选择项目" className="chip" trigger={<><Laptop size={14}/>{project.name}<ChevronDown size={12}/></>}>
        <Label>本地工作区</Label>{data.projects.map(p => <Choice key={p.id} checked={p.id === project.id} onPick={() => change(p.id)}>{p.name}</Choice>)}
      </Popup>}
      {revision && <span className="source-note ellipsis" title="仅同步已保存的消息。发送将把现有上下文交给所选模型，派生新会话，不改写来源。">Pi 同步 · 发送将派生副本</span>}
      {running && <small className="current-access">当前：{currentAccess==='coding'?'逐次审批':'仅对话'}</small>}
      {project.branch && <span className="chip branch" title={project.branch}><GitBranch size={14}/><span className="ellipsis">{project.branch}</span></span>}
    </div>
    <div className={`composer ${running?'operating':''}`}>
      <div className="write-row"><textarea id="prompt" aria-label="消息" rows={1} ref={area} value={text} readOnly={pending || loading}
        placeholder={running ? '引导当前任务，或安排完成后发送…' : id ? '继续对话，或提出新的要求' : '向 Pi 提问或描述任务'}
        onChange={e => { fail(''); edit(e.target.value) }}
        onKeyDown={e => {
          // 中文选词的 Enter 在部分 WebKit 上只设置 229，不能把确认候选词误判为发送。
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
            e.preventDefault()
            if (!e.repeat) submit(!running?'send':e.altKey?(shortcut==='steer'?'followUp':'steer'):shortcut)
          }
        }}/>
      {running && <div className="run-actions">
        <button className="side-action" aria-label="发起侧边聊天" title="独立发送，不带主对话上下文，不影响主任务" disabled={disabled||phase==='stopping'} onClick={()=>submit('side')}><MessageCirclePlus size={16}/></button>
        <button className="steer-action" disabled={disabled||!canSteer||phase==='stopping'} title="使用当前模型和权限，在工具执行后引导下一步；不会跳过审批" onClick={()=>submit('steer')}><ArrowRight size={16}/>Steer</button>
        <button className="follow-action" disabled={disabled||queue.length>=8||phase==='stopping'} title="成功完成后，仅对话发送" onClick={()=>submit('followUp')}><ArrowUpFromLine size={16}/>Follow-up</button>
      </div>}</div>
      <div className="composer-bar">
        <input hidden type="file" ref={file} onChange={e => { const f=e.target.files?.[0]; e.target.value=''; if (f) void insert(f) }}/>
        <Popup label="添加内容" trigger={<Plus size={19}/>} side="top">
          <Choice disabled={project.discovered} onPick={files}><FileText size={15}/>引用项目文件</Choice>
          <Choice onPick={skills}><ListPlus size={15}/>使用技能</Choice>
          <Choice onPick={manageModels}><SlidersHorizontal size={15}/>管理模型</Choice>
          <Choice disabled={pending || loading} onPick={() => file.current?.click()}><Paperclip size={15}/>插入文本文件</Choice>
          <Choice disabled={pending || loading} onPick={() => edit(text + '请先分析需求并列出实施计划，暂不修改代码。')}><FileText size={15}/>插入规划提示</Choice>
        </Popup>
        {running ? <span className="chip permission" title="Steer 沿用当前轮；Follow-up 和侧聊仅对话"><Shield size={15}/><span>↵ {shortcut==='steer'?'Steer':'Follow-up'}</span></span> : <Popup label="工具权限" className={`chip permission ${access}`} side="top" trigger={<><Shield size={15}/><span>{access==='chat' ? '仅对话' : '逐次审批'}</span><ChevronDown size={12}/></>}>
          <Choice checked={access==='chat'} onPick={() => setAccess('chat')}>仅对话</Choice>
          <Choice disabled={!data.coding} checked={access==='coding'} onPick={() => setAccess('coding')}>编码 · 逐次审批</Choice>
          {!data.coding && <Label>{project.discovered?'请打开可信项目并启用编码工具':'启动时未启用 --tools'}</Label>}
        </Popup>}
        <span className="spacer"/>
        <button className="chip model" aria-label="选择模型" title={model?.id??'选择模型'} onClick={()=>showModels(true)}>
          <span className="ellipsis">{model && data.models.some(m=>m.name===model.name && m.provider!==model.provider)?model.id:model?.name ?? '选择模型'}</span><ChevronDown size={12}/></button>
        <Popup label="思考深度" align="end" side="top" className="chip level" trigger={<><SlidersHorizontal size={14}/>{levelsCN[level]}<ChevronDown size={12}/></>}>
          <Label>{allowed.length===1?'当前模型仅支持此档位':'思考深度'}</Label><Divider/>{allowed.map(l => <Choice key={l} disabled={!model} checked={l===level} onPick={() => {if(model)choose(model.id,l)}}>{levelsCN[l]}</Choice>)}
        </Popup>
        {running ? <button className="stop-action" aria-label="停止" disabled={phase==='stopping'} onClick={stop}><Square size={11} fill="currentColor"/>Stop</button> :
          <button className="send" aria-label="发送" title="发送 ↵" disabled={disabled} onClick={()=>submit()}><ArrowUp size={18} strokeWidth={2.4}/></button>}
      </div>
    </div>
  </div>
}
