import type { Message, Metrics } from '../../packages/protocol'

/** 只接收已完成的 SDK 消息。输入是非可信 JSONL 或 SDK 事件，均不向前端转发原始块。 */
export interface Observation {
  role:string; timestamp?:number; durationMs?:number; content?:unknown; display?:boolean;stopReason?:string
  usage?:{input?:number;output?:number;cacheRead?:number;cacheWrite?:number;cost?:{total?:number}}
}
const positive=(v:unknown)=>typeof v==='number' && Number.isFinite(v) && v>0?v:0
const tokens=['input','output','cacheRead','cacheWrite'] as const

/**
 * 每个用户输入到下一个输入为一个统计段，历史与实时共用。只保留常数大小的数字，不缓存思考文本。
 * process 仅计助手过程块和可见 custom；调用按顶层 toolCall 块计，工具结果只修正时间并补入自身用量。
 * 折叠金额只统计过程助手，展开另列本段已记录用量。摘要在分页前附到正文行，不改变消息的绝对序号。
 */
export class ProcessMeter {
  private start:number
  private end=0
  private paused=0
  private pauseStart=0
  private stopped=false
  private last?:{answer:boolean;process:boolean;cost:number;timed:boolean}
  private data:Metrics={messages:0,calls:0,cost:0,totalCost:0,input:0,output:0,cacheRead:0,cacheWrite:0,span:0,answer:false}

  /** offset 指向用户消息之后；引导在 SDK 入队时已有时间戳，不能重复计算上一轮的审批等待时间。 */
  constructor(private offset:number,start?:number) {this.start=positive(start)}
  get endedAt() {return this.end}

  /** 缺测与已知零分开表示；Pi 未提供正价格时不把未知费用伪装为免费。 */
  private account(usage:Observation['usage']) {
    const cost=positive(usage?.cost?.total)
    if (!cost) this.data.partialCost=true
    this.data.totalCost+=cost
    for (const key of tokens) {
      if (!Number.isFinite(usage?.[key])) this.data.partialTokens=true
      this.data[key]+=positive(usage?.[key])
    }
    return cost
  }

  /** 用最终消息而非流式分片计数。工具自身、压缩和摘要用量只计入展开后的已知合计。 */
  observe(m:Observation) {
    const timestamp=positive(m.timestamp)
    if (m.role==='user') {this.start=Math.max(this.start,timestamp);return}
    if (m.role==='toolResult') {
      this.end=Math.max(this.end,timestamp)
      if (m.usage) this.account(m.usage)
      return
    }
    if (m.role!=='assistant') {
      if (m.usage) this.account(m.usage)
      if (this.stopped && !this.pauseStart) this.pauseStart=this.end
      if (m.role==='custom' && m.display) {
        if (!this.last) this.start=Math.max(this.start,timestamp)
        this.data.messages++
      }
      return
    }
    if (this.pauseStart && timestamp>this.pauseStart) this.paused+=timestamp-this.pauseStart
    this.pauseStart=0;this.stopped=m.stopReason==='stop'||m.stopReason==='length'
    const blocks=Array.isArray(m.content)?m.content:[{type:'text',text:m.content}]
    let process=false,answer=false
    for (const block of blocks) {
      if (!block || typeof block.type!=='string') continue
      if (block.type==='thinking' && !block.deferred && !(typeof block.thinking==='string' && block.thinking.trim())) continue
      if (block.type==='text' || block.type==='image') {
        if (block.type==='image'||(typeof block.text==='string' && block.text.trim())) answer=true
      } else {
        if (block.type==='toolCall') this.data.calls++
        process=true;answer=false
      }
    }
    const cost=this.account(m.usage)
    if (process||answer) this.data.messages++
    this.data.cost+=cost
    const timed=!!timestamp && typeof m.durationMs==='number' && Number.isFinite(m.durationMs) && m.durationMs>=0
    if (timestamp) this.end=Math.max(this.end,timestamp+positive(m.durationMs))
    // 供应商失败可能在可见回答之后留下空 assistant，不能让空壳把已有回答折进过程。
    if (process||answer||!this.last) this.last={answer,process,cost,timed}
  }

  /** 保留截断、取消时已产生的正文。尾部错误或未交付提示不参与折叠；旧历史缺测不推算耗时。 */
  finish(messages:Message[],completedAt?:number) {
    let index=messages.length-1
    while (index>=this.offset && messages[index].role==='notice') index--
    if (!this.last || index<this.offset) return
    const last=this.last,tail=messages[index],data={...this.data}
    data.answer=last.answer && tail.role==='assistant'
    if (last.answer && !last.process) data.messages--
    data.cost=Math.max(0,data.cost-(last.answer?last.cost:0))
    const end=last.timed?this.end:positive(completedAt)
    if (this.start && end>=this.start) data.durationMs=Math.max(0,end-this.start-this.paused)
    data.span=index+1-this.offset-Number(data.answer)
    tail.metrics=data
  }
}
