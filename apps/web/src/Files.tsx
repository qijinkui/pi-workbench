import { useEffect, useState } from 'react'
import { ArrowLeft, FileCode2, FilePlus2, RefreshCw, X } from 'lucide-react'
import type { Project } from '../../../packages/protocol'
import { api } from './state'
import {useText} from './locale'
import {failure,type Feedback} from './feedback'

/** 按项目加载索引；预览和加入草稿分开。没有自动上传或隐式向模型转发的文件内容。 */
export function Files({ project, close, insert, pending, focusSearch=false }: {project:Project;close:()=>void;insert:(name:string,text:string)=>void;pending:boolean;focusSearch?:boolean}) {
  const [paths,setPaths]=useState<string[]>([])
  const [path,choose]=useState('')
  const [filter,search]=useState('')
  const [text,setText]=useState<string>()
  const {text:tr,show}=useText()
  const [error,fail]=useState<Feedback>('')
  const [loading,setLoading]=useState(true)
  const [revision,update]=useState(0)
  useEffect(()=>{
    const controller=new AbortController()
    const {signal}=controller
    setLoading(true); fail(''); setText(undefined)
    api<{text?:string;files?:string[]}>(`files/${project.id}${path?'?path='+encodeURIComponent(path):''}`,undefined,signal)
      .then(data=>{ if(!signal.aborted) {if(path)setText(data.text);else setPaths(data.files??[])} })
      .catch(e=>{if(!signal.aborted)fail(failure(e))})
      .finally(()=>{if(!signal.aborted)setLoading(false)})
    return ()=>controller.abort()
  },[project.id,path,revision])
  const results=paths.filter(p=>p.toLowerCase().includes(filter.trim().toLowerCase()))
  return <aside className="review files" aria-label={tr('文件预览','File preview')}>
    <header>{path && <button className="icon" aria-label={tr('返回文件列表','Back to files')} onClick={()=>choose('')}><ArrowLeft size={16}/></button>}
      <strong className="ellipsis" title={path}>{path||tr('项目文件','Project files')}</strong><span className="spacer"/>
      <button className="icon" aria-label={tr('刷新文件','Refresh files')} onClick={()=>update(v=>v+1)}><RefreshCw size={15}/></button>
      <button className="icon" aria-label={tr('关闭文件','Close files')} onClick={close}><X size={16}/></button></header>
    {!path && <input autoFocus={focusSearch} className="file-search" value={filter} placeholder={tr('搜索 Git 跟踪的文件','Search Git-tracked files')} aria-label={tr('查找文件','Find file')} onChange={e=>search(e.target.value)}/>}
    <div className="review-body">
      {loading ? <small>{tr('正在读取…','Loading…')}</small> : error ? <p className="notice">{show(error)}</p> : path ? <pre className="source">{text}</pre> : <>
        <small>{results.length} {tr('个文件',results.length===1?'file':'files')}{results.length>200&&tr(' · 显示前 200 个，请缩小搜索范围',' · Showing the first 200. Narrow your search.')}</small>
        {results.slice(0,200).map(p=><button key={p} className="row" title={p} onClick={()=>choose(p)}><FileCode2 size={15}/><span className="ellipsis">{p}</span></button>)}
      </>}
    </div>
    {path && text!==undefined && <footer><button className="secondary" disabled={pending||text.length>59000} onClick={()=>insert(path,text)}><FilePlus2 size={15}/>{text.length>59000?tr('文件过长，无法引用','File too long to insert'):tr('将文件内容加入草稿','Add file contents to draft')}</button></footer>}
  </aside>
}
