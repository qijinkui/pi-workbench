import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import type {AlertEvent,InterfaceOptions,Snapshot} from '../../../packages/protocol'
import {detect,type Key,type Locale} from './locale'
import {api} from './state'

/** 主输入与侧聊使用相同修饰键规则。Alt 只反转投递方式，不取消多行保护；组合输入交由浏览器处理。 */
export function sends(event:{key:string;shiftKey:boolean;ctrlKey:boolean;metaKey:boolean;nativeEvent:{isComposing:boolean;keyCode:number}},text:string,key:InterfaceOptions['sendKey']) {
  if(event.key!=='Enter'||event.shiftKey||event.nativeEvent.isComposing||event.nativeEvent.keyCode===229)return false
  return event.metaKey||event.ctrlKey||key==='enter'||(key==='multiline'&&!text.includes('\n'))
}
/** 写入根节点使 Radix Portal、主区和工作区一致。未设置的字体恢复系统栈，字体名不插入样式表。 */
export function useAppearance(ui:InterfaceOptions) {
  const locale=detect(ui.language,navigator.languages)
  useLayoutEffect(()=>{
    const root=document.documentElement
    root.lang=locale;root.dir=locale==='ar'?'rtl':'ltr'
    // 原生端只接收已生效的语言枚举；不传用户草稿、配置正文，也不因流式快照重建菜单。
    const bridge=(window as Window & {webkit?:{messageHandlers?:{workbenchLanguage?:{postMessage:(value:Locale)=>void}}}}).webkit?.messageHandlers?.workbenchLanguage
    bridge?.postMessage(locale)
  },[locale])
  useLayoutEffect(()=>{
    const root=document.documentElement
    // 跟随系统时，系统切换明暗不一定触发 React 更新；显式主题则不订阅系统变化。
    const media=matchMedia('(prefers-color-scheme: dark)')
    const paint=()=>{
      const dark=ui.theme==='dark'||ui.theme==='system'&&media.matches
      root.dataset.palette=dark&&ui.darkPalette!=='same'?ui.darkPalette:ui.palette
    }
    Object.assign(root.dataset,{theme:ui.theme,motion:ui.reducedMotion?'reduce':'normal'})
    paint();if(ui.theme==='system')media.addEventListener('change',paint)
    const font=(s:string)=>s?s.split(',').map(n=>`"${n.trim()}"`).join(',')+',':''
    const style={ui:font(ui.uiFont)+'-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif',mono:font(ui.codeFont)+'ui-monospace,SFMono-Regular,Menlo,monospace',
      'ui-weight':ui.uiWeight,'code-weight':ui.codeWeight,'ui-size':ui.uiSize+'px','chat-size':ui.chatSize+'px','code-size':ui.codeSize+'px','chat-width':ui.width+'px'}
    for(const [key,value] of Object.entries(style))root.style.setProperty('--'+key,String(value))
    return ()=>media.removeEventListener('change',paint)
  },[ui])
}

type Kind='completion'|'attention'|'failed'|'test'
type Bridge={postMessage:(kind:{kind:Kind;language:string}|'request'|'status')=>Promise<string>}
const native=()=>(window as Window & {webkit?:{messageHandlers?:{workbenchAlerts?:Bridge}}}).webkit?.messageHandlers?.workbenchAlerts
/** 仅由用户显式点击请求系统许可。无 API、拒绝、未决定与已允许分开显示，不自动弹权限框。 */
export async function permission(request=false) {
  try {
    const bridge=native()
    if(bridge)return await bridge.postMessage(request?'request':'status')
    if(!('Notification'in window))return 'unsupported'
    return request?await Notification.requestPermission():Notification.permission
  }catch{return 'unavailable'}
}
export async function systemAlert(kind:Kind,message:string) {
  try {
    const bridge=native()
    if(bridge)return await bridge.postMessage({kind,language:document.documentElement.lang})
    if(await permission()!=='granted')return 'denied'
    const notification=new Notification('Pi Workbench',{body:message,silent:true})
    window.setTimeout(()=>notification.close(),12000)
    return 'submitted'
  }catch{return 'unavailable'}
}
/** 失败也归入完成；后台模式不打扰正在查看的用户。只发送固定文案，不发送会话标题、文件名或审批正文。 */
export function alertKind(event:AlertEvent,ui:InterfaceOptions,focused:boolean) {
  const mode=ui[event.kind]
  if(event.expires<=Date.now()||mode==='never'||mode==='background'&&focused)return
  return event.failed?'failed':event.kind
}
/** 只由主 App 消费全实例的增量，不因切换线程、侧聊订阅或页面重载重复提醒。 */
export function useAlerts(state:Snapshot,ui:InterfaceOptions,t:(key:Key)=>string) {
  const cursor=useRef(state.alerts?.at(-1)?.seq??0)
  const [last,set]=useState<{kind:Key;thread:string;seq:number}>()
  const latest=useRef(t)
  useLayoutEffect(()=>{latest.current=t},[t])
  useEffect(()=>{
    for(const event of state.alerts??[]){
      if(event.seq<=cursor.current)continue
      cursor.current=event.seq
      const kind=alertKind(event,ui,!document.hidden&&document.hasFocus())
      if(!kind)continue
      set({kind,thread:event.thread,seq:event.seq})
      // 确认系统已有权限再领取，避免未授权页面抢占另一个页面的提醒。丢包不重放，页内提示仍可用。
      if(ui.systemAlerts)void permission().then(async access=>{
        if(access==='granted'&&(await api<{claimed:boolean}>('alert',{seq:event.seq})).claimed&&event.expires>Date.now())await systemAlert(kind,latest.current(kind))
      }).catch(()=>{})
    }
  },[state.alerts,ui,t])
  useEffect(()=>{if(last){const timer=window.setTimeout(()=>set(undefined),8000);return ()=>window.clearTimeout(timer)}},[last])
  return {last:last&&state.alerts?.some(e=>e.seq===last.seq)?{...last,label:t(last.kind)}:undefined,clear:()=>set(undefined)}
}
