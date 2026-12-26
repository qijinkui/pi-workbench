import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute } from 'node:path'
import { levels, type Management, type Model, type Preferences, type ServerSpec } from '../../packages/protocol'
import { UserError } from './workbench'

const initial=():Preferences=>({disabledModels:[],disabledSkills:[],depths:{},servers:[],snippets:[]})
const safe=(s:unknown,n=256):s is string=>typeof s==='string' && !!s.trim() && s.length<=n && !/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029]/u.test(s)
function check(ok:unknown,message='工作台设置无效'):asserts ok { if (!ok) throw new UserError(message) }
const key=(s:string)=>s.toLowerCase().replaceAll('-','_')
const unique=(list:string[])=>new Set(list).size===list.length

/** 支持明确指定的程序和本机 Streamable HTTP。无 shell、变量展开、内嵌凭据、重定向或自动导入。 */
function serverSpec(s:ServerSpec):ServerSpec {
  check(s && safe(s.name,48) && /^[a-zA-Z][\w-]*$/.test(s.name),'MCP 名称须以字母开头，仅允许字母、数字、下划线或连字符')
  check(typeof s.enabled==='boolean' && safe(s.target,1024) && Array.isArray(s.args) && s.args.length<=32 && s.args.every(a=>safe(a,1024)))
  if (s.transport==='stdio') {
    check(isAbsolute(s.target) && !s.args.some(a=>/\$\{|(?:secret|password|token|api[_-]?key|authorization)\b/i.test(a)),'stdio 需要可执行文件绝对路径，不接受凭据参数或变量引用')
  } else {
    check(s.transport==='http' && !s.args.length && /^http:\/\/127\.0\.0\.1:\d{1,5}\/[\w./-]*$/.test(s.target) && Number(s.target.split(':')[2].split('/')[0])>=1024 && Number(s.target.split(':')[2].split('/')[0])<=65535,'请输入本机 HTTP 地址，如 http://127.0.0.1:8080/mcp（端口 1024–65535）')
  }
  return {name:s.name,enabled:s.enabled,transport:s.transport,target:s.target,args:s.args}
}

/** 白名单重建而非合并浏览器对象；只保存工作台自己的选择和自建内容，不接受 Pi 认证或任意文件路径。 */
function parse(p:Preferences):Preferences {
  check(p && typeof p==='object' && p.depths && typeof p.depths==='object' && !Array.isArray(p.depths))
  for (const ids of [p.disabledModels,p.disabledSkills]) check(Array.isArray(ids) && ids.length<5000 && ids.every(s=>safe(s)) && unique(ids))
  const entries=Object.entries(p.depths)
  check(entries.length<5000 && entries.every(([id,l])=>safe(id)&&levels.includes(l)))
  check(p.defaultModel===undefined || (safe(p.defaultModel)&&!p.disabledModels.includes(p.defaultModel)),'请先更换默认模型')
  check(Array.isArray(p.servers) && p.servers.length<=32 && Array.isArray(p.snippets) && p.snippets.length<=100)
  const servers=p.servers.map(serverSpec)
  const snippets=p.snippets.map(s=>{
    check(s && safe(s.name,64) && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s.name) && safe(s.description,240) && typeof s.body==='string' && s.body.trim() && s.body.length<=16000 && !s.body.includes('\0'),'请检查技能名称、描述与正文，名称使用小写字母、数字和连字符')
    return {name:s.name,description:s.description,body:s.body}
  })
  check(unique(servers.map(s=>key(s.name))) && unique(snippets.map(s=>s.name)),'名称重复，MCP 名称不区分大小写或连字符与下划线')
  return {defaultModel:p.defaultModel,disabledModels:p.disabledModels,disabledSkills:p.disabledSkills,depths:Object.fromEntries(entries),servers,snippets}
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
  constructor(private readonly path?:string) {}
  /** 每次读取返回配置快照和规范化内容摘要。只有文件不存在才使用初始配置，其他读取失败一律阻止写入。 */
  read() {
    let config=structuredClone(this.memory)
    if (this.path) {
      try {
        const fd=openSync(this.path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
        try {
          const s=fstatSync(fd)
          check(s.isFile() && s.size<=196608)
          config=parse(JSON.parse(readFileSync(fd,'utf8')))
        } finally {closeSync(fd)}
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code!=='ENOENT') throw new UserError('工作台设置文件不可读，请检查 workbench.json，未覆盖原文件',409)
      }
    }
    return {config,revision:createHash('sha256').update(JSON.stringify(config)).digest('hex')}
  }

  /** 配置是全量草案；允许保留暂时离线的旧选择，但新默认值、档位必须来自当前供应商。 */
  save(revision:string,raw:Preferences,catalog:Model[],skills:Management['skills']) {
    const config=parse(raw)
    const commit=()=>{
      const before=this.read()
      if (before.revision!==revision) throw new UserError('设置已在其他窗口更改，请重新载入后再保存',409)
      const models=new Map(catalog.map(m=>[m.id,m]))
      if (config.defaultModel && config.defaultModel!==before.config.defaultModel) check(models.has(config.defaultModel),'默认模型不可用')
      for (const [id,level] of Object.entries(config.depths)) if (before.config.depths[id]!==level) {
        const model=models.get(id);check(model && (model.levels??levels).includes(level),'模型或思考深度不可用')
      }
      check(!config.snippets.some(s=>skills.some(x=>x.name===s.name)),'自建技能不能覆盖已安装技能')
      const body=JSON.stringify(config)
      check(Buffer.byteLength(body)<=196608,'工作台设置超过 192 KiB，请精简自建内容')
      if (!this.path) {this.memory=structuredClone(config);return}
      const tmp=this.path+'.'+randomUUID()
      const fd=openSync(tmp,'wx',0o600)
      try {
        try {writeFileSync(fd,body)} finally {closeSync(fd)}
        renameSync(tmp,this.path)
      } catch (error) {unlinkSync(tmp);throw error}
    }
    if (!this.path) return commit()
    mkdirSync(dirname(this.path),{recursive:true,mode:0o700})
    const lock=this.path+'.lock'
    let fd:number
    try {fd=openSync(lock,'wx',0o600)} catch {throw new UserError('工作台设置被锁定或没有写权限，请稍后重试',409)}
    try {commit()} finally {closeSync(fd);unlinkSync(lock)}
  }
}
