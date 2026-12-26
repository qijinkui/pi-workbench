import { useEffect, useState } from 'react'
import { ChevronRight, FileCode2, GitBranch, RefreshCw, X } from 'lucide-react'
import type { Project, Review as Changes } from '../../../packages/protocol'
import { api } from './state'

/** 仅读取已选项目。切换项目时取消旧请求，不让迟到的差异出现在另一个工作区。 */
export function Review({ project, close, demo }: { project: Project; close: () => void; demo: boolean }) {
  const [revision, reload] = useState(0)
  const [data, set] = useState<Changes>()
  const [error, fail] = useState('')
  useEffect(() => {
    const c = new AbortController()
    fail(''); set(undefined)
    api<Changes>(`review/${encodeURIComponent(project.id)}`, undefined, c.signal)
      .then(next => { if (!c.signal.aborted) set(next) })
      .catch(e => { if (!c.signal.aborted) fail(e.message) })
    return () => c.abort()
  }, [project.id, revision])
  return <aside className="review" aria-label="变更审查">
    <header><strong>{demo ? '示例变更' : '变更'}</strong><span className="spacer"/>
      <button className="icon" aria-label="刷新变更" onClick={() => reload(revision + 1)}><RefreshCw size={15}/></button>
      <button className="icon" aria-label="关闭变更" onClick={close}><X size={16}/></button></header>
    <div className="review-body">
      {error ? <p className="notice">{error}</p> : !data ? <p className="muted">正在读取…</p> : <>
        <div className="activity"><GitBranch size={14}/>{data.branch || project.name}</div>
        <pre className="status">{data.status || '工作区没有变更'}</pre>
        {data.diff.split(/^diff --git /m).filter(Boolean).map((file, i) => {
          const [names, ...lines] = file.trimEnd().split('\n')
          const code = lines.filter(line => !line.startsWith('+++ ') && !line.startsWith('--- '))
          return <details open key={i} className="patch">
            <summary><ChevronRight size={13}/><FileCode2 size={14}/><span className="ellipsis">{names.split(' b/').at(-1)}</span>
              <span className="spacer"/><b className="green">+{code.filter(l => l.startsWith('+')).length}</b><b className="red">−{code.filter(l => l.startsWith('-')).length}</b>
            </summary>
            <pre>{code.map((line, j) => <span key={j} className={line.startsWith('+') ? 'addition' : line.startsWith('-') ? 'removal' : line.startsWith('@@') ? 'hunk' : ''}>{line}{'\n'}</span>)}</pre>
          </details>
        })}
      </>}
    </div>
  </aside>
}
