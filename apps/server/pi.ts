import { realpathSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { homedir } from 'node:os'
import {
  createAgentSession, createExtensionRuntime, ModelRuntime,
  getAgentDir, loadProjectContextFiles, loadSkills, SessionManager, SettingsManager, type ResourceLoader, type Skill,
} from '@earendil-works/pi-coding-agent'
import type { Project } from '../../packages/protocol'
import { Catalog } from './catalog'
import { opaque, SessionIndex } from './sessions'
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

/** SDK 初次写入前父目录可能还不存在，先规范化已有祖先，避免 macOS /var 别名导致重复收录。 */
function canonical(path:string):string {
  try {return realpathSync(path)} catch {
    if (dirname(path)===path) return path
    return join(canonical(dirname(path)),basename(path))
  }
}

/**
 * 自动发现只建立对话映射，绝不把历史头中的 cwd 直接当成项目授权。显式目录才允许 Git、
 * 工具、终端及项目资源。模型与外部历史动态刷新，运行任务始终持有独立的 SDK 生命周期。
 */
export async function piDriver(paths: string[], coding: boolean, historyEnabled: boolean,
  options: {resources?: boolean; worktrees?: boolean; terminal?:boolean; discover?:boolean; piWebPort?:number} = {}): Promise<Driver> {
  const supplied = options.worktrees ? (await Promise.all(paths.map(worktrees))).flat() : paths
  const roots = [...new Set(supplied.map(p => realpathSync(p)))]
  if (options.discover ? roots.length || coding || options.terminal || options.resources || options.worktrees || !historyEnabled : !roots.length) {
    throw new UserError('自动发现与项目授权不能混用')
  }
  const resources = new Map<string, Resources>()
  const byProject = new Map<string,string>()
  const projects: Project[] = []
  const catalog=new Catalog()
  const index=new SessionIndex(roots,options.piWebPort??0)
  let storage:string|undefined
  const owned=new Set<string>()
  const managers = new Map<string, SessionManager>()
  for (const cwd of roots) {
    if (!statSync(cwd).isDirectory()) throw new Error('工作区必须是目录')
    // 使用规范目录的稳定标识而不是启动参数序号，重排项目不会改变会话归属。
    const project = opaque(cwd)
    byProject.set(project, cwd)
    const context = resourcesFor(cwd,options.resources)
    resources.set(project,context)
    const base = basename(cwd) || '/'
    const name = roots.filter(p => basename(p) === base).length > 1 ? `${base} · ${project.slice(0,6)}` : base
    projects.push({ id:project, name, branch:await branch(cwd), instructions:!!context.agentsFiles.length,
      skills:context.skills.map(({name,description})=>({name,description:description.slice(0,240)})) })
  }
  function trusted(project:string) {
    const cwd=byProject.get(project)
    if (!cwd || !roots.includes(cwd)) throw new UserError('请先显式打开可信项目',403)
    return cwd
  }
  // 增量加入而不删除已访问项目：外部删除最后一个会话后，原项目的草稿仍有明确归属。
  function discover(cwd:string) {
    const id=opaque(cwd)
    if (byProject.has(id)) return
    const base=basename(cwd)||'/'
    const same=projects.filter(p=>basename(byProject.get(p.id)!)===basename(cwd))
    for (const p of same) p.name=`${base} · ${p.id.slice(0,6)}`
    byProject.set(id,cwd)
    projects.push({id,name:same.length?`${base} · ${id.slice(0,6)}`:base,branch:null,discovered:true})
  }
  let fingerprint=''
  const driver:Driver={
    projects, models:[], history:[], coding, demo: false,
    async refresh(force,signal) {
      // 配置与目录按同一代发布；切换 sessionDir 只影响新建与派生，已开始的本地任务继续使用原会话管理器。
      await catalog.refresh(force,signal)
      if (historyEnabled && catalog.settingsReady) await index.refresh(owned,signal,catalog.sessionDir)
      signal.throwIfAborted()
      if (catalog.settingsReady) storage=catalog.sessionDir
      if (options.discover) {
        for (const item of index.history) discover(index.cwd(item.id)!)
        if (!projects.length) discover(homedir())
      }
      const sync={...index.sync,warning:[index.sync.warning,catalog.warning].filter(Boolean).join(' ')||undefined}
      const defaultModel=catalog.preferred(index.history)
      const next=JSON.stringify([projects,catalog.models,index.history,sync,defaultModel])
      if (next===fingerprint) return false
      fingerprint=next
      Object.assign(driver,{sync,models:catalog.models,history:index.history,defaultModel})
      return true
    },
    command: options.terminal ? turn=>localCommand(trusted(turn.input.project),turn) : undefined,
    files: async project => trackedFiles(trusted(project)),
    preview: async (project,path) => preview(trusted(project),path),
    review: async project => review(trusted(project)),
    verify: (id,version)=>{index.verify(id,version)},
    load: id=>index.load(id),
    async run(turn) {
      const {id,input,signal,append} = turn
      const cwd = byProject.get(input.project)
      if (!cwd || !statSync(cwd,{throwIfNoEntry:false})?.isDirectory()) throw new UserError('工作区不可用，请检查目录')
      const selected = driver.models.find(m => m.id === input.model)
      if (!selected) throw new UserError('所选模型已不可用，请重新选择')
      const modelRuntime = await ModelRuntime.create({ signal,allowModelNetwork:false })
      try {
        // 排队期间可能撤销登录。按最新认证目录重新验证，禁止用 getModel 的静态目录兜底。
        const available=await modelRuntime.getAvailable(selected.provider,{signal})
        const model=available.find(m=>m.id===selected.name && m.provider===selected.provider)
        signal.throwIfAborted()
        if (!model || modelRuntime.getError()) throw new UserError('所选模型已不可用，请刷新后重新选择')
        let manager = managers.get(id)
        if (!manager) {
          const origin=turn.source ?? (id.startsWith('pi:')?{id,revision:input.revision}:undefined)
          manager=origin ? index.fork(origin.id,origin.revision,cwd) : SessionManager.create(cwd,storage)
          owned.add(canonical(manager.getSessionFile()!))
          managers.set(id,manager)
        }
        const previous=manager.getBranch().findLast(e=>e.type==='model_change')
        const continuing=manager.getEntries().length>0
        const customTools = coding && input.access==='coding' ? guardedTools(trusted(input.project),turn) : []
        const tools = customTools.map(tool=>tool.name)
        const { session } = await createAgentSession({
          cwd, model, modelRuntime, sessionManager: manager, resourceLoader: isolatedResources(resources.get(input.project)??{skills:[],agentsFiles:[]}),
          settingsManager: SettingsManager.inMemory({ retry: { enabled: false } }),
          thinkingLevel: continuing?undefined:input.level, tools, customTools,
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
          // 已有历史仅传构造参数不会写入切换记录。通过 SDK 持久化本会话的选择，绝不改写全局偏好。
          if (continuing && (previous?.modelId!==model.id || previous.provider!==model.provider)) {
            await session.setModel(model,{persist:false})
          }
          session.setThinkingLevel(input.level,{persist:false})
          if (session.thinkingLevel!==input.level) throw new UserError('模型支持的思考深度已变化，请刷新')
          const recorded=manager.getBranch().findLast(e=>e.type==='thinking_level_change')
          if (recorded?.thinkingLevel!==session.thinkingLevel) manager.appendThinkingLevelChange(session.thinkingLevel)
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
  await driver.refresh!(true,new AbortController().signal)
  return driver
}
