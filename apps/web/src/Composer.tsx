import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, ChevronDown, FileText, GitBranch, Laptop, ListPlus, Paperclip, Plus, Shield, SlidersHorizontal, Square } from 'lucide-react'
import { busy, levels, type Access, type Level, type Phase, type Project, type Prompt, type Snapshot } from '../../../packages/protocol'
import { Choice, Divider, Label, Popup } from './components'

const levelsCN = { off: '关闭', low: '低', medium: '中', high: '高' }
interface Props {
  initial?: { model: string; level: Level }
  data: Snapshot; project: Project; id?: string; phase?: Phase; text: string; pending: boolean
  runId?: string; queued?: string; currentAccess?:Access; files:()=>void; skills:()=>void
  edit: (value: string) => void; send: (input: Prompt) => void; stop: () => void; change: (id: string) => void
}

/**
 * 输入区只负责组装请求。草稿在上层按项目/线程隔离，提交失败不清空；权限默认对话，
 * 即使后端允许工具也需要用户在当前会话显式切换。附件先插入可编辑正文而非静默上传。
 */
export function Composer({ data, initial, project, id, phase, text, pending, edit, send, stop, change, runId, queued, currentAccess, files, skills }: Props) {
  const area = useRef<HTMLTextAreaElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const [level, setLevel] = useState<Level>(initial?.level ?? 'medium')
  const [selected, select] = useState(initial?.model ?? '')
  const [access, setAccess] = useState<Access>('chat')
  const [error, fail] = useState('')
  const [loading, setLoading] = useState(false)
  const model = data.models.find(m => m.id === selected) ?? data.models[0]
  const running = busy(phase)
  // 权限按轮次重选。服务端快照仅用于显示当前操作，不影响下一次提交的权限。
  useLayoutEffect(()=>{ if(running)setAccess('chat') },[running,runId])
  const disabled = pending || loading || !model || !text.trim() || text.length > 60000
  useLayoutEffect(() => {
    const el = area.current!
    el.style.height = '0px'
    el.style.height = Math.min(210, Math.max(40, el.scrollHeight)) + 'px'
  }, [text])
  function submit() {
    if (disabled || (running && (!runId || phase==='stopping' || queued))) return
    // 追加消息默认只对话，不延续上一轮工具授权，也不在上一轮失败后重放。
    send({ project:project.id,thread:id,text:text.trim(),level,model:model.id,access:running?'chat':access,after:running?runId:undefined })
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
    {(error || !model || text.length > 60000) && <p className="notice" role="alert">{error || (!model ? '未发现模型，请在 Pi CLI 登录供应商后重启。' : '消息过长，请缩短到 60,000 字符以内。')}</p>}
    {queued && <div className="queue ellipsis" title={queued}>等待当前任务完成 · {queued}</div>}
    <div className="context-row">
      {id ? <span className="chip"><Laptop size={14}/>本地</span> : <Popup label="选择项目" className="chip" trigger={<><Laptop size={14}/>{project.name}<ChevronDown size={12}/></>}>
        <Label>本地工作区</Label>{data.projects.map(p => <Choice key={p.id} checked={p.id === project.id} onPick={() => change(p.id)}>{p.name}</Choice>)}
      </Popup>}
      {running && <small className="current-access">当前：{currentAccess==='coding'?'逐次审批':'仅对话'}</small>}
      {project.branch && <span className="chip branch" title={project.branch}><GitBranch size={14}/><span className="ellipsis">{project.branch}</span></span>}
    </div>
    <div className="composer">
      <textarea id="prompt" aria-label="消息" rows={1} ref={area} value={text} readOnly={pending || loading}
        placeholder={running ? (queued?'有一条消息正在排队':'输入后续问题，完成后仅以对话模式发送') : id ? '继续对话，或提出新的要求' : '向 Pi 提问或描述任务'}
        onChange={e => { fail(''); edit(e.target.value) }}
        onKeyDown={e => {
          // 中文选词的 Enter 在部分 WebKit 上只设置 229，不能把确认候选词误判为发送。
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
            e.preventDefault(); if (!e.repeat) submit()
          }
        }}/>
      <div className="composer-bar">
        <input hidden type="file" ref={file} onChange={e => { const f=e.target.files?.[0]; e.target.value=''; if (f) void insert(f) }}/>
        <Popup label="添加内容" trigger={<Plus size={19}/>} side="top">
          <Choice onPick={files}><FileText size={15}/>引用项目文件</Choice>
          <Choice onPick={skills}><ListPlus size={15}/>使用技能</Choice>
          <Choice disabled={pending || loading} onPick={() => file.current?.click()}><Paperclip size={15}/>插入文本文件</Choice>
          <Choice disabled={pending || loading} onPick={() => edit(text + '请先分析需求并列出实施计划，暂不修改代码。')}><FileText size={15}/>插入规划提示</Choice>
        </Popup>
        {running ? <span className="chip permission" title="追加消息固定为仅对话"><Shield size={15}/>追加仅对话</span> : <Popup label="工具权限" className={`chip permission ${access}`} side="top" trigger={<><Shield size={15}/><span>{access==='chat' ? '仅对话' : '逐次审批'}</span><ChevronDown size={12}/></>}>
          <Choice checked={access==='chat'} onPick={() => setAccess('chat')}>仅对话</Choice>
          <Choice disabled={!data.coding} checked={access==='coding'} onPick={() => setAccess('coding')}>编码 · 逐次审批</Choice>
          {!data.coding && <Label>启动时未启用 --tools</Label>}
        </Popup>}
        <span className="spacer"/>
        <Popup label="选择模型" align="end" className="chip model" side="top" trigger={<><span className="ellipsis">{model?.name ?? '未配置模型'}</span><ChevronDown size={12}/></>}>
          <Label>{data.demo ? '演示模型 · 不发起请求' : 'Pi 可用模型'}</Label>
          {data.models.map(m => <Choice key={m.id} checked={model?.id===m.id} onPick={() => select(m.id)}>{m.name}<small>{m.provider}</small></Choice>)}
        </Popup>
        <Popup label="思考深度" align="end" side="top" className="chip level" trigger={<><SlidersHorizontal size={14}/>{levelsCN[level]}<ChevronDown size={12}/></>}>
          <Label>思考深度</Label><Divider/>{levels.map(l => <Choice key={l} checked={l===level} onPick={() => setLevel(l)}>{levelsCN[l]}</Choice>)}
        </Popup>
        {phase==='running' && !queued && text.trim() && <button className="icon" aria-label="追加消息" title="完成后发送（仅对话）" disabled={disabled} onClick={submit}><ListPlus size={16}/></button>}
        {running ? <button className="send" aria-label="停止" disabled={phase==='stopping'} onClick={stop}><Square size={12} fill="currentColor"/></button> :
          <button className="send" aria-label="发送" title="发送 ↵" disabled={disabled} onClick={submit}><ArrowUp size={18} strokeWidth={2.4}/></button>}
      </div>
    </div>
  </div>
}
