import {useState} from 'react'
import {FolderOpen,ShieldCheck} from 'lucide-react'
import {Modal} from './components'
import {Copy} from './Copy'
import {useText} from './locale'

/** Web 只能生成由用户检查并在终端主动执行的命令，不通过 HTTP 参数给运行实例增加目录或权限。 */
export function launchCommand(path:string,tools:boolean,terminal:boolean,resources:boolean,untracked=false){
  if(!path.startsWith('/')||path.length>2048||/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029]/u.test(path))return ''
  const quoted=`'${path.replaceAll("'","'\\''")}'`
  return ['corepack pnpm start --workspace',quoted,'--history',tools&&'--tools',terminal&&'--terminal',resources&&'--resources',untracked&&'--untracked','--port 0'].filter(Boolean).join(' ')
}

/** 新实例与当前项目互不授权。原生入口只请求无参数的系统选择器，不接受网页提供的路径。 */
export function ProjectGuide({close,choose}:{close:()=>void;choose?:()=>void}){
  const {text}=useText(),[path,set]=useState(''),[tools,code]=useState(false),[terminal,shell]=useState(false),[resources,load]=useState(false)
  const [untracked,preview]=useState(false)
  const command=launchCommand(path,tools,terminal,resources,untracked)
  return <Modal title={text('打开可信项目','Open a trusted project')} close={close}><div className="project-guide">
    <p>{text('发现会话不等于授权。新项目在独立实例中打开，原窗口的草稿和任务不受影响。','Finding chats grants no access. Open a separate instance to keep current drafts and tasks intact.')}</p>
    {choose?<><p>{text('选择目录时勾选所需权限。需要修改代码时，请勾选「启用逐次审批的编码工具」，再从输入框选择「编码 · 逐次审批」。','Select the folder and permissions. To edit code, enable coding tools, then select Coding · Ask each time in the composer.')}</p>
      <button className="primary" type="button" onClick={()=>{close();choose()}}><FolderOpen size={15}/>{text('在新窗口选择目录','Choose folder in new window')}</button></>:<>
      <label>{text('项目绝对路径','Absolute project path')}<input data-initial-focus dir="ltr" placeholder="/Users/…/project" autoComplete="off" spellCheck={false} value={path} onChange={e=>set(e.target.value)}/></label>
      <small>{text('默认可查看 Git、跟踪文件和项目历史。以下权限按需勾选。','Includes Git, tracked files and project history. Choose any extra access below.')}</small>
      <label><input type="checkbox" checked={tools} onChange={e=>code(e.target.checked)}/>{text('编码工具 · 逐次审批','Coding tools · approve each action')}</label>
      <label><input type="checkbox" checked={terminal} onChange={e=>shell(e.target.checked)}/>{text('本地终端 · 逐次审批','Local terminal · approve each command')}</label>
      <label><input type="checkbox" checked={resources} onChange={e=>load(e.target.checked)}/>{text('项目技能和指令 · 内容可发送给模型','Skills and instructions · may be sent to model')}</label>
      <label><input type="checkbox" checked={untracked} onChange={e=>preview(e.target.checked)}/>{text('在变更中逐个预览未跟踪文本文件','Preview individual untracked text files in Changes')}</label>
      {(tools||terminal)&&<small className="red">{text('获批命令以你的系统身份运行，不是沙箱。','Approved commands run as you, outside a sandbox.')}</small>}
      {path&&!command&&<small className="red">{text('请输入不含控制符的绝对路径。','Enter an absolute path without control characters.')}</small>}
      {command&&<><div className="command-preview"><code dir="ltr">{command}</code><Copy value={command} label={text('复制启动命令','Copy launch command')}/></div>
        <small>{text('在 pi-workbench 仓库根目录的终端执行，再打开输出的新地址。完成后用 Ctrl+C 关闭。','Run in a terminal at the pi-workbench repository root. Open the new URL it prints. Stop with Ctrl+C.')}</small></>}
    </>}
    <small><ShieldCheck size={14}/>{text('只选择可信目录。不要在多个实例中同时修改同一个项目。','Choose trusted folders only. Do not edit one project in multiple instances at once.')}</small>
  </div></Modal>
}
