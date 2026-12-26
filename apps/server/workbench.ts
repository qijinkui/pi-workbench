import { createHash, randomUUID } from 'node:crypto'
import { busy, levels, type Message, type Model, type Page, type Project, type Prompt, type Review, type Snapshot, type Summary, type SyncInfo, type Thread } from '../../packages/protocol'
import { ApprovalGate } from './approval'

/** 驱动只能向自己的轮次追加展示数据，不能持有浏览器连接或绕过工具审批。 */
export interface Turn {
  id: string; input: Prompt; signal: AbortSignal; source?: {id:string; revision:string}
  append: (role: Message['role'], text: string) => void
  approve?: (name: string, params: string, signal: AbortSignal) => Promise<boolean>
}
export interface Driver {
  demo: boolean; coding: boolean; projects: Project[]; models: Model[]; history: Summary[]
  sync?: SyncInfo; defaultModel?: string
  refresh?(force:boolean,signal:AbortSignal):Promise<boolean>
  verify?(id:string,revision:string):void
  load(id: string): Message[]
  run(turn: Turn): Promise<void>
  command?(turn:Turn):Promise<void>
  review(project: string): Promise<Review>
  files(project: string): Promise<string[]>
  preview(project: string, path: string): Promise<string>
}

/** 仅向客户端返回可公开的固定错误；不回传上游凭据、路径和请求信息。 */
export class UserError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}
interface Job {
  runId: string; controller: AbortController; done: Promise<void>; gate: ApprovalGate
  queued?: Prompt; coding: boolean
}

/**
 * 单进程协调器：会话内串行，不同项目可并行。同一项目仅容许一个能写入的运行者，
 * 只对本实例有效；外部编辑器或独立进程之间仍应使用不同 Git worktree。
 */
export class Workbench {
  readonly instance = randomUUID()
  private readonly threads = new Map<string, Summary>()
  private readonly transcripts = new Map<string, Message[]>()
  private readonly previews = new Map<string, Message[]>()
  private readonly jobs = new Map<string, Job>()
  private readonly receipts = new Map<string, {id: string; digest: string}>()
  private readonly forks=new Map<string,{id:string;revision:string}>()
  private readonly lifetime=new AbortController()
  private refreshing?: Promise<void>
  private closing = false
  constructor(readonly driver: Driver, private readonly changed: () => void) {
    for (const info of driver.history) this.threads.set(info.id, { ...info })
    // 终端使用独立命名空间，不从 Pi 历史恢复，不进入模型会话。只在启动时显式授权才创建。
    if(driver.command) for(const project of driver.projects) {
      const id=`terminal:${project.id}`
      this.threads.set(id,{id,project:project.id,title:'本地终端',phase:'done',updated:0,terminal:true})
      this.transcripts.set(id,[])
    }
  }

  /**
   * 扫描单飞；手动刷新若撞到定时任务，等待其完成再强制复核配置。只有 revision 标识的外部
   * 快照参与替换，运行任务、终端及本工作台自己的派生记录不会被调度器覆盖或丢失。
   */
  async refresh(force=false):Promise<void> {
    if (this.closing || !this.driver.refresh) return
    if (this.refreshing) {
      await this.refreshing
      // 同轮等待者中仅第一位发起强刷，其余必须等待这一轮完成，不能提前返回 204 和旧目录。
      if (force) await (this.refreshing ?? this.refresh(true))
      return
    }
    this.refreshing=this.driver.refresh(force,this.lifetime.signal).then(changed=>{
      if (this.closing || !changed) return
      const next=new Map(this.driver.history.map(t=>[t.id,t]))
      for (const [id,info] of this.threads) if (info.revision) {
        if (next.get(id)?.revision!==info.revision) this.previews.delete(id)
        if (!next.has(id)) this.threads.delete(id)
      }
      for (const [id,t] of next) this.threads.set(id,{...t})
      this.changed()
    }).finally(()=>{this.refreshing=undefined})
    await this.refreshing
  }

  /** 只读历史仅保留最近八份；自己的运行增量包含审批、撤销等非持久信息，不按同一策略淘汰。 */
  private messages(id: string) {
    if (!this.threads.has(id)) throw new UserError('会话不存在',404)
    const active = this.transcripts.get(id)
    if (active) return active
    const list = this.previews.get(id) ?? this.driver.load(id)
    this.previews.delete(id)
    this.previews.set(id,list)
    if (this.previews.size > 8) this.previews.delete(this.previews.keys().next().value!)
    return list
  }

  /** before 向前取，from 向后取。末页不足 200 条时也从指定的绝对序号开始，不回退补足。 */
  page(id: string, before?: number, from?: number, revision?:string): Page {
    if (revision!==undefined && revision!==this.threads.get(id)?.revision) throw new UserError('会话版本已变化，请刷新',409)
    const list = this.messages(id)
    const cursor = from ?? before ?? list.length
    if ((before !== undefined && from !== undefined) || !Number.isSafeInteger(cursor) || cursor < 0 || cursor > list.length) {
      throw new UserError('无效的消息位置')
    }
    const offset = from ?? Math.max(0,cursor - 200)
    return { offset, messages: list.slice(offset,from===undefined ? cursor : from+200) }
  }

  /** 丢失回执时只按原请求 ID 查询，不重新组装或执行包含旧轮次授权的请求。 */
  receipt(key: string) { return { id:this.receipts.get(key)?.id ?? null } }

  /** 任务切换时不向侧边栏推送其他线程的审批参数、草稿或正文。 */
  private thread(id: string): Thread {
    const page = this.page(id)
    const job = this.jobs.get(id)
    return { ...this.threads.get(id)!, ...page, approval:job?.gate.pending, queued:job?.queued?.text,
      access:job ? (job.coding ? 'coding' : 'chat') : undefined }
  }

  /** 重连读取权威快照，不重放上次请求。 */
  snapshot(id?: string): Snapshot {
    const { projects, models, demo, coding, sync, defaultModel } = this.driver
    // 远端删除时仍返回最新目录，前端保留未发送草稿，但不向已消失的会话继续提交。
    return { instance:this.instance, projects, models, demo, coding, sync, defaultModel,
      threads:[...this.threads.values()].sort((a,b)=>b.updated-a.updated), selected:id && this.threads.has(id) ? this.thread(id) : undefined }
  }

  /** 仅原生终端入口可创建命令；客户端不能用 Prompt 中自带的字段把聊天升级为本地执行。 */
  command(id:string,text:string,requestId:string) {
    const shell=this.threads.get(id)
    if (!shell?.terminal || !this.driver.command) throw new UserError('未启用本地终端',403)
    if (!requestId || typeof text!=='string' || text.length>8192 || text.includes('\0')) throw new UserError('无效的终端命令')
    return this.submit({thread:id,project:shell.project,text,requestId,model:'',level:'off',access:'coding'},true)
  }

  start(input:Prompt) { return this.submit(input,false) }

  /** 校验和占位之间没有 await。丢回执时同一请求只返回原线程，不能更换正文、权限或目标。 */
  private submit(input: Prompt,terminal:boolean) {
    if (this.closing) throw new UserError('服务正在关闭',503)
    if (!input || typeof input.text !== 'string' || !input.text.trim() || input.text.length > 60000) throw new UserError('请检查消息长度')
    const key = input.requestId
    const digest = createHash('sha256').update(JSON.stringify([terminal,input.project,input.thread,input.text,input.model,input.level,input.access,input.after,input.revision])).digest('hex')
    if (key !== undefined) {
      if (typeof key !== 'string' || !/^[\da-f-]{36}$/i.test(key)) throw new UserError('无效的请求标识')
      const previous = this.receipts.get(key)
      if (previous) {
        if (previous.digest !== digest) throw new UserError('同一请求不可更换参数',409)
        return previous.id
      }
    }
    // 回执查询早于动态目录校验：已受理请求在模型撤权、来源变化后依然可确认，但不可再次执行。
    const project=this.driver.projects.find(p=>p.id===input.project)
    const model=this.driver.models.find(m=>m.id===input.model)
    if (!project || !levels.includes(input.level) || (project.discovered && input.access!=='chat') ||
        (!terminal && (!model || (model.levels && !model.levels.includes(input.level)) ||
        !(input.access==='chat' || (input.access==='coding' && this.driver.coding))))) {
      throw new UserError('请检查项目、模型、思考深度和权限')
    }
    let id = input.thread ?? randomUUID()
    const info = this.threads.get(id)
    if (input.thread !== undefined && !info) throw new UserError('会话不存在',404)
    if (info && info.project !== input.project) throw new UserError('会话不属于该项目',409)
    if (Boolean(info?.terminal)!==terminal) throw new UserError('终端与模型会话不能混用',409)
    if (input.after !== undefined) {
      // 追加不是抢占：只接收一条仅对话的后续请求，必须明确指定正在观察的轮次。
      const job = this.jobs.get(id)
      if (!job || job.runId !== input.after || job.queued || input.access !== 'chat' || job.controller.signal.aborted) {
        throw new UserError('无法追加，请刷新当前任务状态',409)
      }
      job.queued = input
      this.changed()
    } else {
      if (busy(info?.phase)) throw new UserError('会话正在运行',409)
      if (input.access === 'coding' && [...this.jobs].some(([other,job]) => job.coding && this.threads.get(other)?.project === input.project)) {
        throw new UserError('该工作区已有编码任务，请等待完成或使用独立工作树',409)
      }
      if (info?.revision) {
        // 原会话仍然接收外部更新；派生线程持有独立消息数组、回执和运行权。即使模型初始化失败，
        // 下一次重试也必须基于同一来源版本，不能意外变成没有上下文的新对话。
        if (info.revision!==input.revision) throw new UserError('来源会话已更新，请核对最新消息后继续',409)
        this.driver.verify?.(id,info.revision)
        const messages=this.messages(id)
        const source={id,revision:info.revision}
        id=randomUUID()
        this.forks.set(id,source)
        this.threads.set(id,{id,project:info.project,title:info.title,updated:Date.now(),phase:'running',forked:true})
        this.transcripts.set(id,[...messages])
      } else if (info) {
        // 终端仅保留最近一次输出，旧命令不写历史、不参与消息排队。
        this.transcripts.set(id,terminal?[]:this.messages(id))
        this.previews.delete(id)
      } else {
        this.threads.set(id,{id,project:input.project,title:input.text.trim().split('\n')[0].slice(0,60),updated:Date.now(),phase:'running'})
        this.transcripts.set(id,[])
      }
      this.launch(id,input)
    }
    if (key) this.receipts.set(key,{id,digest})
    return id
  }

  /**
   * 在 SDK 初始化前占住线程。取消先关闭审批，再等驱动释放资源。只有正常完成时才启动队列，
   * 失败或取消时把未执行内容保留在提示中，不把它静默重放到未知的上下文。
   */
  private launch(id: string, input: Prompt) {
    const thread = this.threads.get(id)!
    const runId = randomUUID()
    const controller = new AbortController()
    const { signal } = controller
    thread.runId = runId
    thread.phase = 'running'
    thread.started = thread.updated = Date.now()
    thread.model = input.model
    thread.level = input.level
    const messages = this.transcripts.get(id)!
    const gate = new ApprovalGate(waiting => { thread.waiting = waiting; this.changed() })
    const append: Turn['append'] = (role, text) => {
      if (!text || signal.aborted || thread.runId !== runId) return
      const last = messages.at(-1)
      if (last?.role===role && (role==='assistant'||role==='output')) last.text += text
      else messages.push({role,text})
      this.changed()
    }
    const done = Promise.resolve().then(async () => {
      signal.throwIfAborted()
      const turn:Turn={id,input,signal,append,source:this.forks.get(id),approve:(name,params,toolSignal) =>
        gate.request(name,params,AbortSignal.any([signal,toolSignal]))}
      if(thread.terminal) await this.driver.command!(turn)
      else await this.driver.run(turn)
      thread.phase = 'done'
    }).catch(error => {
      thread.phase = 'failed'
      append('notice',error instanceof UserError ? error.message : '本次执行失败。请检查 Pi 模型授权、网络和项目配置。')
    }).finally(() => {
      gate.cancel()
      const queued = this.jobs.get(id)?.queued
      if (signal.aborted) thread.phase = 'stopped'
      thread.updated = Date.now()
      this.jobs.delete(id)
      delete thread.runId
      if (queued && !this.closing && thread.phase === 'done') this.launch(id,queued)
      else if (queued) messages.push({role:'notice',text:`未执行的追加消息：${queued.text}`})
      this.changed()
    })
    this.jobs.set(id,{runId,controller,done,gate,coding:input.access==='coding'})
    append('user',input.text)
  }

  /** 放行只针对指定会话、轮次及待审操作。跨标签页或迟到的回执均不能授权下一次执行。 */
  decide(id: string, run: string, approval: string, allow: boolean) {
    const job = this.jobs.get(id)
    if (!job || job.runId !== run) throw new UserError('运行轮次已变化，请刷新确认',409)
    job.gate.decide(approval,allow)
  }

  /** 旧页面发出的取消必须匹配运行轮次；已结束时幂等返回。 */
  stop(id: string, runId: string) {
    const job = this.jobs.get(id)
    if (!job || job.controller.signal.aborted) return
    if (job.runId !== runId) throw new UserError('运行轮次已变化，请刷新确认',409)
    this.threads.get(id)!.phase = 'stopping'
    job.controller.abort()
    this.changed()
  }

  /** 关服先关闭准入，再等待所有驱动的 finally 释放订阅和 SDK。 */
  async close() {
    this.closing = true
    this.lifetime.abort()
    for (const [id,job] of this.jobs) this.stop(id,job.runId)
    await Promise.all([this.refreshing?.catch(()=>{}),...[...this.jobs.values()].map(job=>job.done)])
  }
}
