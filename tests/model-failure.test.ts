import {it,expect} from 'vitest'
import {SessionManager} from '@earendil-works/pi-coding-agent'
import {classify,modelOutcomes,problems,rememberIssue,type ModelIssue} from '../apps/server/model-failure'
import {line} from '../apps/web/src/feedback'

/** 仅使用合成错误。状态码和 SDK 传输错误进入分类器，响应片段、凭据和主机不能变成翻译参数。 */
it('区分连接建立、响应等待、认证、限流、额度、上下文和服务故障，仅输出白名单',()=>{
  const privateText='private-upstream.invalid/sensitive-317'
  const cases:[unknown,number|undefined,ModelIssue][]=[
    [`fetch failed (Connect Timeout Error (attempted address: ${privateText}:443, timeout: 10000ms), UND_ERR_CONNECT_TIMEOUT)`,undefined,'connectTimeout'],
    [new Error('fetch failed',{cause:{code:'UND_ERR_CONNECT_TIMEOUT'}}),undefined,'connectTimeout'],
    ['fetch failed: self signed certificate',undefined,'certificate'],['ENOTFOUND',undefined,'network'],
    ['Connection error: ECONNREFUSED',undefined,'network'],['Codex SSE response headers timed out after 4000ms',undefined,'timeout'],
    ['proxy response (407) !== 200 when HTTP Tunneling',undefined,'proxy'],['unknown',407,'proxy'],
    ['Failed to extract accountId from token',undefined,'auth'],['No API key for provider',undefined,'auth'],
    ['usage limit',401,'auth'],['invalid_api_key',403,'forbidden'],['HTTP 429 Too Many Requests',undefined,'rate'],
    ['You have hit your ChatGPT usage limit',429,'rate'],['usage_limit_reached',429,'quota'],
    ['insufficient_quota',429,'quota'],['too many requests',503,'unavailable'],['context_length_exceeded',400,'context'],
    ['Opaque upstream error',undefined,'incomplete'],['ID 401 bytes',undefined,'incomplete'],[{},undefined,'incomplete'],
    ['x'.repeat(4100)+' unauthorized',undefined,'incomplete'],
  ]
  for(const [error,status,expected] of cases){
    const value=typeof error==='string'?`${error} ${privateText}`:error
    const issue=classify(value,status);expect(issue).toBe(expected)
    const row={text:problems[issue],role:'notice' as const,display:{kind:'problem' as const}}
    const en=line(row,(_,alt)=>alt)
    expect(en).not.toMatch(/\p{Script=Han}|sensitive-317/u);expect(row.text).not.toContain(privateText)
    expect(line({...row,role:'user'},(_,alt)=>alt)).toBe(row.text)
  }
})

/** 不依赖真实 HOME，直接用 SDK 的活动分支、context_edit 与自定义条目验证重建规则。 */
function sample(){
  const session=SessionManager.inMemory('/tmp')
  const user=()=>session.appendMessage({role:'user',content:'question',timestamp:1})
  const reply=(stopReason:'stop'|'aborted'|'error'|'length',errorMessage?:string)=>session.appendMessage({
    role:'assistant',content:[],model:'mock',provider:'mock',api:'openai-completions',timestamp:2,stopReason,errorMessage,
    usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},
  })
  return {session,user,reply,result:()=>modelOutcomes(session)}
}

it('每轮只保留最终失败，前一次重试、成功后的诊断和已隐藏的分支都不标红',()=>{
  const {session,user,reply,result}=sample()
  user();reply('error','401');reply('stop','fetch failed');expect(result().phase).toBe('done')
  expect(result().notices.size).toBe(0)
  const bad=reply('error','UND_ERR_CONNECT_TIMEOUT');session.appendCustomEntry('extension','private')
  expect([...result().notices]).toEqual([[bad,'connectTimeout']]);expect(result().phase).toBe('failed')
  user();const cut=reply('length');expect([...result().notices]).toEqual([[bad,'connectTimeout'],[cut,'length']])
  user();const good=reply('stop');expect(result().phase).toBe('done');expect(result().notices.size).toBe(2)
  reply('error');session.branch(good);session.appendContextEdit(bad,null)
  expect([...result().notices]).toEqual([[cut,'length']]);expect(result().phase).toBe('done')
  session.appendCompaction('summary',good,10);expect(result().notices.size).toBe(0)
})

/** 恢复失败只有独立终态；清除历史、切换输入、隐藏输入或后续成功时都不能重新暴露已隐藏回答。 */
it('压缩未恢复时只补本次输入的失败，标记不覆盖成功，不跨段也不进入模型上下文',()=>{
  const {session,user,reply,result}=sample()
  const first=user(),bad=reply('error','context_length_exceeded')
  session.appendContextEdit(bad,null);expect(result().phase).toBe('done')
  rememberIssue(session,'context',null)
  const marker=session.getLeafId()!
  expect([...result().notices]).toEqual([[marker,'context']]);expect(result().phase).toBe('failed')
  expect(JSON.stringify(session.buildSessionContext())).not.toMatch(/model-failure-v1|context_length_exceeded/)
  reply('stop');session.appendCustomEntry('pi-workbench:model-failure-v1',{input:first,issue:'auth'})
  expect(result().phase).toBe('done');expect(result().notices.size).toBe(0)
  const next=user();session.appendCustomEntry('pi-workbench:model-failure-v1',{input:first,issue:'auth'})
  session.appendCustomEntry('pi-workbench:model-failure-v1',{input:next,issue:'constructor'})
  expect(result().phase).toBe('done')
  session.branch(marker);session.appendContextEdit(first,null);expect(result().notices.size).toBe(0)
  session.branch(next);rememberIssue(session,'network',marker);expect([...result().notices.values()]).toEqual(['network'])
})

it('历史停止不报网络错误；非主动中断及补充的安全分类不进模型上下文',()=>{
  const {session,user,reply,result}=sample()
  const first=user(),abort=reply('aborted','fetch failed');expect(result().phase).toBe('stopped');expect(result().notices.size).toBe(0)
  rememberIssue(session,'interrupted',abort);expect(session.getLeafId()).toBe(abort)
  rememberIssue(session,'interrupted',first);expect(result().phase).toBe('failed')
  expect(result().notices.get(abort)).toBe('interrupted')
  user();const denied=reply('error','opaque');rememberIssue(session,'forbidden',abort)
  expect(result().notices.get(denied)).toBe('forbidden')
  expect(JSON.stringify(session.buildSessionContext())).not.toMatch(/forbidden|interrupted|model-failure-v1/)
  session.appendContextEdit(denied,null);expect(result().notices.has(denied)).toBe(false)
  const unknown=reply('error','opaque');session.appendCustomEntry('pi-workbench:model-failure-v1','constructor')
  expect(result().notices.get(unknown)).toBe('incomplete')
})
