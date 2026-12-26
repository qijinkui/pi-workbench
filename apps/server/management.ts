import { basename, dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, readdirSync } from 'node:fs'
import { getAgentDir, parseFrontmatter, type Skill, type SkillFrontmatter } from '@earendil-works/pi-coding-agent'
import type { Management, Preferences, Model } from '../../packages/protocol'
import { activeServers, PreferenceStore } from './preferences'
import { SignIns, signedToken } from './signin'
import { checkGateway, gatewayId } from './gateways'
import { UserError } from './workbench'
import { probe } from './mcp'

/** 只在既定根目录的规范路径上读普通文件。先核对上限、文件身份，再按原大小读取；发生替换或并发写入即丢弃。 */
function bounded(path:string,budget=256*1024) {
  if (realpathSync(path)!==path) throw new Error('linked resource')
  const fd=openSync(path,constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW)
  try {
    const before=fstatSync(fd,{bigint:true})
    if (!before.isFile() || before.size>BigInt(budget)) throw new Error('invalid resource')
    const buf=Buffer.alloc(Number(before.size))
    let offset=0
    while(offset<buf.length) {
      const n=readSync(fd,buf,offset,buf.length-offset,offset)
      if (!n) throw new Error('incomplete resource')
      offset+=n
    }
    const after=lstatSync(path,{bigint:true})
    if (realpathSync(path)!==path || before.ino!==after.ino || before.dev!==after.dev || before.ctimeNs!==after.ctimeNs) throw new Error('resource changed')
    return new TextDecoder('utf-8',{fatal:true}).decode(buf)
  } finally {closeSync(fd)}
}

/** 用户资源和显式授权项目分别解析。拒绝链接目录，避免把来自历史 cwd 的内容当作用户技能。 */
function roots(project?:string) {
  const list:{dir:string;scope:'user'|'project'}[]=[]
  for (const [root,scope] of [[getAgentDir(),'user'],[homedir(),'user'],[project,'project']] as const) {
    if (!root) continue
    try {
      const base=realpathSync(root)
      if (root===getAgentDir() && scope==='user') list.push({dir:base,scope})
      if (scope==='project') list.push({dir:join(base,'.pi'),scope})
      if (scope==='project' || root===homedir()) list.push({dir:join(base,'.agents'),scope})
    } catch { /* 目录尚未创建，不回退到当前进程目录。 */ }
  }
  return list
}

/**
 * 管理页面只提取名称、来源和说明。先限深、限量、排除链接，再用 SDK 解析已核验的 Markdown，
 * 不调用会预先递归读取任意文件的默认目录加载器。显式使用时只保留所选正文的同一代快照。
 */
function scan(project?:string,wanted?:string) {
  const skills=new Map<string,Skill>()
  const conflicts=new Set<string>()
  let body:string|undefined,remaining=8*1024*1024,visits=0
  function visit(dir:string,scope:'user'|'project',depth:number) {
    if (depth>10 || ++visits>2048 || remaining<=0 || skills.size>=512) return
    try {
      if (realpathSync(dir)!==dir || !lstatSync(dir).isDirectory()) return
      const entries=readdirSync(dir,{withFileTypes:true})
      const declared=entries.some(e=>e.isFile() && e.name==='SKILL.md')
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name==='node_modules' || (declared && entry.name!=='SKILL.md')) continue
        const path=join(dir,entry.name)
        if (entry.isDirectory()) {visit(path,scope,depth+1);continue}
        if (!entry.isFile() || (!declared && (depth>0 || !entry.name.endsWith('.md')))) continue
        if (++visits>2048 || remaining<=0 || skills.size>=512) return
        try {
          const raw=bounded(path,Math.min(remaining,256*1024));remaining-=Buffer.byteLength(raw)
          const {frontmatter,body:content}=parseFrontmatter<SkillFrontmatter>(raw)
          const name=frontmatter.name||basename(dir),description=frontmatter.description
          if (typeof name!=='string' || !/^[\p{L}\p{N}._-]{1,128}$/u.test(name) || typeof description!=='string' || !description.trim()) continue
          if(skills.has(name)){if(skills.get(name)?.filePath!==path)conflicts.add(name);continue}
          skills.set(name,{name,description:description.slice(0,1024),filePath:path,baseDir:dirname(path),
            sourceInfo:{path,source:scope,scope,origin:'top-level'},disableModelInvocation:frontmatter['disable-model-invocation']===true})
          if (name===wanted) body=content.trim()
        } catch { /* 单个损坏、过大或变动中的文件不能阻断其他条目。 */ }
      }
    } catch { /* 不可读、缺失或非普通目录均不遍历。 */ }
  }
  for (const {dir,scope} of roots(project)) visit(join(dir,'skills'),scope,0)
  return {skills,body,conflicts}
}
/** 重名资源仍列在管理页，但不自动暴露或按目录遍历顺序调用。 */
export function installedSkills(project?:string) {
  const {skills,conflicts}=scan(project)
  return [...skills.values()].filter(s=>!conflicts.has(s.name))
}

/** 只展示原有 Pi MCP 服务名称，不合并、不解析变量、不执行命令，也不返回命令、环境或认证头。 */
function externalServers(project?:string) {
  const out:NonNullable<Management['externalServers']>=[]
  for (const {dir,scope} of roots(project)) {
    if (basename(dir)==='.agents') continue
    try {
      const data=JSON.parse(bounded(join(dir,'mcp.json')))
      const servers=data?.mcpServers??data?.servers
      if (!servers || typeof servers!=='object' || Array.isArray(servers)) continue
      for (const name of Object.keys(servers).slice(0,128)) if (/^[\w.-]{1,80}$/.test(name)) out.push({name,source:scope==='project'?'项目':'用户'})
    } catch { /* 无配置或不符合受支持的只读结构，不影响工作台自己的配置。 */ }
  }
  return out
}

/** 管理清单与运行权限分离。历史项目只允许管理用户资源，绝不能据此启动 MCP 或读取项目配置。 */
export function management(store:PreferenceStore,models:()=>Model[],resources:(project:string)=>string|undefined,tools:(project:string)=>string) {
  const auth=new SignIns(store)
  const all=(c:Preferences)=>[...c.servers,...(c.packs??[]).flatMap(p=>p.servers)]
  function skills(project:string) {
    const {skills,conflicts}=scan(resources(project))
    return [...skills.values()].map(({name,description,sourceInfo,disableModelInvocation})=>({name,description:description.slice(0,240),
      source:sourceInfo.scope==='project'?'项目':'用户',...(conflicts.has(name)&&{conflict:true}),...(disableModelInvocation&&{manual:true})}))
  }
  function server(project:string,revision:string,name:string) {
    const state=store.read(),spec=activeServers(state.config,project).find(s=>s.name===name)
    if(revision!==state.revision || !spec || state.config.disabledTools?.includes('mcp'))throw new UserError('请先保存并启用该服务，再重新确认测试',409)
    return spec
  }
  return {
    read(project:string):Management {
      const state=store.read()
      return {...state,catalog:models(),skills:skills(project),externalServers:externalServers(resources(project)),
        signedIn:activeServers(state.config,project).filter(s=>signedToken(s)).map(s=>s.name),pendingLogins:auth.pending(project)}
    },
    save(project:string,revision:string,config:Preferences) {
      store.save(revision,config,models(),skills(project),(previous,next)=>{
        // 关闭插件或单项开关只暂停使用并中止未完成登录；移除或改址还需永久撤销本地授权。
        const definitions=new Set(all(next).map(s=>JSON.stringify({...s,enabled:true})))
        for(const s of all(previous))if(s.oauth&&!definitions.has(JSON.stringify({...s,enabled:true})))auth.forget(s)
      })
      auth.invalidate()
    },
    /** 仅管理用户级或已授权项目资源；按当前名称重读并检查冲突，避免前端传入任意路径。 */
    detail(project:string,name:string) {
      const result=scan(resources(project),name)
      if(result.conflicts.has(name)||!result.body)throw new UserError('技能冲突、不可读或不存在',409)
      return {body:result.body}
    },
    async probe(project:string,revision:string,name:string,signal:AbortSignal) {
      const cwd=tools(project)
      return probe(server(project,revision,name),cwd,signal,()=>{server(project,revision,name)})
    },
    oauth(project:string,revision:string,name:string,action:string,id?:string) {
      tools(project)
      const spec=server(project,revision,name)
      return auth.action(project,spec,action,()=>store.read().revision===revision,id)
    },
    async check(revision:string,id:string,model:string,signal:AbortSignal) {
      const state=store.read(),gateway=state.config.gateways?.find(g=>gatewayId(g)===id)
      if(!gateway||state.revision!==revision||!gateway.models.some(m=>m.id===model)||!models().some(m=>m.id===`${id}/${model}`)||state.config.disabledModels.includes(`${id}/${model}`))throw new UserError('请核对已保存的模型',409)
      return checkGateway(gateway,model,signal,()=>{
        if(store.read().revision!==revision||!models().some(m=>m.id===`${id}/${model}`))throw new UserError('测试授权已变化',409)
      })
    },
    close:()=>auth.close(),
  }
}

/** 手动技能从有界快照展开，避免 SDK 在异步初始化之后重开路径，读到未经核验的新内容。 */
export function resolveInput(text:string,project:string|undefined,config:Preferences,automatic:Skill[]) {
  const skills=automatic.filter(s=>!config.disabledSkills.includes(s.name)&&!config.hiddenSkills?.includes(s.name)&&!s.disableModelInvocation)
  if (!text.startsWith('/skill:')) return {text,skills}
  const name=text.slice(7).split(/\s/,1)[0]
  if (!name || config.disabledSkills.includes(name)) throw new UserError('技能未启用，请在设置中核对',409)
  const custom=config.snippets.find(s=>s.name===name)??config.packs?.filter(p=>p.enabled).flatMap(p=>p.skills).find(s=>s.name===name)
  const result=scan(project,name),match=result.skills.get(name)
  if (result.conflicts.has(name)||custom && match) throw new UserError('存在同名技能，请先删除或更换自建技能',409)
  const body=custom?.body??result.body
  if (!body) throw new UserError('技能不存在、正文为空或未授权，请重新选择',409)
  const origin=match?`References are relative to ${match.baseDir}.\n\n`:''
  return {text:`<skill name="${name}">\n${origin}${body}\n</skill>\n\n${text.slice(7+name.length).trim()}`,skills}
}
