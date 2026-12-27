import Fastify from 'fastify'
import websocket from '@fastify/websocket'
import { readFile, readdir } from 'node:fs/promises'
import type { Preferences, Problem, Prompt } from '../../packages/protocol'
import { Workbench, UserError, type Driver } from './workbench'

/**
 * 单用户回环服务。所有页面与 API 同源；同时校验实际监听端口、Host、Origin 和非简单请求头。
 * WebSocket 只携带失效通知，不接受指令。重连后加载快照即可，无需补发用户消息。
 */
export async function server(driver: Driver, serveUI = true, desktopTicket?: string) {
  const app = Fastify({ bodyLimit: 256 * 1024 })
  app.addHook('onRequest', async (req, reply) => {
    const host = `127.0.0.1:${req.raw.socket.localPort}`
    const origin = req.headers.origin
    const ws = !!req.headers.upgrade
    // Node 把升级连接移交给插件后不再负责 HTTP keep-alive。失败响应必须先写完再关闭套接字，
    // 否则被拒绝的握手仍会阻塞 server.close()；成功升级被插件接管，不会触发普通响应的 finish。
    if (ws) {
      const socket=req.raw.socket
      reply.raw.once('finish',()=>socket.destroySoon())
    }
    // 桌面实例还有独立的临时凭证，仅在父进程的非持久 WebKit 容器可见，覆盖静态资源和升级请求。
    const authorized = !desktopTicket || req.headers.cookie?.split(/;\s*/).includes(`pw_session=${desktopTicket}`)
    // 从其他端口或站点点开的顶层首页只返回静态壳。iframe、脚本、API、升级与桌面实例没有例外。
    const landing=!desktopTicket && !ws && req.method==='GET' && req.url==='/' &&
      req.headers['sec-fetch-mode']==='navigate' && req.headers['sec-fetch-dest']==='document'
    if (!authorized || req.headers.host !== host || ((ws || origin !== undefined || req.method !== 'GET') && origin !== `http://${host}`) ||
        (!landing && req.headers['sec-fetch-site'] && !['same-origin','none'].includes(req.headers['sec-fetch-site'])) ||
        (req.url.startsWith('/api/') && req.headers['x-workbench'] !== '1')) {
      return reply.code(403).send({ error: '仅允许本机工作台请求' satisfies Problem })
    }
    reply.headers({ 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin',
      'content-security-policy': `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-src https:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'` })
  })
  app.setErrorHandler((error, _req, reply) => {
    if (error instanceof UserError) return reply.code(error.status).send({ error: error.message })
    return reply.code(500).send({ error: '本地服务请求失败，请检查工作区与 Pi 配置' satisfies Problem })
  })
  // 先于 websocket 插件的 preClose 注册，避免未响应关闭帧的客户端拖住桌面进程退出。
  let closing=false
  const probes=new Map<AbortController,Promise<unknown>>()
  app.addHook('preClose',async()=>{
    closing=true
    clearInterval(poll)
    for(const controller of probes.keys())controller.abort()
    for (const client of app.websocketServer.clients) client.terminate()
    // 手动刷新本身是一个未结束的 HTTP 请求，若等 onClose 才取消，关服会反过来等待扫描完成。
    await Promise.all([bench.close(),Promise.allSettled(probes.values())])
  })
  await app.register(websocket, { options: { maxPayload: 1024 } })
  let timer: NodeJS.Timeout | undefined
  const bench = new Workbench(driver, () => {
    // 高频 token 合并为一次刷新；慢连接不积压正文，关闭后由客户端自动恢复快照。
    timer ??= setTimeout(() => {
      timer = undefined
      for (const client of app.websocketServer.clients) {
        if (client.bufferedAmount > 4096) client.terminate()
        else if (client.readyState === 1) client.send('change')
      }
    }, 80)
  })
  // 首次 GET 建立页面与本次服务的关联。旧页面必须完整重载，不允许用上一次授权访问新工作区。
  app.addHook('preHandler', async req => {
    const instance = req.headers['x-workbench-instance']
    if ((instance !== undefined || req.method === 'POST') && instance !== bench.instance) {
      throw new UserError('工作台服务已重启，请重新加载页面并确认项目', 409)
    }
  })
  app.get('/events', { websocket: true }, socket => { socket.on('error', () => socket.terminate()) })
  app.get<{Querystring: { thread?: string }}>('/api/state', req => bench.snapshot(req.query.thread))
  // 领取仅影响系统通知投递，不改变审批状态，也不能凭事件编号操作任务。
  app.post<{Body:{seq:number}}>('/api/alert',req=>({claimed:bench.claimAlert(req.body?.seq)}))
  // 管理接口只针对当前实例和已登记项目。连接测试要求显式二次确认，绑定持久配置版本，禁止临时传入命令。
  function settings(project:string) {
    if (!driver.management || !driver.projects.some(p=>p.id===project)) throw new UserError('管理功能不可用',404)
    return driver.management
  }
  type Scope={Params:{project:string}}
  app.get<Scope>('/api/settings/:project',req=>settings(req.params.project).read(req.params.project))
  app.post<Scope & {Body:{revision:string;config:Preferences}}>('/api/settings/:project',async req=>{
    const {project}=req.params,manager=settings(project)
    manager.save(project,req.body?.revision,req.body?.config)
    await bench.refresh(true)
    return manager.read(project)
  })
  app.post<Scope & {Body:{revision:string;name:string;confirm:boolean}}>('/api/mcp/:project',async req=>{
    if (req.body?.confirm!==true) throw new UserError('需要确认测试目标',403)
    return bench.testServer(req.params.project,req.body.revision,req.body.name)
  })
  app.get<{Params:{project:string;name:string}}>('/api/skill/:project/:name',req=>{
    const {project,name}=req.params,detail=settings(project).detail
    if(!detail)throw new UserError('当前模式不能预览磁盘技能',403)
    return detail(project,name)
  })
  // 登录和模型探测均以已保存的版本为准，禁止客户端请求中提供临时目标地址或任意测试正文。
  type Action=Scope & {Body:{revision:string;name:string;action:string;confirm:boolean;model:string;id?:string}}
  app.post<Action>('/api/oauth/:project',async req=>{
    const {project}=req.params,oauth=settings(project).oauth
    if(!oauth||!driver.coding||driver.demo||req.body?.confirm!==true)throw new UserError('请先确认授权服务',403)
    return oauth(project,req.body.revision,req.body.name,req.body.action,req.body.id)
  })
  app.post<Action>('/api/gateway/:project',async(req,reply)=>{
    const check=settings(req.params.project).check
    if(!check||driver.demo||req.body?.confirm!==true)throw new UserError('需确认模型测试及可能的费用',403)
    if(closing||probes.size)throw new UserError('请等待上一次模型测试完成',409)
    // 探测也持有 SDK 运行时；客户端断开立即取消，关服必须等待 dispose 完成。
    const probe=new AbortController(),abort=()=>probe.abort()
    reply.raw.once('close',abort)
    const done=check(req.body.revision,req.body.name,req.body.model,probe.signal)
    probes.set(probe,done)
    try{return await done}finally{reply.raw.off('close',abort);probes.delete(probe)}
  })
  // 刷新只重新读取本机状态，不能由请求提供路径、Pi Web 主机或端口。
  app.post('/api/refresh',async (_req,reply)=>{await bench.refresh(true);return reply.code(204).send()})
  app.get<{ Params: {id: string}; Querystring: {before?: string;from?: string;revision?:string} }>('/api/history/:id', req => {
    const {before,from} = req.query
    return bench.page(req.params.id,before===undefined ? undefined : Number(before),from===undefined ? undefined : Number(from),req.query.revision)
  })
  // 关键词可能是用户正文，避免出现在 URL 和浏览器历史里。只读取当前实例已登记的会话。
  app.post<{Body:{query:string;ids:string[]}}>('/api/search',async(req,reply)=>{
    const controller=new AbortController(),cancel=()=>controller.abort()
    reply.raw.once('close',cancel)
    try{return await bench.search(req.body?.query,req.body?.ids,controller.signal)}
    finally{reply.raw.off('close',cancel)}
  })
  app.get<{ Params:{key:string};Querystring:{attempt?:string} }>('/api/receipt/:key',req=>bench.receipt(req.params.key,req.query.attempt))
  // 背景只读本实例创建的不可变副本，不能凭任意来源 ID 读取父任务。撤回不会停止任务或决定审批。
  app.get<{Params:{id:string}}>('/api/background/:id',req=>bench.background(req.params.id))
  app.post<{Params:{id:string;run:string};Body:{revision:string;requestId:string;slot?:number|'steer'}}>('/api/recall/:id/:run',(req,reply)=>{
    bench.recall(req.params.id,req.params.run,req.body?.revision,req.body?.requestId,req.body?.slot)
    return reply.code(204).send()
  })
  app.post<{Body: Prompt}>('/api/prompt', (req, reply) => reply.code(202).send({ id: bench.start(req.body) }))
  app.post<{Params:{id:string};Body:{text:string;requestId:string}}>('/api/terminal/:id', (req, reply) =>
    reply.code(202).send({id:bench.command(req.params.id,req.body?.text,req.body?.requestId)}))
  app.post<{ Params: {id:string; run:string; approval:string}; Body:{allow:boolean} }>('/api/approval/:id/:run/:approval', (req,reply) => {
    const {id,run,approval} = req.params
    bench.decide(id,run,approval,req.body?.allow)
    return reply.code(204).send()
  })
  // 文件查询只用启动时映射的项目 ID，不允许调用者提供任意根目录。
  app.get<{Params:{project:string}; Querystring:{path?:string}}>('/api/files/:project', async req => {
    const id = req.params.project
    if (!driver.projects.some(p=>p.id===id)) throw new UserError('工作区不存在',404)
    const path = req.query.path
    if (path === undefined) return {files:await driver.files(id)}
    if (typeof path !== 'string') throw new UserError('文件名无效')
    return {text:await driver.preview(id,path)}
  })
  app.post<{Params: { id: string; runId: string }}>('/api/stop/:id/:runId', (req, reply) => {
    bench.stop(req.params.id, req.params.runId)
    return reply.code(204).send()
  })
  // 未跟踪内容必须独立授权、明确点击并传入当前实例。路径不进 URL，普通文件接口仍然只认索引。
  app.post<Scope & {Body:{path:string}}>('/api/untracked/:project',async req=>{
    const id=req.params.project
    if(!driver.untracked||!driver.projects.some(p=>p.id===id&&!p.discovered))throw new UserError('请先显式打开可信项目',403)
    if(typeof req.body?.path!=='string')throw new UserError('文件名无效')
    return {text:await driver.untracked(id,req.body.path)}
  })
  app.get<{Params: { project: string }}>('/api/review/:project', async req => {
    const id = req.params.project
    if (!driver.projects.some(p => p.id === id)) throw new UserError('工作区不存在', 404)
    if (driver.projects.find(p=>p.id===id)?.discovered) throw new UserError('请先显式打开可信项目',403)
    try { return await driver.review(id) }
    catch { throw new UserError('无法读取差异。请检查 Git 工作区或差异是否超过 2 MiB。', 422) }
  })
  // 从构建产物生成固定路由，不让请求 URL 决定磁盘路径。只服务入口与打包生成的脚本、样式。
  if (serveUI) {
    const dist = new URL('../web/dist/', import.meta.url)
    const index = await readFile(new URL('index.html', dist))
    app.get('/', (_, reply) => reply.type('text/html; charset=utf-8').send(index))
    for (const file of await readdir(new URL('assets/', dist), { withFileTypes: true })) {
      if (!file.isFile() || !/^[\w.-]+\.(js|css)$/.test(file.name)) continue
      const data = await readFile(new URL(`assets/${file.name}`, dist))
      const type = file.name.endsWith('.js') ? 'text/javascript' : 'text/css'
      app.get(`/assets/${file.name}`, (_, reply) => reply.type(type).send(data))
    }
  }
  // 在开始监听后才启动轮询。关闭连接前清理 WS，避免有页面保持连接时桌面父进程等待超时。
  let poll:NodeJS.Timeout|undefined
  app.addHook('onListen',async()=>{
    if (driver.refresh) poll=setInterval(()=>{ void bench.refresh().catch(()=>{/* 单次读取失败不终止后续补扫。 */}) },2500).unref()
  })
  app.addHook('onClose', async () => { clearTimeout(timer) })
  return app
}
