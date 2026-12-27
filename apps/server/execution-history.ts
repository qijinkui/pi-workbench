import type {SessionManager} from '@earendil-works/pi-coding-agent'
import type {Execution,Message} from '../../packages/protocol'

const marker='pi-workbench:executions-v1'
const local=new Set(['wb_read','wb_edit','wb_write','wb_bash'])

/**
 * SDK 持久化 toolResult 时不保留结构化退出码。仅收集本次受控 execute 的终态，等 SDK 完成写入后
 * 按本轮唯一调用与具体结果条目关联；重复 ID、缺少结果或分支变化宁可不记，不能把另一条成功套过来。
 * 只追加到本实例拥有的新会话或派生副本。custom 不是 custom_message，不加入供应商上下文。
 */
export function executionJournal(manager:SessionManager){
  const start=manager.getLeafId(),reports=new Map<string,{name:string;receipt:Execution}|null>()
  function capture(id:string,name:string,receipt:Execution){
    reports.set(id,reports.has(id)?null:{name:`wb_${name}`,receipt})
  }
  function flush(){
    if(!reports.size)return
    const branch=manager.getBranch(),from=start===null?0:branch.findIndex(e=>e.id===start)+1
    if(start!==null&&!from)return
    const results=new Map<string,string|null>()
    for(const entry of branch.slice(from)){
      if(entry.type!=='message'||entry.message.role!=='toolResult')continue
      const {toolCallId:id,toolName}=entry.message
      results.set(id,results.has(id)||reports.get(id)?.name!==toolName?null:entry.id)
    }
    const data=[]
    for(const [id,report] of reports){
      const result=results.get(id)
      if(report&&result)data.push({result,receipt:report.receipt})
    }
    reports.clear()
    if(data.length)manager.appendCustomEntry(marker,data)
  }
  return {capture,flush}
}

/** 历史不是实时执行凭证。只接收终态与安全整数，拒绝和 SDK 矛盾的成功；不透传未知字段、原始输出或参数。 */
export function historicalReceipt(value:unknown,name:string,isError:boolean):Execution|undefined {
  if(!local.has(name)||!value||typeof value!=='object')return
  const {state,elapsed,exit,tests}=value as Partial<Execution>
  if(state!=='ok'&&state!=='failed'&&state!=='denied'&&state!=='unknown'&&state!=='stopped')return
  if(state==='ok'&&(isError!==false||name==='wb_bash'&&exit!==0))return
  const result:Execution={state,history:true}
  if(typeof elapsed==='number'&&Number.isSafeInteger(elapsed)&&elapsed>=0)result.elapsed=elapsed
  if(name==='wb_bash'&&(state==='ok'||state==='failed')&&Number.isSafeInteger(exit)){
    result.exit=exit
    if(tests&&Number.isSafeInteger(tests.pass)&&Number.isSafeInteger(tests.fail)&&tests.pass>=0&&tests.fail>=0){
      result.tests={pass:tests.pass,fail:tests.fail}
    }
  }
  return result
}

/**
 * 仅接收活动分支中、SDK 可见的工具调用和结果。恢复时用结果条目 ID 而非全局调用 ID：不同轮的供应商
 * 可以复用调用 ID。每个 assistant 只匹配紧随其后的结果，重复、隐藏、失配或旧版记录退回原来的工具名。
 */
export function historyTracker(){
  const pending=new Map<string,Message|null>()
  const results=new Map<string,{row:Message;error:boolean}>()
  // 只在当前 assistant 内判重。出现第二条同 ID 结果时，连已经遇到的元数据也一并作废。
  const matched=new Map<string,{entry:string;row:Message}>()
  return {
    reset(){pending.clear();matched.clear()},
    call(id:string,row:Message){pending.set(id,pending.has(id)?null:row)},
    result(entry:string,id:string,name:string,error:boolean){
      const prior=matched.get(id)
      if(prior){results.delete(prior.entry);delete prior.row.execution;return}
      const row=pending.get(id)
      pending.delete(id)
      if(row&&row.text===name&&local.has(name)){
        matched.set(id,{entry,row});results.set(entry,{row,error})
      }
    },
    restore(type:string,data:unknown){
      if(type!==marker||!Array.isArray(data))return
      for(const item of data){
        const result=results.get(item?.result)
        if(!result)continue
        results.delete(item.result)
        const receipt=historicalReceipt(item.receipt,result.row.text,result.error)
        if(receipt)result.row.execution=receipt
      }
    },
  }
}
