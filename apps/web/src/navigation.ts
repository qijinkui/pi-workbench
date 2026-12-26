import { useEffect, useRef, useState } from 'react'
import type { Level, Prompt, Receipt, Snapshot, Thread } from '../../../packages/protocol'
import { api, useSessionValue } from './state'
import {failure,pair,type Feedback} from './feedback'

export type Location = { id?:string; project:string; draft?:string }
export interface Draft { target:Location; text:string; requestId:string; attempted?:boolean; side?:boolean; revision?:string; choice:Selection }
export interface Selection {model:string;level:Level}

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
 * 存储中只记是否尝试发送，不记录工具授权；恢复时只查询原回执，绝不自动补发 POST。
 */
export function useNavigation(initial:Snapshot,openSide:(project:string,id:string)=>void) {
  const [nav,navigate]=useSessionValue('navigation',{index:0,history:[{project:initial.projects[0].id,draft:crypto.randomUUID()}] as Location[]})
  const [drafts,save]=useSessionValue<Record<string,Draft>>('drafts',{})
  const [choices,setChoices]=useSessionValue<Record<string,{model:string;level:Level}>>('choices',{})
  const [pending,setPending]=useState(false)
  const [problem,warn]=useState<Feedback>('')
  const version=useRef(0)
  const writing=useRef(false)
  const target=nav.history[nav.index]
  const key=target.id ?? `new:${target.draft}`
  const draft=drafts[key]
  /** 第一次编辑同时绑定来源版本和实际显示的模型。后续输入绝不隐式接受外部文件的新版本。 */
  function edit(text:string,selected:Selection,revision?:string) {
    if (writing.current) return
    // 与正文在同一个 sessionStorage 值里提交。容量不足时不能出现正文已保存、供应商却丢失的半份草稿。
    const requestId=crypto.randomUUID()
    save(prev=>{
      const next={...prev}
      if (text) next[key]={target,text,requestId,revision:prev[key]?.revision??revision,choice:prev[key]?.choice??selected}
      else delete next[key]
      return next
    })
  }
  function jump(index:number) {
    version.current++;warn('')
    navigate({...nav,index})
  }
  function open({id,project,draft}:Location) {
    version.current++;warn('')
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
  const lookup=()=>api<Receipt>(`receipt/${encodeURIComponent(draft.requestId)}`)
  /** 回执丢失时，排队所依赖的 runId 可能早已结束，不能拿新轮次的参数试探旧请求。 */
  async function reconcile() {
    if (!draft?.attempted || writing.current) return
    const generation=version.current
    writing.current=true;setPending(true)
    try {
      const {id}=await lookup()
      if(id) accepted(id,generation)
      else if(version.current===generation)warn(pair('未查到受理回执。请核对任务和草稿后手动发送。','No receipt found. Check the task and draft before sending manually.'))
    } catch {
      if(version.current===generation)warn(pair('暂时无法核对回执，草稿已保留。','Cannot verify the receipt yet. Your draft is preserved.'))
    } finally { writing.current=false;setPending(false) }
  }
  useEffect(()=>{
    if (!draft?.attempted) return
    void reconcile()
    window.addEventListener('online',reconcile)
    return ()=>window.removeEventListener('online',reconcile)
  },[key,draft?.requestId,draft?.attempted])

  /** 用户明确发送才允许写请求。服务端接受后即使连接断开，也先用只读回执核对，不重放。 */
  async function send(input:Prompt,refresh:()=>void,side=false) {
    if (writing.current || !draft || draft.revision!==input.revision ||
        draft.choice.model!==input.model || draft.choice.level!==input.level) return
    const generation=version.current
    let posted=false
    writing.current=true;setPending(true);warn('')
    try {
      if(draft.attempted) {
        const {id}=await lookup()
        if(id) {accepted(id,generation);return}
        if(version.current!==generation)return
      }
      // 侧聊使用同一幂等键但创建独立 chat 会话，不携带主线程、审批或队列参数。刷新恢复也只打开右侧标签。
      save(prev=>({...prev,[key]:{...draft,attempted:true,side}}))
      const payload=side?{project:input.project,text:input.text,model:input.model,level:input.level,access:'chat'}:input
      posted=true
      const {id}=await api<{id:string}>('prompt',{...payload,requestId:draft.requestId})
      accepted(id,generation,input,side)
    } catch (e) {
      const receipt=await lookup().catch(()=>undefined)
      if(receipt?.id) accepted(receipt.id,generation,undefined,posted?side:draft.side)
      else if(version.current===generation) warn(failure(e,'请先核对任务状态；原草稿已保留。','Check the task status first. Your draft is preserved.'))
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
        if (!text) delete next[k]
        else next[k]={text,target:{id:t.id,project:t.project},choice:confirm?{model:t.model!,level:t.level!}:choice,
          requestId:confirm&&entry?entry.requestId:requestId,attempted:confirm&&entry?.attempted}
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
      const receipt=()=>api<Receipt>(`receipt/${entry.requestId}`)
      sideWriting.add(k);mark([...sideWriting])
      try {
        if (entry.attempted && (await receipt()).id===t.id) {clear();return}
        if (checkOnly) return
        save(old=>({...old,[k]:{...entry,attempted:true}}))
        await api('prompt',{...choice,project:t.project,thread:t.id,text:entry.text,requestId:entry.requestId,access:'chat'})
        clear()
      } catch (error) {
        if (!checkOnly && (await receipt().catch(()=>undefined))?.id===t.id) clear()
        else throw error
      } finally {sideWriting.delete(k);mark([...sideWriting])}
    }
    return {entry,changed,choice,writing:sidePending.includes(k),update,submit}
  }
  return {target,key,nav,jump,open,draft,drafts,choices,pending,problem,warn,edit,send,reconcile,companion,
    confirm:(revision:string)=>{
      // 保留已尝试请求的幂等键，确认新上下文也不能导致丢回执的旧请求重发。
      if (!writing.current && draft) save(prev=>({...prev,[key]:{...draft,revision}}))
    },
    choose:(model:string,level:Level)=>{
      if (writing.current) return
      const choice={model,level}
      setChoices(prev=>({...prev,[key]:choice}))
      save(prev=>prev[key]?{...prev,[key]:{...prev[key],choice}}:prev)
    },
    discard:(k:string)=>{if(!writing.current && !sideWriting.has(k))save(prev=>{const next={...prev};delete next[k];return next})}}
}
