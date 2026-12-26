import { createLocalBashOperations } from '@earendil-works/pi-coding-agent'
import { StringDecoder } from 'node:string_decoder'
import { stripVTControlCharacters } from 'node:util'
import { UserError, type Turn } from './workbench'
import { commandEnvironment } from './environment'

/**
 * 仅执行工作台用户主动输入、经过审批的单次非交互命令。直接调用本地 Pi shell 后端，
 * 不创建模型会话、不把输出写进模型上下文。最多展示 64 KiB，超限后继续消费输出以免阻塞进程。
 * 退出码由 SDK 提供；超时、取消、非零退出均不能被显示为成功。
 */
export async function localCommand(cwd:string, turn:Turn) {
  const {signal,append}=turn
  const args={command:turn.input.text,timeout:120}
  if (!await turn.approve?.('终端 · bash',JSON.stringify(args,null,2),signal)) {
    throw new UserError('命令未获批准，未执行。')
  }
  signal.throwIfAborted()
  const decoder=new StringDecoder('utf8')
  let remaining=64*1024, truncated=false
  const write=(chunk:string)=>append('output',stripVTControlCharacters(chunk).replace(/\r(?!\n)/g,'\n'))
  let code:number|null
  try {
    const result=await createLocalBashOperations().exec(args.command,cwd,{
      // 不接受 SDK 默认的完整环境，手工命令不应继承模型和 MCP 连接使用的专用凭据。
      signal,timeout:args.timeout,env:commandEnvironment(process.env),
      onData(data) {
        if (signal.aborted) return
        if (data.length>remaining) truncated=true
        if (remaining<=0) return
        const bytes=data.subarray(0,remaining)
        remaining-=bytes.length
        write(decoder.write(bytes))
      },
    })
    code=result.exitCode
  } catch {
    signal.throwIfAborted()
    throw new UserError('命令启动失败或超过 120 秒，请检查本地 Shell 与命令。')
  } finally {
    write(decoder.end())
    if(truncated)append('notice','仅展示前 64 KiB 输出。',{kind:'problem'})
  }
  signal.throwIfAborted()
  if (code!==0) throw new UserError(code===null?'命令异常结束':{exit:code})
  append('status','退出码 0',{kind:'exit',code:0})
}
