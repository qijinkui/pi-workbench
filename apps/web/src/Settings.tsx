import { useEffect, useState, type ReactNode } from 'react'
import { Blocks, Bot, Check, CirclePlus, Folder, Laptop, Moon, Pencil, Plug, RefreshCw, Search, Settings2, Shield, Star, Sun, Trash2 } from 'lucide-react'
import { levels, type Level, type Management, type Preferences, type Project, type ServerSpec, type Snapshot } from '../../../packages/protocol'
import { Modal } from './components'
import { levelsCN } from './Composer'
import { api } from './state'

const themes={system:['跟随系统',Laptop],light:['浅色',Sun],dark:['深色',Moon]} as const
const sections={general:['通用',Settings2],models:['模型',Bot],mcp:['MCP 服务',Plug],skills:['Skills 技能',Blocks],permissions:['同步与权限',Shield]} as const
export type Section=keyof typeof sections
interface Props {
  data:Snapshot;project:Project;initial:Section;close:()=>void;refresh:()=>void;insert?:(name:string)=>void;pick?:()=>void
  theme:keyof typeof themes;chooseTheme:(name:keyof typeof themes)=>void;reset:()=>void;shortcut:'steer'|'followUp';setShortcut:(mode:'steer'|'followUp')=>void
}
const emptyServer=():ServerSpec=>({name:'',target:'',transport:'stdio',enabled:false,args:[]})
const emptySkill=()=>({name:'',description:'',body:''})
type Editor={index:number;kind:'server';value:ServerSpec}|{index:number;kind:'skill';value:ReturnType<typeof emptySkill>}
const toggle=(items:string[],name:string)=>items.includes(name)?items.filter(item=>item!==name):[...items,name]

/** 使用受控开关，避免列表过滤、异步刷新或同名模型复用上一个条目的勾选状态。 */
function Switch({label,on,change}:{label:string;on:boolean;change:()=>void}) {
  return <button className="switch" role="switch" aria-label={label} aria-checked={on} onClick={change}><span/></button>
}
function Row({title,note,children}:{title:string;note?:string;children:ReactNode}) {
  return <div className="setting-row"><div><strong>{title}</strong>{note && <small>{note}</small>}</div><div className="setting-actions">{children}</div></div>
}

/**
 * 设置只读工作台管理接口，不显示 Pi 认证内容。通用偏好即时生效；模型、MCP 和技能共享版本化草案。
 * 未保存的编辑不允许测试或插入。保存失败保留草案，冲突必须显式放弃并重载，不能覆盖其他窗口。
 */
export function Settings({initial,close,data,project,refresh,insert,pick,theme,chooseTheme,reset,shortcut,setShortcut}:Props) {
  const [section,select]=useState<Section>(initial)
  const [state,set]=useState<Management>()
  const [draft,edit]=useState<Preferences>()
  const [editor,form]=useState<Editor>()
  const [query,search]=useState('')
  const [busy,wait]=useState(false)
  const [error,fail]=useState(''),[notice,tell]=useState('')
  const [confirm,ask]=useState<'close'|'reload'|ServerSpec>()
  const [generation,reload]=useState(0)
  const endpoint='settings/'+encodeURIComponent(project.id)
  const config=draft??state?.config
  const dirty=!!draft||!!editor
  const managed=section!=='general' && section!=='permissions'
  const matches=(s:string)=>s.toLowerCase().includes(query.trim().toLowerCase())
  useEffect(()=>{
    const controller=new AbortController()
    set(undefined);fail('');tell('')
    api<Management>(endpoint,undefined,controller.signal).then(result=>{if(!controller.signal.aborted)set(result)})
      .catch(e=>{if(!controller.signal.aborted)fail(e.message)})
    return ()=>controller.abort()
  },[endpoint,generation])
  function change(update:Partial<Preferences>) {
    if (!config || busy) return
    edit({...config,...update});fail('');tell('')
  }
  function navigate(to:Section) {select(to);search('');tell('')}
  function abandon(action:'close'|'reload') {
    ask(undefined)
    if (action==='close') {close();return}
    form(undefined);edit(undefined);reload(v=>v+1)
  }
  // 测试使用服务端已保存的定义，不把表单中的临时命令作为执行请求。超时、丢包均不自动重试。
  async function test(s:ServerSpec) {
    if (!state || dirty || busy) return
    wait(true);ask(undefined);fail('');tell('')
    try {
      const r=await api<{count:number;tools:string[]}>(`mcp/${encodeURIComponent(project.id)}`,{name:s.name,revision:state.revision,confirm:true})
      tell(`${s.name} · 连接成功，${r.count} 个工具${r.tools.length?'：'+r.tools.join('、'):''}`)
    } catch(e) {fail((e as Error).message)} finally {wait(false)}
  }
  async function save() {
    if (!state || !draft || busy || editor) return
    wait(true);fail('');tell('')
    try {
      const next=await api<Management>(endpoint,{revision:state.revision,config:draft})
      set(next);edit(undefined);tell(data.demo?'演示设置已更新，仅本进程有效。':'设置已保存。新选择对后续请求生效。');refresh()
    } catch(e) {fail((e as Error).message+'。若连接中断，请重新载入核对保存结果。')} finally {wait(false)}
  }
  /** 表单先加入本地草案；统一保存时由服务端复核名称、授权、档位和版本。 */
  function apply() {
    if (!config || !editor) return
    const {index,value}=editor
    if (!value.name.trim()) {fail('请填写名称');return}
    if (editor.kind==='skill') {
      const snippets=[...config.snippets],skill=editor.value
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(skill.name)||!skill.description.trim()||!skill.body.trim()) {fail('请填写名称（小写字母、数字或连字符）、描述和正文');return}
      if (index<0) snippets.push(skill);else snippets[index]=skill
      change({snippets})
    } else {
      const servers=[...config.servers],s=editor.value
      if (!s.target.trim()) {fail('请填写服务地址或可执行文件路径');return}
      if (index<0) servers.push(s);else servers[index]=s
      change({servers})
    }
    form(undefined);search('')
  }
  const filter=(placeholder:string)=><div className="search"><Search size={15}/><input value={query} placeholder={placeholder} aria-label={placeholder} onChange={e=>search(e.target.value)}/></div>
  const servers=config?.servers??[]
  const skills=[...state?.skills??[],...config?.snippets.map((s,index)=>({...s,source:'自建',index}))??[]]
  const canTest=data.coding && !project.discovered && !data.demo
  const catalog=state?.catalog??[]
  function dismiss() {
    if (busy) return
    if (confirm) ask(undefined)
    else if (dirty) ask('close')
    else close()
  }
  return <Modal title="设置" close={dismiss} wide>
    <div className="settings">
      <nav aria-label="设置分类">{(Object.keys(sections) as Section[]).map(k=>{
        const [title,Icon]=sections[k]
        return <button key={k} data-section={k} className={section===k?'active':''} aria-current={section===k?'page':undefined}
          disabled={busy||!!editor||!!confirm} onClick={()=>navigate(k)}><Icon size={16}/>{title}</button>
      })}</nav>
      <div className="settings-pane"><div className="settings-body" key={section}>
        <h2>{sections[section][0]}</h2>
        {section==='general' && <>
          <h3>外观</h3><div className="themes">{(Object.keys(themes) as (keyof typeof themes)[]).map(k=>{
            const [title,Icon]=themes[k];return <button key={k} aria-pressed={theme===k} className={theme===k?'active':''} onClick={()=>chooseTheme(k)}><Icon size={15}/>{title}{theme===k && <Check size={13}/>}</button>
          })}</div>
          <h3>任务运行中按 Enter</h3><div className="themes">{(['steer','followUp'] as const).map(mode=><button key={mode} aria-pressed={shortcut===mode} className={shortcut===mode?'active':''} onClick={()=>setShortcut(mode)}>{mode==='steer'?'Steer · 引导':'Follow-up · 排队'}{shortcut===mode&&<Check size={13}/>}</button>)}</div>
          <p>Alt + Enter 使用另一种方式，Shift + Enter 换行。Steer 保留当前轮的权限和审批；Follow-up 仅在成功后开始新的对话轮次。</p>
          <Row title="布局" note="⌘B 侧边栏 · ⌘J 右侧工作区"><button className="secondary" onClick={reset}>恢复侧边栏宽度</button></Row>
          <Row title="Pi Workbench 0.4.0" note={data.demo?'离线演示 · 设置不写入磁盘':'本机 Pi · 工作台设置不修改 Pi 全局偏好'}><button className="secondary" onClick={()=>navigate('permissions')}>查看权限</button></Row>
        </>}
        {section==='permissions' && <>
          <Row title={project.name} note={data.demo?'离线演示':project.discovered?'自动发现 · 只同步已保存的消息':'限定工作区'}>{pick && <button className="secondary" onClick={pick}><Folder size={15}/>打开项目</button>}</Row>
          <p>{data.threads.filter(t=>!t.terminal).length} 个会话 · {data.models.length} 个启用模型 · {data.projects.length} 个项目</p>
          <Row title="Pi Web 状态" note={data.sync?.bridge==='connected'?`已连接 · ${data.threads.filter(t=>t.external).length} 个外部活跃 · ${data.sync.unmatched??0} 个未匹配`:'未连接，外部运行状态未知'}>只读</Row>
          <Row title="项目文件与 Git" note="首次续聊外部记录时派生，不改写来源。">{project.discovered?'未授权':'可预览'}</Row>
          <Row title="编码工具与 MCP" note="只在可信项目开启 --tools 后可用，仍需逐次审批。">{canTest?'逐次审批':data.demo?'模拟':'未授权'}</Row>
          <Row title="本地终端" note="独立于模型，需要 --terminal。">{data.threads.some(t=>t.project===project.id&&t.terminal)?'逐次审批':'未授权'}</Row>
          <Row title="项目指令" note="仅通过 --resources 加载，不执行项目扩展脚本。">{project.instructions?'已加载':'未加载'}</Row>
        </>}
        {managed && !config && !error && <p>正在读取工作台配置…</p>}
        {config && state && <fieldset disabled={busy||!!confirm}>
          {section==='models' && <>
            <p>{catalog.length} 个模型 · {new Set(catalog.map(m=>m.provider)).size} 个供应商。星标指定新对话默认模型。登录和凭据仍由 Pi 管理。</p>
            {filter('搜索模型或供应商')}
            {config.defaultModel && <Row title="新对话默认模型" note={config.defaultModel}><button className="secondary" onClick={()=>change({defaultModel:undefined})}>跟随 Pi</button></Row>}
            {catalog.filter(m=>matches(m.id)).map(m=>{
              const on=!config.disabledModels.includes(m.id),selected=m.id===config.defaultModel
              return <Row key={m.id} title={m.name} note={`${m.provider}${m.context?' · '+m.context.toLocaleString()+' 上下文':''}`}>
                <button className="icon" aria-label={`设为默认 ${m.id}`} aria-pressed={selected} disabled={!on} onClick={()=>change({defaultModel:selected?undefined:m.id})}><Star size={15} fill={selected?'currentColor':'none'}/></button>
                <select aria-label={`${m.id} 思考深度`} disabled={!on} value={config.depths[m.id]??''} onChange={e=>{
                  const depths={...config.depths};if(e.target.value) depths[m.id]=e.target.value as Level;else delete depths[m.id];change({depths})
                }}><option value="">默认 · {levelsCN[m.preferred??'medium']}</option>{(m.levels??levels).map(l=><option value={l} key={l}>{levelsCN[l]}</option>)}</select>
                <Switch label={`启用 ${m.id}`} on={on} change={()=>change({disabledModels:toggle(config.disabledModels,m.id),...(selected?{defaultModel:undefined}:{})})}/>
              </Row>
            })}
            {!catalog.some(m=>matches(m.id)) && <p>{catalog.length?'没有匹配的模型':'未发现已授权模型，请在 Pi 登录后同步。'}</p>}
          </>}
          {section==='skills' && !editor && <>
            <p>{project.name} · {project.instructions?'已加载项目指令':'未加载项目指令'}。用户技能可手动插入，项目技能需授权 --resources。停用按技能名对所有工作区生效。</p>
            <div className="settings-toolbar">{filter('搜索技能')}<button className="secondary" onClick={()=>form({kind:'skill',index:-1,value:emptySkill()})}><CirclePlus size={15}/>新建技能</button></div>
            {skills.filter(s=>matches(s.name+' '+s.description)).map(s=>{
              const on=!config.disabledSkills.includes(s.name),i='index' in s?Number(s.index):-1
              return <Row key={s.source+':'+s.name} title={s.name} note={s.source+' · '+s.description}>
                {i>=0 && <><button className="icon" aria-label={`编辑 ${s.name}`} onClick={()=>form({kind:'skill',index:i,value:config.snippets[i]})}><Pencil size={14}/></button>
                  <button className="icon" aria-label={`删除 ${s.name}`} onClick={()=>change({snippets:config.snippets.filter((_,n)=>n!==i)})}><Trash2 size={14}/></button></>}
                <button className="secondary" disabled={!on||!insert||dirty} onClick={()=>insert?.(s.name)}>插入</button>
                <Switch label={`启用技能 ${s.name}`} on={on} change={()=>change({disabledSkills:toggle(config.disabledSkills,s.name)})}/>
              </Row>
            })}
            {!skills.some(s=>matches(s.name+' '+s.description)) && <p>没有匹配的技能。可以新建工作台专用的文本技能。</p>}
          </>}
          {section==='mcp' && !editor && <>
            <p>只管理工作台自己的服务。保存与启用不启动程序。测试和调用可能执行本地代码，请只添加可信服务，不要在参数中填写密钥。</p>
            {!canTest && <p className="waiting">连接测试和模型调用需在可信项目开启编码工具。当前只可管理配置。</p>}
            <button className="secondary" onClick={()=>form({kind:'server',index:-1,value:emptyServer()})}><CirclePlus size={15}/>添加 MCP 服务</button>
            {servers.map((s,i)=><Row key={i} title={s.name} note={`${s.transport} · ${s.target}`}>
              <button className="secondary" disabled={!canTest||!s.enabled||dirty} onClick={()=>ask(s)}>测试连接</button>
              <button className="icon" aria-label={`编辑 ${s.name}`} onClick={()=>form({kind:'server',value:s,index:i})}><Pencil size={14}/></button>
              <button className="icon" aria-label={`删除 ${s.name}`} onClick={()=>change({servers:servers.filter((_,n)=>n!==i)})}><Trash2 size={14}/></button>
              <Switch label={`启用服务 ${s.name}`} on={s.enabled} change={()=>change({servers:servers.map((v,n)=>i===n?{...v,enabled:!v.enabled}:v)})}/>
            </Row>)}
            {!servers.length && <p>尚未添加服务。支持 stdio 与本机 Streamable HTTP。</p>}
            {!!state.externalServers?.length && <><h3>Pi 已配置 · 只读</h3>
              <p>仅展示名称，不继承命令或凭据。要在工作台使用，请手动添加可信服务。</p>
              {state.externalServers.map(s=><Row key={s.source+':'+s.name} title={s.name} note={s.source+' · mcp.json'}>未接入</Row>)}</>}
          </>}
          {editor && <div className="settings-form">
            <label>名称<input aria-label="名称" value={editor.value.name} readOnly={editor.index>=0 && editor.kind==='skill'} placeholder={editor.kind==='skill'?'review-orders':'local-tools'}
              onChange={e=>form(editor.kind==='skill'?{...editor,value:{...editor.value,name:e.target.value}}:{...editor,value:{...editor.value,name:e.target.value}})}/></label>
            {editor.kind==='skill'?<>
              <label>描述<input value={editor.value.description} maxLength={240} onChange={e=>form({...editor,value:{...editor.value,description:e.target.value}})}/></label>
              <label>技能正文<textarea rows={8} value={editor.value.body} maxLength={16000} onChange={e=>form({...editor,value:{...editor.value,body:e.target.value}})}/></label>
              <small>手动插入后，正文会随请求发送给选中的模型。不要包含凭据。</small>
            </>:<>
              <label>传输方式<select value={editor.value.transport} onChange={e=>form({...editor,value:{...editor.value,transport:e.target.value as ServerSpec['transport'],target:'',args:[]}})}><option value="stdio">stdio</option><option value="http">Streamable HTTP</option></select></label>
              <label>{editor.value.transport==='stdio'?'可执行文件绝对路径':'本机 HTTP 地址'}<input placeholder={editor.value.transport==='stdio'?'/absolute/path/to/program':'http://127.0.0.1:8080/mcp'} value={editor.value.target} onChange={e=>form({...editor,value:{...editor.value,target:e.target.value}})}/></label>
              {editor.value.transport==='stdio' && <label>参数，每行一个<textarea rows={4} value={editor.value.args.join('\n')} onChange={e=>form({...editor,value:{...editor.value,args:e.target.value?e.target.value.split('\n'):[]}})}/></label>}
              <Row title="启用" note="保存不会启动服务。"><Switch label="启用 MCP" on={editor.value.enabled} change={()=>form({...editor,value:{...editor.value,enabled:!editor.value.enabled}})}/></Row>
            </>}
            <div className="setting-actions"><button className="secondary" onClick={()=>{form(undefined);fail('')}}>取消编辑</button><button className="primary" onClick={apply}>加入草案</button></div>
          </div>}
        </fieldset>}
      </div>
      {error && <div role="alert" className="notice">{error}</div>}{notice && <div role="status" className="settings-notice">{notice}</div>}
      {confirm?<div className="setting-confirm"><strong>{typeof confirm==='string'?'放弃未保存的修改？':`确认在 ${project.name} 启动并枚举工具？`}</strong>
        {typeof confirm==='object' && <pre>{JSON.stringify(confirm,null,2)}</pre>}
        <div className="setting-actions"><button className="secondary" onClick={()=>ask(undefined)}>取消</button><button className="primary" onClick={()=>typeof confirm==='string'?abandon(confirm):void test(confirm)}>{typeof confirm==='string'?'放弃修改':'确认测试一次'}</button></div></div>:
      (managed||dirty) && <footer><button className="chip" disabled={busy} onClick={()=>dirty?ask('reload'):abandon('reload')}><RefreshCw size={13}/>重新载入</button>
        <small>{busy?'处理中…':dirty?'未保存':data.demo?'仅演示':'仅工作台'}</small>
        <button disabled={busy||!draft||!!editor} className="primary" onClick={save}>保存设置</button></footer>}
      </div>
    </div>
  </Modal>
}
