/** 浏览器和服务端之间唯一的传输契约。路径、SDK 对象和凭据均留在服务端。 */
export const levels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type Level = typeof levels[number]
export type Access = 'chat' | 'coding'
export type Phase = 'running' | 'stopping' | 'stopped' | 'done' | 'failed'
export interface SkillInfo { name: string; description: string }
export interface Project { id: string; name: string; branch: string | null; discovered?: boolean; skills?: SkillInfo[]; instructions?: boolean }
export interface Approval { id: string; name: string; params: string; escaped?: boolean; expires: number }
export interface Model { id: string; name: string; provider: string; levels?: Level[]; preferred?: Level; context?: number }
/** 外部状态只用于观察，不分配本进程 runId 或审批权；连接不可用不代表外部任务结束。 */
export interface SyncInfo { scope: 'all' | 'project'; bridge: 'off' | 'connected' | 'unavailable'; unmatched?: number; warning?: string }
export interface Summary {
  id: string; project: string; title: string; updated: number; phase: Phase; runId?: string
  waiting?: boolean; model?: string; level?: Level; started?: number; terminal?: boolean
  revision?: string; external?: 'running' | 'waiting' | 'subagents'; forked?: boolean
}
export interface Message { role: 'user' | 'assistant' | 'tool' | 'notice' | 'output' | 'status'; text: string }
export interface Page { offset: number; messages: Message[] }
export interface Thread extends Summary, Page { approval?: Approval; queued?: string; access?: Access }
/** 未受理返回 null；不回显原始消息，也不能凭回执重新授权。 */
export interface Receipt { id: string | null }
export interface Snapshot {
  instance: string; demo: boolean; coding: boolean; projects: Project[]; models: Model[]
  threads: Summary[]; selected?: Thread; sync?: SyncInfo; defaultModel?: string
}
export interface Prompt {
  project: string; thread?: string; text: string; model: string; level: Level; access: Access
  requestId?: string; after?: string; revision?: string
}
export interface Review { diff: string; status: string; branch: string | null }

/** 停止指令发出后仍需等待底层释放，不能立即开放下一次提交。 */
export function busy(phase?: Phase) { return phase === 'running' || phase === 'stopping' }
