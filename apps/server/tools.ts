import {
  createReadToolDefinition, createEditToolDefinition, createWriteToolDefinition, createBashToolDefinition,
  type ToolDefinition,
} from '@earendil-works/pi-coding-agent'
import type { Turn } from './workbench'
import { commandEnvironment } from './environment'
import {evidence} from './evidence'
import type {Execution} from '../../packages/protocol'

/**
 * 模型只能看到带前缀的自定义工具，不暴露同名原生工具，避免 SDK 合并规则变化导致绕过审批。
 * 参数由 SDK 校验后再展示，确认期间不执行任何本地操作；拒绝、取消及超时都不会调用原工具。
 * 批准 bash 即意味着以当前用户执行该完整命令，不能把工作区或提示框误解为系统级沙箱。
 */
export function guardedTools(cwd: string, turn: Turn, enabled:(name:string)=>boolean=()=>true,
  capture?:(id:string,name:string,result:Execution)=>void): ToolDefinition[] {
  // 保留各工具的参数 schema 和兼容转换，剥离只适用于 Pi TUI 的泛型渲染器。
  function guard<P extends ToolDefinition['parameters'],D,S>(tool: ToolDefinition<P,D,S>): ToolDefinition {
    return {
    name:`wb_${tool.name}`, label:tool.label, description:tool.description, executionMode:'sequential',
    parameters:tool.parameters, prepareArguments:tool.prepareArguments, promptSnippet:tool.promptSnippet,
    async execute(id,params,signal,update,ctx) {
      const cancel = signal ? AbortSignal.any([signal,turn.signal]) : turn.signal
      cancel.throwIfAborted()
      // 摘要维持原先的展示上限；真正授权仍然只认同一次 execute 的完整参数，不能用摘要放行。
      const input=params as {path?:unknown;command?:unknown},target=input.path??input.command
      const label=typeof target==='string'?` · ${target.slice(0,180)}${target.length>180?'…':''}`:''
      const report=turn.track?.(tool.name+label)
      let outcome:Execution={state:'denied'},start:number|undefined
      try{
        // 注册后仍可能被另一窗口禁用。审批前和真正调用前都要检查，不能把旧卡当成永久授权。
        if(!enabled(tool.name))throw new Error('Tool disabled')
        const args = JSON.stringify(params,null,2)
        const allowed = await turn.approve?.(tool.name,args,cancel)
        cancel.throwIfAborted()
        if (!allowed || !enabled(tool.name)) {
          turn.append('notice',`${tool.name} 未获批准，未执行`,{kind:'denied',value:tool.name})
          throw new Error('Tool call not approved. Do not retry without an explicit user request.')
        }
        // 只计获批后的实际运行时间。SDK 的非零退出可能 resolve 而不是抛异常，不能用 Promise 成功推断测试通过。
        start=performance.now();outcome={state:'failed'};report?.({state:'running'})
        const result=await tool.execute(id,params as Parameters<typeof tool.execute>[1],cancel,update,ctx)
        outcome=evidence(tool.name,result)
        return result
      }finally{
        if(cancel.aborted)outcome={state:'stopped'}
        if(start!==undefined)outcome.elapsed=Math.round(performance.now()-start)
        report?.(outcome)
        // 只交出受控枚举和数字，历史关联由本轮日志负责。调用参数、正文与堆栈不写入附加记录。
        capture?.(id,tool.name,outcome)
      }
    },
    }
  }
  return [guard(createReadToolDefinition(cwd)),guard(createEditToolDefinition(cwd)),
    guard(createWriteToolDefinition(cwd)),guard(createBashToolDefinition(cwd,{exposeSessionEnvironment:false,
      spawnHook:ctx=>({...ctx,env:commandEnvironment(ctx.env)})}))]
}
