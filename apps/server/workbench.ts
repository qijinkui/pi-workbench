import { createHash, randomUUID } from 'node:crypto'
import { setImmediate as yieldIO } from 'node:timers/promises'
import type { Execution, SearchPage } from '../../packages/protocol'
import { busy, levels, type Background, type Problem, type Display, type Message, type Model, type Page, type Project, type Prompt, type Review, type Snapshot, type Summary, type SyncInfo, type Thread } from '../../packages/protocol'
import { ApprovalGate } from './approval'
import { finishText, frozenText, hold } from './background'
import { ProcessMeter, type Observation } from './metrics'
import type { management } from './management'

type Steer=(text:string)=>Promise<void>

/** 驱动只能向自己的轮次追加展示数据，不能持有浏览器连接或绕过工具审批。 */
export interface Turn {
  id: string; input: Prompt; signal: AbortSignal; source?: {id:string; revision:string}
  append: (role: Message['role'], text: string, display?:Display) => void
  /** 撤回必须同步确认仍在底层队列；不能仅根据尚未收到 user 事件就声称撤回成功。 */
  onSteer?:(handler:Steer|undefined,recall?:(text:string)=>boolean)=>void; steered?:()=>void; measure?:(message:Observation)=>void
  background?:Background; side?:boolean
  approve?: (name: string, params: string, signal: AbortSignal) => Promise<boolean>
  track?:(label:string)=>(result:Execution)=>void
  /** 只标记本轮受控回执保存失败，不能向已取消的轮次追加调用方提供的正文。 */
  historyFailed?:()=>void
}
export interface Driver {
  demo: boolean; coding: boolean; projects: Project[]; models: Model[]; history: Summary[]
  sync?: SyncInfo; defaultModel?: string; ui?: Snapshot['ui']
  management?:Pick<ReturnType<typeof management>,'read'|'save'|'probe'> & Partial<ReturnType<typeof management>>
  refresh?(force:boolean,signal:AbortSignal):Promise<boolean>
  verify?(id:string,revision:string):void
  load(id: string, search?:boolean): Message[]
  run(turn: Turn): Promise<void>
  command?(turn:Turn):Promise<void>
  review(project: string): Promise<Review>
  files(project: string): Promise<string[]>
  preview(project: string, path: string): Promise<string>
  untracked?:(project:string,path:string)=>Promise<string>
}

/** 仅向客户端返回可公开的固定错误；不回传上游凭据、路径和请求信息。 */
export class UserError extends Error {
  constructor(readonly reason:Problem|{exit:number}, readonly status = 400) {
    super(typeof reason==='string'?reason:`退出码 ${reason.exit}`)
  }
}

/** 失败、停止和 SDK 拒收都保留未交付原文。先按语义标记再拼旧版展示文本，不按冒号切分输入。 */
function undelivered(kind:'steer'|'followUp',value:string):Message {
  // 前后端均以 UTF-16 码元计算偏移。只传一次正文，避免长队列在每次轮询时再次序列化全部输入。
  const prefix=kind==='steer'?'未交付的引导：':'未执行的追加消息：'
  return {role:'notice',text:prefix+value,display:{kind,start:prefix.length}}
}
interface Job {
  runId: string; controller: AbortController; done: Promise<void>; gate: ApprovalGate
  queue:Prompt[]; queueRevision:string; coding:boolean; steer?:Steer; steering?:Prompt
  recall?:(text:string)=>boolean; ready?:boolean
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
  private readonly probing=new Map<string,Promise<unknown>>()
  private readonly receipts = new Map<string, {id: string; digest: string; attempt?:string}>()
  private readonly forks=new Map<string,{id:string;revision:string}>()
  private readonly backgrounds=new Map<string,Background>()
  private readonly lifetime=new AbortController()
  private readonly alerts:NonNullable<Snapshot['alerts']>=[]
  private sequence=0
  private readonly changes=new Map<string,number>()
  /** 工具与终端不是沙箱，不能按命令文字推测写入范围。只通知显式项目，实际 Git 读取仍由可见面板触发。 */
  private changedFiles(){
    for(const p of this.driver.projects)if(!p.discovered)this.changes.set(p.id,(this.changes.get(p.id)??0)+1)
  }
  private readonly claimed=new Set<number>()
  /** 同一进程多个页面只投递一次系统提醒。原审批结束即删除对应事件，离线重连不能再领取旧提醒。 */
  claimAlert(seq:number) {
    const event=this.alerts.find(e=>e.seq===seq),ui=this.driver.ui
    if(!event||event.expires<=Date.now()||this.closing||!ui?.systemAlerts||ui[event.kind]==='never'||this.claimed.has(seq))return false
    this.claimed.add(seq)
    return true
  }
  private dropAlert(index:number){
    if(index>=0)this.claimed.delete(this.alerts.splice(index,1)[0].seq)
  }
  /** 不能通过轮询 phase 推断瞬时任务。保留最近 64 次本进程事件，首次打开页面以当前水位为准，不补发历史。 */
  private notify(thread:Summary,kind:'completion'|'attention') {
    if(this.closing)return
    // 长时间离线后不把旧完成事件当作新结果；审批提醒另受真实审批生命周期约束。
    this.alerts.push({thread:thread.id,kind,seq:++this.sequence,expires:Date.now()+(kind==='attention'?120000:60000),...(thread.phase==='failed'&&{failed:true})})
    if(this.alerts.length>64)this.dropAlert(0)
  }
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
      // 静态演示记录首次续聊后由本地持有，配置强刷不能用历史摘要覆盖正在等待审批的 runId。
      for (const [id,t] of next) if (!this.transcripts.has(id) && !this.jobs.has(id)) this.threads.set(id,{...t})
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

  /**
   * 用户明确选择正文搜索后，按前端冻结的 ID 顺序逐份读取，不遍历磁盘、污染预览缓存或持久化搜索词。
   * 仅搜索已投影问答，每会话保留最近一处。逐份让出事件循环，断开即停止；超限、删除、版本冲突计入跳过数。
   */
  async search(query:string,ids:string[],signal:AbortSignal):Promise<SearchPage> {
    if(typeof query!=='string'||!query.trim()||query.length>128||!Array.isArray(ids)||!ids.length||ids.length>6||
      ids.some(id=>typeof id!=='string'||id.length>100)||new Set(ids).size!==ids.length)throw new UserError('请检查搜索范围和关键词')
    const needle=query.trim().toLowerCase(),result:SearchPage={hits:[],skipped:0}
    for(const id of ids){
      await yieldIO()
      if(signal.aborted||this.closing)break
      const info=this.threads.get(id)
      if(!info||info.terminal){result.skipped++;continue}
      try{
        if(info.revision)this.driver.verify?.(id,info.revision)
        const rows=this.transcripts.get(id)??this.previews.get(id)??this.driver.load(id,true)
        let remaining=8*1024*1024
        for(let index=rows.length-1;index>=0;index--){
          const {role,text}=rows[index]
          if(role!=='user'&&role!=='assistant')continue
          remaining-=text.length
          if(remaining<0){result.skipped++;break}
          const at=text.toLowerCase().indexOf(needle)
          if(at<0)continue
          const left=Math.max(0,at-42),right=at+needle.length+72
          const excerpt=(left?'…':'')+text.slice(left,right).replace(/\s+/g,' ')+(right<text.length?'…':'')
          result.hits.push({id,index,role,revision:info.revision,excerpt});break
        }
      }catch{result.skipped++}
    }
    return result
  }

  /** 复制标签页会共享草稿键。新客户端另核对实际发送时生成的尝试标识，不能认领另一页不同意图的回执。 */
  receipt(key: string,attempt?:string) {
    const record=this.receipts.get(key)
    if(record&&attempt!==undefined&&record.attempt!==attempt)throw new UserError('同一请求不可更换参数',409)
    return {id:record?.id??null}
  }

  /** 返回本实例受理侧聊时的固定背景，绝不重新读取仍在运行、已变更或已移除的来源。 */
  background(id:string) {
    const value=this.backgrounds.get(id)
    if(!value)throw new UserError('此侧聊背景不可用',404)
    return value
  }

  /** 外部只能对已校验的磁盘快照提问；本地须等 SDK 确认首条输入，且不可从侧聊或终端递归派生。 */
  private canSide(info:Summary,job?:Job) {
    if(info.terminal||info.side||info.noSide)return false
    return info.revision?!!info.external:!!job?.ready&&info.phase==='running'&&!job.controller.signal.aborted
  }

  /**
   * 未指定 slot 沿用整批语义，steer 只操作 SDK 引导，数字只移除该版本 FIFO 内对应的一条。
   * 版本在每次增删时换代，因此相同位置、相同正文的后来消息也不能被旧窗口撤回。清理同步完成，
   * SDK 已取出时不影响其他排队项；回执摘要绑定所选槽位，不缓存正文。
   */
  recall(id:string,run:string,revision:string,key:string,slot?:'steer'|number) {
    if(this.closing)throw new UserError('服务正在关闭',503)
    if(typeof key!=='string'||!/^[\da-f-]{36}$/i.test(key))throw new UserError('无效的请求标识')
    if(slot!==undefined&&slot!=='steer'&&(!Number.isSafeInteger(slot)||slot<0))throw new UserError('队列已变化或正在交付，请刷新后核对',409)
    const digest=createHash('sha256').update(JSON.stringify(['recall',id,run,revision,slot])).digest('hex')
    const previous=this.receipts.get(key)
    if(previous){
      if(previous.digest!==digest)throw new UserError('同一请求不可更换参数',409)
      return
    }
    const job=this.jobs.get(id)
    if(!job||job.runId!==run||job.controller.signal.aborted||this.threads.get(id)?.phase!=='running')throw new UserError('运行轮次已变化，请刷新确认',409)
    const removeSteer=typeof slot!=='number'
    if(job.queueRevision!==revision||(!job.steering&&!job.queue.length)||
        (slot==='steer'&&!job.steering)||(typeof slot==='number'&&slot>=job.queue.length)||
        (removeSteer&&job.steering&&!job.recall?.(job.steering.text)))throw new UserError('队列已变化或正在交付，请刷新后核对',409)
    if(removeSteer)job.steering=undefined
    if(typeof slot==='number')job.queue.splice(slot,1)
    else if(slot===undefined)job.queue.length=0
    job.queueRevision=randomUUID()
    this.receipts.set(key,{id,digest});this.changed()
  }

  /** 任务切换时不向侧边栏推送其他线程的审批参数、草稿或正文。 */
  private thread(id: string): Thread {
    const page = this.page(id)
    const job = this.jobs.get(id)
    const info=this.threads.get(id)!
    return { ...info, ...page, approval:job?.gate.pending, queued:job?.queue[0]?.text,
      queueRevision:job?.queueRevision,canSide:this.canSide(info,job),hasBackground:this.backgrounds.has(id),
      followUps:job?.queue.map(q=>q.text),canSteer:!!job?.steer && !job.steering && !job.controller.signal.aborted,steering:job?.steering?.text,
      access:job && (job.coding ? 'coding' : 'chat') }
  }

  /** 重连读取权威快照，不重放上次请求。 */
  snapshot(id?: string): Snapshot {
    const { projects, models, demo, coding, sync, defaultModel } = this.driver
    // 远端删除时仍返回最新目录，前端保留未发送草稿，但不向已消失的会话继续提交。
    return { instance:this.instance, projects, models, demo, coding, sync, defaultModel,ui:this.driver.ui,untracked:!!this.driver.untracked,changeSeq:Object.fromEntries(this.changes),alerts:this.alerts.filter(e=>e.expires>Date.now()),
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

  /** 测试也可能启动本机程序，必须与该项目的命令、编码共用互斥，不能与关服或下一次测试交叠。 */
  private occupied(project:string) {
    return this.probing.has(project) || [...this.jobs].some(([id,job])=>job.coding && this.threads.get(id)?.project===project)
  }
  async testServer(project:string,revision:string,name:string) {
    if (this.closing || !this.driver.coding || !this.driver.management || this.driver.demo ||
        !this.driver.projects.some(p=>p.id===project && !p.discovered)) throw new UserError('请先在可信项目中授权编码工具',403)
    if (this.occupied(project)) throw new UserError('该工作区已有编码任务或连接测试',409)
    const probe=this.driver.management.probe(project,revision,name,this.lifetime.signal)
    this.probing.set(project,probe)
    try {return await probe}
    finally {this.probing.delete(project)}
  }

  /** 校验和占位之间没有 await。丢回执时同一请求只返回原线程，不能更换正文、权限或目标。 */
  private submit(input: Prompt,terminal:boolean) {
    if (this.closing) throw new UserError('服务正在关闭',503)
    if (!input || typeof input.text !== 'string' || !input.text.trim() || input.text.length > 60000) throw new UserError('请检查消息长度')
    const key = input.requestId,attempt=input.attempt
    if(attempt!==undefined&&(!key||typeof attempt!=='string'||!/^[\da-f-]{36}$/i.test(attempt)))throw new UserError('无效的请求标识')
    const digest = createHash('sha256').update(JSON.stringify([terminal,input.project,input.thread,input.text,input.model,input.level,input.access,input.after,input.revision,input.delivery])).digest('hex')
    if (key !== undefined) {
      if (typeof key !== 'string' || !/^[\da-f-]{36}$/i.test(key)) throw new UserError('无效的请求标识')
      const previous = this.receipts.get(key)
      if (previous) {
        if (previous.digest !== digest||previous.attempt!==attempt) throw new UserError('同一请求不可更换参数',409)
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
    if ((info?.side||input.delivery==='side')&&input.access!=='chat') throw new UserError('侧聊只能使用仅对话模式',403)
    const appending=input.after!==undefined
    if (input.delivery==='side') {
      const job=this.jobs.get(id)
      if(!info||!this.canSide(info,job)||input.after!==job?.runId||input.revision!==info.revision){
        throw new UserError('无法从当前会话发起侧聊，请刷新后核对来源和轮次',409)
      }
      // 冻结和受理在同一个同步临界区完成。异步初始化失败后再发送仍使用原背景，不会换到新轮次。
      if(info.revision)this.driver.verify?.(id,info.revision)
      const background=frozenText(this.messages(id))
      if(!background.items.length)throw new UserError('当前没有可用于侧聊的已完成问答文本',409)
      if(info.revision)this.driver.verify?.(id,info.revision)
      id=randomUUID()
      this.backgrounds.set(id,background)
      this.threads.set(id,{id,project:info.project,title:input.text.trim().split('\n')[0].slice(0,60),updated:Date.now(),phase:'running',side:true})
      this.transcripts.set(id,[])
      this.launch(id,{project:info.project,text:input.text,model:input.model,level:input.level,access:'chat'})
    } else if (input.delivery!==undefined && (!input.after || !['steer','followUp'].includes(input.delivery))) {
      throw new UserError('无效的投递方式')
    } else if (appending) {
      const job=this.jobs.get(id)
      if (!job || job.runId!==input.after || info?.phase!=='running' || input.access!=='chat' || job.controller.signal.aborted) {
        throw new UserError('无法追加，请刷新当前任务状态',409)
      }
      if (input.delivery==='steer') {
        // 仅向当前运行实例交付文本，保持模型、档位与原来的逐次审批边界。回执只表示受理，
        // SDK 的 user 事件才表示交付；取消或结束后未交付的正文显式保留，不换轮重试。
        if (!job.steer || job.steering || info.model!==input.model || info.level!==input.level || input.text.trimStart().startsWith('/')) {
          throw new UserError('引导须使用当前模型和档位，仅支持普通文本，请核对运行状态',409)
        }
        job.steering=input
        void job.steer(input.text).catch(()=>{
          if (this.jobs.get(id)!==job || job.steering!==input) return
          job.steering=undefined;job.queueRevision=randomUUID()
          this.transcripts.get(id)!.push(undelivered('steer',input.text))
          this.changed()
        })
      } else {
        // 兼容 0.3 的单条 after 协议。显式 Follow-up 按 FIFO 逐轮重建无工具会话，不继承编码权限。
        if (job.queue.length>=(input.delivery==='followUp'?8:1)) throw new UserError('无法追加，后续队列已满',409)
        job.queue.push(input)
      }
      job.queueRevision=randomUUID()
      this.changed()
    } else {
      if (busy(info?.phase) || this.jobs.has(id)) throw new UserError('会话正在运行',409)
      if (input.access === 'coding' && this.occupied(input.project)) {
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
        this.threads.set(id,{id,project:info.project,title:info.title,untitled:info.untitled,updated:Date.now(),phase:'running',forked:true,side:info.side,noSide:info.noSide})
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
    if (key) this.receipts.set(key,{id,digest,attempt})
    return id
  }

  /**
   * 在 SDK 初始化前占住线程。取消先关闭审批，再等驱动释放资源。只有正常完成时才启动队列，
   * 失败或取消时把未执行内容保留在提示中，不把它静默重放到未知的上下文。
   */
  private launch(id: string, input: Prompt,queue:Prompt[]=[]) {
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
    let meter=new ProcessMeter(messages.length+1,thread.started)
    let freshAssistant=false
    let fragments:Message[]=[],question:Message|undefined
    const activeTools=new Set<Message>()
    let lostHistory=false
    const gate = new ApprovalGate(waiting => {
      thread.waiting=waiting
      if(waiting)this.notify(thread,'attention')
      else this.dropAlert(this.alerts.findIndex(e=>e.thread===id&&e.kind==='attention'))
      this.changed()
    })
    const append: Turn['append'] = (role, text, display) => {
      if (!text || signal.aborted || thread.runId !== runId) return
      const last = messages.at(-1)
      if (last?.role===role && ((role==='assistant'&&!freshAssistant)||role==='output')) last.text += text
      else {
        const row={role,text,...(display&&{display})}
        messages.push(row)
        if(role==='assistant'){hold(row);fragments.push(row)}
        if(role==='user'){hold(row);question=row}
      }
      if (role==='assistant') freshAssistant=false
      this.changed()
    }
    const done = Promise.resolve().then(async () => {
      signal.throwIfAborted()
      const turn:Turn={id,input,signal,append,source:this.forks.get(id),background:this.backgrounds.get(id),side:thread.side,
        // 以本轮闭包绑定唯一展示行，避免模型给出重复调用 ID 时将结果错配。取消后的终态仍要记录，
        // 但已收尾的轮次和任何迟到回调都不能覆盖后续工具或改变已展示的结果。
        historyFailed:()=>{if(thread.runId===runId)lostHistory=true},
        track:label=>{
          if(thread.runId!==runId||signal.aborted)return ()=>{}
          const row:Message={role:'tool',text:label,execution:{state:'waiting'}}
          activeTools.add(row);messages.push(row);this.changed()
          return result=>{
            if(thread.runId!==runId||!activeTools.has(row))return
            row.execution=result
            if(result.state!=='running'&&result.state!=='waiting'){
              activeTools.delete(row)
              if(result.state!=='denied')this.changedFiles()
            }
            this.changed()
          }
        },
        onSteer:(handler,recall)=>{if (this.jobs.get(id)===job && !signal.aborted) {job.steer=handler;job.recall=recall;this.changed()}},
        steered:()=>{
          // SDK 取出引导后，取消压缩也可能先写入 user 事件再退出。清队列无法撤回已取出的消息，
          // 因此这里不走丢弃取消后分片的 append，仍记入实际交付；只拒绝旧轮次的迟到事件。
          if (this.jobs.get(id)!==job || !job.steering) return
          const delivered=Date.now()
          meter.finish(messages,delivered)
          question={role:'user',text:job.steering.text};hold(question);messages.push(question)
          job.steering=undefined;job.queueRevision=randomUUID()
          meter=new ProcessMeter(messages.length,delivered);this.changed()
        },
        measure:m=>{
          if(this.jobs.get(id)!==job)return
          meter.observe(m)
          // 以 SDK 消息封口，不依赖最后一行：流式期间被拒的引导可能在两段正文之间插入 notice。
          if(m.role==='assistant'){
            if(!signal.aborted)finishText(fragments,m.stopReason)
            freshAssistant=true;fragments=[]
          }
          if(m.role==='user'&&question&&!signal.aborted){
            finishText([question]);question=undefined
            if(!job.ready){job.ready=true;this.changed()}
          }
        },
        approve:(name,params,toolSignal) =>
        gate.request(name,params,AbortSignal.any([signal,toolSignal]))}
      if(thread.terminal) await this.driver.command!(turn)
      else await this.driver.run(turn)
      thread.phase = 'done'
    }).catch(error => {
      thread.phase = 'failed'
      // 未知异常继续脱敏；不允许把上游错误、路径或授权信息作为翻译参数发到前端。
      const failure=error instanceof UserError?error:new UserError('本次执行失败。请检查 Pi 模型授权、网络和项目配置。')
      append('notice',failure.message,typeof failure.reason==='string'?{kind:'problem'}:{kind:'exit',code:failure.reason.exit})
    }).finally(() => {
      gate.cancel()
      for(const row of activeTools)row.execution={state:signal.aborted?'stopped':'unknown'}
      activeTools.clear()
      if(job.coding)this.changedFiles()
      meter.finish(messages,Date.now())
      // 普通增量在取消后丢弃，但已完成的命令可能留下副作用。只在本轮收尾追加一次固定的落盘告警。
      if(lostHistory)messages.push({role:'notice',text:'工具回执未能保存到历史，请核对当前结果，不要重复执行。',display:{kind:'problem'}})
      if (job.steering) messages.push(undelivered('steer',job.steering.text))
      if (signal.aborted) thread.phase = 'stopped'
      thread.updated = Date.now()
      this.jobs.delete(id)
      delete thread.runId
      if(thread.phase!=='stopped')this.notify(thread,'completion')
      if (queue.length && !this.closing && thread.phase==='done') this.launch(id,queue.shift()!,queue)
      else for (const queued of queue) messages.push(undelivered('followUp',queued.text))
      this.changed()
    })
    const job:Job={runId,controller,done,gate,coding:input.access==='coding',queue,queueRevision:randomUUID()}
    this.jobs.set(id,job)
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
    // 测试进程也可能持有 stdio 子进程或 HTTP 会话；取消信号发出后仍须等待各自的 finally。
    await Promise.all([this.driver.management?.close?.(),this.refreshing?.catch(()=>{}),Promise.allSettled(this.probing.values()),...[...this.jobs.values()].map(job=>job.done)])
  }
}
