import {useEffect,useState} from 'react'
import type {Snapshot} from '../../../packages/protocol'
import type {Draft} from './navigation'
import {Modal} from './components'
import {Copy} from './Copy'
import {useText} from './locale'

interface Props {data:Snapshot;drafts:Record<string,Draft>;restarted:boolean;offline:boolean;failed:boolean;pending:boolean;retry:()=>void}

/** 仅展示本标签页已经持有的草稿和未确认撤回备份，不跨实例扫描存储，不导出模型、票据或发送键。 */
export function recoveryItems(data:Snapshot,drafts:Record<string,Draft>){
  return Object.entries(drafts).flatMap(([key,d])=>{
    const project=data.projects.find(p=>p.id===d.target.project)?.name??''
    const title=data.threads.find(t=>t.id===d.target.id)?.title
    const info={project,title,side:key.startsWith('side:'),pending:!!d.attempted}
    return [...d.text?[{...info,value:d.text,backup:false}]:[],...d.recall?[{...info,value:d.recall.text,backup:true}]:[]]
  })
}

/** 快照离线、换实例和存储写入失败共用本地取回入口。离线允许继续连接原实例；换代必须核对后重载。 */
export function Recovery({data,drafts,restarted,offline,failed,pending,retry}:Props){
  const {text,t}=useText(),[open,show]=useState(false),[confirmed,confirm]=useState(false)
  const hasDrafts=Object.keys(drafts).length>0
  const risk=failed||(offline||restarted)&&hasDrafts
  const visible=risk||restarted
  useEffect(()=>{
    // 用户已在恢复弹窗明确确认时，不叠加浏览器的离开警告；关闭弹窗或内容变化重新保护。
    if(!risk||confirmed&&open&&restarted)return
    const protect=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue=true}
    window.addEventListener('beforeunload',protect)
    return ()=>window.removeEventListener('beforeunload',protect)
  },[risk,confirmed,open,restarted])
  // 备份内容在弹窗内仍可能因异步受理而变化；旧确认不能沿用到另一代草稿。
  useEffect(()=>{confirm(false)},[drafts,restarted,open])
  if(!visible&&!open)return null
  const items=open?recoveryItems(data,drafts):[]
  let warning=text('暂时无法同步，请在刷新前取回草稿。','Sync unavailable. Recover drafts before reloading.')
  if(restarted)warning=text('服务已重启，旧页面已停止发送。','Service restarted. Sending from this page is disabled.')
  else if(failed)warning=text('草稿仅在内存中，刷新可能丢失或恢复旧版本。','Drafts are in memory only. Reloading may lose edits or restore older text.')
  return <>{visible&&<div className="banner recovery" role="alert">{warning}
    <button type="button" onClick={()=>show(true)}>{restarted?text('取回草稿并重新加载','Recover drafts and reload'):text('查看草稿','View drafts')}</button>
    {failed&&!restarted&&<button type="button" onClick={retry}>{text('重试保存','Retry save')}</button>}</div>}
    {open&&<Modal title={text('取回草稿','Recover drafts')} close={()=>show(false)}>
      <p>{text('先复制需要保留的内容。重新加载后不会把旧草稿或权限交给新服务。请先核对任务，不要重复发送。','Copy anything to keep. Reloading does not transfer drafts or permissions. Check previous tasks before resending.')}</p>
      <div className="recovery-items">{items.map((item,i)=><div key={i}><div className="row"><span className="ellipsis">{item.project} · {item.side&&t('side')}{item.title||t('newChat')}</span><span className="spacer"/>
        <Copy value={item.value} label={text('复制这份草稿','Copy this draft')}/></div>
        {item.pending&&<small>{text('已尝试发送，请先核对','Send attempted. Check first.')}</small>}
        {item.backup&&<small>{text('撤回未确认的备份','Unconfirmed recall backup')}</small>}
        <textarea readOnly value={item.value} aria-label={text(`恢复内容 ${i+1}`,`Recovery text ${i+1}`)}/></div>)}</div>
      {!items.length&&<p>{text('当前没有待取回的草稿。','No drafts to recover.')}</p>}
      {restarted&&<><label><input type="checkbox" checked={confirmed} onChange={e=>confirm(e.target.checked)}/>{text('已核对内容，可以切换到新服务','I checked the content. Switch to the new service.')}</label>
        <button type="button" className="primary" disabled={!confirmed||pending} onClick={()=>location.reload()}>{text('重新加载工作台','Reload Workbench')}</button></>}
    </Modal>}
  </>
}
