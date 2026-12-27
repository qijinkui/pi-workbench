import {useEffect,useMemo,useState,type ReactNode} from 'react'
import {Bell,Bot,Blocks,Boxes,CirclePlus,Cloud,Folder,Palette,Pencil,Plug,RefreshCw,Search,Settings2,Shield,Star,Trash2,Wrench} from 'lucide-react'
import {levels,type Level,type Management,type Preferences,type Project,type ServerSpec,type Snapshot} from '../../../packages/protocol'
import {Modal} from './components'
import {levelsCN} from './Composer'
import {api,useSessionValue} from './state'
import {Options} from './Options'
import {Editor,emptyGateway,emptyPack,emptyServer,type Edit} from './Editors'
import {useText} from './locale'
import {failure,pair,type Feedback} from './feedback'

const sections={general:Settings2,appearance:Palette,alerts:Bell,models:Bot,providers:Cloud,skills:Blocks,packs:Boxes,mcp:Plug,tools:Wrench,permissions:Shield}
export type Section=keyof typeof sections
interface Props {
  data:Snapshot;project:Project;initial:Section;languageEntry:boolean;close:()=>void;refresh:()=>void;insert?:(name:string)=>void;pick?:()=>void;reset:()=>void
}
type Request={action:'probe'|'login'|'logout';server:ServerSpec}|{action:'gateway';name:string;model:string;target:string;keyEnv?:string}
const toggle=(items:string[],name:string)=>items.includes(name)?items.filter(item=>item!==name):[...items,name]
const changeAt=<T,>(list:T[],i:number,patch:Partial<T>)=>list.map((v,n)=>i===n?{...v,...patch}:v)

/** 列表按数据源和名称定位，查询筛选后仍用原下标编辑。 */
function Switch({label,on,change}:{label:string;on:boolean;change:()=>void}) {
  return <button className="switch" role="switch" aria-label={label} aria-checked={on} onClick={change}><span/></button>
}
function Row({title,note,children}:{title:string;note?:string;children:ReactNode}) {
  return <div className="setting-row"><div><strong>{title}</strong>{note && <small>{note}</small>}</div><div className="setting-actions">{children}</div></div>
}
/** 自动发现只显示权限，绝不把设置页的开关当成对项目目录的授权。 */
function Permissions({data,project,pick}:{data:Snapshot;project:Project;pick?:()=>void}) {
  const {text,t}=useText(),locked=text('未授权','Not granted')
  return <>
    <Row title={project.name} note={data.demo?t('demo'):project.discovered?text('自动发现 · 只同步已保存的消息','Discovered · saved messages only'):text('限定工作区','Explicit workspace')}>{pick&&<button className="secondary" onClick={pick}><Folder size={15}/>{text('打开项目','Open project')}</button>}</Row>
    <p>{data.threads.filter(t=>!t.terminal).length} {text('个会话','chats')} · {data.models.length} {t('models')} · {data.projects.length} {t('projects')}</p>
    <Row title="Pi Web" note={data.sync?.bridge==='connected'?`${data.threads.filter(t=>t.external).length} ${text('个外部活跃','external active')} · ${data.sync.unmatched??0} ${text('未匹配','unmatched')}`:text('未连接，外部运行状态未知','Disconnected · status unknown')}>{text('只读','Read only')}</Row>
    <Row title={t('files')+' / Git'} note={text('首次续聊外部记录时派生，不改写来源。','First reply creates a copy.')}>{project.discovered?locked:t('preview')}</Row>
    <Row title={text('未跟踪文件预览','Untracked file previews')} note="--untracked">{data.untracked&&!project.discovered?t('preview'):locked}</Row>
    <Row title={text('编码工具与 MCP','Coding tools & MCP')} note="--tools">{data.demo?t('demo'):data.coding&&!project.discovered?t('ask'):locked}</Row>
    <Row title={t('terminal')} note="--terminal">{data.threads.some(t=>t.project===project.id&&t.terminal)?t('ask'):locked}</Row>
    <Row title={text('项目指令','Project instructions')} note="--resources">{project.instructions?t('available'):t('disabled')}</Row>
  </>
}

/**
 * 各分类共用一份完整草案和版本。同一时间只能编辑一项或确认一个外部操作；保存失败保留草案。
 * 只把服务名或模型标识交给执行接口，服务端按所见版本重新读取，不允许草案字段直接成为命令或目标。
 */
export function Settings({initial,languageEntry,close,data,project,refresh,insert,pick,reset}:Props) {
  const {t,text,ui,show,locale}=useText()
  const [section,select]=useState<Section>(initial)
  const [scope,setScope]=useState('all')
  const [state,set]=useState<Management>(),[draft,edit]=useState<Preferences>(),[editor,form]=useState<Edit>()
  const [query,search]=useState(''),[busy,wait]=useState(false),[error,fail]=useState<Feedback>('')
  // 保存响应与配置快照分别到达。成功状态存键，不能保存发起请求时的旧语言。
  const [notice,tell]=useState<Feedback|'saved'>('')
  const [confirm,ask]=useState<'close'|'reload'|Request>(),[preview,view]=useState<string>()
  const [login,authorize]=useState<{id:string;url?:string;name:string;revision:string}>()
  // 只记非敏感请求 ID，原链接和回调参数不放进 Web 存储。多个登录并存时由用户选择，绝不猜第一条。
  const [attempt,remember]=useSessionValue('oauth:'+project.id,'')
  const [generation,reload]=useState(0)
  const projectId=encodeURIComponent(project.id),endpoint='settings/'+projectId
  const config=draft??state?.config,dirty=!!draft||!!editor,locked=!!confirm||busy||!!login
  // 登录绑定已保存版本，修改语言也会换版。快捷入口应先显示通用设置而不是跳页或隐式中断登录。
  const paused=languageEntry&&!!state?.pendingLogins?.length&&!login
  const matches=(s:string)=>s.toLowerCase().includes(query.trim().toLowerCase())
  const canTest=data.coding&&!project.discovered&&!data.demo&&!config?.disabledTools?.includes('mcp')
  useEffect(()=>{
    const controller=new AbortController()
    set(undefined);fail('');tell('')
    api<Management>(endpoint,undefined,controller.signal).then(result=>{
      if(controller.signal.aborted)return
      set(result)
      // 中途刷新只按当前实例、项目及原请求 ID 恢复，不自动再次发起注册或打开授权站点。
      const pending=result.pendingLogins?.find(task=>task.id===attempt)
      if(!pending)remember('')
      if(languageEntry)return
      if(result.pendingLogins?.length)select('mcp')
      if(pending)authorize({...pending,revision:result.revision})
    })
      .catch(e=>{if(!controller.signal.aborted)fail(failure(e))})
    return ()=>controller.abort()
  },[endpoint,generation,languageEntry])
  // 轮询只读登录状态，最多五分钟。断网或换版本不重新发登录请求，服务器还有独立的超时和关服清理。
  useEffect(()=>{
    if(!login||busy)return
    const controller=new AbortController(),end=Date.now()+300000
    let timer=0,missed=0
    async function poll(){
      if(!login)return
      try {
        const result=await api<{status:string;url?:string;id?:string}>('oauth/'+projectId,{id:login.id,name:login.name,revision:login.revision,action:'status',confirm:true},controller.signal)
        if(controller.signal.aborted)return
        missed=0;fail('')
        if(result.status==='waiting'&&result.id===login.id&&Date.now()<end){
          if(!login.url&&result.url){authorize({...login,url:result.url});return}
          timer=window.setTimeout(poll,1300);return
        }
        authorize(undefined);remember('')
        if(result.status==='authorized')reload(n=>n+1)
        else {set(prev=>prev&&({...prev,pendingLogins:prev.pendingLogins?.filter(task=>task.id!==login.id)}));fail(pair('OAuth 登录未完成，请检查服务状态。','OAuth sign-in incomplete. Check server status.'))}
      }catch(e){
        if(controller.signal.aborted)return
        fail(failure(e))
        // 只读重试有限次；持续失败仍可手动取消或重载。丢失写回执不能被当作服务端已经取消。
        if(++missed<=4&&Date.now()<end)timer=window.setTimeout(poll,Math.min(8000,800*2**missed))
      }
    }
    timer=window.setTimeout(poll,login.url?1000:0)
    return ()=>{controller.abort();window.clearTimeout(timer)}
  },[login,projectId,busy])
  function change(update:Partial<Preferences>){
    if(!config||locked)return
    edit({...config,...update});fail('');tell('')
  }
  function navigate(to:Section){select(to);search('');tell('');view(undefined)}
  function dismiss(){
    if(busy)return
    if(login){close();return}
    if(confirm)ask(undefined)
    else if(preview)view(undefined)
    else if(dirty)ask('close')
    else close()
  }
  async function save(){
    if(!state||!draft||locked||editor||paused)return
    wait(true);fail('');tell('')
    try {
      // 首次保存连同当前客户端的旧主题和快捷键一起迁移；此后以服务端为唯一来源，桌面端随机端口不影响偏好。
      const next=await api<Management>(endpoint,{revision:state.revision,config:{...draft,ui:draft.ui??ui}})
      set(next);edit(undefined);tell('saved');refresh()
    }catch(e){fail(failure(e,'若连接中断，请重载核对结果。','Reload to verify if disconnected.'))}finally{wait(false)}
  }
  async function run(r:Request){
    if(!state||dirty||busy)return
    ask(undefined);wait(true);tell('');fail('')
    const body={revision:state.revision,confirm:true,action:r.action}
    try {
      if(r.action==='gateway'){
        await api('gateway/'+projectId,{...body,name:r.name,model:r.model});tell(pair(r.model+' · 测试成功',r.model+' · OK'))
      }else if(r.action==='probe'){
        const result=await api<{count:number;tools:string[]}>('mcp/'+projectId,{...body,name:r.server.name})
        const names=result.tools.join(', ')
        tell(pair(`${r.server.name} · 连接成功，${result.count} 个工具：${names}`,
          `${r.server.name} · Connected, ${result.count} tool${result.count===1?'':'s'}: ${names}`))
      }else{
        const result=await api<{id?:string;url?:string}>('oauth/'+projectId,{...body,name:r.server.name})
        if(result.id&&result.url){remember(result.id);authorize({id:result.id,url:result.url,name:r.server.name,revision:state.revision})}
        else reload(n=>n+1)
      }
    }catch(e){fail(failure(e))}finally{wait(false)}
  }
  async function cancelLogin(){
    if(!login)return
    wait(true)
    try{await api('oauth/'+projectId,{id:login.id,name:login.name,revision:login.revision,action:'cancel',confirm:true});authorize(undefined);remember('');reload(n=>n+1)}
    catch(e){fail(failure(e))}finally{wait(false)}
  }
  async function detail(name:string){
    wait(true)
    try{view((await api<{body:string}>(`skill/${projectId}/${encodeURIComponent(name)}`)).body)}
    catch(e){fail(failure(e))}finally{wait(false)}
  }
  const filter=(placeholder:string)=><div className="search"><Search size={15}/><input value={query} placeholder={placeholder} aria-label={placeholder} onChange={e=>search(e.target.value)}/></div>
  const catalog=state?.catalog??[]
  const filtered=useMemo(()=>catalog.filter(m=>matches(m.id)),[state?.catalog,query])
  const matched=useMemo(()=>new Set(filtered.map(m=>m.id)),[filtered])
  const disabledModels=useMemo(()=>new Set(config?.disabledModels),[config?.disabledModels])
  const packs=config?.packs??[],gateways=config?.gateways??[]
  const bundled=packs.filter(p=>p.enabled)
  const servers=[...config?.servers??[],...bundled.flatMap(p=>p.servers)]
  const customLabel=text('自建','Custom')
  // 资源本身不决定是否可编辑。来源和索引都由当前数组产生，重名计数只在目录或草案变化时重建。
  const {skills,counts,disabledSkills,hiddenSkills}=useMemo(()=>{
    const skills=[...(state?.skills??[]).map(s=>({...s,kind:'disk' as const})),
      ...config?.snippets.map((s,index)=>({...s,source:customLabel,kind:'custom' as const,index}))??[],
      ...bundled.flatMap(p=>p.skills.map(s=>({...s,source:p.name,kind:'pack' as const})))]
    const counts=new Map<string,number>()
    for(const s of skills)counts.set(s.name,1+(counts.get(s.name)??0))
    return {skills,counts,disabledSkills:new Set(config?.disabledSkills),hiddenSkills:new Set(config?.hiddenSkills)}
  },[state?.skills,config,customLabel])
  const sourceLabel=(name:string)=>name==='项目'?text('项目','Project'):name==='用户'?text('用户','User'):name
  const visibleSkills=useMemo(()=>skills.filter(s=>(scope==='all'||(s.kind==='disk'?s.source:s.kind)===scope)&&matches(s.name+' '+s.description)),[scope,skills,query])
  // 批量操作只更新当前筛选中可自动列出的技能；不改变禁用、仅手动、重名或筛选外的条目。
  const listable=new Set(visibleSkills.filter(s=>s.kind==='disk'&&!s.conflict&&!s.manual&&!disabledSkills.has(s.name)&&counts.get(s.name)===1).map(s=>s.name))
  const add=(label:string,value:Edit)=><button className="secondary" onClick={()=>form(value)}><CirclePlus size={15}/>{label}</button>
  const actions=(value:Edit,remove:()=>void)=><>
    <button className="icon" aria-label={`${text('编辑','Edit')} ${value.value.name}`} onClick={()=>form(value)}><Pencil size={14}/></button>
    <button className="icon" aria-label={`${text('删除','Remove')} ${value.value.name}`} onClick={remove}><Trash2 size={14}/></button></>
  function abandon(){
    if(confirm==='close')close()
    else {form(undefined);edit(undefined);ask(undefined);view(undefined);reload(n=>n+1)}
  }
  return <Modal title={t('settings')} close={dismiss} wide>
    <div className="settings">
      <nav aria-label={t('settings')}>{(Object.keys(sections) as Section[]).map(k=>{
        const Icon=sections[k]
        return <button key={k} data-section={k} className={section===k?'active':''} aria-current={section===k?'page':undefined} disabled={locked||!!editor||paused} onClick={()=>navigate(k)}><Icon size={16}/>{t(k)}</button>
      })}</nav>
      <div className="settings-pane"><div className="settings-body" key={section+Boolean(editor)+Boolean(preview)}>
        <h2>{t(section)}</h2>
        {section==='permissions'&&<Permissions data={data} project={project} pick={!dirty&&!locked?pick:undefined}/>}
        {!config&&!error&&<p>…</p>}
        {paused&&<p role="status">{text('MCP 登录尚未完成。请关闭此窗口，前往「设置」完成或取消登录，再切换语言。', 'MCP sign-in is pending. Close this window and finish or cancel sign-in in Settings before changing language.')}</p>}
        {config&&state&&<fieldset disabled={locked||paused}>
          {editor?<Editor initial={editor} installed={state.skills} config={config} project={project.id} cancel={()=>{form(undefined);fail('')}} apply={patch=>{change(patch);form(undefined);search('')}}/>:
          preview?<><button className="secondary" onClick={()=>view(undefined)}>{t('close')}</button><pre className="resource-preview" dir="auto">{preview}</pre></>:
          <>
          {(section==='general'||section==='appearance'||section==='alerts'||section==='tools')&&<Options section={section} config={config} change={change} reset={reset} demo={data.demo}/>}
          {section==='models'&&<>
            <p>{catalog.length} {t('models')} · {new Set(catalog.map(m=>m.provider)).size} {t('providers')} · {text('星标指定新对话默认模型。','Star a model to use it for new chats.')}</p>
            {filter(text('搜索模型或供应商','Search models or providers'))}
            {config.defaultModel&&<Row title={text('新对话默认模型','Default model')} note={config.defaultModel}><button className="secondary" onClick={()=>change({defaultModel:undefined})}>{text('跟随 Pi','Follow Pi')}</button></Row>}
            {filtered.length>1&&<div className="setting-row"><small>{filtered.length} {text('个匹配项','matches')}</small>
              <button className="secondary" onClick={()=>change({disabledModels:config.disabledModels.filter(id=>!matched.has(id))})}>{t('available')}</button>
              <button className="secondary" disabled={catalog.every(m=>matched.has(m.id)||disabledModels.has(m.id))} onClick={()=>change({disabledModels:[...new Set([...config.disabledModels,...filtered.map(m=>m.id)])],...(filtered.some(m=>m.id===config.defaultModel)?{defaultModel:undefined}:{})})}>{t('disabled')}</button></div>}
            {filtered.map(m=>{
              const on=!disabledModels.has(m.id),selected=m.id===config.defaultModel
              return <Row key={m.id} title={m.name} note={`${m.provider}${m.context?' · '+m.context.toLocaleString(locale)+' tokens':''}`}>
                <button className="icon" aria-label={`${text('设为默认','Set default')} ${m.id}`} aria-pressed={selected} disabled={!on} onClick={()=>change({defaultModel:selected?undefined:m.id})}><Star size={15} fill={selected?'currentColor':'none'}/></button>
                <select aria-label={`${m.id} ${text('思考深度','Reasoning')}`} disabled={!on} value={config.depths[m.id]??''} onChange={e=>{
                  const depths={...config.depths};if(e.target.value)depths[m.id]=e.target.value as Level;else delete depths[m.id];change({depths})
                }}><option value="">{text('默认','Default')} · {text(levelsCN[m.preferred??'medium'],m.preferred??'medium')}</option>{(m.levels??levels).map(l=><option value={l} key={l}>{text(levelsCN[l],l)}</option>)}</select>
                <Switch label={`${t('available')} ${m.id}`} on={on} change={()=>change({disabledModels:toggle(config.disabledModels,m.id),...(selected?{defaultModel:undefined}:{})})}/>
              </Row>
            })}
            {!filtered.length&&<p>{text('没有匹配的模型。请核对 Pi 登录或自定义供应商。','No match. Check Pi credentials or custom providers.')}</p>}
          </>}
          {section==='providers'&&<>
            <p>{text('Pi 登录仍由 Pi 管理。自定义供应商使用独立环境变量，保存不会联网。修改定义后需重新选择模型。','Pi manages its logins. Custom providers use dedicated environment variables. Saving is offline. Select the model again after editing.')}</p>
            {add(text('添加供应商','Add provider'),{kind:'gateway',index:-1,value:emptyGateway()})}
            {gateways.map((g,i)=><div key={i}><Row title={g.name} note={`${g.api} · ${g.baseUrl} · ${g.keyEnv??t('local')}`}>{actions({kind:'gateway',index:i,value:g},()=>change({gateways:gateways.filter((_,n)=>i!==n)}))}</Row>
              {g.models.map((m,j)=>{
                const registered=catalog.find(v=>v.name===m.id&&v.provider.startsWith('wb-'+g.name+'-')&&v.provider.length===g.name.length+24)
                return <Row key={j} title={m.id} note={registered?`${m.contextWindow} / ${m.maxTokens}`:text('未注册 · 请先保存并核对环境变量','Not registered · save and check environment')}>
                  <button className="secondary" disabled={!registered||dirty||data.demo||config.disabledModels.includes(registered.id)} onClick={()=>ask({action:'gateway',name:registered!.provider,model:m.id,target:g.baseUrl,keyEnv:g.keyEnv})}>{t('connect')}</button></Row>
              })}</div>)}
          </>}
          {section==='packs'&&<>
            <p>{text('从本机 JSON 安装或更新。插件开关控制下属技能与 MCP，不运行安装脚本。停用不会改变单项偏好。','Install or update from JSON. Plugins group skills and MCP without running install scripts. Disabling preserves individual preferences.')}</p>
            <div className="settings-toolbar">{filter(text('搜索插件或资源','Search plugins or resources'))}{add(text('安装插件','Install plugin'),{kind:'pack',index:-1,value:emptyPack()})}</div>
            {packs.map((p,i)=>matches([p.name,...p.skills.map(s=>s.name),...p.servers.map(s=>s.name)].join(' '))&&<Row key={i} title={`${p.name} · ${p.version}`} note={[...p.skills.map(s=>'/skill:'+s.name),...p.servers.map(s=>'MCP: '+s.name)].join(' · ')}>
              <button className="secondary" onClick={()=>view(JSON.stringify(p,null,2))}>{t('preview')}</button>
              {actions({kind:'pack',index:i,value:p},()=>change({packs:packs.filter((_,n)=>n!==i)}))}
              <Switch label={t('available')+' '+p.name} on={p.enabled} change={()=>change({packs:changeAt(packs,i,{enabled:!p.enabled})})}/>
            </Row>)}
          </>}
          {section==='skills'&&<>
            <p>{text('启用控制手动调用；目录可见性只影响 --resources 且允许 wb_read 的编码轮次。自建与插件技能仅手动调用。','Enable controls manual use. Visibility applies to coding turns with --resources and wb_read. Custom and plugin skills are manual only.')}</p>
            <div className="settings-toolbar">{filter(text('搜索技能','Search skills'))}{add(text('新建技能','New skill'),{kind:'skill',index:-1,value:{name:'',description:'',body:''}})}</div>
            <div className="setting-row"><select aria-label={text('技能来源','Skill source')} name="skillSource" value={scope} onChange={e=>setScope(e.target.value)}>
              <option value="all">{text('所有来源','All sources')}</option><option value="用户">{sourceLabel('用户')}</option><option value="项目">{sourceLabel('项目')}</option>
              <option value="custom">{customLabel}</option><option value="pack">{t('packs')}</option></select><small>{visibleSkills.length} {t('skills')}</small>
              {listable.size>1&&<div className="setting-actions">
                <button className="secondary" onClick={()=>change({hiddenSkills:[...hiddenSkills].filter(name=>!listable.has(name))})}>{text('列出匹配项','List matches')} ({listable.size})</button>
                <button className="secondary" onClick={()=>change({hiddenSkills:[...new Set([...hiddenSkills,...listable])]})}>{text('隐藏匹配项','Hide matches')} ({listable.size})</button></div>}</div>
            {visibleSkills.map((s,index)=>{
              const on=!disabledSkills.has(s.name),i=s.kind==='custom'?s.index:-1,hidden=hiddenSkills.has(s.name)
              const conflict=!!(s.kind==='disk'&&s.conflict)||(counts.get(s.name)??0)>1
              const manual=s.kind!=='disk'||s.manual
              return <Row key={s.source+':'+s.name+index} title={s.name} note={(conflict?text('重名冲突','Name conflict'):s.kind==='disk'?sourceLabel(s.source):s.source)+' · '+s.description}>
                {i>=0&&actions({kind:'skill',value:config.snippets[i],index:i},()=>change({snippets:config.snippets.filter((_,n)=>n!==i)}))}
                {!manual&&!conflict&&<button className="secondary" disabled={!on} aria-pressed={!hidden} onClick={()=>change({hiddenSkills:toggle(config.hiddenSkills??[],s.name)})}>{hidden?text('已隐藏','Hidden'):text('目录可见','Listed')}</button>}
                <button className="secondary" disabled={conflict} onClick={()=>'body'in s?view(String(s.body)):void detail(s.name)}>{t('preview')}</button>
                <button className="secondary" disabled={!on||!insert||dirty||conflict} onClick={()=>insert?.(s.name)}>{t('insert')}</button>
                <Switch label={`${text('启用技能','Enable skill')} ${s.name}`} on={on} change={()=>change({disabledSkills:toggle(config.disabledSkills,s.name)})}/>
              </Row>
            })}
          </>}
          {section==='mcp'&&<>
            <p>{text('保存与启用不启动程序。测试和调用可能执行本地代码，远程服务会收到相应数据。只添加可信目标。','Saving never starts a program. Tests and calls may execute local code or send data to the selected service. Only add trusted targets.')}</p>
            {!canTest&&<p className="waiting">{text('测试与认证需可信项目、--tools 及启用 wb_mcp。','Testing and login require a trusted project, --tools and wb_mcp.')}</p>}
            {add(text('添加 MCP 服务','Add MCP server'),{kind:'server',index:-1,value:emptyServer()})}
            {servers.map((s,i)=>{
              const blocked=!canTest||!s.enabled||dirty||!!s.project&&s.project!==project.id,logged=state.signedIn?.includes(s.name)
              const pending=state.pendingLogins?.find(task=>task.name===s.name)
              const source=s.project?(s.project===project.id?project.name:text('其他项目','Other project')):text('全局','Global')
              return <Row key={i} title={s.name} note={`${source} · ${s.transport} · ${s.target}${s.oauth?' · OAuth '+s.oauth:''}`}>
                {s.oauth&&(pending?<button className="secondary" disabled={blocked} onClick={()=>{remember(pending.id);authorize({...pending,revision:state.revision})}}>{text('继续登录','Resume sign-in')}</button>:
                  <button className="secondary" disabled={blocked} onClick={()=>ask({action:logged?'logout':'login',server:s})}>{logged?text('退出登录','Sign out'):text('登录','Sign in')}</button>)}
                <button className="secondary" disabled={blocked||!!s.oauth&&!logged} onClick={()=>ask({action:'probe',server:s})}>{t('connect')}</button>
                {i<config.servers.length?<>{actions({kind:'server',value:s,index:i},()=>change({servers:config.servers.filter((_,n)=>n!==i)}))}
                <Switch label={`${text('启用服务','Enable server')} ${s.name}`} on={s.enabled} change={()=>change({servers:changeAt(config.servers,i,{enabled:!s.enabled})})}/></>:<small>{t('packs')}</small>}
              </Row>
            })}
            {!!state.externalServers?.length&&<><h3>{text('Pi 已配置 · 仅列名称，不继承命令或凭据','Pi · names only; no commands or credentials inherited')}</h3>
              {state.externalServers.map(s=><Row key={s.source+':'+s.name} title={s.name} note={sourceLabel(s.source)+' · mcp.json'}>{text('未接入','Not imported')}</Row>)}</>}
          </>}
          </>}
        </fieldset>}
      </div>
      {error&&<div role="alert" className="notice">{show(error)}</div>}{notice&&<div role="status" className="settings-notice">
        {notice==='saved'?t('saved')+(data.demo?' · '+t('demo'):''):show(notice)}</div>}
      {login?<div className="setting-confirm"><strong>OAuth · {login.name}</strong>{login.url&&<a href={login.url} rel="noreferrer noopener" target="_blank">{text('打开授权页面','Open authorization page')} · {new URL(login.url).origin}</a>}
        <button className="secondary" disabled={busy} onClick={()=>{authorize(undefined);reload(n=>n+1)}}>{t('reload')}</button>
        <button className="secondary" disabled={busy} onClick={cancelLogin}>{t('cancel')}</button></div>:
      confirm?<div className="setting-confirm"><strong>{typeof confirm==='string'?text('放弃未保存的修改？','Discard unsaved changes?'):confirm.action==='gateway'?text('发送一次固定测试消息，可能产生费用。','Send one fixed test message? Charges may apply.'):confirm.action==='probe'?text(`确认在 ${project.name} 启动并枚举工具？`,`Start and list tools in ${project.name}?`):confirm.action==='login'?text('开始 OAuth 注册与登录？','Start OAuth registration and sign-in?'):text('移除工作台本机令牌？','Remove the local token?')}</strong>
        {typeof confirm==='object'&&<pre dir="ltr">{JSON.stringify(confirm,null,2)}</pre>}
        <div className="setting-actions"><button className="secondary" onClick={()=>ask(undefined)}>{t('cancel')}</button><button className="primary" onClick={()=>typeof confirm==='string'?abandon():void run(confirm)}>{typeof confirm==='string'?t('discard'):confirm.action==='probe'||confirm.action==='gateway'?text('确认测试一次','Test once'):text('确认','Confirm')}</button></div></div>:
      <footer><button className="chip" disabled={busy} onClick={()=>dirty?ask('reload'):abandon()}><RefreshCw size={13}/>{t('reload')}</button>
        <small>{busy?'…':dirty?t('unsaved'):data.demo?t('demo'):'Pi Workbench'}</small>
        <button disabled={busy||!draft||!!editor||paused} className="primary" onClick={save}>{t('save')}</button></footer>}
      </div>
    </div>
  </Modal>
}
