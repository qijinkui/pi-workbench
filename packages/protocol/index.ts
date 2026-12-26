/** 浏览器和服务端之间唯一的传输契约。路径、SDK 对象和凭据均留在服务端。 */
export const levels = ['off', 'low', 'medium', 'high'] as const
export type Level = typeof levels[number]
export type Access = 'chat' | 'coding'
export type Phase = 'running' | 'stopping' | 'stopped' | 'done' | 'failed'
export interface Project { id: string; name: string; branch: string | null }
export interface Model { id: string; name: string; provider: string }
export interface Summary {
  id: string; project: string; title: string; updated: number; phase: Phase; runId?: string
}
export interface Message { role: 'user' | 'assistant' | 'tool' | 'notice'; text: string }
export interface Thread extends Summary { messages: Message[] }
export interface Snapshot {
  instance: string; demo: boolean; coding: boolean; projects: Project[]; models: Model[]
  threads: Summary[]; selected?: Thread
}
export interface Prompt {
  project: string; thread?: string; text: string; model: string; level: Level; access: Access
}
export interface Review { diff: string; status: string; branch: string | null }

/** 停止指令发出后仍需等待底层释放，不能立即开放下一次提交。 */
export function busy(phase?: Phase) { return phase === 'running' || phase === 'stopping' }
