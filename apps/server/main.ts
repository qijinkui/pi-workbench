import { parseArgs } from 'node:util'
import { server } from './http'

/** 演示分支不加载 SDK；真实模式仅暴露启动时指定的工作区，不提供远程绑定开关。 */
const { values } = parseArgs({ options: {
  demo: { type: 'boolean' }, tools: { type: 'boolean' }, history: { type: 'boolean' },
  port: { type: 'string', default: '31415' }, workspace: { type: 'string', multiple: true },
} })
const port = Number(values.port)
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('端口无效')
const driver = values.demo ? (await import('./demo')).demoDriver()
  : await (await import('./pi')).piDriver(values.workspace ?? [process.cwd()], !!values.tools, !!values.history)
const app = await server(driver)
const url = await app.listen({ host: '127.0.0.1', port })
console.log(`Pi Workbench · ${driver.demo ? '离线演示' : 'Pi'} · ${url}`)
if (driver.coding) console.warn('已允许编码模式：内置工具可以读写文件并执行命令，非沙箱。')
if (!driver.models.length) console.warn('未发现可用模型，请使用 Pi CLI 配置供应商后重启。')
for (const sig of ['SIGINT','SIGTERM'] as const) process.once(sig, () => { void app.close() })
