import {randomUUID} from 'node:crypto'
import {setTimeout as pause} from 'node:timers/promises'
import {renderToStaticMarkup} from 'react-dom/server'
import {expect,it} from 'vitest'
import {defaults,type Message,type Metrics,type Prompt,type Thread} from '../packages/protocol'
import {reasons} from '../packages/protocol/feedback'
import {server} from '../apps/server/http'
import {demoDriver} from '../apps/server/demo'
import {Workbench} from '../apps/server/workbench'
import {detect,Interface,messages} from '../apps/web/src/locale'
import {failure,heading,line,responseError,syncWarning} from '../apps/web/src/feedback'
import {Approval} from '../apps/web/src/Approval'
import {Terminal} from '../apps/web/src/Terminal'
import {notificationStatus,Options} from '../apps/web/src/Options'
import manifest from '../package.json' with {type:'json'}
import {summary} from '../apps/web/src/Usage'

const zh=messages(defaults,['en']),en=messages({...defaults,language:'en'},['zh-CN'])
const input:Prompt={project:'atlas',model:'GPT-5.4',level:'medium',access:'chat',text:'设置'}

/** 桌面包以根清单定版，设置页切换语言、演示或正常模式时必须展示相同版本。 */
it('设置中显示本次构建版本，不能沿用上一版标签',()=>{
  for(const ui of [zh.ui,en.ui])for(const demo of [false,true]){
    const config={ui,disabledModels:[],disabledSkills:[],depths:{},servers:[],snippets:[]}
    const html=renderToStaticMarkup(<Interface.Provider value={ui}>
      <Options section="general" config={config} change={()=>{}} reset={()=>{}} demo={demo}/>
    </Interface.Provider>)
    expect(html.includes(`Pi Workbench ${manifest.version} ·`)).toBe(true)
  }
})

/** 解析按浏览器顺序，显式选项优先；脚本子标签不能误用地区前缀判断。 */
it('自动模式选择首个支持的语种，固定语种不随系统改变',()=>{
  expect(detect('system',['fr','zh-Hans-HK','en'])).toBe('zh-CN')
  expect(detect('system',['zh-Mong-CN'])).toBe('zh-CN')
  expect(detect('system',['zh-mo','en'])).toBe('zh-TW')
  expect(detect('system',['ar-SA','zh'])).toBe('ar')
  expect(detect('system',[])).toBe('en')
  expect(detect('en',['zh-CN'])).toBe('en')
  expect(detect('zh-CN',['en'])).toBe('zh-CN')
})

/** 类型约束保证公开错误全都有译文；显式语言不能被系统语言反向覆盖。 */
it('每条公开错误能来回切换，不修改未知错误或把异常原文当成系统提示',()=>{
  for(const [key,value] of Object.entries(reasons)){
    const pending=failure(responseError(key))
    expect(en.show(pending)).toBe(value);expect(value).not.toMatch(/\p{Script=Han}/u)
    expect(zh.show(pending)).toBe(key)
  }
  expect(en.show(failure(responseError('constructor')))).toBe('constructor')
  expect(en.show(failure(new Error('private stack')))).not.toContain('private')
  expect(notificationStatus('submitted',zh.text)).toBe('已提交给系统')
  expect(notificationStatus('denied',en.text)).toBe('Not allowed')
  expect(messages({...defaults,language:'system'},['zh-Hant-HK']).t('save')).toBe('儲存設定')
})

/** 工作台与 API 保持原兼容文本。相同 HTTP 状态的不同原因仍可区分，500 不包含底层异常。 */
it('HTTP 409 区分实例过期和设置冲突；服务异常只显示脱敏说明',async()=>{
  const driver=demoDriver();driver.files=async()=>{throw new Error('private-path')}
  const app=await server(driver,false),origin=await app.listen({host:'127.0.0.1',port:0})
  try {
    const {instance}=await (await fetch(origin+'/api/state',{headers:{'x-workbench':'1'}})).json()
    const request=async(path:string,id:string,body?:unknown)=>{
      const response=await fetch(origin+'/api/'+path,{method:body?'POST':'GET',body:JSON.stringify(body),
        headers:{origin,'x-workbench':'1','x-workbench-instance':id,'content-type':'application/json'}})
      const data=await response.json();expect(Object.keys(data)).toEqual(['error'])
      return [response.status,en.show(failure(responseError(data.error)))]
    }
    expect(await request('state',randomUUID())).toEqual([409,'Workbench restarted. Reload the page and verify the project.'])
    expect(await request('settings/atlas',instance,{revision:'stale',config:driver.management!.read('atlas').config})).toEqual([409,'Settings changed in another window. Reload before saving.'])
    expect(await request('files/atlas',instance)).toEqual([500,'Local request failed. Check your workspace and Pi configuration.'])
  }finally{await app.close()}
})

it('多类同步警告可组合，真实标题与系统占位即使同名也有区别',()=>{
  const sync={scope:'all' as const,bridge:'unavailable' as const,skipped:2,issue:'Pi 设置读取失败，已暂停同步和发送。' as const,warning:'兼容文本'}
  expect(syncWarning(sync,en.text)).toMatch(/2 chat.*Sync and sending are paused/)
  expect(syncWarning(sync,zh.text)).toBe('兼容文本')
  const thread={id:'a',project:'atlas',title:'Pi 会话',phase:'done' as const,updated:0}
  expect(heading(thread,en.text)).toBe(thread.title);expect(heading({...thread,untitled:true},en.text)).toBe('Pi chat')
  expect(heading({...thread,terminal:true},en.text)).toBe('Local terminal')
})

it('过程摘要保留数值、单复数、时长和未知费用语义',()=>{
  const m:Metrics={messages:1,calls:3,durationMs:92100,cost:0.0321,totalCost:0.0425,input:1,output:2,cacheRead:0,cacheWrite:0,span:3,answer:true}
  expect(summary(m,zh.text)).toBe('1 条消息 · 3 次工具调用 · 用时 1 分 32 秒 · $0.0321')
  expect(summary(m,en.text)).toBe('1 message · 3 tool calls · took 1m 32s · $0.0321')
  expect(summary({...m,messages:0,calls:0,cost:0,durationMs:undefined},en.text)).toBe('View usage')
})

/** 保持同一个运行轮次、审批票据和请求键。只翻译未交付模板，绝不重发 Steer 或排队输入。 */
it('在审批期间切换语言，随后取消，未送内容与原始参数逐字保留',async()=>{
  const driver=demoDriver(),bench=new Workbench(driver,()=>{})
  const body='  未交付的引导：\n  设置 · Files $& <script>\n',params=JSON.stringify({body})
  let calls=0
  driver.run=async turn=>{
    calls++;turn.onSteer?.(async()=>{})
    await turn.approve!('read',params,turn.signal)
  }
  try {
    const id=bench.start({...input,access:'coding'});await pause(0)
    const before=bench.snapshot(id).selected!,after=before.runId!
    expect(before.approval?.params).toBe(params)
    for(const delivery of ['steer','followUp'] as const){
      const request={...input,text:body,thread:id,after,delivery,requestId:randomUUID()}
      bench.start(request);bench.start(request)
    }
    const manager=driver.management!,state=manager.read('atlas')
    manager.save('atlas',state.revision,{...state.config,ui:en.ui});await bench.refresh(true)
    const english=bench.snapshot(id)
    expect(english.ui?.language).toBe('en');expect(english.selected).toMatchObject({runId:after,approval:before.approval,steering:body,followUps:[body]})
    bench.stop(id,after);await bench.close()
    const rows=bench.snapshot(id).selected!.messages
    expect(rows.slice(1).map(m=>m.display)).toEqual([{kind:'steer',start:'未交付的引导：'.length},{kind:'followUp',start:'未执行的追加消息：'.length}])
    expect(line({role:'notice',text:body,display:{kind:'steer',start:body.length+1}},en.text)).toBe(body)
    expect(rows.map(m=>line(m,en.text))).toEqual(['设置','Undelivered steer: '+body,'Unsent follow-up: '+body])
    expect(rows.map(m=>line(m,zh.text))).toEqual(rows.map(m=>m.text));expect(calls).toBe(1)
  }finally{await bench.close()}
})

/** 使用真实 React 组件渲染，防止 HTML 注入或同形的命令输出被误翻译。 */
it('终端与审批只翻译产品控件，不翻译命令、输出或历史正文',()=>{
  const text='退出码 7',messages:Message[]=[{role:'user',text},{role:'output',text},{role:'notice',text,display:{kind:'exit',code:7}}]
  const thread:Thread={id:'term',terminal:true,title:'本地终端',phase:'running',waiting:true,project:'atlas',updated:0,offset:0,messages,
    approval:{id:'id',name:'终端 · bash',params:'<script>设置</script>',expires:Date.now()+120000}}
  const render=(ui:typeof defaults)=>renderToStaticMarkup(<Interface.Provider value={ui}>
    <Terminal thread={thread} refresh={()=>{}} stop={()=>{}}/><Approval thread={thread} refresh={()=>{}} demo={false}/>
  </Interface.Provider>)
  const html=render(en.ui)
  expect(html.match(/退出码 7/g)).toHaveLength(2);expect(html).toContain('Exit code 7')
  expect(html).toContain('Waiting for approval');expect(html).toContain('Allow this Terminal · bash operation?')
  expect(html).toContain('&lt;script&gt;设置&lt;/script&gt;');expect(html).not.toContain('<script>')
  expect(render(zh.ui)).toContain('等待确认')
  for(const role of ['user','assistant','output','tool','notice'] as const)expect(line({role,text:'会话不存在'},en.text)).toBe('会话不存在')
  expect(line({role:'notice',text:'会话不存在',display:{kind:'problem'}},en.text)).toBe('Chat not found.')
})
