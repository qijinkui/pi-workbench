import { randomUUID } from 'node:crypto'
import { busy, levels, type Message, type Model, type Project, type Prompt, type Review, type Snapshot, type Summary, type Thread } from '../../packages/protocol'

/** 驱动只产生可展示的文本与工具名。每个 request 都有独立的取消信号，不能持有浏览器连接。 */
export interface Turn {
  id: string; input: Prompt; signal: AbortSignal
  append: (role: Message['role'], text: string) => void
}
export interface Driver {
  demo: boolean; coding: boolean; projects: Project[]; models: Model[]; history: Summary[]
  load(id: string): Message[]
  run(turn: Turn): Promise<void>
  review(project: string): Promise<Review>
}

/** 只有已审核的固定错误可返回浏览器；SDK 异常可能含服务地址、请求或身份信息。 */
export class UserError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

interface Job { runId: string; controller: AbortController; done: Promise<void> }

/** 单进程会话协调器。一个会话只有一个运行者，前端断线不影响运行；不同会话可独立执行。 */
export class Workbench {
  // 此标识用于检测同一端口被新服务复用，并非身份凭证。
  readonly instance = randomUUID()
  private readonly threads = new Map<string, Summary>()
  private readonly transcripts = new Map<string, Message[]>()
  private readonly jobs = new Map<string, Job>()
  private closing = false
  constructor(readonly driver: Driver, private readonly changed: () => void) {
    for (const info of driver.history) this.threads.set(info.id, info)
  }

  /** 历史按需恢复，不在侧栏列表传输正文；仅保留最近的显示窗口，不改写 Pi 的上下文。 */
  private thread(id: string): Thread {
    const info = this.threads.get(id)
    if (!info) throw new UserError('会话不存在', 404)
    let messages = this.transcripts.get(id)
    if (!messages) {
      messages = this.driver.load(id).slice(-200)
      this.transcripts.set(id, messages)
    }
    return { ...info, messages }
  }

  /** 重连读取同一个权威快照，不重放上次 POST，避免重复计费。 */
  snapshot(id?: string): Snapshot {
    const { projects, models, demo, coding } = this.driver
    return { instance: this.instance, projects, models, demo, coding, threads: [...this.threads.values()].sort((a,b) => b.updated - a.updated),
      selected: id ? this.thread(id) : undefined }
  }

  /** 在任何异步初始化之前占住会话。请求不暴露路径，也不能临时扩大启动时授予的工具权限。 */
  start(input: Prompt) {
    if (this.closing) throw new UserError('服务正在关闭', 503)
    if (!input || typeof input.text !== 'string' || !input.text.trim() || input.text.length > 60000 ||
        !this.driver.projects.some(p => p.id === input.project) || !levels.includes(input.level) ||
        !this.driver.models.some(m => m.id === input.model) ||
        !(input.access === 'chat' || (input.access === 'coding' && this.driver.coding))) {
      throw new UserError('请检查项目、模型、权限和消息长度')
    }
    const id = input.thread ?? randomUUID()
    if (input.thread !== undefined) {
      const previous = this.thread(id)
      if (previous.project !== input.project) throw new UserError('会话不属于该项目', 409)
      if (busy(previous.phase)) throw new UserError('会话正在运行', 409)
    } else {
      this.threads.set(id, { id, project: input.project, title: input.text.trim().split('\n')[0].slice(0, 60), updated: Date.now(), phase: 'running' })
      this.transcripts.set(id, [])
    }
    const thread = this.threads.get(id)!
    thread.phase = 'running'
    thread.updated = Date.now()
    const runId = randomUUID()
    thread.runId = runId
    const controller = new AbortController()
    const messages = this.transcripts.get(id)!
    const append: Turn['append'] = (role, text) => {
      if (!text || controller.signal.aborted || thread.runId !== runId) return
      const last = messages.at(-1)
      if (last?.role === 'assistant' && role === 'assistant') last.text += text
      else messages.push({ role, text })
      if (messages.length > 200) messages.shift()
      this.changed()
    }
    // 让 run 的同步异常也走统一收尾；即使刚提交就停止，也不会启动模型请求。
    const done = Promise.resolve().then(async () => {
      controller.signal.throwIfAborted()
      await this.driver.run({ id, input, signal: controller.signal, append })
      thread.phase = 'done'
    }).catch(error => {
      thread.phase = 'failed'
      append('notice', error instanceof UserError ? error.message : '本次执行失败。请检查 Pi 模型授权、网络和项目配置。')
    }).finally(() => {
      if (controller.signal.aborted) thread.phase = 'stopped'
      thread.updated = Date.now()
      this.jobs.delete(id)
      delete thread.runId
      this.changed()
    })
    this.jobs.set(id, { runId, controller, done })
    // 用户输入与服务端增量走同一裁剪路径，首次回包之前立即停止也不能突破窗口上限。
    append('user', input.text)
    return id
  }

  /** 旧页面发出的取消必须匹配运行轮次。已经结束时幂等返回，不能误停同一线程的新请求。 */
  stop(id: string, runId: string) {
    const job = this.jobs.get(id)
    if (!job || job.controller.signal.aborted) return
    if (job.runId !== runId) throw new UserError('运行轮次已变化，请刷新确认', 409)
    this.threads.get(id)!.phase = 'stopping'
    job.controller.abort()
    this.changed()
  }

  /** 关服先关闭准入，再等待所有驱动的 finally 释放订阅和 SDK。 */
  async close() {
    this.closing = true
    for (const [id, job] of this.jobs) this.stop(id, job.runId)
    await Promise.all([...this.jobs.values()].map(job => job.done))
  }
}
