import {useState} from 'react'
import type {Gateway,Preferences,ResourcePack,ServerSpec,SkillText} from '../../../packages/protocol'
import {useText} from './locale'
import {pair,UiError,type Feedback} from './feedback'

export type Edit={index:number}&({kind:'skill';value:SkillText}|{kind:'server';value:ServerSpec}|{kind:'gateway';value:Gateway}|{kind:'pack';value:ResourcePack})
export const emptyServer=():ServerSpec=>({name:'',target:'',transport:'stdio',enabled:false,args:[]})
export const emptyGateway=():Gateway=>({name:'',api:'openai-completions',baseUrl:'',models:[{id:'',contextWindow:128000,maxTokens:4096,reasoning:false}]})
const example:ResourcePack={name:'notes',version:'1.0',enabled:false,skills:[{name:'summarize',description:'Summarize notes',body:'Summarize the task in three points.'}],servers:[]}
export const emptyPack=()=>example
const format=(pairs?:Record<string,string>)=>Object.entries(pairs??{}).map(([key,value])=>`${key}=${value}`).join('\n')
/** 变量逐行编辑。保留值中的等号，拒绝空名、重复行和半成品，避免把错误配置保存成另一个有效目标。 */
function parse(raw:string){
  if(!raw.trim())return
  const pairs=raw.trim().split('\n').map(line=>{
    const i=line.indexOf('=');if(i<=0)throw new UiError('请按 KEY=value 格式逐行填写。','Use KEY=value, one entry per line.')
    return [line.slice(0,i).trim(),line.slice(i+1)]
  })
  if(new Set(pairs.map(([k])=>k)).size!==pairs.length)throw new UiError('字段名重复。','Duplicate key.')
  return Object.fromEntries(pairs)
}
/** 插件仅接受声明式清单。草案可能被预览，在进入 React 之前也要校验可渲染字段，服务器另做完整校验。 */
export function manifest(raw:string):ResourcePack {
  const invalid=():never=>{throw new UiError('插件清单无效，请检查名称、版本和资源字段。','Invalid plugin manifest. Check the name, version and resource fields.')}
  if(raw.length>196608)invalid()
  const p=JSON.parse(raw) as ResourcePack
  if(!p||typeof p.name!=='string'||typeof p.version!=='string'||!Array.isArray(p.skills)||!Array.isArray(p.servers)||
    p.skills.length>100||p.servers.length>32||!p.skills.length&&!p.servers.length||
    Object.keys(p).some(k=>!['name','version','skills','servers','enabled'].includes(k)))invalid()
  const skills=p.skills.map(s=>{
    if(!s||[s.name,s.body,s.description].some(x=>typeof x!=='string')||Object.keys(s).some(k=>!['name','description','body'].includes(k)))invalid()
    return {name:s.name,description:s.description,body:s.body}
  })
  const servers=p.servers.map(s=>{
    if(!s||[s.name,s.target,s.transport].some(x=>typeof x!=='string')||typeof s.enabled!=='boolean'||!Array.isArray(s.args)||s.args.some(a=>typeof a!=='string'))invalid()
    const item:ServerSpec={name:s.name,target:s.target,transport:s.transport,args:s.args.slice(),enabled:s.enabled}
    for(const [key,v] of Object.entries(s)){
      if(Object.hasOwn(item,key))continue
      if(key==='headers'||key==='variables'){
        if(!v||typeof v!=='object'||Array.isArray(v)||Object.values(v).some(entry=>typeof entry!=='string'))invalid()
        item[key]=Object.fromEntries(Object.entries(v))
      }else if(['cwd','project','oauth','bearerEnv','metadataBase','issuerOrigin'].includes(key)&&typeof v==='string')Object.assign(item,{[key]:v})
      else invalid()
    }
    return item
  })
  // 资源只能提供声明，不能伪造列表索引、编辑权限或来源；安装与更新都要求重新启用。
  return {name:p.name,version:p.version,skills,servers,enabled:false}
}
function replace<T>(items:T[]|undefined,index:number,value:T){const next=[...items??[]];if(index<0)next.push(value);else next[index]=value;return next}

/** 编辑器本地保留尚未通过语法校验的输入；切换传输方式清空另一种协议的变量、地址及认证。 */
export function Editor({initial,config,apply,cancel,project,installed}:{initial:Edit;config:Preferences;apply:(patch:Partial<Preferences>)=>void;cancel:()=>void;project:string;installed:{name:string}[]}) {
  const {t,text,show}=useText()
  const [data,set]=useState(initial),[error,fail]=useState<Feedback>('')
  const [raw,write]=useState(()=>initial.kind==='pack'?JSON.stringify(initial.value,null,2):initial.kind==='server'?format(initial.value.variables??initial.value.headers):'')
  const server=data.kind==='server'?data.value:undefined,g=data.kind==='gateway'?data.value:undefined,s=data.kind==='skill'?data.value:undefined
  function patch(value:Partial<ServerSpec>){if(data.kind==='server')set({...data,value:{...data.value,...value}})}
  function gateway(value:Partial<Gateway>){if(data.kind==='gateway')set({...data,value:{...data.value,...value}})}
  function skill(value:Partial<SkillText>){if(data.kind==='skill')set({...data,value:{...data.value,...value}})}
  function submit(){
    const i=data.index
    try {
      if(data.kind!=='pack'&&!data.value.name.trim())return fail(pair('请填写名称','Name required'))
      if(server){
        if(!server.target.trim())return fail(pair('请填写目标地址','Target required'))
        const extra=parse(raw)
        apply({servers:replace(config.servers,i,{...server,...(server.transport==='stdio'?{variables:extra}:{headers:extra})})})
      }else if(g)apply({gateways:replace(config.gateways,i,g)})
      else if(s){
        const names=[...installed,...config.snippets.filter((_,n)=>n!==i),...config.packs?.flatMap(p=>p.skills)??[]]
        if(s.name.length>64||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s.name)||names.some(n=>n.name===s.name))return fail(pair('名称重复或格式无效，请更换名称。','Duplicate or invalid skill name.'))
        if(!s.description.trim()||!s.body.trim())return fail(pair('请填写描述与正文。','Enter a description and skill body.'))
        apply({snippets:replace(config.snippets,i,s)})
      }else apply({packs:replace(config.packs,i,manifest(raw))})
    }catch(e){
      // JSON 解析器可能把原始输入片段带入异常。只展示固定说明，保留用户正在修改的内容。
      if(e instanceof UiError)fail(pair(e.zh,e.en))
      else fail(e instanceof SyntaxError?pair('JSON 格式无效。','Invalid JSON.'):pair('请检查资源内容。','Check the resource fields.'))
    }
  }
  const name=text('名称','Name')
  return <div className="settings-form">
    {data.kind!=='pack'&&<label>{name}<input aria-label={name} name="name" dir="ltr" readOnly={data.index>=0&&data.kind==='skill'} value={data.value.name} onChange={e=>{const name=e.target.value;skill({name});gateway({name});patch({name})}}/></label>}
    {s&&<>
      <label>{text('描述','Description')}<input name="description" value={s.description} maxLength={240} onChange={e=>skill({description:e.target.value})}/></label>
      <label>{text('技能正文','Skill body')}<textarea name="body" rows={8} value={s.body} maxLength={16000} onChange={e=>skill({body:e.target.value})}/></label>
      <small>{text('名称为小写字母、数字与连字符。手动调用会将全文发送给模型。','Use lowercase letters, digits and hyphens. Invoking sends the body to the model.')}</small>
    </>}
    {server&&<>
      <label>{text('传输方式','Transport')}<select name="transport" value={server.transport} onChange={e=>{write('');set({kind:'server',index:data.index,value:{...emptyServer(),name:server.name,project:server.project,transport:e.target.value as ServerSpec['transport']}})}}><option value="stdio">stdio</option><option value="http">Streamable HTTP</option></select></label>
      <label>{server.transport==='stdio'?text('可执行文件绝对路径','Absolute executable path'):'HTTPS / http://127.0.0.1:…'}<input dir="ltr" name="target" autoComplete="off" value={server.target} onChange={e=>patch({target:e.target.value})}/></label>
      {server.transport==='stdio'?<>
        <label>{text('参数，每行一个','Arguments, one per line')}<textarea dir="ltr" name="args" rows={3} value={server.args.join('\n')} onChange={e=>patch({args:e.target.value?e.target.value.split('\n'):[]})}/></label>
        <label>{text('工作目录（项目内相对路径）','Working directory (project relative)')}<input dir="ltr" name="cwd" value={server.cwd??''} onChange={e=>patch({cwd:e.target.value||undefined})}/></label>
      </>:<>
        <label>{text('认证','Authentication')}<select name="auth" value={server.oauth??(server.bearerEnv!==undefined?'bearer':'none')} onChange={e=>{
          const v=e.target.value;patch({bearerEnv:v==='bearer'?'':undefined,oauth:v==='none'||v==='bearer'?undefined:v as ServerSpec['oauth'],metadataBase:undefined,issuerOrigin:undefined})
        }}><option value="none">—</option><option value="bearer">{text('Bearer · 环境变量','Bearer · Environment')}</option>{['auto','dcr','cimd'].map(k=><option key={k} value={k}>OAuth · {k.toUpperCase()}</option>)}</select></label>
        {server.bearerEnv!==undefined&&<label>{text('Bearer 环境变量','Bearer environment variable')}<input dir="ltr" name="bearerEnv" placeholder="PW_MCP_TOKEN" value={server.bearerEnv} onChange={e=>patch({bearerEnv:e.target.value})}/></label>}
        {server.oauth&&<><label>{text('额外授权服务器源（可选）','Additional issuer origin (optional)')}<input dir="ltr" name="issuerOrigin" placeholder="https://auth.example.org" value={server.issuerOrigin??''} onChange={e=>patch({issuerOrigin:e.target.value||undefined})}/></label>
          {server.oauth!=='dcr'&&<label>CIMD · {text('自有客户端元数据目录','Own client metadata directory')}<input dir="ltr" name="metadataBase" value={server.metadataBase??''} onChange={e=>patch({metadataBase:e.target.value||undefined})}/></label>}</>}
      </>}
      <label>{server.transport==='stdio'?text('环境变量','Environment'):text('请求头','Headers')}<textarea dir="ltr" name="pairs" rows={3} autoComplete="off" value={raw} placeholder={'KEY=value\nOTHER=$PW_MCP_NAME'} onChange={e=>write(e.target.value)}/></label>
      <small>{text('普通值按明文保存。敏感字段只填 $PW_MCP_…，透传示例：TOKEN=$PW_MCP_TOKEN。不要粘贴密钥。','Literal values are stored as text. Use TOKEN=$PW_MCP_TOKEN for secrets. Never paste credentials.')}</small>
      <label>{text('作用范围','Scope')}<select name="project" value={server.project??''} onChange={e=>patch({project:e.target.value||undefined})}><option value="">{text('所有可信项目','All trusted projects')}</option><option value={project}>{text('仅当前项目','Current project only')}</option>{server.project&&server.project!==project&&<option value={server.project}>{text('其他项目','Other project')}</option>}</select></label>
      <label><input type="checkbox" name="enabled" checked={server.enabled} onChange={e=>patch({enabled:e.target.checked})}/>{t('available')} MCP</label>
    </>}
    {g&&<>
      <label>API<select name="api" value={g.api} onChange={e=>gateway({api:e.target.value as Gateway['api']})}>{['openai-completions','openai-responses','anthropic-messages'].map(a=><option key={a}>{a}</option>)}</select></label>
      <label>{text('基础 URL','Base URL')}<input dir="ltr" name="baseUrl" value={g.baseUrl} placeholder="https://example.org/v1" onChange={e=>gateway({baseUrl:e.target.value})}/></label>
      <label>{text('API 密钥环境变量','API key environment variable')}<input dir="ltr" name="keyEnv" placeholder="PW_MODEL_KEY" value={g.keyEnv??''} onChange={e=>gateway({keyEnv:e.target.value||undefined})}/></label>
      <small>{text('名称用小写字母、数字或连字符。只填专用变量名，不填写密钥；仅本地回环允许留空。','Lowercase ID. Enter the variable name, never the key. Only loopback may omit it.')}</small>
      {g.models.map((m,i)=>{
        const edit=(part:Partial<typeof m>)=>gateway({models:replace(g.models,i,{...m,...part})})
        return <div className="model-fields" key={i}><label>{text('模型 ID','Model ID')}<input name="modelId" value={m.id} onChange={e=>edit({id:e.target.value})}/></label>
          {(['contextWindow','maxTokens'] as const).map(k=><label key={k}>{k==='contextWindow'?text('上下文上限','Context window'):text('输出上限','Max output tokens')}<input name={k} type="number" value={m[k]||''} onChange={e=>edit({[k]:Number(e.target.value)})}/></label>)}
          <label><input type="checkbox" checked={m.reasoning} onChange={e=>edit({reasoning:e.target.checked})}/>{text('支持推理','Reasoning')}</label>
          {g.models.length>1&&<button className="secondary" onClick={()=>gateway({models:g.models.filter((_,n)=>n!==i)})}>− {text('模型','Model')}</button>}</div>
      })}
      <button className="secondary" onClick={()=>gateway({models:[...g.models,emptyGateway().models[0]]})}>+ {text('模型','Model')}</button>
    </>}
    {data.kind==='pack'&&<><label>{text('插件清单 · JSON','Plugin manifest · JSON')}<textarea name="manifest" dir="ltr" rows={14} value={raw} spellCheck={false} onChange={e=>write(e.target.value)}/></label>
      <small>{text('仅支持文本技能和 MCP 声明。首次安装和更新后默认关闭，核对命令后手动启用。','Only declarative skills and MCP. Review and enable after installation or update.')}</small></>}
    {error&&<p role="alert">{show(error)}</p>}
    <div className="setting-actions"><button className="secondary" onClick={cancel}>{t('cancel')}</button><button className="primary" onClick={submit}>{t('saveDraft')}</button></div>
  </div>
}
