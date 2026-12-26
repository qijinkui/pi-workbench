import { expect, it, vi } from 'vitest'
import { demoDriver } from '../apps/server/demo'
import { Workbench } from '../apps/server/workbench'
import { selection } from '../apps/web/src/navigation'
import type { Snapshot } from '../packages/protocol'

/** 真实磁盘不参与本测试；屏障使刷新、合并和关闭的先后顺序可复现。 */
it('定时同步只运行一个扫描，关闭时取消在途任务且不广播过期快照',async()=>{
  const driver=demoDriver(),changed=vi.fn()
  const release=Promise.withResolvers<void>()
  const refresh=vi.fn(async (_force:boolean,signal:AbortSignal)=>{
    signal.addEventListener('abort',()=>release.resolve(),{once:true})
    await release.promise
    return true
  })
  driver.refresh=refresh
  const bench=new Workbench(driver,changed)
  const scans=[bench.refresh(),bench.refresh(),bench.refresh()]
  expect(refresh).toHaveBeenCalledTimes(1)
  await bench.close();await Promise.all(scans)
  await bench.refresh(true)
  expect(refresh).toHaveBeenCalledTimes(1);expect(changed).not.toHaveBeenCalled()
})

/** 两个页面同时在定时扫描中点击同步，必须等强制重载完成才允许任一页面取得成功回执。 */
it('并发手动同步复用同一轮强刷，且不会提前返回',async()=>{
  const driver=demoDriver(),scan=Promise.withResolvers<void>(),reload=Promise.withResolvers<void>()
  const started=Promise.withResolvers<void>()
  const refresh=vi.fn(async (force:boolean)=>{
    if (force) {started.resolve();await reload.promise} else await scan.promise
    return false
  })
  driver.refresh=refresh
  const bench=new Workbench(driver,()=>{}),done=vi.fn()
  const tasks=[bench.refresh(),bench.refresh(true).then(done),bench.refresh(true).then(done)]
  scan.resolve();await started.promise;await Promise.resolve()
  expect(done).not.toHaveBeenCalled()
  reload.resolve();await Promise.all(tasks);await bench.close()
  expect(refresh.mock.calls.map(([force])=>force)).toEqual([false,true]);expect(done).toHaveBeenCalledTimes(2)
})

/** 撤销模型后仍需保留原选择，由输入框禁发。相同模型名、不同供应商不得视作同一目标。 */
it('锁定草稿的模型与档位，恢复后不会采用另一个默认供应商',()=>{
  const state:Snapshot={instance:'test',demo:false,coding:false,projects:[],threads:[],defaultModel:'one/plain',
    models:[{provider:'one',name:'plain',id:'one/plain',levels:['off'],preferred:'off'},
      {provider:'two',name:'plain',id:'two/plain',levels:['low','high'],preferred:'high'}]}
  const pinned=selection(state)
  expect(pinned).toEqual({model:'one/plain',level:'off'})
  state.models.shift();state.defaultModel='two/plain'
  expect(selection(state,pinned)).toEqual(pinned)
  expect(selection(state)).toEqual({model:'two/plain',level:'high'})
  // 供应商仍在但取消原来的低成本档时，旧草稿不得转到默认高档。
  const low={model:'two/plain',level:'low'} as const
  state.models[0].levels=['high']
  expect(selection(state,low)).toEqual(low)
})
