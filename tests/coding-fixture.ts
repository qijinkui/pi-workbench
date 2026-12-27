import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { piDriver } from '../apps/server/pi'
import { server } from '../apps/server/http'
import { Workbench } from '../apps/server/workbench'

/**
 * 真实端到端验收夹具：只模拟供应商协议，不模拟 Pi、Git、审批器、命令或磁盘写入。
 * 只允许新建的隔离 HOME。脚本只给出下列固定操作；批准前必须比对操作和完整参数。
 */
const home=process.env.HOME!
assert.match(home,/workbench-pi-[\w-]+$/)
assert.equal(process.env.PI_CODING_AGENT_DIR,join(home,'agent'))
// 目录变量为空或数组中混入空值时，必须先拒绝整次授权，不能回退启动目录或先展开工作树。
await assert.rejects(piDriver([''],false,false,{untracked:true}),/显式打开可信项目/)
await assert.rejects(piDriver([home,'  '],true,false,{worktrees:true}),/显式打开可信项目/)
const root=join(await realpath(home),'order-lab')
await mkdir(root)
const agent=join(home,'agent')
await mkdir(agent)
await mkdir(join(root,'.pi/skills/check-order'),{recursive:true})
await writeFile(join(root,'.pi/skills/check-order/SKILL.md'),'---\nname: check-order\ndescription: Check order totals\n---\nVerify tax rounding.\n')
await writeFile(join(root,'AGENTS.md'),'Always use integer cents. Fixture marker: local-order-rules.')
await writeFile(join(root,'price.mjs'),'export const cents = n => Math.floor(n * 100)\n')
await writeFile(join(root,'order.mjs'),"import { cents } from './price.mjs'\nexport const total = items => items.reduce((sum,n)=>sum+cents(n), 1)\n")
await writeFile(join(root,'order.test.mjs'),"import { total } from './order.mjs'\nimport assert from 'node:assert/strict'\nassert.equal(total([1.259,2.256]),352)\nassert.equal(total([]),0)\nassert(!Object.keys(process.env).some(k=>/^PW_(MODEL|MCP)_/.test(k)))\nconsole.log('order-ok')\n")
const git=(...args:string[])=>execFileSync('git',args,{cwd:root,encoding:'utf8',env:{...process.env,GIT_CONFIG_NOSYSTEM:'1'}})
git('init','-q','-b','main'); git('add','.')
git('-c','user.name=Fixture','-c','user.email=fixture@example.org','commit','-qm','base')
const test=()=>spawnSync(process.execPath,['--test','order.test.mjs'],{cwd:root,encoding:'utf8'})
assert.notEqual(test().status,0,'基线必须能复现缺陷')
const steps = [
  {name:'read',params:{path:'price.mjs'}},
  // 先在同一模型轮次做红测，再修复重测，避免仅依赖最后一段回答推断所有工具成功。
  {name:'bash',params:{command:'node --test order.test.mjs',timeout:10}},
  {name:'edit',params:{path:'price.mjs',edits:[{oldText:'Math.floor',newText:'Math.round'}]}},
  {name:'edit',params:{path:'order.mjs',edits:[{oldText:'cents(n), 1)',newText:'cents(n), 0)'}]}},
  {name:'bash',params:{command:'node --test order.test.mjs',timeout:10}},
]
let count=0,verified=false,context=false
const upstream=createServer(async(req,res)=>{
  let body=''
  for await (const chunk of req) body+=chunk
  const data=JSON.parse(body)
  const index=data.messages.filter((m:{role:string})=>m.role==='tool').length
  const previous=data.messages.at(-1)
  const refused=previous?.role==='tool' && JSON.stringify(previous).includes('not approved')
  if (body.includes('local-order-rules')) context=true
  count++
  const step=refused ? undefined : steps[index]
  if (index===steps.length) verified=JSON.stringify(previous).includes('order-ok')
  const delta=step?{role:'assistant',tool_calls:[{index:0,id:`call_${count}`,type:'function',function:{name:'wb_'+step.name,arguments:JSON.stringify(step.params)}}]}
    :{role:'assistant',content:refused?'已拒绝，未执行。':verified?'两个文件已修改，测试通过。':'未能验证，请检查。'}
  res.writeHead(200,{'content-type':'text/event-stream'})
  for (const [d,reason] of [[delta,null],[{},step?'tool_calls':'stop']]) {
    res.write(`data: ${JSON.stringify({id:`local-${count}`,model:'fixture',created:1,object:'chat.completion.chunk',choices:[{index:0,delta:d,finish_reason:reason}]})}\n\n`)
  }
  res.end('data: [DONE]\n\n')
})
upstream.listen(0,'127.0.0.1'); await once(upstream,'listening')
try {
  const address=upstream.address()
  assert(address && typeof address!=='string')
  await writeFile(join(agent,'models.json'),JSON.stringify({providers:{local:{baseUrl:`http://127.0.0.1:${address.port}/v1`,api:'openai-completions',apiKey:'fixture',models:[{id:'fixture'}]}}}))
  const interactive=process.argv.includes('--interactive')
  const driver=await piDriver([root],true,true,{resources:true,terminal:true,untracked:interactive})
  const project=driver.projects[0]
  assert.equal(project.skills?.[0]?.name,'check-order')
  assert.equal(project.instructions,true)
  if (interactive) {
    // 与本轮无关的已有差异和未跟踪项，供浏览器核对快照分类、正文前缀与预览权限。
    await writeFile(join(root,'AGENTS.md'),'Always use integer cents. Fixture marker: local-order-rules.\n++ 说明  \n')
    await mkdir(join(root,'notes'));await writeFile(join(root,'notes/new.md'),'review-only-text')
    // 供浏览器只在临时目录复测。服务不在普通测试中常驻，信号到达后先释放 Pi 再关模拟端点。
    const app=await server(driver)
    console.log(await app.listen({host:'127.0.0.1',port:0}))
    await new Promise<void>(resolve=>{process.once('SIGTERM',resolve);process.once('SIGINT',resolve)})
    await app.close()
  } else {
    const bench=new Workbench(driver,()=>{})
    const request={project:project.id,model:'local/fixture',access:'coding' as const,level:'off' as const,text:'修复订单总价并测试'}
    async function wait(id:string) {
      for (let i=0;i<300;i++) {
        const t=bench.snapshot(id).selected!
        if (t.approval || !t.runId) return t
        await pause(20)
      }
      throw new Error('等待受控工具或最终回复超时')
    }
    try {
      const cancelled=bench.start(request)
      const first=await wait(cancelled)
      assert.equal(first.approval?.name,'read',JSON.stringify(first.messages))
      bench.stop(cancelled,first.runId!)
      const stopped=await wait(cancelled)
      assert.equal(stopped.phase,'stopped');assert.equal(stopped.messages.at(-1)?.execution?.state,'stopped')
      const denied=bench.start(request)
      const read=await wait(denied)
      bench.decide(denied,read.runId!,read.approval!.id,true)
      const red=await wait(denied)
      assert.equal(red.approval?.name,'bash');assert.deepEqual(JSON.parse(red.approval!.params),steps[1].params)
      bench.decide(denied,red.runId!,red.approval!.id,true)
      const edit=await wait(denied)
      assert.equal(edit.approval?.name,'edit')
      bench.decide(denied,edit.runId!,edit.approval!.id,false)
      const rejected=await wait(denied)
      assert(rejected.messages.some(m=>m.text.includes('未获批准')))
      assert.deepEqual(rejected.messages.flatMap(m=>m.execution?[m.execution.state]:[]),['ok','failed','denied'])
      assert.equal(git('status','--porcelain'),'')
      // 用随机哨兵验证真实模型 Bash 和下方手动终端的环境。测试脚本只断言字段缺失，绝不打印值。
      const modelKey=randomUUID(),mcpKey=randomUUID()
      process.env.PW_MODEL_MARKER=modelKey;process.env.PW_MCP_MARKER=mcpKey
      const id=bench.start(request)
      for (const expected of steps) {
        const {runId,approval,messages}=await wait(id)
        assert.equal(approval?.name,expected.name,JSON.stringify(messages))
        assert.deepEqual(JSON.parse(approval!.params),expected.params)
        bench.decide(id,runId!,approval!.id,true)
      }
      const result=await wait(id)
      assert.equal(result.phase,'done',JSON.stringify(result.messages))
      const receipts=result.messages.flatMap(m=>m.execution?[m.execution]:[])
      assert.deepEqual(receipts.map(e=>e.state),['ok','failed','ok','ok','ok'])
      assert.equal(receipts[1].exit,1);assert.equal(receipts[4].exit,0)
      assert(!JSON.stringify(result).includes('order-ok'),'工作台快照不能转发命令原始输出')
      assert(bench.snapshot().changeSeq![project.id]>0)
      // 独立驱动没有实时回执和预览缓存。只能从已写入的活动分支取回实测数字，不得重跑命令或回传输出。
      const cold=await piDriver([root],false,true)
      const restored=cold.history.map(t=>cold.load(t.id))
      const complete=restored.find(rows=>rows.some(m=>m.role==='assistant'&&m.text.includes('两个文件已修改')))
      assert(complete,'缺少已完成会话')
      assert.deepEqual(complete.flatMap(m=>m.execution?[m.execution]:[]),receipts.map(r=>({...r,history:true})))
      assert(restored.some(rows=>rows.some(m=>m.execution?.state==='denied')))
      assert(!JSON.stringify(restored).includes('order-ok'))
      assert(verified && context,'需要在模型请求中看到真实的命令结果与项目指令')
      assert.equal(process.env.PW_MODEL_MARKER,modelKey);assert.equal(process.env.PW_MCP_MARKER,mcpKey)
      assert.deepEqual(git('diff','--name-only').trim().split('\n'),['order.mjs','price.mjs'])
      // 仅在隔离进程中临时将探针置于 PATH 首位；它不输出任何值，检查后按原 PATH 调用真实 Git。
      const bin=join(home,'bin'),original=process.env.PATH!
      await mkdir(bin)
      await writeFile(join(bin,'git'),`#!/bin/sh
if [ -n "$PW_MODEL_MARKER" ] || [ -n "$PW_MCP_MARKER" ]; then exit 71; fi
PATH="$ORIGINAL_FIXTURE_PATH"; export PATH
printf 'checked\\n' >> "$HOME/git-probes"
exec git "$@"
`,{mode:0o700})
      process.env.ORIGINAL_FIXTURE_PATH=original;process.env.PATH=bin+':'+original
      try {
        assert((await driver.review(project.id)).diff.includes('Math.round'))
        assert((await driver.files(project.id)).includes('price.mjs'))
        assert.equal((await readFile(join(home,'git-probes'),'utf8')).trim().split('\n').length,5)
      }finally{process.env.PATH=original;delete process.env.ORIGINAL_FIXTURE_PATH}
      assert((await readFile(join(root,'order.mjs'),'utf8')).includes('cents(n), 0)'))
      // 终端与聊天共享项目写锁和审批，但不经过模型。所有命令仅作用于本夹具。
      const before=count
      const shell=bench.snapshot().threads.find(t=>t.terminal)!.id
      assert.throws(()=>bench.start({...request,thread:shell}),/不能混用/)
      async function runCommand(text:string,allow:boolean) {
        const key=randomUUID()
        bench.command(shell,text,key)
        assert.throws(()=>bench.start(request),/已有编码任务/)
        const t=await wait(shell)
        assert.equal(t.approval?.name,'终端 · bash')
        assert.deepEqual(JSON.parse(t.approval!.params),{command:text,timeout:120})
        bench.decide(shell,t.runId!,t.approval!.id,allow)
        const result=await wait(shell)
        assert.equal(bench.command(shell,text,key),shell)
        assert(!bench.snapshot(shell).selected?.runId)
        return result
      }
      const no=await runCommand('printf denied',false)
      assert(!no.messages.some(m=>m.role==='output'))
      // 输出和退出状态故意同文。翻译必须依赖状态来源，不能搜索替换命令输出。
      const nonzero=await runCommand("printf '退出码 7'; exit 7",true)
      assert.equal(nonzero.phase,'failed')
      assert.equal(nonzero.messages.at(-1)?.text,'退出码 7')
      assert.deepEqual(nonzero.messages.at(-1)?.display,{kind:'exit',code:7})
      assert(nonzero.messages.some(m=>m.role==='output'&&m.text==='退出码 7'&&!m.display))
      const command=await runCommand('node --test order.test.mjs',true)
      assert.equal(command.phase,'done')
      assert(command.messages.some(m=>m.role==='output' && m.text.includes('order-ok')))
      assert.equal(command.messages.at(-1)?.text,'退出码 0')
      assert.deepEqual(command.messages.at(-1)?.display,{kind:'exit',code:0})
      assert.equal(count,before,'终端不应向模型发请求')
      delete process.env.PW_MODEL_MARKER;delete process.env.PW_MCP_MARKER
      assert.equal(test().status,0)
      console.log('red-approval-green-ok')
    } finally { await bench.close() }
  }
} finally { upstream.closeAllConnections();upstream.close() }
