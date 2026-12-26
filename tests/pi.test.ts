import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

/** 在空 HOME 的独立进程中加载 SDK，避免继承个人凭据、项目设置和运行时单例。 */
it('Pi SDK 连接本地模拟供应商，恢复上下文，续聊派生文件且不改写原文件', async () => {
  const home = await mkdtemp(join(tmpdir(),'workbench-pi-'))
  try {
    const {stdout} = await promisify(execFile)(process.execPath, ['--import','tsx','tests/fixture.ts'], {
      env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH, PI_CODING_AGENT_DIR:join(home,'agent'), PI_SKIP_VERSION_CHECK:'1' }, timeout:20000,
    })
    expect(stdout).toContain('pi-fixture-ok')
  } finally { await rm(home,{recursive:true,force:true}) }
}, 25000)
