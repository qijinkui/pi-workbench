import {stripVTControlCharacters} from 'node:util'
import type {Execution} from '../../packages/protocol'

/** 只解析本地 SDK 的结构化结果，不把模型回答、报错文本、MCP 数据或标准输出当作退出码。 */
export function evidence(name:string,result:{isError?:boolean;structuredContent?:unknown}):Execution {
  if(name!=='bash')return {state:result.isError?'failed':'ok'}
  const data=result.structuredContent as {exit_code?:unknown;output?:unknown;truncated?:unknown}|undefined
  const exit=data?.exit_code
  if(typeof exit!=='number'||!Number.isSafeInteger(exit))return {state:result.isError?'failed':'unknown'}
  const receipt:Execution={state:exit===0&&!result.isError?'ok':'failed',exit}
  // 输出可能包括凭据、临时文件名和堆栈。只识别唯一一组 Node TAP/spec 汇总，数字也仅作附加参考。
  if(!data?.truncated&&typeof data?.output==='string'&&data.output.length<=128*1024){
    const lines=stripVTControlCharacters(data.output).split(/\r?\n/)
    const counts=new Map<string,number|undefined>()
    for(const line of lines){
      const hit=line.match(/^(?:#|ℹ) (pass|fail|tests) (\d{1,8})$/)
      if(hit)counts.set(hit[1],counts.has(hit[1])?undefined:Number(hit[2]))
    }
    const pass=counts.get('pass'),fail=counts.get('fail'),tests=counts.get('tests')
    if(pass!==undefined&&fail!==undefined&&tests!==undefined&&tests>=pass+fail)receipt.tests={pass,fail}
  }
  return receipt
}
