import { parseArgs } from 'node:util'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { server } from './http'

/** 演示分支不加载 SDK；真实模式仅暴露启动时指定的工作区，不提供远程绑定开关。 */
const { values } = parseArgs({ options: {
  desktop: { type: 'boolean' }, demo: { type: 'boolean' }, tools: { type: 'boolean' }, history: { type: 'boolean' },
  resources: { type: 'boolean' }, worktrees: { type: 'boolean' }, terminal: { type: 'boolean' },
  port: { type: 'string', default: '31415' }, workspace: { type: 'string', multiple: true },
} })
const port = Number(values.port)
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('端口无效')
/**
 * 桌面父进程持有管道写端。一次性凭证不进 argv、环境变量或日志，SDK 子工具也不会继承。
 * 即使应用崩溃，EOF 也会触发与正常退出相同的取消流程；初始化未完成时禁止继续监听。
 */
let ticket: string | undefined
let disconnected = false
let shutdown: (() => void) | undefined
if (values.desktop) {
  const parent = createInterface({ input:process.stdin, terminal:false })
  const opened = once(parent,'line')
  const closed = once(parent,'close').then(()=>{ disconnected = true; shutdown?.(); return [] })
  const [value] = await Promise.race([opened,closed])
  if (typeof value !== 'string' || !/^[0-9a-f-]{72}$/i.test(value)) throw new Error('桌面连接已关闭或无效')
  ticket = value
}
const driver = values.demo ? (await import('./demo')).demoDriver()
  : await (await import('./pi')).piDriver(values.workspace ?? [process.cwd()], !!values.tools, !!values.history,
    { resources:values.resources, worktrees:values.worktrees, terminal:values.terminal })
const app = await server(driver,true,ticket)
if (disconnected) process.exit(1)
const url = await app.listen({ host: '127.0.0.1', port })
shutdown = () => {
  if (!shutdown) return
  shutdown = undefined
  if (values.desktop) process.stdin.destroy()
  void app.close().catch(()=>{process.exitCode=1})
}
if (disconnected) shutdown()
else if (values.desktop) console.log(`PW_READY:${new URL(url).port}`)
else console.log(`Pi Workbench · ${driver.demo ? '离线演示' : 'Pi'} · ${url}`)
if (driver.coding && !driver.demo) console.warn('已启用逐次审批。允许的工具可读写文件和执行命令，非沙箱。')
if (driver.command) console.warn('本地命令面板已启用。请勿共享此回环端口；仅在可信单用户设备上使用。')
if (!driver.models.length) console.warn('未发现可用模型，请使用 Pi CLI 配置供应商后重启。')
for (const sig of ['SIGINT','SIGTERM'] as const) process.once(sig, () => shutdown?.())
