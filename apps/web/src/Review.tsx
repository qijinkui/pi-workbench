import { useEffect, useState } from 'react'
import { ChevronRight, FileCode2, GitBranch, RefreshCw, X } from 'lucide-react'
import type { Project, Review as Changes } from '../../../packages/protocol'
import { api } from './state'
import {useText} from './locale'
import {failure,type Feedback} from './feedback'

/** 仅读取已选项目。切换项目时取消旧请求，不让迟到的差异出现在另一个工作区。 */
export function Review({ project, close, demo }: { project: Project; close: () => void; demo: boolean }) {
  const [revision, reload] = useState(0)
  const [data, set] = useState<Changes>()
  const {t,text,show}=useText()
  const [error, fail] = useState<Feedback>('')
  useEffect(() => {
    const c = new AbortController()
    fail(''); set(undefined)
    api<Changes>(`review/${encodeURIComponent(project.id)}`, undefined, c.signal)
      .then(next => { if (!c.signal.aborted) set(next) })
      .catch(e => { if (!c.signal.aborted) fail(failure(e)) })
    return () => c.abort()
  }, [project.id, revision])
  return <aside className="review" aria-label={text('变更审查','Review changes')}>
    <header><strong>{demo ? text('示例变更','Sample changes') : t('changes')}</strong><span className="spacer"/>
      <button className="icon" aria-label={text('刷新变更','Refresh changes')} onClick={() => reload(revision + 1)}><RefreshCw size={15}/></button>
      <button className="icon" aria-label={text('关闭变更','Close changes')} onClick={close}><X size={16}/></button></header>
    <div className="review-body">
      {error ? <p className="notice">{show(error)}</p> : !data ? <p className="muted">{text('正在读取…','Loading…')}</p> : <>
        <div className="activity"><GitBranch size={14}/>{data.branch || project.name}</div>
        <pre className="status">{data.status || text('工作区没有变更','No workspace changes')}</pre>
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
