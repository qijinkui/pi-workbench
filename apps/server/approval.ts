import { randomUUID } from 'node:crypto'
import type { Approval } from '../../packages/protocol'
import { UserError } from './workbench'

/**
 * 每轮运行独占一个审批器。工具配置为顺序执行，即使驱动错误地并发请求也不会覆盖原授权。
 * 页面只拿到待确认的精确参数，批准结果不持久化、不跨工具、不沿用至下一轮。
 */
export class ApprovalGate {
  pending?: Approval
  private settle?: (approved: boolean) => void
  constructor(private readonly changed: (waiting: boolean) => void, private readonly timeout = 120_000) {}

  /** 取消、超时、内容过大都默认拒绝；拒绝不会执行任何底层工具。 */
  request(name: string, params: string, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted || this.pending || params.length > 100_000) return Promise.resolve(false)
    const id = randomUUID()
    return new Promise(resolve => {
      const deny = () => this.cancel()
      const timer = setTimeout(deny, this.timeout)
      this.settle = approved => {
        clearTimeout(timer)
        signal.removeEventListener('abort',deny)
        this.settle = undefined
        this.pending = undefined
        this.changed(false)
        resolve(approved && !signal.aborted)
      }
      // JSON.stringify 本身不会转义方向控制符和零宽字符。仅处理展示副本，按 UTF-16 码元
      // 转义以保证 JSON.parse 能无损还原；传给工具的仍是 SDK 校验过的原始对象。
      const visible = params.replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029\u007f-\u009f]/gu,
        ch => ch.split('').map(unit=>'\\u'+unit.charCodeAt(0).toString(16).padStart(4,'0')).join(''))
      this.pending = { id, name, params:visible, escaped:visible!==params, expires: Date.now() + this.timeout }
      signal.addEventListener('abort',deny,{once:true})
      this.changed(true)
    })
  }

  /** 同一张确认卡只能消费一次；多个页面同时操作时，后到请求必须重新获取快照。 */
  decide(id: string, allow: boolean) {
    if (!this.pending || this.pending.id !== id || typeof allow !== 'boolean') throw new UserError('审批已失效',409)
    // 从休眠恢复时事件循环可能先处理 HTTP 再执行超时定时器；不能把一次拒绝误报为批准成功。
    if (Date.now() >= this.pending.expires) {
      this.cancel()
      throw new UserError('审批已过期，操作未执行',409)
    }
    this.settle?.(allow)
  }

  /** 关服、停止、SDK 失败统一走拒绝分支并释放等待。 */
  cancel() { this.settle?.(false) }
}
