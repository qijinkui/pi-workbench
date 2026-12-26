import {
  createReadToolDefinition, createEditToolDefinition, createWriteToolDefinition, createBashToolDefinition,
  type ToolDefinition,
} from '@earendil-works/pi-coding-agent'
import type { Turn } from './workbench'
import { commandEnvironment } from './environment'

/**
 * 模型只能看到带前缀的自定义工具，不暴露同名原生工具，避免 SDK 合并规则变化导致绕过审批。
 * 参数由 SDK 校验后再展示，确认期间不执行任何本地操作；拒绝、取消及超时都不会调用原工具。
 * 批准 bash 即意味着以当前用户执行该完整命令，不能把工作区或提示框误解为系统级沙箱。
 */
export function guardedTools(cwd: string, turn: Turn, enabled:(name:string)=>boolean=()=>true): ToolDefinition[] {
  // 保留各工具的参数 schema 和兼容转换，剥离只适用于 Pi TUI 的泛型渲染器。
  function guard<P extends ToolDefinition['parameters'],D,S>(tool: ToolDefinition<P,D,S>): ToolDefinition {
    return {
    name:`wb_${tool.name}`, label:tool.label, description:tool.description, executionMode:'sequential',
    parameters:tool.parameters, prepareArguments:tool.prepareArguments, promptSnippet:tool.promptSnippet,
    async execute(id,params,signal,update,ctx) {
      const cancel = signal ? AbortSignal.any([signal,turn.signal]) : turn.signal
      cancel.throwIfAborted()
      // 注册后仍可能被另一窗口禁用。审批前和真正调用前都要检查，不能把旧卡当成永久授权。
      if(!enabled(tool.name))throw new Error('Tool disabled')
      const args = JSON.stringify(params,null,2)
      const allowed = await turn.approve?.(tool.name,args,cancel)
      cancel.throwIfAborted()
      if (!allowed || !enabled(tool.name)) {
        turn.append('notice',`${tool.name} 未获批准，未执行`,{kind:'denied',value:tool.name})
        throw new Error('Tool call not approved. Do not retry without an explicit user request.')
      }
      // customTools 边界将具体入参擦除为 unknown；由上面的同一份 schema 完成校验。
      return tool.execute(id,params as Parameters<typeof tool.execute>[1],cancel,update,ctx)
    },
    }
  }
  return [guard(createReadToolDefinition(cwd)),guard(createEditToolDefinition(cwd)),
    guard(createWriteToolDefinition(cwd)),guard(createBashToolDefinition(cwd,{exposeSessionEnvironment:false,
      spawnHook:ctx=>({...ctx,env:commandEnvironment(ctx.env)})}))]
}
