import { useEffect, useState } from 'react'
import { ArrowLeft, FileCode2, FilePlus2, RefreshCw, X } from 'lucide-react'
import type { Project } from '../../../packages/protocol'
import { api } from './state'

/** 按项目加载索引；预览和加入草稿分开。没有自动上传或隐式向模型转发的文件内容。 */
export function Files({ project, close, insert, pending, focusSearch=false }: {project:Project;close:()=>void;insert:(name:string,text:string)=>void;pending:boolean;focusSearch?:boolean}) {
  const [paths,setPaths]=useState<string[]>([])
  const [path,choose]=useState('')
  const [filter,search]=useState('')
  const [text,setText]=useState<string>()
  const [error,fail]=useState('')
  const [loading,setLoading]=useState(true)
  const [revision,update]=useState(0)
  useEffect(()=>{
    const controller=new AbortController()
    const {signal}=controller
    setLoading(true); fail(''); setText(undefined)
    api<{text?:string;files?:string[]}>(`files/${project.id}${path?'?path='+encodeURIComponent(path):''}`,undefined,signal)
      .then(data=>{ if(!signal.aborted) {if(path)setText(data.text);else setPaths(data.files??[])} })
      .catch(e=>{if(!signal.aborted)fail(e.message)})
      .finally(()=>{if(!signal.aborted)setLoading(false)})
    return ()=>controller.abort()
  },[project.id,path,revision])
  const results=paths.filter(p=>p.toLowerCase().includes(filter.trim().toLowerCase()))
  return <aside className="review files" aria-label="文件预览">
    <header>{path && <button className="icon" aria-label="返回文件列表" onClick={()=>choose('')}><ArrowLeft size={16}/></button>}
      <strong className="ellipsis" title={path}>{path||'项目文件'}</strong><span className="spacer"/>
      <button className="icon" aria-label="刷新文件" onClick={()=>update(v=>v+1)}><RefreshCw size={15}/></button>
      <button className="icon" aria-label="关闭文件" onClick={close}><X size={16}/></button></header>
    {!path && <input autoFocus={focusSearch} className="file-search" value={filter} placeholder="搜索 Git 跟踪的文件" aria-label="查找文件" onChange={e=>search(e.target.value)}/>}
    <div className="review-body">
      {loading ? <small>正在读取…</small> : error ? <p className="notice">{error}</p> : path ? <pre className="source">{text}</pre> : <>
        <small>{results.length} 个文件{results.length>200?' · 显示前 200 个，请缩小搜索范围':''}</small>
        {results.slice(0,200).map(p=><button key={p} className="row" title={p} onClick={()=>choose(p)}><FileCode2 size={15}/><span className="ellipsis">{p}</span></button>)}
      </>}
    </div>
    {path && text!==undefined && <footer><button className="secondary" disabled={pending||text.length>59000} onClick={()=>insert(path,text)}><FilePlus2 size={15}/>{text.length>59000?'文件过长，无法引用':'将文件内容加入草稿'}</button></footer>}
  </aside>
}
