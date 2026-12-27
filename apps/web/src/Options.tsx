import {useEffect,useState} from 'react'
import {defaults,languages,palettes,workbenchVersion,type InterfaceOptions,type Preferences} from '../../../packages/protocol'
import {languageNames,useText,type Key} from './locale'
import {permission,systemAlert} from './interface'
import type {Translate} from './feedback'

type Panel='general'|'appearance'|'alerts'|'tools'
interface Props {section:Panel;config:Preferences;change:(patch:Partial<Preferences>)=>void;reset:()=>void;demo:boolean}
const groups={general:['language','sendKey','shortcut','spellcheck','showContext','expanded'],appearance:['theme','palette','darkPalette','uiFont','codeFont','uiSize','uiWeight','chatSize','width','codeSize','codeWeight','reducedMotion'],alerts:['attention','completion','systemAlerts']} as const
const modes=['never','background','always'] as const

/** 只描述真实的权限或提交结果，操作系统接收请求不等于横幅已经显示。 */
export function notificationStatus(status:string,text:Translate){
  switch(status){
    case 'granted':return text('已允许','Allowed')
    case 'denied':return text('未获允许','Not allowed')
    case 'default':return text('尚未决定','Not decided')
    case 'unsupported':return text('当前环境不支持','Not supported')
    case 'submitted':return text('已提交给系统','Submitted to system')
    case '…':return status
    default:return text('暂不可用','Unavailable')
  }
}

/** 所有偏好共用同一份版本化草案。恢复默认仅覆盖当前分类，不动供应商、技能和其他页未保存的改动。 */
export function Options({section,config,change,reset,demo}:Props) {
  const {t,text,ui}=useText(),value=config.ui??ui
  const update=(patch:Partial<InterfaceOptions>)=>change({ui:{...value,...patch}})
  const [access,set]=useState('…')
  useEffect(()=>{if(section==='alerts')void permission().then(set)},[section])
  function select<K extends keyof InterfaceOptions & Key>(key:K,items:readonly (InterfaceOptions[K]&string)[],titles?:Record<string,string>) {
    return <label className="setting-row"><strong>{t(key)}</strong><select name={key} value={String(value[key])} onChange={e=>update({[key]:e.target.value})}>
      {items.map(v=><option key={v} value={v}>{titles?.[v]??t(v as Key)}</option>)}</select></label>
  }
  function checkbox(key:'spellcheck'|'expanded'|'showContext'|'reducedMotion'|'systemAlerts') {
    return <div className="setting-row"><strong>{t(key)}</strong><button className="switch" name={key} role="switch" aria-label={t(key)} aria-checked={value[key]} onClick={()=>update({[key]:!value[key]})}><span/></button></div>
  }
  function range(key:'uiSize'|'chatSize'|'codeSize'|'width'|'codeWeight'|'uiWeight',min:number,max:number,step=1) {
    return <label className="setting-row slider"><strong>{t(key)}</strong><input type="range" name={key} min={min} max={max} step={step} value={value[key]} onChange={e=>update({[key]:e.target.valueAsNumber})}/><output>{value[key]}</output></label>
  }
  if(section==='tools')return <>
    <p>{text('工具开关只能缩减编码轮次的权限。启用不会授权项目、启动程序或跳过审批。终端独立管理。','These switches only restrict coding turns. They never grant access or bypass approval. The terminal is independent.')}</p>
    {['read','edit','write','bash','mcp'].map(name=>{
      const disabled=config.disabledTools??[],off=disabled.includes(name)
      return <div className="setting-row" key={name}><code>wb_{name}</code><button className="switch" role="switch" aria-label={name} aria-checked={!off} onClick={()=>change({disabledTools:off?disabled.filter(n=>n!==name):[...disabled,name]})}><span/></button></div>
    })}
    <h3>{text('工作台自定义指令','Workbench instructions')}</h3>
    <div className="settings-form"><textarea aria-label={text('工作台自定义指令','Workbench instructions')} name="instructions" dir="auto" rows={6} maxLength={12000} value={config.instructions??''} onChange={e=>change({instructions:e.target.value})}/></div>
    <small>{text('每次新请求都会把指令发给所选模型，所有项目共用。请勿填写密钥。不修改 AGENTS.md。','Sent with new requests across all projects. Do not include secrets. Does not edit AGENTS.md.')}</small>
  </>
  return <div className="options">
    {section==='general'&&<>
      {select('language',languages,{...languageNames,system:t('system')})}
      {select('sendKey',['enter','modifier','multiline'],{enter:'Enter',modifier:'⌘ / Ctrl + Enter',multiline:t('multiline')})}
      {select('shortcut',['steer','followUp'])}
      <p>{text('Shift + Enter 换行；按住 Alt 反转运行中的投递方式。引导（Steer）延续当前权限，排队（Follow-up）在成功后仅以对话运行。','Shift + Enter inserts a newline. Alt reverses delivery. Steer keeps current permissions; follow-ups run as chat only after success.')}</p>
      {checkbox('spellcheck')}{checkbox('expanded')}{checkbox('showContext')}
      <div className="setting-row"><small>⌘B · ⌘J</small><button className="secondary" onClick={reset}>{text('恢复侧边栏宽度','Reset sidebar width')}</button></div>
      <p>Pi Workbench {workbenchVersion} · {demo?t('demo'):text('保存不改写 Pi 全局偏好','Pi global settings are unchanged')}</p>
    </>}
    {section==='appearance'&&<>
      {select('theme',['system','light','dark'])}{select('palette',palettes)}{select('darkPalette',['same',...palettes])}
      {(['uiFont','codeFont'] as const).map(key=><label key={key} className="setting-row"><strong>{t(key)}</strong><input type="text" name={key} dir="ltr" maxLength={160} placeholder={key==='uiFont'?'Inter, PingFang SC':'Menlo, Monaco'} value={value[key]} onChange={e=>update({[key]:e.target.value})}/></label>)}
      <small>{text('填写本机字体，以逗号分隔；留空恢复系统字体。','Comma-separated local fonts. Leave blank for system defaults.')}</small>
      {range('uiSize',12,20)}{range('uiWeight',100,600,100)}{range('chatSize',12,24)}{range('width',600,2000,4)}{range('codeSize',11,24)}{range('codeWeight',100,600,100)}{checkbox('reducedMotion')}
    </>}
    {section==='alerts'&&<>
      {select('completion',modes)}{select('attention',modes)}{checkbox('systemAlerts')}
      <p>{text('仅本实例的完成、失败和待审批事件。前台或后台由当前窗口焦点判定；关闭页面后不推送。系统通知不含正文，需另外授权。','For this instance only, while the page is open. Background means unfocused. System alerts require permission and never include message content.')}</p>
      <div className="setting-row"><output role="status">{notificationStatus(access,text)}</output><button className="secondary" onClick={()=>void permission(true).then(set)}>{t('request')}</button>
        <button className="secondary" onClick={()=>void systemAlert('test',t('test')).then(set)}>{t('test')}</button></div>
    </>}
    <button className="secondary reset-options" onClick={()=>update(Object.fromEntries(groups[section].map(key=>[key,defaults[key]])))}>{t('reset')}</button>
  </div>
}
