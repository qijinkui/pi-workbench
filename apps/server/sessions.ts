import { createHash } from 'node:crypto'
import { closeSync, constants, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, unlinkSync, writeFileSync, type BigIntStats } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { getAgentDir, parseSessionEntries, SessionManager } from '@earendil-works/pi-coding-agent'
import { levels, type Level, type Message, type Summary, type SyncInfo } from '../../packages/protocol'
import { UserError } from './workbench'
import { ProcessMeter } from './metrics'
import { finishText } from './background'
import {historyTracker} from './execution-history'
import { failureMarker, modelOutcomes, problems } from './model-failure'

/** 持久化标记只用于识别背景边界、禁止递归侧聊和继承编码权限，不授予任何会话控制权。 */
export const sideMarker='pi-workbench:side-v1'
export const opaque=(value:string)=>createHash('sha256').update(value).digest('hex').slice(0,24)
interface Source { path:string; cwd:string; session:string; info:Summary }
type Activity=Map<string,NonNullable<Summary['external']>>

/** 只向本机固定状态路径发送无参数 GET，不传会话标识、目录、Cookie 或凭据。拒绝重定向和过大的响应。 */
async function activity(port:number,signal:AbortSignal):Promise<Activity | undefined> {
  if (!port) return
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(1200)])
  try {
    const response=await fetch(`http://127.0.0.1:${port}/api/agent/running`,{
      redirect:'error',credentials:'omit',signal:deadline,headers:{accept:'application/json'},
    })
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json') || !response.body) {
      await response.body?.cancel();return
    }
    let size=0
    const parts:Uint8Array[]=[]
    const reader=response.body.getReader()
    while (true) {
      const {done,value}=await reader.read()
      if (done) break
      size+=value.length
      if (size>256*1024) { await reader.cancel();return }
      parts.push(value)
    }
    const data=JSON.parse(Buffer.concat(parts).toString())
    const out:Activity=new Map()
    for (const [ids,kind] of [[data.subagentsActiveSessionIds??[],'subagents'],[data.runningSessionIds,'running'],[data.awaitingInputSessionIds??[],'waiting']] as const) {
      if (!Array.isArray(ids) || ids.some(id=>typeof id!=='string')) return
      for (const id of ids) out.set(id,kind)
    }
    return out
  } catch { return }
}

/** 纳秒时间、文件身份和大小共同标记一代内容；路径不出服务端。跳过链接、设备文件和超大记录。 */
function revision(s:BigIntStats) {
  if (!s.isFile() || s.size>128*1024*1024) throw new Error('unsupported session')
  return opaque(`${s.dev}|${s.ino}|${s.size}|${s.mtimeNs}|${s.ctimeNs}`)
}

/** SDK 支持迁移旧格式，但会忽略半行 JSON。不可把未写完、重复 ID 或成环的历史当作可派生上下文。 */
function parse(raw:string) {
  const entries=parseSessionEntries(raw)
  const header=entries[0]
  if (header?.type!=='session' || typeof header.id!=='string' || !header.id || typeof header.cwd!=='string' ||
      !isAbsolute(header.cwd) || header.cwd.includes('\0') || entries.length!==raw.split('\n').filter(line=>line.trim()).length) throw new Error('invalid session')
  const ids=new Set<string>()
  for (let i=1;i<entries.length;i++) {
    const e=entries[i]
    if (e.type==='session') throw new Error('duplicate header')
    if ((header.version??1)<2) continue
    if (!e.id || ids.has(e.id) || (e.parentId!=null && !ids.has(e.parentId))) throw new Error('invalid session tree')
    ids.add(e.id)
  }
  // 内存管理器不会把迁移写回来源。展示和恢复均按活动分支，不拼接已放弃的分支。
  const cwd=resolve(header.cwd)
  return {cwd,session:header.id,manager:SessionManager.inMemory(cwd,undefined,entries)}
}

/** 提取文本而不返回私有思考块、图片数据或工具原始返回值。 */
function text(content:unknown):string {
  if (typeof content==='string') return content
  return Array.isArray(content)?content.map(p=>p?.type==='text' && typeof p.text==='string'?p.text:'').join(''):''
}

/**
 * 平铺目录会混放多个项目。先用有界首行核对 cwd，再从同一描述符读正文。
 * 其他项目只记排除版本，不解析消息；路径替换和软链不能使已批准的头对应另一份正文。
 */
async function inspect(path:string,version:string,roots:string[],signal:AbortSignal):Promise<Source|undefined> {
  const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW)
  let raw:string
  try {
    if (revision(await handle.stat({bigint:true}))!==version) throw new Error('changed before read')
    if (roots.length) {
      const buf=Buffer.alloc(65536)
      let used=0,end=-1
      while (used<buf.length && end<0) {
        const {bytesRead}=await handle.read(buf,used,Math.min(512,buf.length-used),used)
        if (!bytesRead) break
        end=buf.subarray(0,used+bytesRead).indexOf(10,used)
        used+=bytesRead
      }
      if (end<0 && used===buf.length) throw new Error('oversized header')
      const header=JSON.parse(buf.toString('utf8',0,end<0?used:end).trim())
      if (header.type!=='session' || typeof header.cwd!=='string' || !isAbsolute(header.cwd)) throw new Error('invalid header')
      if (!roots.includes(resolve(header.cwd))) return
    }
    raw=await handle.readFile({encoding:'utf8',signal})
  } finally { await handle.close() }
  const {cwd,session,manager}=parse(raw)
  const stat=await lstat(path,{bigint:true})
  if (revision(stat)!==version) throw new Error('changed during read')
  return {path,cwd,session,info:summarize(manager,path,cwd,session,version,Number(stat.mtimeMs))}
}

/** 仅处理已核验的活动分支。摘要与正文用同一套终态投影，不因有 JSONL 文件就判为成功。 */
function summarize(manager:SessionManager,path:string,cwd:string,session:string,version:string,updated:number):Summary {
  const branch=manager.getBranch()
  let model:string|undefined,level:Level|undefined,first:string|undefined,mayHaveFailure=false
  for (const e of branch) {
    // SDK 隐藏了最后一次失败或首个回答前直接抛错时，custom 可能是唯一可见的失败依据。
    if (e.type==='custom'&&e.customType===failureMarker) mayHaveFailure=true
    if (e.type==='model_change') model=`${e.provider}/${e.modelId}`
    if (e.type==='thinking_level_change' && levels.includes(e.thinkingLevel as Level)) level=e.thinkingLevel as Level
    if (e.type!=='message') continue
    const m=e.message
    if (m.role==='user' && !first) first=text(m.content).trim().split('\n',1)[0]
    // 优先保留用户明确选择的虚拟模型，而非其后端某次路由的物理模型。
    if (m.role==='assistant') {
      if(!model&&m.provider&&m.model)model=`${m.provider}/${m.model}`
      // 常见无错误历史直接走原索引快路径；仅有可疑终态时构建 SDK 可见投影，避免大历史重复分配。
      if(m.stopReason!=='stop'&&m.stopReason!=='toolUse')mayHaveFailure=true
    }
  }
  // 同名的真实标题不能被当成占位符翻译，只有确实缺少名称和首条输入时才打标。
  const name=manager.getSessionName() || first
  const side=branch.some(e=>e.type==='custom_message'&&e.customType===sideMarker||e.type==='custom'&&e.customType==='pi-web:side')
  // 只有身份条目才代表子代理；父会话也会写同前缀的 -status、-result 和 -notification。
  const noSide=branch.some(e=>e.type==='custom'&&e.customType==='pi-web:subagent')
  return {id:`pi:${opaque(JSON.stringify([cwd,path,session]))}`,project:opaque(cwd),title:(name||'Pi 会话').slice(0,60),...(!name&&{untitled:true}),
    updated,phase:mayHaveFailure?modelOutcomes(manager).phase:'done',revision:version,model,level,forked:!!manager.getHeader()?.parentSession,
    ...(side&&{side}),...(noSide&&{noSide})}
}

/** 默认扫描 SDK 的一级项目目录；自定义 sessionDir 是平铺目录。限定工作区只枚举对应目录并再核对 header。 */
async function directories(roots:string[],custom?:string) {
  if (custom) return [custom]
  if (roots.length) return roots.map(cwd=>SessionManager.create(cwd).getSessionDir())
  const base=join(getAgentDir(),'sessions')
  const entries=await readdir(base,{withFileTypes:true}).catch(error=>{
    if (error.code==='ENOENT') return []
    throw error
  })
  return entries.filter(e=>e.isDirectory()).map(e=>join(base,e.name))
}

/** 发现只授予只读会话视图，不自动登记 Git、终端、项目指令或工具权限。 */
export class SessionIndex {
  private byPath=new Map<string,Source>()
  private byId=new Map<string,Source>()
  history:Summary[]=[]
  sync:SyncInfo
  private excluded=new Map<string,string>()
  private custom?:string
  constructor(private roots:string[],private port:number) {
    this.sync={scope:roots.length?'project':'all',bridge:port?'unavailable':'off'}
  }

  /** 单写者在一轮读取结束后替换全表。损坏文件与暂时无权限的目录不影响其他项目，下一轮补扫。 */
  async refresh(owned:Set<string>,signal:AbortSignal,custom?:string) {
    const status=activity(this.port,signal)
    const files=new Map<string,Source>(),excluded=new Map<string,string>()
    let skipped=0
    try {
      for (const dir of await directories(this.roots,custom)) {
        signal.throwIfAborted()
        try {
          if (!(await lstat(dir)).isDirectory()) continue
          const clean=await realpath(dir)
          for (const item of await readdir(clean,{withFileTypes:true})) {
            if (!item.isFile() || !item.name.endsWith('.jsonl')) continue
            signal.throwIfAborted()
            const path=join(clean,item.name)
            if (owned.has(path)) continue
            try {
              const version=revision(await lstat(path,{bigint:true}))
              const previous=this.byPath.get(path)
              let source:Source|undefined
              if(previous?.info.revision===version)source=previous
              else if(this.excluded.get(path)!==version)source=await inspect(path,version,this.roots,signal)
              if (source && (!this.roots.length || this.roots.includes(source.cwd))) files.set(path,source)
              else excluded.set(path,version)
            } catch { skipped++ }
          }
        } catch (error) { if ((error as NodeJS.ErrnoException).code!=='ENOENT') skipped++ }
      }
    } catch { skipped++ }
    const active=await status
    signal.throwIfAborted()
    // 扫描与发送可交错，派生文件可能在 await 期间刚归入本实例；提交时再次去重。
    for (const path of owned) files.delete(path)
    const matched=new Set<string>()
    const byId=new Map<string,Source>()
    const history:Summary[]=[]
    for (const source of files.values()) {
      const external=active?.get(source.session)
      if (external) matched.add(source.session)
      byId.set(source.info.id,source)
      history.push({...source.info,external})
    }
    this.byPath=files;this.byId=byId;this.excluded=excluded;this.custom=custom
    this.history=history.sort((a,b)=>b.updated-a.updated)
    const bridge=active?'connected':'unavailable'
    this.sync={scope:this.sync.scope,bridge:this.port?bridge:'off',
      unmatched:active && !this.roots.length?active.size-matched.size:undefined,
      skipped:skipped||undefined,warning:skipped?`有 ${skipped} 项会话或目录暂时无法读取，将自动重试。`:undefined}
  }

  cwd(id:string) { return this.byId.get(id)?.cwd }

  /** 在预览、受理、派生前后复核身份。变更时返回冲突，不将旧草稿拼入新分支或替换后的文件。 */
  verify(id:string,version?:string) {
    const source=this.byId.get(id)
    if (!source) throw new UserError('来源会话已移除或暂不可读，请刷新',409)
    try {
      if ((!version || version===source.info.revision) && realpathSync(dirname(source.path))===dirname(source.path) &&
          revision(lstatSync(source.path,{bigint:true}))===source.info.revision) return source
    } catch { /* 文件可能正在被原进程原子替换。 */ }
    throw new UserError('来源会话已更新，请刷新并核对最新消息',409)
  }

  /** 读取已验证的同一代文件；不调用会修补原始文件尾换行的 SDK open/forkFrom。 */
  private snapshot(source:Source) {
    const {manager,cwd,session}=parse(readFileSync(source.path,{encoding:'utf8',flag:constants.O_RDONLY|constants.O_NOFOLLOW}))
    this.verify(source.info.id,source.info.revision)
    if (cwd!==source.cwd || session!==source.session) throw new UserError('来源会话已变化',409)
    return manager
  }

  /**
   * 只复制内存中已迁移的条目，否则 v1 消息被直接套用新头后将失去树关系。由 SDK 生成新头、
   * 路径和父引用，独占创建副本；失败只清理本次创建的文件，不删除碰撞文件或来源。
   */
  fork(id:string,version:string|undefined,cwd:string) {
    const source=this.verify(id,version)
    if (source.cwd!==cwd) throw new UserError('来源会话不属于该项目',409)
    const snapshot=this.snapshot(source)
    const target=SessionManager.create(cwd,this.custom,{parentSession:source.path})
    const path=target.getSessionFile()!
    mkdirSync(dirname(path),{recursive:true,mode:0o700})
    const fd=openSync(path,'wx',0o600)
    try {
      try {
        writeFileSync(fd,`${JSON.stringify(target.getHeader())}\n`)
        for (const entry of snapshot.getEntries()) writeFileSync(fd,`${JSON.stringify(entry)}\n`)
      } finally { closeSync(fd) }
      this.verify(id,source.info.revision)
      return SessionManager.open(path,this.custom,cwd)
    } catch (error) { unlinkSync(path);throw error }
  }

  /** 从复核后的同一代文件恢复活动上下文，读后再次确认，失败交由客户端刷新。 */
  load(id:string,search=false):Message[] {
    const source=this.verify(id)
    // 跨会话检索不能像单次明确打开那样连续同步解析多个超大 JSONL。跳过它并在搜索结果中计数。
    if(search&&lstatSync(source.path).size>8*1024*1024)throw new UserError('请检查搜索范围和关键词')
    const manager=this.snapshot(source)
    const out:Message[]=[]
    let meter=new ProcessMeter(0)
    // 投影与 SDK 活动上下文一致，保留 context_edit 的隐藏语义。按原始条目顺序归属独立用量，
    // 避免投影把最新压缩摘要移动到开头后，费用错误归入最早一轮。被裁掉的分支不参与统计。
    const {visible,notices}=modelOutcomes(manager)
    // 检索只需要行序号，不为工具结果建立额外索引。历史回执挂在原调用行，不增加投影行数。
    const tracker=search?undefined:historyTracker()
    for (const entry of manager.getBranch()) {
      const projected=visible.get(entry.id)
      if (!projected) continue
      if(entry.type==='custom')tracker?.restore(entry.customType,entry.data)
      if ((entry.type==='usage'||entry.type==='compaction'||entry.type==='branch_summary') && entry.usage) {
        meter.observe({role:entry.type,usage:entry.usage})
      }
      for (const m of projected) {
        if(m.role==='user'||m.role==='assistant')tracker?.reset()
        if(m.role==='toolResult')tracker?.result(entry.id,m.toolCallId,m.toolName,m.isError)
        if (m.role==='user') {
          meter.finish(out)
          const body=text(m.content)
          if (body) out.push({role:'user',text:body})
          meter=new ProcessMeter(out.length,m.timestamp?Math.max(m.timestamp,meter.endedAt):undefined)
          continue
        }
        meter.observe(m)
        if (m.role!=='assistant' || !Array.isArray(m.content)) continue
        // 工具之后的文本可能就是最终回答，不可将工具前后的文本拼起来再统一移到工具前面。
        const fragments:Message[]=[]
        let body=''
        const flush=()=>{
          if(!body)return
          const row:Message={role:'assistant',text:body}
          out.push(row);fragments.push(row);body=''
        }
        for (const p of m.content) {
          if (p?.type==='text' && typeof p.text==='string') body+=p.text
          else if (p?.type==='toolCall') {
            flush()
            const tool:Message={role:'tool',text:p.name}
            out.push(tool);tracker?.call(p.id,tool)
          }
          else if (p?.type==='thinking' && p.thinking) flush()
        }
        flush()
        // 失败片段在原会话仍可查看，但与实时回答使用同一完整性判定，重启或普通派生不能丢掉标记。
        finishText(fragments,m.stopReason)
      }
      // 即使没有文本分片也必须呈现失败。提示不计入用量、不参与侧聊、也不写回来源会话。
      const issue=notices.get(entry.id)
      if(issue)out.push({role:'notice',text:problems[issue],display:{kind:'problem'}})
    }
    meter.finish(out)
    return out
  }
}
