import {describe,expect,it,vi} from 'vitest'
import {setTimeout as pause} from 'node:timers/promises'
import {defaults,languages,palettes,type ServerSpec} from '../packages/protocol'
import {PreferenceStore,activeServers} from '../apps/server/preferences'
import {parseServer,parseGateway,parseInterface} from '../apps/server/validation'
import {gatewayId} from '../apps/server/gateways'
import {Workbench} from '../apps/server/workbench'
import {demoDriver} from '../apps/server/demo'
import {server} from '../apps/server/http'
import {detect} from '../apps/web/src/locale'
import {manifest} from '../apps/web/src/Editors'
import {alertKind,sends} from '../apps/web/src/interface'

/** 表单、直接 API 和旧文件共用的边界；每条非法更新都必须在改写原配置前失败。 */
describe('界面偏好',()=>{
  it('自动匹配简繁和浏览器语言顺序，不支持的语言回落英语',()=>{
    expect(detect('system',['fr','zh-Hant-HK','en'])).toBe('zh-TW')
    expect(detect('system',['zh-Hans'])).toBe('zh-CN');expect(detect('system',['ko-KR'])).toBe('ko')
    expect(detect('system',['tr'])).toBe('en')
    for(const language of languages)expect(parseInterface({...defaults,language}).language).toBe(language)
  })
  it('明暗预设独立校验，旧界面配置缺少夜间项时保留原配色',()=>{
    const {darkPalette,...old}=defaults
    expect(parseInterface(old as typeof defaults).darkPalette).toBe('same')
    for(const palette of palettes)expect(parseInterface({...defaults,palette,darkPalette:'pine'})).toMatchObject({palette,darkPalette:'pine'})
  })
  it('区分单行、多行、修饰键和输入法候选确认',()=>{
    const event={key:'Enter',ctrlKey:false,metaKey:false,shiftKey:false,nativeEvent:{isComposing:false,keyCode:13}}
    for(const mode of ['enter','multiline','modifier'] as const){
      expect(sends(event,'test',mode)).toBe(mode!=='modifier')
      expect(sends(event,'a\nb',mode)).toBe(mode==='enter')
      for(const modifier of ['metaKey','ctrlKey'] as const){
        const key={...event,[modifier]:true}
        expect(sends(key,'a\nb',mode)).toBe(true)
        expect(sends({...key,shiftKey:true},'a',mode)).toBe(false)
        for(const nativeEvent of [{isComposing:true,keyCode:13},{isComposing:false,keyCode:229}])expect(sends({...key,nativeEvent},'a',mode)).toBe(false)
      }
    }
  })
  it('非法字号、CSS、通知、语言及未知键不能污染配置和普通快照',()=>{
    const store=new PreferenceStore(),before=store.read()
    for(const part of [{uiSize:NaN},{width:4000},{uiFont:'Arial; color:red'},{codeFont:'url(a)'},{uiWeight:401},{shortcut:'side'},
      {language:'fr'},{darkPalette:'bogus'},{completion:'all'},{extra:'not-visible'},{reducedMotion:1},{theme:'blue'}]){
      expect(()=>store.save(before.revision,{...before.config,ui:{...defaults,...part} as typeof defaults},[],[])).toThrow()
      expect(store.read()).toEqual(before)
    }
  })
  it('完成和审批分别遵循三态；提醒不含命令、消息正文和审批票据',async()=>{
    const driver=demoDriver(),bench=new Workbench(driver,()=>{})
    driver.run=async turn=>{await turn.approve!('name','params-private',turn.signal);throw new Error('internal')}
    const id=bench.start({project:'atlas',model:'GPT-5.4',text:'content-private',access:'coding',level:'medium'})
    try {
      await pause(0);const waiting=bench.snapshot(id).selected!,before=bench.snapshot().alerts!
      expect(before).toEqual([{seq:1,expires:expect.any(Number),thread:id,kind:'attention'}]);expect(alertKind(before[0],defaults,false)).toBeUndefined()
      const ui={...defaults,completion:'always' as const,attention:'background' as const}
      expect(alertKind(before[0],ui,true)).toBeUndefined();expect(alertKind(before[0],ui,false)).toBe('attention')
      expect(bench.claimAlert(1)).toBe(false);driver.ui={...ui,systemAlerts:true}
      expect(bench.claimAlert(1)).toBe(true);expect(bench.claimAlert(1)).toBe(false)
      bench.decide(id,waiting.runId!,waiting.approval!.id,false);await pause(0)
      const after=bench.snapshot().alerts!;expect(after).toEqual([{seq:2,expires:expect.any(Number),thread:id,kind:'completion',failed:true}])
      expect(bench.claimAlert(1)).toBe(false);expect(bench.claimAlert(2)).toBe(true)
      expect(alertKind(after[0],ui,true)).toBe('failed');expect(before).toHaveLength(1);expect(bench.snapshot().alerts).toEqual(after)
    }finally{await bench.close()}
  })
  it('断线跨过一分钟后，旧快照、重连快照与迟到的系统领取均不补发完成提醒',async()=>{
    const driver=demoDriver(),bench=new Workbench(driver,()=>{})
    driver.run=async()=>{};driver.ui={...defaults,systemAlerts:true,completion:'always'}
    const clock=vi.spyOn(Date,'now').mockReturnValue(200000)
    try {
      bench.start({project:'atlas',model:'GPT-5.4',text:'test',access:'chat',level:'medium'})
      await pause(0);const [event]=bench.snapshot().alerts!
      expect(event.expires).toBe(260000)
      clock.mockReturnValue(259999);expect(alertKind(event,driver.ui,false)).toBe('completion')
      clock.mockReturnValue(260000);expect(alertKind(event,driver.ui,false)).toBeUndefined()
      expect(bench.snapshot().alerts).toEqual([]);expect(bench.claimAlert(event.seq)).toBe(false)
    }finally{clock.mockRestore();await bench.close()}
  })
  it('两个打开的客户端并发保存只接受同一版本的一次写入，普通快照不含指令',async()=>{
    const app=await server(demoDriver(),false),origin=await app.listen({host:'127.0.0.1',port:0})
    try{
      const {instance}=await (await fetch(origin+'/api/state',{headers:{'x-workbench':'1'}})).json()
      const headers={origin,'x-workbench':'1','x-workbench-instance':instance,'content-type':'application/json'}
      const send=(path:string,data?:unknown)=>fetch(origin+'/api/'+path,{headers,method:data?'POST':'GET',body:JSON.stringify(data)})
      const {revision,config}=await (await send('settings/atlas')).json()
      const updates=await Promise.all(['dark','light'].map(theme=>send('settings/atlas',{revision,config:{...config,ui:{...defaults,theme},instructions:'private-123'}})))
      expect(updates.map(v=>v.status).sort()).toEqual([200,409])
      const saved=await updates.find(v=>v.ok)!.json(),snapshot=await (await send('state')).json()
      expect(snapshot.ui).toEqual(saved.config.ui);expect(JSON.stringify(snapshot)).not.toContain('private-123')
      for(const path of ['oauth','gateway'])expect((await send(path+'/atlas',{confirm:true})).status).toBe(403)
    }finally{await app.close()}
  })
})

describe('设置执行边界',()=>{
  const web:ServerSpec={name:'test',enabled:true,target:'https://example.org/mcp',transport:'http',args:[]}
  it('HTTPS 可保存但不连接，禁止协议保留头、凭证混用和透传任意进程变量',()=>{
    expect(parseServer(web)).toEqual(web)
    for(const part of [{headers:{Cookie:'value'}},{headers:{'X-Key':'$HOME'}},{bearerEnv:'PATH'},{oauth:'dcr',bearerEnv:'PW_MCP_VALUE'},
      {oauth:'cimd'},{issuerOrigin:'https://example.org'},{oauth:'auto',issuerOrigin:'https://example.org/path'},{headers:{'X-Test':'a','x-test':'b'}},
      {target:'http://example.org/mcp'},{target:'https://u:p@example.org'},{headers:{Authorization:'example'}},{headers:{Host:'x'}},{headers:{'X-Api-Key':'value'}}]){
      expect(()=>parseServer({...web,...part} as ServerSpec)).toThrow()
    }
    const invalidVariables:Record<string,string>[]=[{PATH:'/tmp'},{NODE_OPTIONS:'x'},{X:'!command'},{X:'$TOKEN'}]
    for(const variables of invalidVariables){
      expect(()=>parseServer({...web,transport:'stdio',target:'/bin/echo',variables})).toThrow()
    }
  })
  it('声明式插件不能携带启动钩子、服务重名或绕过项目范围',()=>{
    const store=new PreferenceStore(),{revision,config}=store.read()
    const pack={name:'one',version:'1',enabled:true,skills:[],servers:[{...web,project:'p'}]}
    for(const patch of [{packs:[{...pack,postinstall:'not-run'}]},{packs:[pack],servers:[web]}])expect(()=>store.save(revision,{...config,...patch},[],[])).toThrow()
    const skill={name:'local',body:'body',description:'summary'}
    expect(manifest(JSON.stringify({...pack,skills:[skill]})).enabled).toBe(false)
    for(const invalid of [{...pack,skills:[{...skill,index:0}]},{...pack,servers:[{...web,oauth:{}}]},{...pack,servers:[{...web,headers:{a:{}}}]}]){
      expect(()=>manifest(JSON.stringify(invalid))).toThrow()
      expect(()=>store.save(revision,{...config,packs:[invalid]} as typeof config,[],[])).toThrow()
    }
    for(const field of ['hiddenSkills','disabledTools'])expect(()=>store.save(revision,{...config,[field]:null},[],[])).toThrow()
    store.save(revision,{...config,packs:[pack]},[],[])
    expect(activeServers(store.read().config,'p')).toHaveLength(1);expect(activeServers(store.read().config,'q')).toHaveLength(0)
  })
  it('供应商身份稳定，改址和更换协议必须使旧选择失效，拒绝非专用变量',()=>{
    const gateway={name:'g',baseUrl:'https://example.org/v1',keyEnv:'PW_MODEL_TEST',api:'openai-completions' as const,models:[{id:'a',reasoning:true,contextWindow:8192,maxTokens:200}]}
    for(const contextWindow of [1024,4096])expect(()=>parseGateway({...gateway,models:[{...gateway.models[0],contextWindow}]})).toThrow()
    expect(gatewayId(gateway)).toBe(gatewayId(parseGateway(gateway)))
    expect(gatewayId(gateway)).not.toBe(gatewayId({...gateway,baseUrl:'https://other.example.org'}))
    expect(gatewayId(gateway)).not.toBe(gatewayId({...gateway,api:'openai-responses'}))
    for(const keyEnv of ['HOME','!sample','',undefined])expect(()=>parseGateway({...gateway,keyEnv})).toThrow()
  })
})
