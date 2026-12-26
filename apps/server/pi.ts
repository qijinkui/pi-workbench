import { readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { createHash } from 'node:crypto'
import {
  createAgentSession, createExtensionRuntime, ModelRuntime, parseSessionEntries,
  getAgentDir, loadProjectContextFiles, loadSkills, SessionManager, SettingsManager, type ResourceLoader, type Skill,
} from '@earendil-works/pi-coding-agent'
import type { Message, Project, Summary } from '../../packages/protocol'
import { branch, review, worktrees } from './git'
import { preview, trackedFiles } from './files'
import { guardedTools } from './tools'
import { localCommand } from './terminal'
import { UserError, type Driver } from './workbench'

interface Resources { skills: Skill[]; agentsFiles: Array<{path:string; content:string}> }

/** 仅显式受信时读取 Pi 指令和技能；不加载项目脚本、包或第三方扩展。 */
function resourcesFor(cwd: string, enabled?: boolean): Resources {
  if (!enabled) return {skills:[],agentsFiles:[]}
  const agentDir = getAgentDir()
  const {skills} = loadSkills({ cwd,agentDir,includeDefaults:false,
    skillPaths:[join(agentDir,'skills'),join(cwd,'.pi','skills'),join(cwd,'.agents','skills')] })
  return {skills,agentsFiles:loadProjectContextFiles({cwd,agentDir})}
}

/**
 * 不把任意工作目录当成受信插件。即使只启用对话，默认的项目资源发现也有可能运行扩展代码，
 * 因此使用独立、无发现的资源加载器。只有服务端和本轮请求都允许时才注册内置编码工具。
 */
function isolatedResources({skills,agentsFiles}: Resources): ResourceLoader {
  const runtime = createExtensionRuntime()
  return {
    getExtensions: () => ({ extensions: [], errors: [], runtime }),
    getSkills: () => ({ skills, diagnostics: [] }), getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }), getAgentsFiles: () => ({ agentsFiles }),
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
export async function piDriver(paths: string[], coding: boolean, historyEnabled: boolean,
  options: {resources?: boolean; worktrees?: boolean; terminal?:boolean} = {}): Promise<Driver> {
  const supplied = options.worktrees ? (await Promise.all(paths.map(worktrees))).flat() : paths
  const roots = [...new Set(supplied.map(p => realpathSync(p)))]
  if (!roots.length) throw new UserError('没有可用工作区')
  const resources = new Map<string, Resources>()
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
    const context = resourcesFor(cwd,options.resources)
    resources.set(project,context)
    const base = basename(cwd) || '/'
    const name = roots.filter(p => basename(p) === base).length > 1 ? `${base} · ${project.slice(0,6)}` : base
    projects.push({ id:project, name, branch:await branch(cwd), instructions:!!context.agentsFiles.length,
      skills:context.skills.map(({name,description})=>({name,description:description.slice(0,240)})) })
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
    command: options.terminal ? turn=>localCommand(byProject.get(turn.input.project)!,turn) : undefined,
    files: project => trackedFiles(byProject.get(project)!),
    preview: (project,path) => preview(byProject.get(project)!,path),
    review: project => review(byProject.get(project)!),
    load(id) {
      const source = sources.get(id)
      if (!source) throw new UserError('找不到历史会话', 404)
      // 被回收的历史缓存不能悄悄重读为不同的会话分支，否则已保存的分页位置会指向其他消息。
      if (statSync(source.path).mtimeMs !== source.modified) throw new UserError('来源会话已更新，请重启工作台刷新',409)
      // 使用内存视图，浏览旧版记录时不触发原地格式迁移。
      const entries = parseSessionEntries(readFileSync(source.path, 'utf8'))
      return transcript(SessionManager.inMemory(source.cwd, undefined, entries))
    },
    async run(turn) {
      const {id,input,signal,append} = turn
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
        const customTools = coding && input.access==='coding' ? guardedTools(cwd,turn) : []
        const tools = customTools.map(tool=>tool.name)
        const { session } = await createAgentSession({
          cwd, model, modelRuntime, sessionManager: manager, resourceLoader: isolatedResources(resources.get(input.project)!),
          settingsManager: SettingsManager.inMemory({ retry: { enabled: false } }),
          thinkingLevel: input.level, tools, customTools,
        })
        // 先绑定订阅再发消息；初始化期间也可能已收到停止。prompt 完成或抛错后都要解绑。
        let aborting: Promise<void> | undefined
        const cancel = () => { aborting = session.abort().catch(() => { session.dispose() }) }
        let failed = false, truncated = false
        let streamed = false
        const detach = session.subscribe(e => {
          if (e.type === 'message_start') streamed = false
          if (e.type === 'message_update' && e.assistantMessageEvent.type === 'text_delta') {
            streamed = true
            append('assistant', e.assistantMessageEvent.delta)
          }
          if (e.type === 'tool_execution_start') {
            const target = e.args?.path ?? e.args?.command
            append('tool',`${e.toolName.replace(/^wb_/,'')}${typeof target==='string' ? ' · '+target.slice(0,180) : ''}`)
          }
          if (e.type === 'tool_execution_end' && e.isError) append('notice', `${e.toolName.replace(/^wb_/,'')} 执行未完成`)
          if (e.type === 'message_end' && e.message.role === 'assistant') {
            // 工具循环或 SDK 自动恢复可能产生多条 assistant 消息，只依据最后一次结束原因判定。
            truncated = e.message.stopReason === 'length'
            failed = ['error', 'aborted'].includes(e.message.stopReason)
            if (!streamed && !failed) for (const part of e.message.content) if (part.type === 'text') append('assistant', part.text)
          }
        })
        try {
          signal.throwIfAborted()
          // SDK 版本或配置变化时必须闭锁，不能悄悄启用没有审批包装的同名内置工具。
          const actual = session.getActiveToolNames()
          if (actual.length !== tools.length || actual.some(n=>!tools.includes(n))) throw new UserError('工具列表与本轮授权不匹配')
          if (session.model?.id !== model.id || session.model.provider !== model.provider) throw new UserError('会话模型与所选模型不符，已取消发送')
          signal.addEventListener('abort', cancel, { once: true })
          await session.prompt(input.text)
          if (truncated) throw new UserError('回复达到模型输出上限，内容已截断。请确认上下文后再继续。')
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
