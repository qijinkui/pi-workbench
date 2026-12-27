import { useEffect, useRef, useState } from 'react'
import {flushSync} from 'react-dom'
import type { Anchor, Level, Prompt, Receipt, Snapshot, Thread } from '../../../packages/protocol'
import { api, InstanceChanged, useSessionValue } from './state'
import {recallPlan,type QueueSlot} from './running'
import {failure,pair,UiError,type Feedback} from './feedback'

export type Location = { id?:string; project:string; draft?:string; anchor?:Anchor }
export interface Draft {
  target:Location; text:string; requestId:string; attempted?:boolean; attempt?:string; side?:boolean; revision?:string; choice:Selection
  /** 撤回单独绑定操作键，不能与原草稿的发送回执混用；生效前不允许把待核对内容发给模型。 */
  recall?:{key:string;text:string}; run?:string
}
export interface Selection {model:string;level:Level}

/** 复制标签页时草稿键也会复制。发送尝试另在实际 POST 前绑定，断线查询不应认领另一页不同投递方式的回执。 */
function lookup(key:string,attempt?:string){
  const query=attempt?`?attempt=${encodeURIComponent(attempt)}`:''
  return api<Receipt>(`receipt/${encodeURIComponent(key)}${query}`)
}
function sendError(e:unknown){
  if(e instanceof UiError&&e.zh==='同一请求不可更换参数')return pair('这份草稿已有不同的发送请求。请核对其他窗口，编辑草稿后再发送。','Another request used this draft. Check other windows and edit the draft before sending again.')
  return failure(e,'请先核对任务状态；原草稿已保留。','Check the task status first. Your draft is preserved.')
}

/** 优先使用用户已选或写草稿时锁定的目标；撤权时保留原 ID，交由输入框阻止发送。 */
export function selection(data:Snapshot,choice?:Selection):Selection {
  if (choice) return choice
  const id=data.selected?.model ?? data.defaultModel ?? data.models[0]?.id ?? ''
  const model=data.models.find(m=>m.id===id)
  const level=data.selected?.level
  return {model:id,level:level && (!model?.levels || model.levels.includes(level)) ? level : model?.preferred??'medium'}
}

/**
 * 导航历史与草稿索引解耦。截断前进栈不删除未发送内容。请求标识只在用户编辑草稿时更新，
 * 存储中只记发送尝试标识与面板去向，不记录工具授权；恢复时只查询原回执，绝不自动补发 POST。
 */
export function useNavigation(initial:Snapshot,openSide:(project:string,id:string)=>void) {
  const [nav,navigate]=useSessionValue('navigation',{index:0,history:[{project:initial.projects[0].id,draft:crypto.randomUUID()}] as Location[]})
  const [drafts,save,persisted,storageFailed]=useSessionValue<Record<string,Draft>>('drafts',{})
  const [choices,setChoices]=useSessionValue<Record<string,{model:string;level:Level}>>('choices',{})
  const [pending,setPending]=useState(false)
  const [problem,warn]=useState<Feedback>('')
  const version=useRef(0)
  const writing=useRef(false)
  const target=nav.history[nav.index]
  // 命中位置只是一次打开意图。与导航栈、草稿和存储分离，返回时优先恢复离开时的实际页码。
  const [anchor,locate]=useState<Anchor>()
  const key=target.id ?? `new:${target.draft}`
  const draft=drafts[key]
  /** 第一次编辑同时绑定来源版本和实际显示的模型。后续输入绝不隐式接受外部文件的新版本。 */
  function edit(text:string,selected:Selection,revision?:string,run?:string) {
    if (writing.current||draft?.recall) return
    // 与正文在同一个 sessionStorage 值里提交。容量不足时不能出现正文已保存、供应商却丢失的半份草稿。
    const requestId=crypto.randomUUID()
    save(prev=>{
      const next={...prev}
      if (text) next[key]={target,text,requestId,revision:prev[key]?.revision??revision,choice:prev[key]?.choice??selected,run:prev[key]?prev[key].run:run}
      else delete next[key]
      return next
    })
  }
  function jump(index:number) {
    version.current++;warn('')
    locate(undefined);navigate({...nav,index})
  }
  function open({id,project,draft,anchor}:Location) {
    version.current++;warn('')
    locate(anchor)
    const next={id,project,draft:id?undefined:draft??crypto.randomUUID()}
    navigate({index:nav.index+1,history:[...nav.history.slice(0,nav.index+1),next]})
  }
  /** 只清空同一版本的草稿。异步返回时若已导航，绝不切回旧线程或清掉新输入。 */
  function accepted(id:string,generation:number,input?:Prompt,side=draft.side) {
    save(prev=>{
      if (prev[key]?.requestId!==draft.requestId) return prev
      const next={...prev}
      delete next[key]
      return next
    })
    if (input) setChoices(prev=>({...prev,[id]:{model:input.model,level:input.level}}))
    if (version.current===generation) {
      warn('')
      // 外部会话首次续聊返回独立派生 ID，回执恢复和正常提交必须跳到同一个新线程。
      if (side) openSide(target.project,id)
      else if (target.id!==id) open({id,project:target.project})
    }
  }
  /** 回执丢失时，排队所依赖的 runId 可能早已结束，不能拿新轮次的参数试探旧请求。 */
  async function reconcile() {
    if (!draft?.attempted || writing.current) return
    const generation=version.current
    writing.current=true;setPending(true)
    try {
      const {id}=await lookup(draft.requestId,draft.attempt)
      if(id) accepted(id,generation)
      else if(version.current===generation)warn(pair('未查到受理回执。请核对任务和草稿后手动发送。','No receipt found. Check the task and draft before sending manually.'))
    } catch (e) {
      if(version.current===generation)warn(sendError(e))
    } finally { writing.current=false;setPending(false) }
  }
  useEffect(()=>{
    if (!draft?.attempted) return
    void reconcile()
    window.addEventListener('online',reconcile)
    return ()=>window.removeEventListener('online',reconcile)
  },[key,draft?.requestId,draft?.attempted])

  /** 只结算原线程、原撤回键。确认后才按引导、FIFO、原草稿的顺序拼回，换新发送键且永不自动提交。 */
  function settleRecall(token:string,accepted:boolean) {
    const requestId=crypto.randomUUID()
    save(prev=>{
      const entry=prev[key],backup=entry?.recall
      if(!backup||backup.key!==token)return prev
      const next={...prev}
      const text=accepted?[backup.text,entry.text].filter(Boolean).join('\n\n'):entry.text
      if(text)next[key]={...entry,text,requestId,recall:undefined}
      else delete next[key]
      return next
    })
  }
  const [checking,setChecking]=useState<string>()
  const [notice,setNotice]=useState<{token:string;msg:Feedback}>()
  const verifying=useRef(new Set<string>()).current
  /** 断线或刷新只查回执。未命中不代表撤回失败；保留两份正文，核对反馈也只显示在对应备份下方。 */
  async function checkRecall(token=draft?.recall?.key) {
    if(!token||verifying.has(token))return false
    verifying.add(token);setChecking(token);setNotice(undefined)
    try{
      const receipt=await lookup(token)
      if(target.id&&receipt.id===target.id){settleRecall(token,true);return true}
      setNotice({token,msg:pair('未查到回执，请先核对队列。备份已保留。','No receipt found. Check the queue. Backup kept.')})
    }catch{
      setNotice({token,msg:pair('无法连接服务核对回执。备份已保留。','Cannot reach the service to check the receipt. Backup kept.')})
    }finally{verifying.delete(token);setChecking(prev=>prev===token?undefined:prev)}
    return false
  }
  useEffect(()=>{
    if(!draft?.recall)return
    const check=()=>{if(!writing.current)void checkRecall()}
    check();window.addEventListener('online',check)
    return ()=>window.removeEventListener('online',check)
  },[key,draft?.recall?.key])

  /**
   * 先把所选单条或整批和原草稿放入同一个可恢复值，再提交不含正文的比较并移除请求。
   * 存储不可用时拒绝撤回。跨窗口冲突保留原草稿，回执不明时保留两份文本，不重试写请求。
   */
  async function recall(thread:Thread,choice:Selection,refresh:()=>void,slot?:QueueSlot) {
    if(writing.current||draft?.attempted||draft?.recall||target.id!==thread.id||!thread.runId||!thread.queueRevision||thread.phase!=='running')return
    const {text,fits}=recallPlan(thread,draft?.text??'',slot)
    if(!fits){warn(pair('撤回后将超过 60,000 字符，请逐条撤回或先缩短草稿。','Recall would exceed 60,000 characters. Recall individually or shorten your draft.'));return}
    const token=crypto.randomUUID(),generation=version.current
    const base=draft??{target,text:'',choice,requestId:crypto.randomUUID(),run:thread.runId}
    writing.current=true;setPending(true);warn('')
    try{
      flushSync(()=>save(prev=>({...prev,[key]:{...base,recall:{key:token,text}}})))
      if(!persisted.current){
        settleRecall(token,false);warn(pair('无法保存撤回备份，队列未改变。请检查标签页存储空间。','Cannot save recovery copy. Queue unchanged. Check tab storage.'));return
      }
      await api(`recall/${encodeURIComponent(thread.id)}/${thread.runId}`,{requestId:token,revision:thread.queueRevision,slot})
      settleRecall(token,true)
    }catch(error){
      // 新实例既没有旧队列，也不能证明原服务是否清队。保留刚落盘的两份正文，交给常驻恢复区；
      // 不向新实例查询旧回执。只有原服务的明确拒绝才丢弃撤回副本，其他失败只查证、不重放。
      if(error instanceof InstanceChanged)return
      if(error instanceof UiError&&error.status&&error.status>=400&&error.status<500){
        settleRecall(token,false)
        if(version.current===generation)warn(failure(error,'请核对当前队列。','Check the current queue.'))
      }else await checkRecall(token)
    }finally{writing.current=false;setPending(false);refresh()}
  }

  /** 用户明确发送才允许写请求。服务端接受后即使连接断开，也先用只读回执核对，不重放。 */
  async function send(input:Prompt,refresh:()=>void,side=false) {
    if (writing.current || !draft || draft.recall || draft.revision!==input.revision ||
        draft.choice.model!==input.model || draft.choice.level!==input.level) return
    const generation=version.current
    let attempt:string|undefined
    writing.current=true;setPending(true);warn('')
    try {
      if(draft.attempted) {
        const {id}=await lookup(draft.requestId,draft.attempt)
        if(id) {accepted(id,generation);return}
        if(version.current!==generation)return
      }
      // 带背景的侧聊由服务端在受理时核对父线程和来源版本；空白侧聊不携带来源。两者回执都只打开右侧。
      attempt=crypto.randomUUID()
      flushSync(()=>save(prev=>({...prev,[key]:{...draft,attempted:true,attempt,side}})))
      const payload=side&&input.delivery!=='side'?{project:input.project,text:input.text,model:input.model,level:input.level,access:'chat'}:input
      const {id}=await api<{id:string}>('prompt',{...payload,requestId:draft.requestId,attempt})
      accepted(id,generation,input,side)
    } catch (e) {
      // 明确拒绝与网络不确定必须分开。409 尤其不能接受相同草稿键下其他窗口的成功回执。
      if(attempt&&!(e instanceof UiError)){
        try{
          const {id}=await lookup(draft.requestId,attempt)
          if(id){accepted(id,generation,undefined,side);return}
        }catch(error){if(error instanceof UiError)e=error}
      }
      if(version.current===generation)warn(sendError(e))
    } finally { writing.current=false;setPending(false);refresh() }
  }
  // 侧聊和主对话可能同时展示同一线程。用独立草稿键，统一由常驻导航层持有；切换或关闭标签不丢回执。
  const [sidePending,mark]=useState<string[]>([])
  const sideWriting=useRef(new Set<string>()).current
  function companion(t:Thread) {
    const k=`side:${t.id}`,entry=drafts[k]
    const choice=entry?.choice??{model:t.model??'',level:t.level??'off'}
    const changed=choice.model!==t.model || choice.level!==t.level
    const update=(text:string,confirm=false)=>{
      if (sideWriting.has(k)) return
      const requestId=crypto.randomUUID()
      save(old=>{
        const next={...old}
        if (text) next[k]={text,target:{id:t.id,project:t.project},choice:confirm?{model:t.model!,level:t.level!}:choice,
          requestId:confirm&&entry?entry.requestId:requestId,attempted:confirm&&entry?.attempted,attempt:confirm?entry?.attempt:undefined}
        else delete next[k]
        return next
      })
    }
    /** 只清理成功确认的同一份草稿。恢复、网络异常和主动重试均先查回执；恢复只查询，不代发。 */
    async function submit(checkOnly=false) {
      if (!entry || sideWriting.has(k) || (!checkOnly&&changed)) return
      const clear=()=>save(old=>{
        if (old[k]?.requestId!==entry.requestId) return old
        const next={...old};delete next[k];return next
      })
      let attempt:string|undefined
      sideWriting.add(k);mark([...sideWriting])
      try {
        if (entry.attempted && (await lookup(entry.requestId,entry.attempt)).id===t.id) {clear();return}
        if (checkOnly) return
        attempt=crypto.randomUUID()
        flushSync(()=>save(old=>({...old,[k]:{...entry,attempted:true,attempt}})))
        await api('prompt',{...choice,project:t.project,thread:t.id,text:entry.text,requestId:entry.requestId,attempt,access:'chat'})
        clear()
      } catch (error) {
        if (attempt&&!(error instanceof UiError)&&(await lookup(entry.requestId,attempt).catch(()=>undefined))?.id===t.id) clear()
        else throw error
      } finally {sideWriting.delete(k);mark([...sideWriting])}
    }
    return {entry,changed,choice,writing:sidePending.includes(k),update,submit}
  }
  return {target,anchor,key,nav,jump,open,draft,drafts,choices,pending,problem,warn,edit,send,reconcile,companion,recall,checkRecall,
    storageFailed,retrySave:()=>save(old=>({...old})),busySaving:pending||sidePending.length>0||verifying.size>0,
    checkingRecall:!!checking&&checking===draft?.recall?.key,
    recallNotice:notice&&notice.token===draft?.recall?.key?notice.msg:'',
    abandonRecall:()=>{if(!writing.current&&draft?.recall&&!verifying.has(draft.recall.key))settleRecall(draft.recall.key,false)},
    confirm:(revision?:string,run?:string)=>{
      // 保留已尝试请求的幂等键，确认新上下文也不能导致丢回执的旧请求重发。
      if (!writing.current && draft&&!draft.recall) save(prev=>({...prev,[key]:{...draft,revision,run}}))
    },
    choose:(model:string,level:Level)=>{
      if (writing.current||draft?.recall) return
      const choice={model,level}
      setChoices(prev=>({...prev,[key]:choice}))
      save(prev=>prev[key]?{...prev,[key]:{...prev[key],choice}}:prev)
    },
    discard:(k:string)=>{if(!writing.current && !sideWriting.has(k))save(prev=>{const next={...prev};delete next[k];return next})}}
}
