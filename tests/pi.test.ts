import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

/** 在空 HOME 的独立进程中加载 SDK，避免继承个人凭据、项目设置和运行时单例。 */
it.each([
  ['fixture','pi-fixture-ok','恢复上下文，派生会话且不改写原文件'],
  ['running-fixture','running-context-recall-ok','冻结可见问答、真实 SDK 撤回和重建驱动后恢复侧聊边界'],
  ['management-fixture','management-steer-mcp-ok','模型与技能管理、MCP 双传输、Steer、Follow-up、侧聊隔离和进程回收'],
  ['gateway-fixture','gateway-isolation-ok','三种网关的双端口传输、故障闭锁、存储恢复和撤权期间的引导'],
  ['gateway-stream-fixture','gateway-streams-ok','三种网关探测与正式会话的认证、指令隔离和流式完整回复'],
  ['settings-fixture','settings-runtime-ok','设置迁移、专用供应商、插件、工具过滤、技能隐藏和 MCP 认证'],
  ['live-fixture','live-sync-ok','跨项目实时同步、撤权、切换、丢回执、故障恢复与来源隔离'],
  ['coding-fixture','red-approval-green-ok','停止、拒绝和批准后真实修改两个文件，运行测试并验证 Git 差异'],
])('Pi SDK %s · %s · %s', async (fixture, marker) => {
  const home = await mkdtemp(join(tmpdir(),'workbench-pi-'))
  try {
    const {stdout} = await promisify(execFile)(process.execPath, ['--import','tsx',`tests/${fixture}.ts`], {
      env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH, PI_CODING_AGENT_DIR:join(home,'agent'), PI_SKIP_VERSION_CHECK:'1' }, timeout:20000,
    })
    expect(stdout).toContain(marker)
  } finally { await rm(home,{recursive:true,force:true}) }
}, 25000)
