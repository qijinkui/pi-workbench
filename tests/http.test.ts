import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { server } from '../apps/server/http'
import { demoDriver } from '../apps/server/demo'
import { review } from '../apps/server/git'

/** 使用真实随机回环端口，不依赖开发服务，也不访问用户已有的工作目录。 */
it('请求必须来自本地工作台；断开页面后任务仍可从快照恢复', async () => {
  const app = await server(demoDriver(), false)
  const origin = await app.listen({host:'127.0.0.1', port:0})
  try {
    const state = await fetch(origin+'/api/state',{headers:{'x-workbench':'1'}})
    expect(state.headers.get('referrer-policy')).toBe('same-origin')
    const {instance} = await state.json()
    const headers = { 'x-workbench':'1', origin, 'content-type':'application/json', 'x-workbench-instance': instance }
    const stale = await fetch(origin+'/api/prompt',{method:'POST',headers:{...headers, 'x-workbench-instance':'previous'},body:'{}'})
    expect(stale.status).toBe(409)
    expect((await fetch(origin+'/api/state')).status).toBe(403)
    expect((await fetch(origin+'/api/state',{headers:{...headers, origin:'https://example.org'}})).status).toBe(403)
    expect((await fetch(origin+'/api/review/missing',{headers})).status).toBe(404)
    expect((await fetch(origin+'/api/terminal/0',{method:'POST',headers,body:'{}'})).status).toBe(403)
    const endpoint = new URL('/events', origin)
    endpoint.protocol = 'ws:'
    const socket = new WebSocket(endpoint, { origin })
    await once(socket,'open')
    const notice = once(socket,'message')
    const response = await fetch(origin+'/api/prompt',{method:'POST',headers,body:JSON.stringify({
      project:'atlas', text:'test', model:'GPT-5.4', access:'chat', level:'off',
    })})
    expect(response.status).toBe(202)
    const {id} = await response.json()
    expect(String((await notice)[0])).toBe('change')
    socket.close()
    const result = await (await fetch(origin+'/api/state?thread='+id,{headers})).json()
    expect(result.selected).toMatchObject({id, phase:'running'})
    expect(result.selected.messages[0].text).toBe('test')
    expect((await fetch(`${origin}/api/stop/${id}/${result.selected.runId}`,{method:'POST',headers,body:'{}'})).status).toBe(204)
  } finally { await app.close() }
})

/** 模拟注册回执后响应丢失；查询接口只返回 id，不返回用户消息或审批参数。 */
it('桌面实例拒绝未持票的连接，刷新后可用回执恢复原线程',async()=>{
  const ticket=randomUUID()
  const app=await server(demoDriver(),false,ticket)
  const origin=await app.listen({host:'127.0.0.1',port:0})
  try {
    const client={'x-workbench':'1'}
    expect((await fetch(origin+'/api/state',{headers:client})).status).toBe(403)
    const auth={...client,cookie:`pw_session=${ticket}`}
    const {instance}=await (await fetch(origin+'/api/state',{headers:auth})).json()
    const headers={...auth,origin,'content-type':'application/json','x-workbench-instance':instance}
    const requestId=randomUUID()
    const receipt=async()=> (await fetch(`${origin}/api/receipt/${requestId}`,{headers})).json()
    expect(await receipt()).toEqual({id:null})
    const body=JSON.stringify({requestId,project:'atlas',text:'private',model:'GPT-5.4',access:'coding',level:'off'})
    const result=await fetch(origin+'/api/prompt',{method:'POST',headers,body})
    const {id}=await result.json()
    expect(await receipt()).toEqual({id})
    const {selected}=await (await fetch(origin+'/api/state?thread='+id,{headers})).json()
    expect(selected.access).toBe('coding')
    expect(selected.approval.name).toContain('read')
    const decide=()=>fetch(`${origin}/api/approval/${id}/${selected.runId}/${selected.approval.id}`,{method:'POST',headers,body:'{"allow":false}'})
    expect((await decide()).status).toBe(204)
    expect((await decide()).status).toBe(409)
    const page=await (await fetch(origin+'/api/history/0?from=2',{headers})).json()
    expect(page.offset).toBe(2)
  } finally {await app.close()}
})

it('审查包含已暂存和未暂存差异，未跟踪文件只读名称', async () => {
  const cwd = await mkdtemp(join(tmpdir(),'workbench-git-'))
  const git = (...args:string[]) => execFileSync('git',args,{ cwd, env:{PATH:process.env.PATH, HOME:cwd, GIT_CONFIG_NOSYSTEM:'1'} })
  try {
    git('init','-q','-b','main')
    await writeFile(join(cwd,'demo.txt'),'old\n'); git('add','demo.txt')
    const unborn = await review(cwd)
    expect(unborn.branch).toBe('main'); expect(unborn.diff).toContain('+old')
    git('-c','user.name=Test','-c','user.email=test@example.org','commit','-q','-m','fixture')
    await writeFile(join(cwd,'demo.txt'),'staged\n'); git('add','demo.txt')
    await writeFile(join(cwd,'demo.txt'),'staged\nlocal\n'); await writeFile(join(cwd,'new.txt'),'private-body')
    const result = await review(cwd)
    expect(result.branch).toBe('main'); expect(result.status).toContain('new.txt')
    expect(result.diff).toContain('+staged\n+local'); expect(result.diff).not.toContain('private-body')
  } finally { await rm(cwd,{recursive:true,force:true}) }
})
