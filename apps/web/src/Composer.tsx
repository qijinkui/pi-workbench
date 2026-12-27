import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, Check, ChevronDown, FileText, GitBranch, Laptop, ListPlus, MessageCirclePlus, ArrowRight, ArrowUpFromLine, Paperclip, Plus, Search, Shield, SlidersHorizontal, Square } from 'lucide-react'
import { busy, levels, type Access, type Level, type Model, type Phase, type Project, type Prompt, type Snapshot } from '../../../packages/protocol'
import { Choice, Divider, Label, Modal, Popup } from './components'
import {useText} from './locale'
import {sends} from './interface'
import {deliveryState,recallPlan,runKeys,sharesContext,type SendMode,type QueueSlot} from './running'
import {pair,type Feedback} from './feedback'

export const levelsCN:Record<Level,string> = { off: '关闭', minimal:'极低', low: '低', medium: '中', high: '高', xhigh:'超高', max:'最高' }

/** 只匹配已公开的名称、供应商和模型 ID。多个词可分布在不同字段，不靠同名标签确定实际发送目标。 */
export function matchingModels(models:Model[],query:string){
  const words=query.trim().toLowerCase().split(/\s+/)
  return models.filter(m=>{
    const label=`${m.provider} ${m.name} ${m.id}`.toLowerCase()
    return words.every(word=>label.includes(word))
  })
}

/** 方向键预选绑定模型 ID 而非列表下标；目录更新导致预选失效时，不能用回车悄悄换成另一供应商。 */
function ModelPicker({data,current,pick,close}:{data:Snapshot;current?:Model;pick:(m:Model)=>void;close:()=>void}) {
  const {t,text,locale}=useText()
  const [query,search]=useState(''),[active,select]=useState<string>()
  const matches=matchingModels(data.models,query),index=matches.findIndex(m=>m.id===active)
  const highlighted=useRef<HTMLButtonElement>(null)
  useLayoutEffect(()=>{highlighted.current?.scrollIntoView({block:'nearest'})},[active,index])
  return <Modal title={data.demo?text('演示模型','Demo models'):text('选择模型','Choose model')} close={close}>
    <div className="search"><Search size={16}/><input data-initial-focus role="combobox" aria-expanded="true" aria-controls="model-options" aria-label={text('搜索模型或供应商','Search models or providers')}
      aria-activedescendant={index>=0?`model-option-${index}`:undefined} placeholder={text('搜索模型或供应商','Search models or providers')} value={query} onChange={e=>{select(undefined);search(e.target.value)}}
      onKeyDown={e=>{
        if(!matches.length||e.nativeEvent.isComposing||e.nativeEvent.keyCode===229)return
        if(e.key==='ArrowDown'||e.key==='ArrowUp'){
          e.preventDefault()
          const next=e.key==='ArrowDown'?index+1:Math.max(0,index)-1
          select(matches[(next+matches.length)%matches.length].id)
        }
        if(e.key==='Enter'&&!e.repeat){
          const target=active===undefined&&matches.length===1?matches[0]:matches[index]
          if(target){e.preventDefault();pick(target)}
        }
      }}/></div>
    <div className="results model-list" id="model-options" role="listbox" aria-label={t('models')}>{matches.map((m,i)=><button type="button" key={m.id} data-model={m.id} title={`${m.id}${m.context?` · ${text('上下文','Context')} ${m.context.toLocaleString(locale)} tokens`:''}`}
      role="option" id={`model-option-${i}`} aria-selected={current?.id===m.id} data-highlighted={i===index} ref={i===index?highlighted:null} onClick={()=>pick(m)}>{current?.id===m.id && <Check size={15}/>}<span className="ellipsis">{m.name}</span><small className="ellipsis">{m.provider}</small></button>)}
      {!matches.length && <p className="empty">{text('没有匹配的模型','No matching models')}</p>}</div>
    <p className="muted">{data.demo?text('离线演示，不访问供应商','Offline demo. No provider requests.'):`${data.models.length} ${t('models')} · ${new Set(data.models.map(m=>m.provider)).size} ${t('providers')}`}</p>
  </Modal>
}
interface Props {
  selected:{model:string;level:Level}; stale:boolean; choose:(model:string,level:Level)=>void; revision?:string
  data: Snapshot; project: Project; id?: string; phase?: Phase; text: string; pending: boolean
  runId?: string; recall?:(slot?:QueueSlot)=>void; currentAccess?:Access; files:()=>void; skills:()=>void; manageModels:()=>void; shortcut:'steer'|'followUp'
  edit: (value: string) => void; send: (input: Prompt,side?:boolean) => void; stop: () => void; change: (id: string) => void
  guide:()=>void; plan:()=>void
}

/**
 * 输入区只负责组装请求。草稿在上层按项目/线程隔离，提交失败不清空；权限默认对话，
 * 即使后端允许工具也需要用户在当前会话显式切换。附件先插入可编辑正文而非静默上传。
 */
export function Composer({ data, selected, stale, choose, revision, project, id, phase, text, pending, edit, send, stop, change, runId, recall, currentAccess, files, skills, manageModels, shortcut, guide, plan }: Props) {
  const {t,text:tr,ui,show,locale}=useText()
  const steer=tr('引导','Steer'),followUp=tr('排队','Follow-up')
  const keyHint=ui.sendKey==='modifier'||ui.sendKey==='multiline'&&text.includes('\n')?'⌘ / Ctrl + ↵':'↵'
  const area = useRef<HTMLTextAreaElement>(null)
  const file = useRef<HTMLInputElement>(null)
  // 仅桌面新建时让用户直接输入；恢复历史、窄屏及正在操作的弹窗不抢焦点。
  useLayoutEffect(()=>{
    if(id||!matchMedia('(min-width:761px)').matches)return
    const frame=requestAnimationFrame(()=>{if(!document.querySelector('[role=dialog],[role=menu]'))area.current?.focus({preventScroll:true})})
    return ()=>cancelAnimationFrame(frame)
  },[id])
  const [picking,showModels]=useState(false)
  const [access, setAccess] = useState<Access>('chat')
  const [sharing,confirmShare]=useState<{mode:SendMode;model:string;run?:string;revision?:string}>()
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
    el.style.height = `${Math.min(210, Math.max(40, el.scrollHeight))}px`
  }, [text,ui.chatSize,ui.width,ui.uiFont,ui.uiWeight])
  const thread=data.selected?.id===id?data.selected:undefined
  const queue=thread?.followUps??[]
  const count=queue.length+Number(!!thread?.steering)
  const state=deliveryState(thread,runId,selected.model,level,text)
  const locked=!recall||pending||loading||stale||!!state.inactive||!thread?.queueRevision
  const tooLong=!!count&&!!thread&&!recallPlan(thread,text).fits
  function recallItem(slot:QueueSlot,value:string,label:string){
    const fits=value.length+text.length+(text?2:0)<=60000
    const title=fits?tr(`撤回${label}`,`Recall ${label}`):tr('请先缩短草稿','Shorten your draft first')
    return <p key={slot}><button type="button" title={title} aria-label={title} className="recall-one" disabled={locked||!fits} onClick={()=>recall?.(slot)}>{tr('撤回','Recall')}</button>
      <strong className={slot==='steer'?'steer-label':'follow-label'}>{label}</strong> <bdi>{value}</bdi></p>
  }
  const steerKeys=runKeys(ui,text,'steer'),followKeys=runKeys(ui,text,'followUp')
  const opposite=shortcut==='steer'?'followUp':'steer'
  const showKeys=!stale&&!pending&&!loading&&!!model&&!unsupported&&text.length<=60000
  const actionHint=show(state.inactive)||[
    thread?.waiting&&tr('等待审批中。引导不会批准或打断当前操作。','Awaiting approval. Steering will not approve or interrupt the current action.'),
    show(state.steer),show(state.followUp),
    [showKeys&&!state.steer&&tr(`${steerKeys.hint} 引导`,`${steerKeys.hint} to steer`),
      showKeys&&!state.followUp&&tr(`${followKeys.hint} 排队`,`${followKeys.hint} to queue`)].filter(Boolean).join(' · '),
  ].filter(Boolean).join(' ')
  // 确认框仅对应打开时的模型、来源和轮次；异步快照切换后不能把排队确认变成普通发送。
  const changed=sharing&&(sharing.model!==selected.model||sharing.run!==runId||sharing.revision!==revision)
  useLayoutEffect(()=>{if(changed)confirmShare(undefined)},[changed])
  let placeholder:string=t(id?'more':'input')
  if(running)placeholder=t('running')
  if(state.external)placeholder=tr('在副本中继续，或发起侧聊…','Continue in a copy or start a side chat…')
  let problem=show(error)
  if(!problem&&!model)problem=data.models.length?tr('原模型不可用，请重新选择后发送。','Previous model unavailable. Select a model before sending.'):tr('未发现模型，请在 Pi CLI 登录供应商后刷新。','No available models. Check your provider or sign in with Pi CLI and refresh.')
  if(!problem&&text.length>60000)problem=tr('消息过长，请缩短到 60,000 字符以内。','Limit the message to 60,000 characters.')
  const sideHint=tr('将最近的可见问答和这条消息发到右侧新会话，不带工具或后续更新。','Send recent visible conversation text and this message to a new side chat. No tools or later updates.')
  // 所有输入途径共用限制。不把不可用的引导改成排队，也不把运行中快捷键改为一次普通发送。
  function submit(mode:SendMode='send',confirmed=false) {
    if (disabled||!model||(running&&mode==='send'))return
    const delivery=mode==='send'||mode==='blank'?undefined:mode
    if(delivery&&state[delivery]){fail(state[delivery]);return}
    if(confirmed&&(changed||sharing?.mode!==mode))return
    if(!confirmed&&sharesContext(mode,thread,model.id)){
      confirmShare({mode,model:model.id,run:runId,revision});return
    }
    fail('');confirmShare(undefined)
    send({project:project.id,thread:id,revision,text:text.trim(),level,model:model.id,access:running||mode!=='send'||thread?.side?'chat':access,
      after:delivery?runId:undefined,delivery},mode==='side'||mode==='blank')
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
    {sharing&&!changed&&<Modal title={tr('确认分享侧聊背景','Share side chat context?')} close={()=>confirmShare(undefined)}>
      <p>{sharing.mode==='side'?sideHint:tr('继续此侧聊会将已有对话和冻结背景交给新模型。不希望分享时，请另开新对话。','Continuing will share this chat and its frozen context with the new model. Start a new chat to keep them private.')}</p>
      <p>{tr('接收模型','Destination model')} · <bdi>{sharing.model}</bdi></p>
      {sharing.mode==='side'&&<p>{tr('最多 100 条、60,000 字符。若不希望分享，请改用「＋ → 不带背景发送侧聊」。','Up to 100 messages and 60,000 characters. To omit context, use + → Send without context.')}</p>}
      <button type="button" className="primary" disabled={disabled||sharing.mode==='side'&&!!state.side||sharing.mode==='followUp'&&!!state.followUp} onClick={()=>submit(sharing.mode,true)}>
        {sharing.mode==='side'&&tr('发送到侧聊','Send to side chat')}{sharing.mode==='send'&&tr('确认发送','Confirm send')}{sharing.mode==='followUp'&&tr('确认排队','Confirm follow-up')}</button>
    </Modal>}
    {picking && <ModelPicker data={data} current={model} pick={pick} close={()=>showModels(false)}/>}
    {/* 短屏优先给输入和停止操作留空间，提示与队列可以滚动，但不能因此卸载审批、改写内容或自动收起队列。 */}
    <div className="composer-info">
    {problem&&<p className="notice" role="alert">{problem}</p>}
    {unsupported && <p className="notice" role="alert">{tr('原思考深度已不可用，请重新选择后发送。','Previous reasoning level unavailable. Choose another before sending.')}</p>}
    {/* 按下和松开之间队列可能换代。整批与逐条操作一起卸载，不能让同一 DOM 按钮悄然改指另一条消息。 */}
    {count>0 && <div className="queue" key={`${runId}:${thread?.queueRevision}`}>
      <header><strong>{tr('待交付','Pending')} · {count}</strong><span>{followUp} {queue.length}/8</span><span className="spacer"/>
        <button type="button" className="recall" disabled={locked||tooLong} onClick={()=>recall?.()}
          title={recall?tr('将所有待送消息放在现有草稿前，不会停止任务','Prepend all pending messages to this draft without stopping the task'):tr('请先核对发送回执或编辑草稿','Check your send receipt or edit the draft first')}>{tr('撤回到输入框','Recall to input')}</button></header>
      {tooLong&&<small className="waiting">{tr('合并超过 60,000 字符，请逐条撤回或缩短草稿。','Over 60,000 characters. Recall individually or shorten the draft.')}</small>}
      <div>{thread?.steering&&recallItem('steer',thread.steering,steer)}
        {queue.map((v,i)=>recallItem(i,v,`${followUp} ${i+1}`))}</div></div>}
    {state.external&&<p className="delivery-hint">{show(state.inactive)} {tr('这里发送会创建副本。','Sending here creates a copy.')}</p>}
    {running&&actionHint&&<p className="delivery-hint" role="status">{actionHint}</p>}
    </div>
    <div className="context-row">
      {id ? <span className="chip"><Laptop size={14}/>{t('local')}</span> : <Popup label={tr('选择项目','Choose project')} className="chip" trigger={<><Laptop size={14}/>{project.name}<ChevronDown size={12}/></>}>
        <Label>{tr('本地工作区','Local workspace')}</Label>{data.projects.map(p => <Choice key={p.id} checked={p.id === project.id} onPick={() => change(p.id)}>{p.name}</Choice>)}
      </Popup>}
      {revision && <span className="source-note ellipsis" title={tr('仅同步已保存的消息。发送将把现有上下文交给所选模型，派生新会话，不改写来源。','Sending shares saved context with the selected model and creates a copy. The source stays unchanged.')}>{tr('Pi 同步 · 发送将派生副本','Pi sync · Sending creates a copy')}</span>}
      {running && <small className="current-access">{tr('当前','Now')}: {t(currentAccess==='coding'?'ask':'chat')}</small>}
      {ui.showContext&&model?.context&&<small className="context-limit ellipsis" title={t('showContext')}>{model.context.toLocaleString(locale)} tokens</small>}
      {project.branch && <span className="chip branch" title={project.branch}><GitBranch size={14}/><span className="ellipsis">{project.branch}</span></span>}
    </div>
    <div className={`composer ${running||state.external?'operating':''}`}>
      <div className="write-row"><textarea id="prompt" dir="auto" aria-label={t('message')} spellCheck={ui.spellcheck} rows={1} ref={area} value={text} readOnly={pending || loading}
        placeholder={placeholder}
        onChange={e => { fail(''); edit(e.target.value) }}
        onKeyDown={e => {
          // 中文选词的 Enter 在部分 WebKit 上只设置 229，不能把确认候选词误判为发送。
          if (sends(e,text,ui.sendKey)) {
            e.preventDefault()
            if (e.repeat)return
            // 外部任务没有本地队列。组合键不能降级成会共享历史的新请求。
            if(state.external&&e.altKey){fail(state.inactive);return}
            if(running)submit(e.altKey?opposite:shortcut)
            else submit()
          }
        }}/>
      {(running||state.external) && <div className="run-actions">
        {!thread?.side&&!thread?.noSide&&<button type="button" className="side-action" aria-label={tr('带当前背景发起侧聊','Start side chat with context')} title={show(state.side)||sideHint} disabled={disabled||!!state.side} onClick={()=>submit('side')}><MessageCirclePlus size={16}/></button>}
        <button type="button" className="steer-action" disabled={disabled||!!state.steer} aria-keyshortcuts={running&&showKeys&&!state.steer?steerKeys.aria:undefined}
          title={show(state.steer)||`${steerKeys.hint} · ${tr('在当前回复和工具调用后引导下一步，不跳过审批','Steer after the current response and tool calls, without bypassing approvals')}`} onClick={()=>submit('steer')}><ArrowRight size={16}/>{steer}</button>
        <button type="button" className="follow-action" disabled={disabled||!!state.followUp} aria-keyshortcuts={running&&showKeys&&!state.followUp?followKeys.aria:undefined}
          title={show(state.followUp)||`${followKeys.hint} · ${tr('成功完成后，仅对话发送','Send as chat only after success')}`} onClick={()=>submit('followUp')}><ArrowUpFromLine size={16}/>{followUp}</button>
      </div>}</div>
      <div className="composer-bar">
        <input hidden type="file" ref={file} onChange={e => { const f=e.target.files?.[0]; e.target.value=''; if (f) void insert(f) }}/>
        <Popup label={tr('添加内容','Add content')} trigger={<Plus size={19}/>} side="top">
          {(running||state.external)&&<Choice disabled={disabled||running&&!!state.inactive} onPick={()=>submit('blank')}><MessageCirclePlus size={15}/>{tr('不带背景发送侧聊','Send without context')}</Choice>}
          <Choice disabled={pending||loading||project.discovered} onPick={files}><FileText size={15}/>{tr('引用项目文件','Reference project file')}</Choice>
          <Choice disabled={pending||loading} onPick={skills}><ListPlus size={15}/>{tr('使用技能','Use skill')}</Choice>
          <Choice onPick={manageModels}><SlidersHorizontal size={15}/>{tr('管理模型','Manage models')}</Choice>
          <Choice disabled={pending || loading} onPick={() => file.current?.click()}><Paperclip size={15}/>{tr('插入文本文件','Insert text file')}</Choice>
          <Choice disabled={pending || loading} onPick={plan}><FileText size={15}/>{tr('插入规划提示','Insert planning prompt')}</Choice>
        </Popup>
        {running ? <span className="chip permission" title={tr('引导沿用当前轮权限；排队和侧聊仅对话','Steer keeps this turn’s access; follow-ups and side chats are chat only')}><Shield size={15}/><span>{showKeys&&!state[shortcut]&&`${keyHint} `}{shortcut==='steer'?steer:followUp}</span></span> : <Popup label={tr('工具权限','Tool access')} className={`chip permission ${access}`} side="top" trigger={<><Shield size={15}/><span>{t(access==='chat'?'chat':'ask')}</span><ChevronDown size={12}/></>}>
          <Choice checked={access==='chat'} onPick={() => setAccess('chat')}>{t('chat')}</Choice>
          <Choice disabled={!data.coding||!!thread?.side} checked={access==='coding'} onPick={() => setAccess('coding')}>{tr('编码','Coding')} · {t('ask')}</Choice>
          {thread?.side&&<Label>{tr('侧聊始终仅对话','Side chats are chat only')}</Label>}
          {!data.coding&&!thread?.side&&<Choice onPick={guide}><Laptop size={14}/>{tr('打开项目并配置权限…','Open project and configure access…')}</Choice>}
        </Popup>}
        <span className="spacer"/>
        <button type="button" className="chip model" aria-label={tr('选择模型','Choose model')} title={model?.id??tr('选择模型','Choose model')} onClick={()=>showModels(true)}>
          <span className="ellipsis">{model && data.models.some(m=>m.name===model.name && m.provider!==model.provider)?model.id:model?.name ?? tr('选择模型','Choose model')}</span><ChevronDown size={12}/></button>
        <Popup label={tr('思考深度','Reasoning')} align="end" side="top" className="chip level" trigger={<><SlidersHorizontal size={14}/>{tr(levelsCN[level],level)}<ChevronDown size={12}/></>}>
          <Label>{allowed.length===1?tr('当前模型仅支持此档位','Only supported level'):tr('思考深度','Reasoning')}</Label><Divider/>{allowed.map(l => <Choice key={l} disabled={!model} checked={l===level} onPick={() => {if(model)choose(model.id,l)}}>{tr(levelsCN[l],l)}</Choice>)}
        </Popup>
        {running ? <button type="button" className="stop-action" aria-label={t('stop')} disabled={!!state.inactive} onClick={stop}><Square size={11} fill="currentColor"/>{t('stop')}</button> :
          <button type="button" className="send" aria-label={t('send')} title={`${t('send')} ${keyHint}`} disabled={disabled} onClick={()=>submit()}><ArrowUp size={18} strokeWidth={2.4}/></button>}
      </div>
    </div>
  </div>
}
