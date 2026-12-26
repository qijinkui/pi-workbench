import { isAbsolute } from 'node:path'
import { defaults, languages, palettes, type Problem, type Gateway, type InterfaceOptions, type ServerSpec } from '../../packages/protocol'
import { UserError } from './workbench'

/** 写入和每次重读共用同一边界。拒绝不可见字符，防止控件或审批文字与真实目标不一致。 */
export const validText=(s:unknown,n=256):s is string=>typeof s==='string' && !!s.trim() && s.length<=n && !/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029]/u.test(s)
function check(ok:unknown,message:Problem):asserts ok {if(!ok)throw new UserError(message)}
const int=(v:number,min:number,max:number)=>Number.isSafeInteger(v)&&v>=min&&v<=max

/** 只允许普通字体名列表，不接受 CSS 片段。逐字段检查，普通快照永远不夹带未知配置键。 */
export function parseInterface(input:InterfaceOptions):InterfaceOptions {
  check(input && typeof input==='object' && !Array.isArray(input) && Object.keys(input).every(k=>Object.hasOwn(defaults,k)),'界面设置格式错误')
  const ui={...defaults,...input}
  const enums={language:languages,theme:['system','light','dark'],palette:palettes,darkPalette:['same',...palettes],
    sendKey:['enter','modifier','multiline'],shortcut:['steer','followUp'],completion:['never','background','always'],attention:['never','background','always']}
  for(const [k,options] of Object.entries(enums))check((options as readonly unknown[]).includes(ui[k as keyof typeof ui]),'不支持的界面选项')
  for(const k of ['spellcheck','expanded','showContext','systemAlerts','reducedMotion'] as const)check(typeof ui[k]==='boolean','无效开关')
  for(const font of [ui.uiFont,ui.codeFont])check(typeof font==='string' && font.length<=160 && (font===''||font.split(',').every(n=>n.trim() && /^[\p{L}\p{N} ._-]+$/u.test(n))),'字体名用逗号分隔，不能包含 CSS')
  for(const weight of [ui.uiWeight,ui.codeWeight])check(int(weight,100,600)&&weight%100===0,'字重超出范围')
  check(int(ui.width,600,2000)&&int(ui.uiSize,12,20)&&int(ui.chatSize,12,24)&&int(ui.codeSize,11,24),'字号或宽度超出范围')
  return ui
}

/** 远程必须 HTTPS；明文只允许精确 IPv4 回环和非特权端口。不接收内嵌凭据、片段或查询令牌。 */
export function endpoint(value:unknown):value is string {
  if (!validText(value,1024) || !/^(?:https:\/\/[a-z0-9.-]+(?::\d{1,5})?|http:\/\/127\.0\.0\.1:\d{1,5})(?:\/[\w./~-]*)?$/i.test(value))return false
  try {
    const u=new URL(value)
    return u.protocol==='https:' ? !!u.hostname && u.port!=='0' : u.hostname==='127.0.0.1' && Number(u.port)>=1024
  }catch{return false}
}
/** 文字值与环境变量引用严格区分；拒绝改变加载器、路径、HTTP 帧边界及会话认证行为的字段。 */
function pairs(data:Record<string,string>|undefined,header:boolean) {
  if(data===undefined)return
  check(data && typeof data==='object' && !Array.isArray(data),'变量与请求头必须为键值表')
  const entries=Object.entries(data),seen=new Set<string>()
  check(entries.length<=24,'最多 24 个变量或请求头')
  for(const [name,value] of entries) {
    const key=name.toLowerCase()
    check(!seen.has(key) && (header?/^([a-z][\w-]{0,62})$/i:/^[A-Za-z_][A-Za-z0-9_]{0,62}$/).test(name),'字段名重复或无效')
    seen.add(key)
    if(header)check(!/^(?:host|cookie|connection|upgrade|content-.*|proxy-.*|authorization|accept|transfer-encoding|mcp-.*|sec-.*|origin|referer|location|expect|te|trailer|via|forwarded|x-forwarded-.*)$/i.test(name),'该请求头由协议管理，认证请使用 Bearer 变量')
    else check(!/^(?:PATH|HOME|NODE_.*|DYLD_.*|LD_.*|BASH_ENV|ENV|SHELLOPTS|PYTHON.*|RUBYOPT|PERL.*|npm_config_.*|__proto__)$/i.test(name),'不能覆盖运行环境')
    check(validText(value,512) && (/^\$PW_MCP_[A-Z0-9_]+$/.test(value)||(!/^(?:\$|!)/.test(value)&&!/(?:secret|password|token|api[_-]?key|auth)/i.test(name))),'敏感字段只接受 $PW_MCP_… 引用，不支持命令替换')
  }
  return Object.fromEntries(entries)
}

/** stdio 的工作目录相对已授权项目，运行时再检查真实路径。传输方式不能串用认证字段。 */
export function parseServer(s:ServerSpec):ServerSpec {
  check(s && validText(s.name,48) && /^[a-zA-Z][\w-]*$/.test(s.name),'MCP 名称须以字母开头，仅允许字母、数字、下划线或连字符')
  check(typeof s.enabled==='boolean' && validText(s.target,1024) && Array.isArray(s.args) && s.args.length<=32 && s.args.every(a=>validText(a,1024)),'请检查服务地址与参数')
  check(Object.keys(s).every(k=>['name','enabled','transport','target','args','project','cwd','variables','headers','bearerEnv','oauth','metadataBase','issuerOrigin'].includes(k)),'不支持此 MCP 字段')
  check(s.project===undefined || validText(s.project,64) && /^[\w-]+$/.test(s.project),'无效的项目范围')
  const spec:ServerSpec={name:s.name,enabled:s.enabled,transport:s.transport,target:s.target,args:s.args,...(s.project && {project:s.project})}
  if(s.transport==='stdio') {
    check(isAbsolute(s.target) && !s.args.some(a=>/\$\{|(?:secret|password|token|api[_-]?key|authorization)\b/i.test(a)),'stdio 需要可执行文件绝对路径，不接受凭据参数或变量引用')
    check([s.headers,s.bearerEnv,s.oauth,s.metadataBase,s.issuerOrigin].every(x=>x===undefined),'stdio 不能配置 HTTP 认证')
    if(s.cwd!==undefined) {check(validText(s.cwd,512) && !isAbsolute(s.cwd)&&!s.cwd.split(/[\\/]/).includes('..'),'请输入项目内的相对目录');spec.cwd=s.cwd}
    if(s.variables!==undefined)spec.variables=pairs(s.variables,false)
  }else{
    check(s.transport==='http' && !s.args.length && s.cwd===undefined && s.variables===undefined && endpoint(s.target),'请输入 HTTPS 或本机 HTTP 地址（127.0.0.1:1024–65535），不要包含账号、查询或片段')
    if(s.headers!==undefined)spec.headers=pairs(s.headers,true)
    if(s.bearerEnv!==undefined){check(!s.oauth && validText(s.bearerEnv,96) && /^PW_MCP_[A-Z0-9_]+$/.test(s.bearerEnv),'Bearer 仅接受 PW_MCP_ 开头的变量名');spec.bearerEnv=s.bearerEnv}
    if(s.oauth!==undefined){check(['auto','dcr','cimd'].includes(s.oauth),'不支持的 OAuth 模式');spec.oauth=s.oauth}
    if(s.issuerOrigin!==undefined){
      check(s.oauth && endpoint(s.issuerOrigin) && s.issuerOrigin.startsWith('https://') && new URL(s.issuerOrigin).origin===s.issuerOrigin,'授权服务器只接受完整 HTTPS 源，不含路径')
      spec.issuerOrigin=s.issuerOrigin
    }
    if(s.metadataBase!==undefined||s.oauth==='cimd') {
      check((s.oauth==='cimd'||s.oauth==='auto')&&endpoint(s.metadataBase)&&s.metadataBase.startsWith('https://'),'CIMD 需指定自有 HTTPS 客户端元数据目录')
      spec.metadataBase=s.metadataBase
    }
  }
  return spec
}

/** 自定义供应商仅允许 SDK 现有的声明式 API，远程必须绑定专用密钥变量，不能引用用户 Pi 登录态。 */
export function parseGateway(g:Gateway):Gateway {
  check(g&&validText(g.name,40)&&/^[a-z][a-z0-9-]*$/.test(g.name)&&endpoint(g.baseUrl)&&['openai-completions','openai-responses','anthropic-messages'].includes(g.api),'请核对供应商 ID、API 和基础 URL')
  check(g.keyEnv!==undefined ? validText(g.keyEnv,96)&&/^PW_MODEL_[A-Z0-9_]+$/.test(g.keyEnv) : g.baseUrl.startsWith('http://127.0.0.1:'),'远程模型需使用 PW_MODEL_ 开头的密钥变量')
  check(Array.isArray(g.models)&&g.models.length>0&&g.models.length<=64,'每个供应商需要 1–64 个模型')
  const models=g.models.map(m=>{
    // Pi 1.12 的简化请求为输入保留 4096 tokens；过小的窗口实际只能生成一个 token。
    check(m && validText(m.id,100) && /^[\w.-]+(?:\/[\w.-]+)*$/.test(m.id) && typeof m.reasoning==='boolean' && int(m.contextWindow,4098,16777216) && int(m.maxTokens,1,m.contextWindow),'请检查模型 ID、上下文（至少 4098）和输出上限')
    return {id:m.id,reasoning:m.reasoning,contextWindow:m.contextWindow,maxTokens:m.maxTokens}
  })
  check(new Set(models.map(m=>m.id)).size===models.length,'模型 ID 重复')
  return {name:g.name,api:g.api,baseUrl:g.baseUrl,...(g.keyEnv && {keyEnv:g.keyEnv}),models}
}
