import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {expect,it,vi} from 'vitest'
import {defaults,type Prompt,type Thread} from '../packages/protocol'
import {deliveryState,recallPlan,runKeys,sharesContext} from '../apps/web/src/running'
import {Workbench,type Turn} from '../apps/server/workbench'
import {demoDriver} from '../apps/server/demo'
import {server} from '../apps/server/http'

const input:Prompt={model:'GPT-5.4',level:'medium',access:'chat',project:'atlas',text:'parent'}
const thread:Thread={...input,id:'local',phase:'running',runId:'run',canSteer:true,canSide:true,offset:0,messages:[],title:'test',updated:0}
/** 按钮和键盘的共同准入，不允许缺轮次或外部运行误发。模型不匹配只影响引导。 */
it('运行、停止、换模型、外部与队满各自禁用正确动作',()=>{
  const check=(t:Thread)=>deliveryState(t,t.runId,input.model,input.level,'text')
  for(const state of [check({...thread,runId:undefined}),check({...thread,phase:'stopping'}),deliveryState(thread,'old',input.model,input.level,'text')]){
    expect(state.steer).toBeTruthy();expect(state.followUp).toBeTruthy();expect(state.side).toBeTruthy()
  }
  for(const external of ['running','waiting','subagents'] as const){
    const state=check({...thread,external,phase:'done',revision:'rev',runId:undefined})
    expect(state.external).toBe(true);expect(state.steer).toBeTruthy();expect(state.followUp).toBeTruthy();expect(state.side).toBe('')
  }
  expect(check({...thread,model:'other'})).toMatchObject({mismatch:true,side:'',followUp:'',steer:{en:expect.stringContaining('model')}})
  expect(check({...thread,followUps:Array(8).fill('duplicate')})).toMatchObject({steer:'',side:'',followUp:{zh:expect.stringContaining('已满')}})
  expect(check({...thread,steering:'x',canSteer:false}).steer).toMatchObject({en:expect.stringContaining('pending')})
  expect(deliveryState(thread,'run',input.model,input.level,'  /skill:x').steer).toMatchObject({en:expect.stringContaining('Use Follow-up')})
})

it('新建、重新打开及排队续聊按实际模型确认背景分享，空白侧聊不共享',()=>{
  const side={...thread,side:true,hasBackground:false}
  expect(sharesContext('side',thread,input.model)).toBe(false)
  expect(sharesContext('side',{...thread,external:'running'},input.model)).toBe(true)
  expect(sharesContext('side',thread,'other')).toBe(true)
  for(const mode of ['send','followUp'] as const){
    expect(sharesContext(mode,side,'other')).toBe(true)
    expect(sharesContext(mode,side,input.model)).toBe(false)
    expect(sharesContext(mode,thread,'other')).toBe(false)
  }
  expect(sharesContext('blank',side,'other')).toBe(false)
})

it('快捷键提示随多行、修饰键和默认投递方向切换',()=>{
  expect(runKeys(defaults,'x','steer').aria).toBe('Enter Control+Enter Meta+Enter')
  expect(runKeys({...defaults,sendKey:'modifier'},'x','followUp').aria).toBe('Control+Alt+Enter Meta+Alt+Enter')
  expect(runKeys({...defaults,sendKey:'multiline',shortcut:'followUp'},'a\nb','followUp').aria).toBe('Control+Enter Meta+Enter')
  expect(runKeys({...defaults,shortcut:'followUp'},'x','steer').aria).toMatch(/^Alt\+Enter /)
})

/** 用屏障手动区分已受理、已出队、已交付三个瞬间，避免测试取决于浏览器轮询间隔。 */
it('底层已取走引导时整批撤回失败，不丢 FIFO；更换代次后同文也不能误撤',async()=>{
  const driver=demoDriver(),started=Promise.withResolvers<Turn>()
  let queued=false
  driver.run=async turn=>{
    turn.onSteer?.(async()=>{queued=true},()=>queued)
    started.resolve(turn);await once(turn.signal,'abort')
  }
  const bench=new Workbench(driver,vi.fn()),id=bench.start(input)
  const turn=await started.promise,state=()=>bench.snapshot(id).selected!,run=state().runId!
  try{
    const send=(delivery:'steer'|'followUp')=>bench.start({...input,thread:id,text:'same',delivery,after:run})
    send('steer');const previous=state().queueRevision!;send('followUp')
    const old=state().queueRevision!,key=randomUUID()
    expect(()=>bench.recall(id,run,previous,key)).toThrow('队列已变化')
    queued=false
    expect(()=>bench.recall(id,run,old,key)).toThrow('正在交付')
    expect(bench.receipt(key).id).toBeNull();expect(state()).toMatchObject({steering:'same',followUps:['same']})
    turn.steered?.();expect(()=>bench.recall(id,run,old,key)).toThrow('队列已变化')
    const now=state().queueRevision!
    bench.recall(id,run,now,key);send('followUp');bench.recall(id,run,now,key)
    expect(state().followUps).toEqual(['same']);expect(()=>bench.recall(id,run,now,randomUUID())).toThrow('队列已变化')
    expect(()=>bench.start({...input,requestId:key})).toThrow('更换参数')
    bench.stop(id,run);expect(()=>bench.recall(id,run,state().queueRevision!,randomUUID())).toThrow('轮次')
  }finally{await bench.close()}
  expect(state().messages.map(m=>m.text)).toEqual(['parent','same','未执行的追加消息：same'])
})

it('背景不含流式半条、未提交消息、工具与审批；服务端拒绝跨项目、嵌套、过期和权限升级',async()=>{
  const driver=demoDriver(),turns:Turn[]=[]
  driver.run=async turn=>{turns.push(turn);turn.measure?.({role:'user'});await once(turn.signal,'abort')}
  const bench=new Workbench(driver,vi.fn()),id=bench.start(input)
  const after=bench.snapshot(id).selected!.runId!,q:Prompt={...input,thread:id,after,delivery:'side',requestId:randomUUID(),text:'child'}
  try{
    expect(()=>bench.start(q)).toThrow('发起侧聊');await Promise.resolve()
    const parent=turns[0]
    // 展示提示能把一条回答分成两行，但交付边界由 SDK 决定。完成前不取任一片，完成后要整体取回。
    for(const stopReason of ['length','aborted','error','pending','deferred']){
      parent.append('assistant',`partial-${stopReason}`);parent.measure?.({role:'assistant',stopReason})
    }
    parent.append('assistant','ans');parent.append('notice','steer failed')
    parent.append('assistant','wer');parent.measure?.({role:'assistant',stopReason:'stop'})
    parent.append('tool','private');parent.append('notice','omitted');parent.append('assistant','unfinished')
    expect(()=>bench.start({...q,after:'old'})).toThrow('发起侧聊')
    expect(()=>bench.start({...q,access:'coding'})).toThrow('仅对话')
    expect(()=>bench.start({...q,project:'notes'})).toThrow('项目')
    const child=bench.start(q);expect(bench.start(q)).toBe(child);await Promise.resolve()
    parent.append('assistant','later');parent.measure?.({role:'assistant'})
    expect(bench.background(child)).toEqual({items:[{role:'user',text:'parent'},{role:'assistant',text:'answer'}],omitted:false})
    expect(turns[1].input).toEqual({...input,text:'child'});expect(turns[1].source).toBeUndefined()
    expect(turns[1].background).toEqual(bench.background(child));expect(()=>bench.background(id)).toThrow('不可用')
    const local=bench.snapshot(child).selected!
    expect(local.messages).toEqual([{role:'user',text:'child'}]);expect(local.canSide).toBe(false)
    expect(()=>bench.start({...q,requestId:randomUUID(),thread:child,after:local.runId})).toThrow('发起侧聊')
    expect(()=>bench.start({...input,thread:child,access:'coding'})).toThrow('仅对话')
    bench.stop(id,after);expect(turns[1].signal.aborted).toBe(false)
  }finally{await bench.close()}
})

it('外部活动只能派生已核验的独立背景，取最近完整消息，不使用旧 revision 或伪造 runId',async()=>{
  const driver=demoDriver(),check=vi.fn()
  driver.history=[{...thread,phase:'done',external:'running',runId:undefined,revision:'rev'}]
  driver.verify=check;driver.load=()=>[{role:'user',text:'omit'}, {role:'assistant',text:'x'.repeat(60000)}]
  const bench=new Workbench(driver,vi.fn()),q:Prompt={...input,thread:'local',delivery:'side',revision:'rev'}
  try{
    for(const part of [{revision:'stale'},{after:'fake'},{delivery:'steer' as const,after:'fake'}])expect(()=>bench.start({...q,...part})).toThrow()
    const child=bench.start(q)
    expect(check).toHaveBeenCalledTimes(2);expect(check).toHaveBeenCalledWith('local','rev')
    expect(bench.background(child)).toEqual({omitted:true,items:[{role:'assistant',text:'x'.repeat(60000)}]})
    expect(bench.snapshot('local').selected?.runId).toBeUndefined()
  }finally{await bench.close()}
})

it('逐条取回计入分隔符和原输入的 UTF-16 长度，不为大队列创建不可发送的草稿',()=>{
  const a='a'.repeat(31000),b='🧭'.repeat(15500),queue={steering:'x',followUps:[a,b]}
  expect(recallPlan(queue,'old').fits).toBe(false)
  expect(recallPlan(queue,'old',1)).toEqual({text:b,fits:true})
  expect(recallPlan(queue,'a'.repeat(28998),0).fits).toBe(true)
  expect(recallPlan(queue,'a'.repeat(28999),1).fits).toBe(false)
  expect(recallPlan(queue,'old',2).fits).toBe(false)
  expect(recallPlan(queue,'old','steer')).toEqual({text:'x',fits:true})
})

it('逐条按版本与位置撤回，未选中的引导不触碰 SDK，同键重放不能误删下一条',async()=>{
  const driver=demoDriver(),recall=vi.fn(()=>true),ready=Promise.withResolvers<void>()
  driver.run=async turn=>{
    turn.onSteer?.(async()=>{},recall);ready.resolve();await once(turn.signal,'abort')
  }
  const bench=new Workbench(driver,vi.fn()),id=bench.start(input),state=()=>bench.snapshot(id).selected!
  try{
    await ready.promise
    const run=state().runId!,key=randomUUID()
    for(const text of ['guide','one','two','one','tail'])bench.start({...input,thread:id,after:run,delivery:text==='guide'?'steer':'followUp',text})
    const rev=state().queueRevision!
    bench.recall(id,run,rev,key,1);bench.recall(id,run,rev,key,1)
    expect(()=>bench.recall(id,run,rev,key,0)).toThrow('更换参数')
    expect(()=>bench.recall(id,run,rev,randomUUID(),1)).toThrow('队列已变化')
    expect(recall).not.toHaveBeenCalled();expect(state()).toMatchObject({steering:'guide',followUps:['one','one','tail']})
    bench.recall(id,run,state().queueRevision!,randomUUID(),'steer')
    expect(recall).toHaveBeenCalledOnce();expect(state().steering).toBeUndefined();expect(state().followUps).toEqual(['one','one','tail'])
  }finally{await bench.close()}
})

/** HTTP 断线后的查证只靠回执，重放同键也不能误删后来入队的同文消息或改变审批。 */
it('撤回端点校验实例、轮次、代次和请求键，不退化成 Stop 或批准',async()=>{
  const app=await server(demoDriver(),false),origin=await app.listen({host:'127.0.0.1',port:0})
  try{
    const {instance}=await (await fetch(`${origin}/api/state`,{headers:{'x-workbench':'1'}})).json()
    const request=(path:string,body?:object,authority=instance)=>fetch(`${origin}/api/${path}`,{method:body?'POST':'GET',body:JSON.stringify(body),
      headers:{origin,'x-workbench':'1','x-workbench-instance':authority,'content-type':'application/json'}})
    const {id}=await (await request('prompt',{...input,access:'coding'})).json()
    const state=async():Promise<Thread>=>(await (await request(`state?thread=${id}`)).json()).selected
    const before=await state(),run=before.runId!,path=`recall/${id}/${run}`
    expect(before.approval).toBeDefined()
    for(const delivery of ['followUp','steer','followUp'])expect((await request('prompt',{...input,thread:id,after:run,delivery})).status).toBe(202)
    const key=randomUUID(),body={requestId:key,revision:(await state()).queueRevision}
    for(const slot of [-1,2,0.1,'0',null,{},false])expect((await request(path,{...body,slot})).status).toBe(409)
    expect((await request(path,body,'old')).status).toBe(409)
    expect((await request(path,{...body,requestId:0})).status).toBe(400)
    expect((await request(`recall/${id}/old`,body)).status).toBe(409)
    expect((await request(path,body)).status).toBe(204);expect((await request(path,body)).status).toBe(204)
    expect(await (await request(`receipt/${key}`)).json()).toEqual({id})
    expect(await state()).toMatchObject({runId:run,approval:before.approval,canSteer:true,followUps:[],phase:'running'})
    expect((await request(`background/${id}`)).status).toBe(404)
    // 两个标签从同一未发送草稿复制 requestId，只有实际受理的那一次可以在断线后拿走回执。
    const requestId=randomUUID(),attempt=randomUUID(),other=randomUUID()
    const side={...input,thread:id,after:run,delivery:'side',requestId,attempt}
    const child=await (await request('prompt',side)).json()
    expect(child.id).toBeTruthy();expect(child.id).not.toBe(id)
    expect((await request('prompt',{...input,requestId,attempt:other})).status).toBe(409)
    expect((await request(`receipt/${requestId}?attempt=${other}`)).status).toBe(409)
    expect(await (await request(`receipt/${requestId}?attempt=${attempt}`)).json()).toEqual(child)
    expect((await request('prompt',{...side,attempt:'invalid'})).status).toBe(400)
  }finally{await app.close()}
})
