import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { lstat, mkdir, mkdtemp, open, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { Workbench, type Turn } from '../apps/server/workbench'
import { ApprovalGate } from '../apps/server/approval'
import { demoDriver } from '../apps/server/demo'
import { preview, readVerified, trackedFiles } from '../apps/server/files'
import { decodeGit, worktrees } from '../apps/server/git'
import type { Prompt } from '../packages/protocol'

const ask: Prompt = {project:'atlas',text:'run',level:'medium',model:'GPT-5.4',access:'coding'}

/** 模拟请求成功但确认包丢失，另一个标签页只能确认同一份参数一次。 */
it('重复发起、错误授权、项目并发、拒绝和超时都不产生隐式写入', async () => {
  const driver = demoDriver()
  const applied = vi.fn()
  driver.run = async t => { if (await t.approve!('edit','{}',t.signal)) applied() }
  const b = new Workbench(driver,vi.fn())
  const prompt = {...ask,requestId:randomUUID()}
  const id = b.start(prompt)
  expect(b.start(prompt)).toBe(id)
  expect(()=>b.start({...prompt,text:'change'})).toThrow('更换参数')
  expect(()=>b.start(ask)).toThrow('已有编码任务')
  const another = b.start({...ask,project:'notes'})
  await vi.waitFor(()=>expect(b.snapshot(id).selected?.waiting).toBe(true))
  const {runId,approval} = b.snapshot(id).selected!
  expect(b.snapshot(another).selected?.approval?.id).not.toBe(approval!.id)
  expect(()=>b.decide(id,runId!,'stale',true)).toThrow('失效')
  b.decide(id,runId!,approval!.id,true)
  expect(()=>b.decide(id,runId!,approval!.id,true)).toThrow('失效')
  await vi.waitFor(()=>expect(b.snapshot(id).selected?.phase).toBe('done'))
  expect(b.start(prompt)).toBe(id)
  await b.close()
  expect(applied).toHaveBeenCalledTimes(1)
  const gate = new ApprovalGate(vi.fn(),10)
  expect(await gate.request('write','{}',new AbortController().signal)).toBe(false)
  expect(gate.pending).toBeUndefined()
})

it('仅成功的原始轮次启动一次排队消息，取消时不重放',async()=>{
  const driver = demoDriver(), calls: Turn[] = []
  const release = Promise.withResolvers<void>()
  driver.run = async t => { calls.push(t); if(calls.length===1) await release.promise }
  const b = new Workbench(driver,vi.fn())
  const thread = b.start(ask)
  const queue = { ...ask, thread, after:b.snapshot(thread).selected!.runId, access:'chat' as const, text:'follow up',requestId:randomUUID() }
  b.start(queue); b.start(queue)
  expect(()=>b.start({...queue,requestId:randomUUID()})).toThrow('无法追加')
  release.resolve()
  await vi.waitFor(()=>expect(calls).toHaveLength(2))
  expect(calls[1].input.access).toBe('chat')
  expect(b.receipt(queue.requestId)).toEqual({id:thread})
  expect(b.receipt(randomUUID())).toEqual({id:null})
  const second = b.start(ask), run = b.snapshot(second).selected!.runId!
  b.start({...queue,thread:second,after:run,requestId:randomUUID()})
  b.stop(second,run)
  await b.close()
  expect(calls).toHaveLength(2)
  expect(b.snapshot(second).selected?.messages.at(-1)?.text).toContain('未执行')
})

it('万条消息按稳定序号回看，首尾和相邻页无重叠',async()=>{
  const driver=demoDriver()
  driver.load=()=>Array.from({length:10001},(_,i)=>({role:'user',text:String(i)}))
  const bench=new Workbench(driver,vi.fn())
  let page=bench.page('0'), count=0
  while (true) {
    expect(page.messages[0].text).toBe(String(page.offset))
    expect(page.messages.at(-1)?.text).toBe(String(10000-count))
    count+=page.messages.length
    if (!page.offset) break
    page=bench.page('0',page.offset)
  }
  expect(count).toBe(10001)
  expect(()=>bench.page('0',-1)).toThrow('无效')
  await bench.close()
})

/** 在定时器尚未触发时跳过截止时间，模拟电脑休眠后审批请求比超时回调先到。 */
it('隐形控制字符必须可见且无损，到期审批必须返回冲突',async()=>{
  vi.useFakeTimers()
  try {
    const gate=new ApprovalGate(vi.fn())
    const args={path:'文件\u200b\u202eabc\u202c\u{e0001}.ts'}
    const wait=gate.request('read',JSON.stringify(args),new AbortController().signal)
    const ticket=gate.pending!
    expect(ticket.escaped).toBe(true)
    expect(ticket.params).toContain('\\u200b\\u202eabc\\u202c')
    expect(JSON.parse(ticket.params)).toEqual(args)
    vi.setSystemTime(ticket.expires)
    expect(()=>gate.decide(ticket.id,true)).toThrow('已过期')
    expect(await wait).toBe(false)
    expect(gate.pending).toBeUndefined()
  } finally { vi.useRealTimers() }
})

it.each([1,199,200])('向后翻页时新增 %i 条消息，末页不重复',async count=>{
  const driver=demoDriver()
  driver.load=()=>Array.from({length:400},(_,i)=>({role:'user',text:String(i)}))
  driver.run=async t=>{for(let n=1;n<count;n++)t.append('tool',String(n+400))}
  const b=new Workbench(driver,vi.fn())
  const first=b.page('0',b.page('0').offset)
  b.start({...ask,thread:'0',text:'400'})
  await vi.waitFor(()=>expect(b.snapshot('0').selected?.phase).toBe('done'))
  const second=b.page('0',undefined,first.messages.length)
  const third=b.page('0',undefined,second.offset+second.messages.length)
  expect(third.messages).toHaveLength(count)
  expect([...first.messages,...second.messages,...third.messages].every((m,i)=>Number(m.text)===i)).toBe(true)
  await b.close()
})

it('超过八份只读历史后重新加载旧页，已续聊的增量不会淘汰',async()=>{
  const driver=demoDriver()
  driver.history=Array.from({length:12},(_,n)=>({...driver.history[0],id:String(n)}))
  const load=vi.fn((id:string)=>[{role:'user' as const,text:id}])
  driver.load=load;driver.run=async t=>t.append('assistant','answer')
  const b=new Workbench(driver,vi.fn())
  b.start({...ask,thread:'0'})
  await vi.waitFor(()=>expect(b.snapshot('0').selected?.phase).toBe('done'))
  for(let i=1;i<12;i++)b.page(String(i))
  expect(b.page('1').messages[0].text).toBe('1')
  expect(load).toHaveBeenCalledTimes(13)
  expect(b.page('0').messages.at(-1)?.text).toBe('answer')
  await b.close()
})

it('路径字节无损解码，预览在校验与打开之间切换父目录时失败关闭',async()=>{
  expect(()=>decodeGit(Buffer.from([255,0]))).toThrow()
  expect(decodeGit(Buffer.from('\ufeff\ufffd'))).toBe('\ufeff\ufffd')
  const root=await realpath(await mkdtemp(join(tmpdir(),'pw-checked-')))
  try {
    const dir=join(root,'source'),file=join(dir,'fixture.txt')
    await mkdir(dir);await mkdir(join(root,'other'))
    await writeFile(file,'original');await writeFile(join(root,'other','fixture.txt'),'other')
    const expected=await lstat(file,{bigint:true})
    await rename(dir,join(root,'previous'));await symlink('other',dir)
    const handle=await open(file,'r')
    try { await expect(readVerified(file,handle,expected)).rejects.toThrow('文件正在变化') }
    finally { await handle.close() }
  } finally { await rm(root,{recursive:true,force:true}) }
})

/** 创建真实第二工作树。文件预览不得将未跟踪文件、链接或二进制文件交给前端。 */
it('隔离仓库中的中文路径、链接、二进制与工作树',async()=>{
  const parent=await mkdtemp(join(tmpdir(),'pi-files-'))
  const root=join(await realpath(parent),'root')
  await mkdir(root)
  const git=(...args:string[])=>execFileSync('git',args,{cwd:root,env:{HOME:parent,PATH:process.env.PATH,GIT_CONFIG_NOSYSTEM:'1'}})
  try {
    git('init','-q','-b','main')
    await writeFile(join(root,'中文 说明.txt'),'说明')
    await writeFile(join(root,'bin'),Buffer.from([0,1,2]))
    await symlink('中文 说明.txt',join(root,'link'))
    git('add','.')
    git('-c','user.name=Fixture','-c','user.email=fixture@example.org','commit','-qm','base')
    git('worktree','add','--detach','-q',join(parent,'feature'))
    expect(await worktrees(root)).toHaveLength(2)
    expect(await trackedFiles(root)).toContain('中文 说明.txt')
    expect(await preview(root,'中文 说明.txt')).toBe('说明')
    for(const name of ['link','bin','../feature/中文 说明.txt','untracked']) await expect(preview(root,name)).rejects.toThrow()
  } finally { await rm(parent,{recursive:true,force:true}) }
})
