import {isValidElement,type ReactNode} from 'react'
import {CornerDownLeft,Quote} from 'lucide-react'
import type {Message} from '../../../packages/protocol'
import {Copy} from './Copy'
import {useText} from './locale'

/** 编辑/引用只是把原文放回草稿，不能重跑旧命令、自动发送、接管工具权限或改写旧对话。 */
export function reusable(message:Message):string|undefined {
  const {role,text,display}=message
  if(role==='user')return text
  if(role==='assistant')return text.split('\n').map(s=>`> ${s}`).join('\n')+'\n\n'
  if(role==='notice'&&(display?.kind==='steer'||display?.kind==='followUp')&&display.start>0&&display.start<text.length)return text.slice(display.start)
}

/** 操作条在正文之外，不参与 Markdown、复制原文或下一次模型上下文。侧聊没有主输入目标，只允许复制。 */
export function MessageActions({message,insert}:{message:Message;insert?:(value:string)=>void}){
  const {text}=useText(),quote=message.role==='assistant',unsent=message.role==='notice'
  const label=quote?text('引用到输入框','Quote in composer'):text('放回输入框','Use in composer')
  const value=unsent?reusable(message):message.text
  if(!value)return null
  return <div className="message-actions"><Copy value={value} label={quote?text('复制回复原文','Copy original reply'):text('复制消息','Copy message')}/>
    {insert&&<button type="button" className={unsent?'chip':'icon'} title={label} aria-label={label} onClick={()=>insert(reusable(message)!)}>
      {quote?<Quote size={14}/>:<CornerDownLeft size={14}/>}{unsent&&label}</button>}
  </div>
}

/** Markdown 代码块只复制纯文本，不解析 HTML，不把工具栏和语言标签混入内容。 */
export function CodeBlock({children}:{children?:ReactNode}){
  const {text}=useText()
  if(!isValidElement<{children?:ReactNode;className?:string}>(children)||typeof children.props.children!=='string')return <pre>{children}</pre>
  const {children:value,className}=children.props
  return <div className="code-block"><div><small>{className?.match(/language-([\w.+#-]+)/)?.[1]??text('代码','Code')}</small>
    <Copy value={value} label={text('复制代码','Copy code')}/></div><pre>{children}</pre></div>
}
