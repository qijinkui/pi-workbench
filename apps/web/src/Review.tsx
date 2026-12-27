import {memo,useEffect,useMemo,useState} from 'react'
import {ChevronRight,FileCode2,GitBranch,RefreshCw,X} from 'lucide-react'
import type {Project,Review as Changes} from '../../../packages/protocol'
import {api} from './state'
import {useText} from './locale'
import {failure,type Feedback} from './feedback'
import {Copy} from './Copy'

/** 只在 hunk 之前跳过文件头。补丁内的 “+++ ”、“--- ” 是真实代码，末行的空白也属于差异。 */
export function patches(diff:string){
  // 多行正则的 ^ 还会匹配 CR、U+2028 和 U+2029；Git 只用 LF 分隔记录。保留分隔符以无损还原补丁。
  return diff.split(/(?<=\n)(?=diff --git )/).filter(Boolean).map(block=>{
    const raw=block.replace(/^diff --git /,'')
    const [names,...lines]=raw.split('\n')
    if(lines.at(-1)==='')lines.pop()
    let hunk=false,add=0,remove=0,name=names
    const code=lines.filter(line=>{
      if(line.startsWith('@@'))hunk=true
      if(!hunk&&line.startsWith('--- ')){
        name=line.slice(4).replace(/^a\//,'').replace(/\t$/,'');return false
      }
      if(!hunk&&line.startsWith('+++ ')){
        if(line!=='+++ /dev/null')name=line.slice(4).replace(/^b\//,'').replace(/\t$/,'')
        return false
      }
      if(hunk&&line.startsWith('+'))add++
      if(hunk&&line.startsWith('-'))remove++
      return true
    })
    return {block,raw,names,name,code,add,remove}
  })
}
type Patch=ReturnType<typeof patches>[number]

/** 只挂载展开的代码，超长补丁分段展开。复制始终是完整原始补丁，不含 UI 的统计和标签。 */
const FilePatch=memo(function FilePatch({item,tag,initial}:{item:Patch;tag:string;initial:boolean}){
  const {text}=useText(),[open,toggle]=useState(initial),[limit,show]=useState(500)
  return <details open={open} onToggle={e=>toggle(e.currentTarget.open)} className="patch">
    <summary title={item.names}><ChevronRight size={13}/><FileCode2 size={14}/><bdi className="ellipsis">{item.name}</bdi>
      <span className="spacer"/><small>{tag}</small><b className="green">+{item.add}</b><b className="red">−{item.remove}</b></summary>
    {open&&<><pre dir="ltr">{item.code.slice(0,limit).map((line,i)=><span key={i} className={line.startsWith('+')?'addition':line.startsWith('-')?'removal':line.startsWith('@@')?'hunk':''}>{line}{'\n'}</span>)}</pre>
      <div className="patch-actions">{limit<item.code.length&&<button type="button" className="chip" onClick={()=>show(n=>n+500)}>{text(`展开更多（还剩 ${item.code.length-limit} 行）`,`More (${item.code.length-limit} lines left)`)}</button>}
      <span className="spacer"/><Copy value={item.block} label={text('复制文件补丁','Copy file patch')}/></div></>}
  </details>
})

/** 每次只读一个明确选择的新文件；折叠、切换和快照换代时撤销读取，正文不进草稿、缓存或模型。 */
function Untracked({project,names}:{project:string;names:string[]}){
  const {text,show}=useText(),[path,select]=useState(''),[value,set]=useState<string>(),[error,fail]=useState<Feedback>('')
  const [limit,more]=useState(60)
  useEffect(()=>{
    if(!path)return
    const c=new AbortController()
    void api<{text:string}>(`untracked/${encodeURIComponent(project)}`,{path},c.signal)
      .then(result=>{if(!c.signal.aborted)set(result.text)})
      .catch(e=>{if(!c.signal.aborted)fail(failure(e))})
    return ()=>c.abort()
  },[path,project])
  if(!names.length)return null
  return <div className="untracked"><small>{text('未跟踪 · 点击仅在此预览','Untracked · click for a local preview')}</small>
    {names.slice(0,limit).map(name=><div key={name}><button type="button" className="row" aria-expanded={name===path} title={name} onClick={()=>{set(undefined);fail('');select(name===path?'':name)}}>
      <FileCode2 size={14}/><bdi className="ellipsis">{name}</bdi></button>
      {path===name&&<pre dir="ltr">{show(error)||(value===undefined?text('读取中…','Loading…'):value||text('空文件','Empty file'))}</pre>}</div>)}
    {names.length>limit&&<button type="button" className="chip" onClick={()=>more(n=>n+60)}>{text('更多文件','More files')}</button>}
  </div>
}

/** 比较本面板首次成功读取与当前 Git 快照，不跟踪其他进程的写入者。切换项目由上层 key 销毁快照。 */
export function Review({project,close,demo,sequence=0}:{project:Project;close:()=>void;demo:boolean;sequence?:number}){
  const [revision,reload]=useState(0),[snapshot,set]=useState<{data:Changes;stamp:string}>(),[baseline,remember]=useState<Changes>()
  const stamp=`${project.id}:${revision}:${sequence}`,data=snapshot?.data
  const [changed,filter]=useState(false),[limit,more]=useState(60),[error,fail]=useState<Feedback>('')
  const {t,text,show}=useText()
  useEffect(()=>{
    // 只在面板可见时读取。刷新期间旧补丁原位隐藏并禁用，保留折叠和滚动状态，但不展示旧的“干净”结论。
    // 失败丢弃快照；未跟踪预览在换代时立即卸载，不能因为模型又执行了一步就重读用户选过的文件。
    const c=new AbortController()
    fail('')
    const timer=window.setTimeout(()=>{
      void api<Changes>(`review/${encodeURIComponent(project.id)}`,undefined,c.signal)
        .then(next=>{if(!c.signal.aborted){set({data:next,stamp});remember(prev=>prev??next)}})
        .catch(e=>{if(!c.signal.aborted){set(undefined);fail(failure(e))}})
    },150)
    return ()=>{window.clearTimeout(timer);c.abort()}
  },[project.id,stamp])
  const loading=!error&&snapshot?.stamp!==stamp
  const files=useMemo(()=>patches(data?.diff??''),[data]),original=useMemo(()=>patches(baseline?.diff??''),[baseline])
  const before=new Map(original.map(f=>[f.names,f.raw])),after=new Set(files.map(f=>f.names))
  const comparable=baseline?.base===data?.base&&baseline?.branch===data?.branch
  const shown=changed&&comparable?files.filter(f=>before.get(f.names)!==f.raw):files
  const removed=original.filter(f=>!after.has(f.names))
  function tag(file:Patch){
    if(!comparable||demo)return ''
    if(!before.has(file.names))return text('新增差异','New')
    return before.get(file.names)===file.raw?text('已有','Existing'):text('有变化','Changed')
  }
  return <aside className="review" aria-label={text('变更审查','Review changes')}>
    <header><strong>{demo?text('示例变更','Sample changes'):t('changes')}</strong><span className="spacer"/>
      {loading&&<small role="status">{text('正在读取…','Loading…')}</small>}
      <button type="button" className="icon" aria-label={text('刷新变更','Refresh changes')} onClick={()=>reload(v=>v+1)}><RefreshCw size={15}/></button>
      <button type="button" className="icon" aria-label={text('关闭变更','Close changes')} onClick={close}><X size={16}/></button></header>
    <div className="review-body" aria-busy={loading} inert={loading}>
      {error&&<p className="notice">{show(error)}</p>}
      {data&&<><div className="activity"><GitBranch size={14}/>{data.branch||project.name} · {data.base?.slice(0,8)??'HEAD'} · {text('整个工作区','Whole workspace')}</div>
        {!demo&&<div className="baseline"><small>{comparable?text('与打开面板时或重设时比较，包含其他程序的修改。','Compared with panel open or reset. Includes outside edits.'):text('分支或基准已变更，请重设快照。','Base changed. Reset snapshot.')}</small>
          <div className="quick-tools"><button className="chip" type="button" onClick={()=>{remember(data);filter(false)}}>{text('重设快照','Reset snapshot')}</button>
            <button className="chip" type="button" aria-pressed={changed&&comparable} disabled={!comparable} onClick={()=>filter(v=>!v)}>{text('只看变化的补丁','Changed patches only')}</button></div>
          {comparable&&removed.length>0&&<details><summary>{text('不再有补丁','Patches no longer present')} · {removed.length}</summary><pre>{removed.map(f=>f.name).join('\n')}</pre></details>}</div>}
        <pre className="status" dir="ltr">{data.status||(!data.diff?text('工作区没有变更','No workspace changes'):text('状态与补丁不同步，请刷新','Inconsistent status. Refresh.'))}</pre>
        {!loading&&data.untracked&&<Untracked project={project.id} names={data.untracked}/>}
        {!data.untracked&&/^\?\? /m.test(data.status)&&<p className="muted">{text('未跟踪文件只列名称。预览需打开项目时单独启用 --untracked。','Names only. Enable --untracked when opening the project for previews.')}</p>}
        {changed&&comparable&&!shown.length&&<small>{text('没有新增或变化的补丁','No new or changed patches')}</small>}
        {shown.slice(0,limit).map((item,i)=><FilePatch item={item} initial={i<6} key={JSON.stringify([data.base,data.branch,item.names])} tag={tag(item)}/>)}
        {shown.length>limit&&<button type="button" className="chip" onClick={()=>more(n=>n+60)}>{text('更多补丁','More patches')}</button>}
      </>}
    </div>
  </aside>
}
