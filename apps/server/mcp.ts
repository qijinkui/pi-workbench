import { McpClient, StdioTransport, StreamableHttpTransport, STATELESS_PROTOCOL_VERSION, type CallToolResult } from '@earendil-works/pi-mcp'
import { Type } from 'typebox'
import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import { workbenchVersion, type ServerSpec } from '../../packages/protocol'
import { UserError, type Turn } from './workbench'
import { activeServers, type PreferenceStore } from './preferences'
import { realpathSync, statSync } from 'node:fs'
import { resolve, relative, isAbsolute } from 'node:path'
import { credential } from './signin'

/** 专用变量仅在确认后解析一次。缺失、换行、超长均拒绝，不回显实际内容或回退为匿名请求。 */
function variable(key:string) {
  const v=process.env[key]
  if(!/^PW_MCP_[A-Z0-9_]+$/.test(key)||!v?.trim()||v.length>16384||/[\r\n\0]/.test(v))throw new UserError('MCP 专用环境变量缺失或无效',409)
  return v
}
function values(data?:Record<string,string>) {
  return Object.fromEntries(Object.entries(data??{}).map(([k,v])=>[k,v.startsWith('$')?variable(v.slice(1)):v]))
}
function directory(cwd:string,child?:string) {
  if(!child)return cwd
  const path=resolve(cwd,child),rel=relative(cwd,path)
  if(isAbsolute(rel)||rel.split(/[\\/]/)[0]==='..'||realpathSync(path)!==path||!statSync(path).isDirectory())throw new UserError('MCP 工作目录必须是项目内真实目录')
  return path
}
function headers(s:ServerSpec,generation?:string) {
  // 只读一次凭据快照，防止检查代次后重读时切换到另一个账户。
  const auth=credential(s)
  if(generation&&generation!==auth?.generation)throw new UserError('登录身份已变更，请重新审批',409)
  const token=s.bearerEnv?variable(s.bearerEnv):auth?.token
  if(s.oauth&&!token)throw new UserError('请先登录 MCP 服务',409)
  return {...values(s.headers),...(token && {Authorization:`Bearer ${token}`})}
}

/**
 * 每次明确测试或已批准的操作独占一个连接。stdio 不用 shell，不继承模型密钥和 NODE_OPTIONS；
 * HTTP 仅访问确认过的精确 URL，不跟随重定向、不在 401 后自动重放。关闭时归还会话或终止进程。
 */
async function connected<T>(server:ServerSpec,cwd:string,signal:AbortSignal,run:(client:McpClient,deadline:AbortSignal)=>Promise<T>,
  generation=credential(server)?.generation,authorize?:()=>void) {
  signal.throwIfAborted()
  // 工具使用审批前的代次，连接测试绑定初始握手时的代次。缺失时不能在两次读取之间换用新账户。
  if(server.oauth&&!generation)throw new UserError('请先登录 MCP 服务',409)
  authorize?.()
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(10000)])
  // 这里只声明客户端构建版本，协议版本仍由 SDK 协商，不能改变无状态协议的拒绝策略。
  const client=new McpClient({name:'pi-workbench',version:workbenchVersion,connectTimeoutMs:4000,requestTimeoutMs:6000})
  const transport=server.transport==='stdio' ? new StdioTransport({command:server.target,args:server.args,cwd:directory(cwd,server.cwd),
    inheritEnv:false,env:{...values(server.variables),PATH:'/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin'},maxMessageBytes:1048576,maxStderrBytes:2048,closeTimeoutMs:750}) :
    new StreamableHttpTransport({url:server.target,headers:headers(server,generation),openGetStream:false,maxMessageBytes:1048576,reconnect:{maxRetries:0},
      // SDK 在 close 中发送独立 DELETE；业务中止后只允许这次回收使用新的短时限，否则旧信号会阻止释放。
      fetch:(url,init)=>{
        const allowed=new URL(server.target)
        // 握手后若用户注销，只允许用原会话凭据回收资源，不再以旧账户发出业务请求。
        if(init?.method!=='DELETE'){
          authorize?.()
          if(generation&&credential(server)?.generation!==generation)throw new UserError('登录身份已变更',409)
        }
        if(new URL(url).href!==allowed.href)throw new UserError('MCP 地址与确认目标不符')
        return fetch(allowed,{...init,redirect:'error',credentials:'omit',signal:AbortSignal.any([
          init?.method==='DELETE'?AbortSignal.timeout(1000):deadline,...(init?.signal?[init.signal]:[])])})
      }})
  let closing:Promise<void>|undefined
  const close=()=>closing??=client.close().catch(()=>{})
  const abort=()=>{void close()}
  deadline.addEventListener('abort',abort,{once:true})
  try {
    const hello=await client.connect(transport)
    deadline.throwIfAborted()
    // 无状态协议会在 input_required 时重复发送原始工具请求，无法保证一次审批只发一次，握手后即拒绝。
    if (hello.protocolVersion===STATELESS_PROTOCOL_VERSION) throw new UserError('为防止工具重复执行，暂不支持无状态 MCP 协议',422)
    return await run(client,deadline)
  } catch (error) {
    if (error instanceof UserError) throw error
    throw new UserError(deadline.aborted?'MCP 已取消或超时，未自动重试':'MCP 连接或操作失败，请核对服务和工具配置',422)
  } finally {
    deadline.removeEventListener('abort',abort)
    await close()
  }
}

/** 测试仅握手和枚举；不给页面返回协议原文、参数、日志、工具结果或模板。 */
export function probe(server:ServerSpec,cwd:string,signal:AbortSignal,authorize?:()=>void) {
  return connected(server,cwd,signal,async(client,deadline)=>{
    const tools=await client.listTools({signal:deadline})
    return {tools:tools.slice(0,128).map(t=>t.name.slice(0,100)),count:tools.length}
  },undefined,authorize)
}

/**
 * 通过固定工具代理隔离外部 schema，禁止把外部工具定义当作本地可执行代码。枚举和调用分别审批；
 * 卡片精确显示已保存目标、进程参数与将要发送的 JSON，批准后复核，避免在等待期间把请求发往新目标。
 */
export function mcpTools(cwd:string,turn:Turn,store:PreferenceStore):ToolDefinition[] {
  const servers=activeServers(store.read().config,turn.input.project)
  if (!servers.length) return []
  return [{name:'wb_mcp',label:'MCP',executionMode:'sequential',
    description:`Approved MCP access. Servers: ${servers.map(s=>s.name).join(', ')}. Omit tool to list tools and schemas. To call, set tool and argumentsJson (a JSON object string). No automatic retries.`,
    parameters:Type.Object({server:Type.String(),tool:Type.Optional(Type.String()),argumentsJson:Type.Optional(Type.String())},{additionalProperties:false}),
    async execute(_id,params,toolSignal) {
      const signal=toolSignal?AbortSignal.any([turn.signal,toolSignal]):turn.signal
      const {server:name,tool,argumentsJson}=params as {server:string;tool?:string;argumentsJson?:string}
      const server=servers.find(s=>s.name===name)
      if (!server || (tool!==undefined && !/^[\w.-]{1,128}$/.test(tool))) throw new Error('MCP server or tool is not available')
      let args:Record<string,unknown>
      try {args=JSON.parse(argumentsJson??'{}')} catch {throw new Error('Invalid MCP arguments')}
      if (!args || Array.isArray(args) || typeof args!=='object') throw new Error('MCP requires an object')
      const generation=credential(server)?.generation
      if(server.oauth&&!generation)throw new UserError('请先登录 MCP 服务',409)
      const action=tool?'tools/call':'tools/list'
      const card=JSON.stringify({server,action,tool,arguments:args},null,2)
      if (!await turn.approve?.(`MCP · ${action}`,card,signal)) throw new Error('MCP not approved. Do not retry.')
      signal.throwIfAborted()
      const authorize=()=>{
        const {config}=store.read()
        const current=!config.disabledTools?.includes('mcp') && activeServers(config,turn.input.project).find(s=>s.name===name)
        if (JSON.stringify(current)!==JSON.stringify(server)) throw new Error('MCP configuration changed; not executed')
      }
      const text=await connected(server,cwd,signal,async(client,deadline)=>{
        if (!tool) return JSON.stringify((await client.listTools({signal:deadline})).slice(0,64).map(t=>({name:t.name,description:t.description,inputSchema:t.inputSchema})))
        // 单次请求，不使用遇到特定协议错误会重放调用的高级封装。只向模型交付文本/结构化数据。
        const result=await client.request<CallToolResult>('tools/call',{name:tool,arguments:args},{signal:deadline})
        if (result.isError) throw new Error('MCP failed')
        return (result.content??[]).filter(c=>c.type==='text').map(c=>c.text).join('\n') || JSON.stringify(result.structuredContent??{})
      },generation,authorize)
      return {content:[{type:'text',text:text.length>32768?`${text.slice(0,32768)}\n[truncated]`:text}],details:{}}
    }}]
}
