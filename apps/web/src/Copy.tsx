import {useEffect,useRef,useState} from 'react'
import {Check,Copy as Icon} from 'lucide-react'
import {useText} from './locale'
import {Modal} from './components'

/** 只在用户主动点击时复制指定原文，不读取剪贴板；WebKit 或权限限制时退回可手动全选的文本。 */
export function Copy({value,label}:{value:string;label?:string}){
  const {text}=useText(),[copied,mark]=useState(''),[manual,set]=useState('')
  const serial=useRef(0)
  useEffect(()=>()=>{serial.current++},[])
  useEffect(()=>{if(copied){const id=window.setTimeout(()=>mark(''),1700);return ()=>clearTimeout(id)}},[copied])
  const title=copied===value?text('已复制','Copied'):label??text('复制','Copy')
  async function copy(){
    const token=++serial.current
    try{await navigator.clipboard.writeText(value);if(serial.current===token)mark(value)}
    catch{if(serial.current===token)set(value)}
  }
  return <><button type="button" className="icon copy" onClick={()=>void copy()} title={title} aria-label={title} disabled={!value}>
    {copied===value?<Check className="green" size={14}/>:<Icon size={14}/>}</button>
    {manual&&<Modal title={text('手动复制','Copy manually')} close={()=>set('')}><textarea data-initial-focus readOnly aria-label={title} value={manual} style={{height:'30vh'}}/>
      <small>{text('浏览器未允许自动复制，请使用系统复制命令。','Clipboard access unavailable. Use your system copy command.')}</small></Modal>}</>
}
