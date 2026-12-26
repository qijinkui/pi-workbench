import { useEffect, useRef, useState } from 'react'
import type { Level, Prompt, Receipt, Snapshot } from '../../../packages/protocol'
import { api, useSessionValue } from './state'

export type Location = { id?:string; project:string; draft?:string }
export interface Draft { target:Location; text:string; requestId:string; attempted?:boolean }

/**
 * 导航历史与草稿索引解耦。截断前进栈不删除未发送内容。请求标识只在用户编辑草稿时更新，
 * 存储中只记是否尝试发送，不记录工具授权；恢复时只查询原回执，绝不自动补发 POST。
 */
export function useNavigation(initial:Snapshot) {
  const [nav,navigate]=useSessionValue('navigation',{index:0,history:[{project:initial.projects[0].id,draft:crypto.randomUUID()}] as Location[]})
  const [drafts,save]=useSessionValue<Record<string,Draft>>('drafts',{})
  const [choices,setChoices]=useSessionValue<Record<string,{model:string;level:Level}>>('choices',{})
  const [pending,setPending]=useState(false)
  const [problem,warn]=useState('')
  const version=useRef(0)
  const writing=useRef(false)
  const target=nav.history[nav.index]
  const key=target.id ?? `new:${target.draft}`
  const draft=drafts[key]
  function edit(text:string) {
    if (writing.current) return
    const requestId=crypto.randomUUID()
    save(prev=>{
      const next={...prev}
      if (text) next[key]={target,text,requestId}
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
  function accepted(id:string,generation:number,input?:Prompt) {
    save(prev=>{
      if (prev[key]?.requestId!==draft.requestId) return prev
      const next={...prev}
      delete next[key]
      return next
    })
    if (input) setChoices(prev=>({...prev,[id]:{model:input.model,level:input.level}}))
    if (version.current===generation) {
      warn('')
      if (!target.id) open({id,project:target.project})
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
      else if(version.current===generation)warn('未查到受理回执。请核对任务和草稿后手动发送。')
    } catch {
      if(version.current===generation)warn('暂时无法核对回执，草稿已保留。')
    } finally { writing.current=false;setPending(false) }
  }
  useEffect(()=>{
    if (!draft?.attempted) return
    void reconcile()
    window.addEventListener('online',reconcile)
    return ()=>window.removeEventListener('online',reconcile)
  },[key,draft?.requestId,draft?.attempted])

  /** 用户明确发送才允许写请求。服务端接受后即使连接断开，也先用只读回执核对，不重放。 */
  async function send(input:Prompt,refresh:()=>void) {
    if (writing.current || !draft) return
    const generation=version.current
    writing.current=true;setPending(true);warn('')
    try {
      if(draft.attempted) {
        const {id}=await lookup()
        if(id) {accepted(id,generation);return}
        if(version.current!==generation)return
      }
      save(prev=>({...prev,[key]:{...draft,attempted:true}}))
      const {id}=await api<{id:string}>('prompt',{...input,requestId:draft.requestId})
      accepted(id,generation,input)
    } catch (e) {
      const receipt=await lookup().catch(()=>undefined)
      if(receipt?.id) accepted(receipt.id,generation)
      else if(version.current===generation) warn(`${(e as Error).message}。请先核对任务状态；原草稿已保留。`)
    } finally { writing.current=false;setPending(false);refresh() }
  }
  return {target,key,nav,jump,open,draft,drafts,choices,pending,problem,warn,edit,send,reconcile,
    discard:(k:string)=>{if(!writing.current)save(prev=>{const next={...prev};delete next[k];return next})}}
}
