import { describe, expect, it, vi } from 'vitest'
import { Workbench, type Turn } from '../apps/server/workbench'
import { demoDriver } from '../apps/server/demo'
import type { Prompt } from '../packages/protocol'

const prompt: Prompt = { text: 'hello', project: 'atlas', level: 'medium', access: 'chat', model: 'GPT-5.4' }

/** 屏障代替 sleep，精确覆盖异步初始化、正在执行和取消清理三个阶段。 */
function fixture() {
  const started: Turn[] = []
  const barrier = Promise.withResolvers<void>()
  const driver = demoDriver()
  driver.coding = false
  driver.run = async turn => { started.push(turn); await barrier.promise }
  return { started, barrier, bench: new Workbench(driver, vi.fn()) }
}

describe('单进程会话协调器', () => {
  it('已取消轮次只保留一次回执落盘警告，迟到正文和后续回调均无效',async()=>{
    const {started,barrier,bench}=fixture()
    const id=bench.start({...prompt,text:'cancelled history'})
    await Promise.resolve()
    bench.stop(id,bench.snapshot(id).selected!.runId!)
    started[0].append('assistant','late');started[0].historyFailed!();started[0].historyFailed!()
    barrier.resolve();await bench.close();started[0].historyFailed!()
    const t=bench.snapshot(id).selected!
    expect(t.phase).toBe('stopped');expect(t.messages).toHaveLength(2)
    expect(t.messages[1]).toMatchObject({role:'notice',display:{kind:'problem'},text:expect.stringContaining('不要重复执行')})
  })
  it('同一线程互斥，不同线程同时执行，迟到的增量不会跨会话', async () => {
    const { started, barrier, bench } = fixture()
    const a = bench.start(prompt)
    expect(() => bench.start({...prompt, thread:a})).toThrow('正在运行')
    const b = bench.start({...prompt, text:'second'})
    await Promise.resolve()
    expect(started).toHaveLength(2)
    started[0].append('assistant','one')
    started[1].append('assistant','two')
    const run = bench.snapshot(a).selected!.runId!
    bench.stop(a,run); bench.stop(a,run)
    started[0].append('assistant','late')
    expect(bench.snapshot(a).selected?.phase).toBe('stopping')
    expect(() => bench.start({...prompt,thread:a})).toThrow('正在运行')
    expect(started[1].signal.aborted).toBe(false)
    barrier.resolve()
    await vi.waitFor(() => expect(bench.snapshot(b).selected?.phase).toBe('done'))
    expect(bench.snapshot(a).selected).toMatchObject({phase:'stopped',messages:[{text:'hello'},{text:'one'}]})
    expect(bench.snapshot(b).selected?.messages.map(m=>m.text)).toEqual(['second','two'])
    await bench.close()
  })
  it('拒绝上一轮迟到的取消，连续取消时消息窗口有界', async () => {
    const {bench} = fixture()
    const id = bench.start(prompt)
    let stale = ''
    for (let i = 0; i < 205; i++) {
      const run = bench.snapshot(id).selected!.runId!
      if (i === 1) expect(() => bench.stop(id,stale)).toThrow('运行轮次已变化')
      bench.stop(id,run)
      stale = run
      // 首次微任务尚未运行就发出取消，等待 finally 清除当前轮次再开启新轮。
      for (let tick=0; tick<10 && bench.snapshot(id).selected?.runId; tick++) await Promise.resolve()
      expect(bench.snapshot(id).selected?.phase).toBe('stopped')
      if (i < 204) bench.start({...prompt,thread:id})
    }
    expect(bench.snapshot(id).selected?.messages).toHaveLength(200)
    expect(bench.page(id,bench.snapshot(id).selected?.offset).messages).toHaveLength(5)
    await bench.close()
  })
  it('初始化前取消不发请求，关闭后不再接单', async () => {
    const { bench, started } = fixture()
    const id = bench.start(prompt)
    await bench.close()
    expect(started).toHaveLength(0)
    expect(bench.snapshot(id).selected?.phase).toBe('stopped')
    expect(() => bench.start(prompt)).toThrow('正在关闭')
  })
  it('拒绝跨项目、未知模型和未授权工具模式', async () => {
    const { bench } = fixture()
    expect(() => bench.start({...prompt,thread:'0',project:'notes'})).toThrow('不属于')
    for (const part of [{model:'other'},{text:'   '},{access:'coding' as const},{project:'missing'}]) {
      expect(() => bench.start({...prompt,...part})).toThrow()
    }
    await bench.close()
  })
  it('模型故障不暴露上游异常，且允许本线程重新发送', async () => {
    const driver = demoDriver()
    driver.run = async () => { throw new Error('private-provider-response') }
    const bench = new Workbench(driver,vi.fn())
    const id = bench.start(prompt)
    await vi.waitFor(() => expect(bench.snapshot(id).selected?.phase).toBe('failed'))
    expect(JSON.stringify(bench.snapshot(id))).not.toContain('private-provider-response')
    driver.run = async t => t.append('assistant','ok')
    bench.start({...prompt,thread:id})
    await vi.waitFor(() => expect(bench.snapshot(id).selected?.phase).toBe('done'))
    await bench.close()
  })
})
