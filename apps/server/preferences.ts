import { createHash, randomUUID } from 'node:crypto'
import { closeSync, existsSync as fileExists, constants, fstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { levels, type Problem, type Management, type Model, type Preferences, type ServerSpec, type SkillText, type ResourcePack } from '../../packages/protocol'
import { parseGateway, parseInterface, parseServer, validText } from './validation'
import { UserError } from './workbench'

const initial=():Preferences=>({disabledModels:[],disabledSkills:[],depths:{},servers:[],snippets:[]})
const safe=validText
function check(ok:unknown,message:Problem='工作台设置无效'):asserts ok { if (!ok) throw new UserError(message) }
const key=(s:string)=>s.toLowerCase().replaceAll('-','_')
const unique=(list:string[])=>new Set(list).size===list.length

/** 资源包与手建技能走相同的白名单重建；不允许插件清单静默携带脚本、安装钩子或未知权限。 */
function snippet(s:SkillText) {
  check(s && Object.keys(s).every(k=>['name','description','body'].includes(k)) && safe(s.name,64) && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s.name) && safe(s.description,240) && typeof s.body==='string' && s.body.trim() && s.body.length<=16000 && !s.body.includes('\0'),'请检查技能名称、描述与正文，名称使用小写字母、数字和连字符')
  return {name:s.name,description:s.description,body:s.body}
}
function pack(p:ResourcePack) {
  check(p && Object.keys(p).every(k=>['name','version','enabled','skills','servers'].includes(k)) && safe(p.name,64) && /^[a-z][\w-]*$/.test(p.name) && safe(p.version,40) && typeof p.enabled==='boolean' && Array.isArray(p.skills) && Array.isArray(p.servers) && p.skills.length+p.servers.length>0,'插件只能包含名称、版本、启用状态和声明式技能或 MCP 服务')
  return {name:p.name,version:p.version,enabled:p.enabled,skills:p.skills.map(snippet),servers:p.servers.map(parseServer)}
}
/** 只解析当前项目实际启用的资源。全局和包内同名服务禁止共存，审批复核也必须走此处。 */
export function activeServers(config:Preferences,project:string):ServerSpec[] {
  const bundled=config.packs?.filter(p=>p.enabled).flatMap(p=>p.servers)??[]
  return [...config.servers,...bundled].filter(s=>s.enabled && (!s.project||s.project===project))
}

/** 白名单重建而非合并浏览器对象；只保存工作台自己的选择和自建内容，不接受 Pi 认证或任意文件路径。 */
function parse(p:Preferences):Preferences {
  check(p && typeof p==='object' && p.depths && typeof p.depths==='object' && !Array.isArray(p.depths))
  check(p.hiddenSkills!==null && p.disabledTools!==null)
  for (const ids of [p.disabledModels,p.disabledSkills,p.hiddenSkills??[],p.disabledTools??[]]) check(Array.isArray(ids) && ids.length<5000 && ids.every(s=>safe(s)) && unique(ids))
  check(p.disabledTools===undefined || p.disabledTools.every(n=>['read','write','edit','bash','mcp'].includes(n)))
  check(p.instructions===undefined || (typeof p.instructions==='string' && p.instructions.length<=12000 && !p.instructions.includes('\0')),'指令不能超过 12,000 字符')
  const entries=Object.entries(p.depths)
  check(entries.length<5000 && entries.every(([id,l])=>safe(id)&&levels.includes(l)))
  check(p.defaultModel===undefined || (safe(p.defaultModel)&&!p.disabledModels.includes(p.defaultModel)),'请先更换默认模型')
  check(Array.isArray(p.servers) && p.servers.length<=32 && Array.isArray(p.snippets) && p.snippets.length<=100)
  check(p.packs===undefined || (Array.isArray(p.packs) && p.packs.length<=32))
  check(p.gateways===undefined || (Array.isArray(p.gateways) && p.gateways.length<=24))
  const servers=p.servers.map(parseServer),snippets=p.snippets.map(snippet),packs=p.packs?.map(pack),gateways=p.gateways?.map(parseGateway)
  const names=[...servers,...packs?.flatMap(x=>x.servers)??[]].map(s=>key(s.name))
  const skillNames=[...snippets,...packs?.flatMap(x=>x.skills)??[]].map(s=>s.name)
  check(unique(names) && unique(skillNames) && unique(packs?.map(x=>x.name)??[]) && unique(gateways?.map(x=>x.name)??[]),'名称重复，MCP 名称不区分大小写或连字符与下划线')
  check(names.length<=32 && skillNames.length<=100,'包含插件在内最多 32 个服务和 100 个技能')
  return {defaultModel:p.defaultModel,disabledModels:p.disabledModels,disabledSkills:p.disabledSkills,depths:Object.fromEntries(entries),servers,snippets,
    ...(packs && {packs}),...(gateways && {gateways}),...(p.ui!==undefined && {ui:parseInterface(p.ui)}),
    ...(p.hiddenSkills!==undefined && {hiddenSkills:p.hiddenSkills}),...(p.disabledTools!==undefined && {disabledTools:p.disabledTools}),
    ...(p.instructions!==undefined && {instructions:p.instructions})}
}

/** 合并所有者偏好和实际可用目录。目录依然由 Pi 决定，设置不能伪造已授权模型。 */
export function enabledModels(catalog:Model[],config:Preferences) {
  const disabled=new Set(config.disabledModels)
  return catalog.filter(m=>!disabled.has(m.id)).map(m=>{
    const d=config.depths[m.id]
    return d && (m.levels??levels).includes(d)?{...m,preferred:d}:m
  })
}

/**
 * 工作台专用配置，演示模式只存在内存。独占锁保护跨进程读、比对、替换，写前校验所见版本。
 * 损坏或锁冲突不覆盖旧文件；崩溃遗留锁由用户确认后处理，不能按超时误删仍活跃的写者。
 */
export class PreferenceStore {
  private memory=initial()
  constructor(private readonly path?:string,private readonly legacy?:string) {}
  /** 文件代次也纳入摘要，防止停用后恢复原文时，旧登录或旧草案再次生效。只有文件不存在才允许回退。 */
  read():{config:Preferences;revision:string} {
    let config=structuredClone(this.memory),generation=''
    if (this.path) {
      try {
        const fd=openSync(this.path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
        try {
          const s=fstatSync(fd,{bigint:true})
          check(s.isFile() && s.size<=196608n)
          generation=`${s.dev}:${s.ino}:${s.ctimeNs}:`
          config=parse(JSON.parse(readFileSync(fd,'utf8')))
        } finally {closeSync(fd)}
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code!=='ENOENT') throw new UserError('工作台设置文件不可读，请检查工作台配置，未覆盖原文件',409)
        // 老版本仍可能在线，绝不能让它忽略新凭据约束后把服务当匿名服务运行。首次显式保存才迁移。
        if (this.legacy) return new PreferenceStore(this.legacy).read()
      }
    }
    return {config,revision:createHash('sha256').update(generation).update(JSON.stringify(config)).digest('hex')}
  }

  /** 配置是全量草案；允许保留暂时离线的旧选择，但新默认值、档位必须来自当前供应商。 */
  save(revision:string,raw:Preferences,catalog:Model[],skills:Management['skills'],beforePublish?:(previous:Preferences,next:Preferences)=>void) {
    const config=parse(raw)
    const commit=()=>{
      const before=this.read()
      if (before.revision!==revision) throw new UserError('设置已在其他窗口更改，请重新载入后再保存',409)
      const models=new Map(catalog.map(m=>[m.id,m]))
      if (config.defaultModel && config.defaultModel!==before.config.defaultModel) check(models.has(config.defaultModel),'默认模型不可用')
      for (const [id,level] of Object.entries(config.depths)) if (before.config.depths[id]!==level) {
        const model=models.get(id);check(model && (model.levels??levels).includes(level),'模型或思考深度不可用')
      }
      const resources=[...config.snippets,...config.packs?.flatMap(p=>p.skills)??[]]
      const installed=new Set(skills.map(s=>s.name))
      check(!resources.some(s=>installed.has(s.name)),'自建或插件技能不能覆盖已安装技能')
      const body=JSON.stringify(config)
      check(Buffer.byteLength(body)<=196608,'工作台设置超过 192 KiB，请精简自建内容')
      if (!this.path) {this.memory=structuredClone(config);return}
      const tmp=this.path+'.'+randomUUID()
      const fd=openSync(tmp,'wx',0o600)
      try {
        try {writeFileSync(fd,body)} finally {closeSync(fd)}
        // 先在同一写锁下撤销失效的凭据，再发布配置。若替换失败最多需重新登录，不能遗留可复用的旧授权。
        beforePublish?.(before.config,config)
        renameSync(tmp,this.path)
      } catch (error) {unlinkSync(tmp);throw error}
    }
    this.exclusive(commit)
  }

  /** 所有写者共享同一跨进程锁，仅允许短同步临界区。禁止跨网络或等待回调持锁；冲突时闭锁而不是重试写入。 */
  exclusive(commit:()=>void) {
    if (!this.path) return commit()
    mkdirSync(dirname(this.path),{recursive:true,mode:0o700})
    const lock=this.path+'.lock'
    let fd:number
    try {fd=openSync(lock,'wx',0o600)} catch {throw new UserError('工作台设置被锁定或没有写权限，请稍后重试',409)}
    try {
      // 首次迁移时与仍在线的 0.4 写者使用同一把旧锁，锁内重新读取旧版本。迁移后不再依赖旧文件。
      if(this.legacy&&!fileExists(this.path)) {
        const legacyLock=this.legacy+'.lock'
        let legacyFd:number
        try{legacyFd=openSync(legacyLock,'wx',0o600)}catch{throw new UserError('旧版设置正在写入，请稍后重新载入',409)}
        try{commit()}finally{closeSync(legacyFd);unlinkSync(legacyLock)}
      }else commit()
    }finally{closeSync(fd);unlinkSync(lock)}
  }
}
