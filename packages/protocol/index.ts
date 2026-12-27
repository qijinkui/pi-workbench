import manifest from '../../package.json' with {type:'json'}
import type { Problem } from './feedback'
export type { Problem }

/** 与桌面打包脚本共用根清单。界面和 MCP 只引用版本号，不从用户工作区或当前进程目录解析版本。 */
export const workbenchVersion=manifest.version

/** 浏览器与服务端的传输契约。Pi 历史路径、SDK 对象和凭据留在服务端，工作台管理数据只按需读取。 */
export const levels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type Level = typeof levels[number]
export type Access = 'chat' | 'coding'
export type Phase = 'running' | 'stopping' | 'stopped' | 'done' | 'failed'
export interface SkillInfo { name: string; description: string }
export interface Project { id: string; name: string; branch: string | null; discovered?: boolean; skills?: SkillInfo[]; instructions?: boolean }
export interface Approval { id: string; name: string; params: string; escaped?: boolean; expires: number }
export interface Model { id: string; name: string; provider: string; levels?: Level[]; preferred?: Level; context?: number }
/** 外部状态只用于观察，不分配本进程 runId 或审批权；连接不可用不代表外部任务结束。 */
export interface SyncInfo { scope: 'all' | 'project'; bridge: 'off' | 'connected' | 'unavailable'; unmatched?: number; warning?: string; skipped?:number; issue?:Problem }
export interface Summary {
  id: string; project: string; title: string; updated: number; phase: Phase; runId?: string
  waiting?: boolean; model?: string; level?: Level; started?: number; terminal?: boolean; untitled?:boolean
  revision?: string; external?: 'running' | 'waiting' | 'subagents'; forked?: boolean
  /** 侧聊标记只会收窄权限；不能据此获取父任务、路径或操作权。 */
  side?:boolean; noSide?:boolean
}
/** 只传聚合值，不传思考正文和工具结果。过程金额与含最终回复的合计分开，缺测不冒充零费用。 */
export interface Metrics {
  messages:number; calls:number; durationMs?:number; cost:number; totalCost:number; partialCost?:boolean; partialTokens?:boolean
  input:number; output:number; cacheRead:number; cacheWrite:number; span:number; answer:boolean
}
/** 仅服务端生成的提示带标记。保留旧版 text，参数取自原本可见的值，不从正文反解析用户输入。 */
export type Display = {kind:'problem'} | {kind:'exit';code:number} | {kind:'steer'|'followUp';start:number} | {kind:'denied'|'incomplete';value:string} | {kind:'demo';en:string}
/** 工作台实测结果仅保留数值及枚举。退出码来自 SDK 结构化结果；计数是输出摘要，不等同于验收结论。 */
export interface Execution {
  state:'waiting'|'running'|'denied'|'stopped'|'failed'|'ok'|'unknown'; elapsed?:number; exit?:number
  tests?:{pass:number;fail:number}
  /** 仅代表磁盘记录，不是当前实例实测结果；永远不是再次执行或审批的依据。 */
  history?:boolean
}
export interface Message { role: 'user' | 'assistant' | 'tool' | 'notice' | 'output' | 'status'; text: string; metrics?:Metrics; display?:Display; execution?:Execution }
/** 只允许明确列出的变量名引用，不把当前进程环境、OAuth 令牌或供应商密钥返回到设置页。 */
export interface ServerSpec {
  name:string; enabled:boolean; transport:'stdio'|'http'; target:string; args:string[]
  cwd?:string; variables?:Record<string,string>; headers?:Record<string,string>; bearerEnv?:string
  oauth?:'auto'|'dcr'|'cimd'; metadataBase?:string; issuerOrigin?:string; project?:string
}
export type SkillText=SkillInfo & {body:string}
/** 仅声明式资源，不注册或动态执行第三方 JS；包级开关和单个资源的开关同时生效。 */
export interface ResourcePack { name:string; version:string; enabled:boolean; skills:SkillText[]; servers:ServerSpec[] }
export interface Gateway {
  name:string; baseUrl:string; api:'openai-completions'|'openai-responses'|'anthropic-messages'; keyEnv?:string
  models:{id:string;reasoning:boolean;contextWindow:number;maxTokens:number}[]
}
export type Reminder='never'|'background'|'always'
export const languages=['system','zh-CN','en','zh-TW','ko','ru','ar'] as const
/** 配色不强制明暗模式。跟随系统时可单独指定夜间配色，留空则与日间共用。 */
export const palettes=['neutral','mist','rose','pine','sand','lilac','blue','dusk','ember','contrast','zenburn'] as const
/** 视图偏好可进入普通快照。禁止在该类型添加命令、凭证或资源正文。 */
export interface InterfaceOptions {
  language:typeof languages[number]; theme:'light'|'dark'|'system'; palette:typeof palettes[number]; darkPalette:typeof palettes[number]|'same'
  uiFont:string; codeFont:string; uiWeight:number; codeWeight:number; uiSize:number; chatSize:number; codeSize:number; width:number
  sendKey:'enter'|'modifier'|'multiline'; shortcut:'steer'|'followUp'; spellcheck:boolean; expanded:boolean; showContext:boolean
  completion:Reminder; attention:Reminder; systemAlerts:boolean; reducedMotion:boolean
}
export const defaults:InterfaceOptions={language:'zh-CN',theme:'system',palette:'neutral',darkPalette:'same',uiFont:'',codeFont:'',uiWeight:400,codeWeight:400,
  uiSize:14,chatSize:15,codeSize:13,width:736,sendKey:'enter',shortcut:'steer',spellcheck:true,expanded:false,showContext:true,
  completion:'never',attention:'never',systemAlerts:false,reducedMotion:false}
/** 仅本实例的事件，按单调序号去重。没有审批参数、标题、消息内容或允许操作的票据。 */
export interface AlertEvent { seq:number; expires:number; thread:string; kind:'completion'|'attention'; failed?:boolean }
export interface Preferences {
  defaultModel?:string; disabledModels:string[]; disabledSkills:string[]; depths:Record<string,Level>
  servers:ServerSpec[]; snippets:SkillText[]; hiddenSkills?:string[]; packs?:ResourcePack[]; gateways?:Gateway[]
  ui?:InterfaceOptions; disabledTools?:string[]; instructions?:string
}
/** 与常规会话快照分离：只有打开管理中心才传管理清单，写入绑定所见版本。 */
export interface Management {
  revision:string; config:Preferences; catalog:Model[]; skills:(SkillInfo & {source:string;manual?:boolean;conflict?:boolean})[]
  externalServers?:{name:string;source:string}[]; signedIn?:string[]
  /** 页面重载只暴露本项目本实例的非敏感请求标识，不在清单或持久化首选项中传递授权链接。 */
  pendingLogins?:{id:string;name:string}[]
}
/** 有界的可见问答快照。只按需读取，不在侧栏、队列回执或高频状态快照中重复传输。 */
export interface Background { items:{role:'user'|'assistant';text:string}[]; omitted:boolean }
export interface Page { offset: number; messages: Message[] }
/** 位置使用可见投影的绝对行号。磁盘历史必须同时核对 revision，不能拿旧行号定位新分支。 */
export interface Anchor { index:number; revision?:string }
export interface SearchHit extends Anchor { id:string; role:'user'|'assistant'; excerpt:string }
export interface SearchPage { hits:SearchHit[]; skipped:number }
export interface Thread extends Summary, Page {
  approval?: Approval; queued?: string; access?: Access; canSteer?:boolean; steering?:string; followUps?:string[]
  /** 队列每次变动换代，防止看似相同的文字被跨窗口误撤回。 */
  queueRevision?:string; canSide?:boolean; hasBackground?:boolean
}
/** 未受理返回 null；不回显原始消息，也不能凭回执重新授权。 */
export interface Receipt { id: string | null }
export interface Snapshot {
  instance: string; demo: boolean; coding: boolean; projects: Project[]; models: Model[]
  threads: Summary[]; selected?: Thread; sync?: SyncInfo; defaultModel?: string; ui?:InterfaceOptions; alerts?:AlertEvent[]
  /** 仅用于使已打开的 Git 面板失效；不传路径、命令或正文。 */
  changeSeq?:Record<string,number>
  /** 只读启动授权状态；是否可预览仍由服务端针对项目与每个文件重新裁定。 */
  untracked?:boolean
}
export interface Prompt {
  project: string; thread?: string; text: string; model: string; level: Level; access: Access
  /** side 只以 thread 为来源，本地绑定 after、外部绑定 revision，绝不向父会话追加。 */
  requestId?: string; attempt?:string; after?: string; revision?: string; delivery?:'steer'|'followUp'|'side'
}
export interface Review { diff: string; status: string; branch: string | null; base?:string; untracked?:string[] }

/** 停止指令发出后仍需等待底层释放，不能立即开放下一次提交。 */
export function busy(phase?: Phase) { return phase === 'running' || phase === 'stopping' }
