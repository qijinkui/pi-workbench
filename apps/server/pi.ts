import { readFileSync, realpathSync, statSync } from 'node:fs'
import { basename } from 'node:path'
import { createHash } from 'node:crypto'
import {
  createAgentSession, createExtensionRuntime, ModelRuntime, parseSessionEntries,
  SessionManager, SettingsManager, type ResourceLoader,
} from '@earendil-works/pi-coding-agent'
import type { Message, Project, Summary } from '../../packages/protocol'
import { branch, review } from './git'
import { UserError, type Driver } from './workbench'

/**
 * 不把任意工作目录当成受信插件。即使只启用对话，默认的项目资源发现也有可能运行扩展代码，
 * 因此使用独立、无发现的资源加载器。只有服务端和本轮请求都允许时才注册内置编码工具。
 */
function isolatedResources(): ResourceLoader {
  const runtime = createExtensionRuntime()
  return {
    getExtensions: () => ({ extensions: [], errors: [], runtime }),
    getSkills: () => ({ skills: [], diagnostics: [] }), getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }), getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => undefined, getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [], getAppendSystemPromptSources: () => [],
    extendResources() {}, async reload() {},
  }
}

/** 仅读取活动分支的普通对话文本，不传递思考块、原始工具输出或认证上下文。 */
function transcript(manager: SessionManager) {
  const out: Message[] = []
  for (const m of manager.buildSessionContext().messages) {
    if (m.role !== 'assistant' && m.role !== 'user') continue
    const text = typeof m.content === 'string' ? m.content : m.content.map(part => part.type === 'text' ? part.text : '').join('')
    if (text) out.push({ role: m.role, text })
  }
  return out
}

/**
 * 目录和模型只能从启动时生成的白名单选择。历史文件只读预览；首次续聊时派生新文件，
 * 避免与 CLI/Pi Web 在原 JSONL 上竞争写入。后续各轮共用该会话的管理器，不共用 SDK 运行时。
 */
export async function piDriver(paths: string[], coding: boolean, historyEnabled: boolean): Promise<Driver> {
  const roots = [...new Set(paths.map(p => realpathSync(p)))]
  const byProject = new Map<string,string>()
  const projects: Project[] = []
  const history: Summary[] = []
  const sources = new Map<string, { path: string; cwd: string; modified: number }>()
  const managers = new Map<string, SessionManager>()
  for (const cwd of roots) {
    if (!statSync(cwd).isDirectory()) throw new Error('工作区必须是目录')
    // 使用规范目录的稳定标识而不是启动参数序号，重排项目不会改变会话归属。
    const project = createHash('sha256').update(cwd).digest('hex').slice(0,24)
    byProject.set(project, cwd)
    projects.push({ id: project, name: basename(cwd) || '/', branch: await branch(cwd) })
    if (!historyEnabled) continue
    for (const item of await SessionManager.list(cwd)) {
      if (item.cwd !== cwd || !item.messageCount) continue
      const id = `${project}:${item.id}`
      sources.set(id, { path: item.path, cwd, modified: statSync(item.path).mtimeMs })
      history.push({ id, project, title: (item.name || item.firstMessage || 'Pi').slice(0,60), updated: item.modified.getTime(), phase: 'done' })
    }
  }
  const catalog = await ModelRuntime.create()
  const models = await (async () => {
    try { return (await catalog.getAvailable()).map(m => ({ provider: m.provider, name: m.id, id: `${m.provider}/${m.id}` })) }
    finally { await catalog.dispose() }
  })()

  return {
    projects, models, history, coding, demo: false,
    review: project => review(byProject.get(project)!),
    load(id) {
      const source = sources.get(id)
      if (!source) throw new UserError('找不到历史会话', 404)
      // 使用内存视图，浏览旧版记录时不触发原地格式迁移。
      const entries = parseSessionEntries(readFileSync(source.path, 'utf8'))
      return transcript(SessionManager.inMemory(source.cwd, undefined, entries))
    },
    async run({ id, input, signal, append }) {
      const cwd = byProject.get(input.project)
      if (!cwd) throw new UserError('工作区不可用')
      const selected = models.find(m => m.id === input.model)!
      const modelRuntime = await ModelRuntime.create({ signal })
      try {
        signal.throwIfAborted()
        const model = modelRuntime.getModel(selected.provider, selected.name)
        if (!model) throw new UserError('所选模型已不可用，请重新选择')
        let manager = managers.get(id)
        if (!manager) {
          const source = sources.get(id)
          if (source && statSync(source.path).mtimeMs !== source.modified) {
            throw new UserError('来源会话已更新，请重启工作台刷新后再继续')
          }
          manager = source ? SessionManager.forkFrom(source.path, cwd) : SessionManager.create(cwd)
          managers.set(id, manager)
        }
        const { session } = await createAgentSession({
          cwd, model, modelRuntime, sessionManager: manager, resourceLoader: isolatedResources(),
          settingsManager: SettingsManager.inMemory({ retry: { enabled: false } }),
          thinkingLevel: input.level, tools: coding && input.access === 'coding' ? ['read', 'edit', 'write', 'bash'] : [],
        })
        // 先绑定订阅再发消息；初始化期间也可能已收到停止。prompt 完成或抛错后都要解绑。
        let aborting: Promise<void> | undefined
        const cancel = () => { aborting = session.abort().catch(() => { session.dispose() }) }
        let failed = false
        let streamed = false
        const detach = session.subscribe(e => {
          if (e.type === 'message_start') streamed = false
          if (e.type === 'message_update' && e.assistantMessageEvent.type === 'text_delta') {
            streamed = true
            append('assistant', e.assistantMessageEvent.delta)
          }
          if (e.type === 'tool_execution_start') append('tool', e.toolName)
          if (e.type === 'tool_execution_end' && e.isError) append('notice', `${e.toolName} 执行失败`)
          if (e.type === 'message_end' && e.message.role === 'assistant') {
            failed = ['error', 'aborted'].includes(e.message.stopReason)
            if (!streamed && !failed) for (const part of e.message.content) if (part.type === 'text') append('assistant', part.text)
          }
        })
        try {
          signal.throwIfAborted()
          if (session.model?.id !== model.id || session.model.provider !== model.provider) throw new UserError('会话模型与所选模型不符，已取消发送')
          signal.addEventListener('abort', cancel, { once: true })
          await session.prompt(input.text)
          if (failed) throw new UserError('模型请求未完成。请检查 Pi 的供应商授权与网络。')
        } finally {
          signal.removeEventListener('abort', cancel)
          await aborting
          detach()
          session.dispose()
        }
      } finally { await modelRuntime.dispose() }
    },
  }
}
