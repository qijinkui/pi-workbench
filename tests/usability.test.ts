import {describe,expect,it} from 'vitest'
import {demoDriver} from '../apps/server/demo'
import {Workbench} from '../apps/server/workbench'
import {server} from '../apps/server/http'
import {reusable} from '../apps/web/src/MessageActions'
import {launchCommand} from '../apps/web/src/ProjectGuide'
import type {Message,Page} from '../packages/protocol'
import {livePage,readingChange} from '../apps/web/src/Conversation'
import {recoveryItems} from '../apps/web/src/Recovery'
import {projectRows} from '../apps/web/src/Sidebar'
import {matchingModels} from '../apps/web/src/Composer'

/** 跨页定位只允许投影后的问答，不能以搜索为由读工具、终端或未登记的历史。 */
describe('日常会话',()=>{
  it('按供应商、可见名称及 ID 搜索，同名选项不能合并或改变目录顺序',()=>{
    const models=['North','South'].map((provider,i)=>({provider,name:'Plan & Code',id:`alias-${i}`}))
    expect(matchingModels(models,' code ')).toEqual(models)
    expect(matchingModels(models,'south   PLAN')).toEqual([models[1]])
    expect(matchingModels(models,'alias-0')).toEqual([models[0]])
    expect(matchingModels(models,'North South')).toEqual([])
  })
  it('项目只展示最近记录时仍可找到当前会话、旧审批与外部运行任务，展开不重复',()=>{
    const items=demoDriver().history
    items[2].waiting=true;items[4].external='running'
    expect(projectRows(items,'3',1)).toEqual([items[0],...items.slice(2)])
    expect(projectRows(items,'3',10)).toEqual(items)
  })
  it('同名跨项目，最新命中在中间页；定位序号和历史页一一对应',async()=>{
    const driver=demoDriver(),rows:Message[]=Array.from({length:602},(_,i)=>({role:'user',text:`question ${i}`}))
    rows[1].text='NEEDLE';rows[203]={role:'assistant',text:'fix needle 203'}
    rows[501]={role:'tool',text:'needle private'};rows[601]={role:'notice',text:'needle internal'}
    driver.history[3].title=driver.history[0].title
    driver.load=id=>id==='0'?rows:[]
    driver.command=async()=>{}
    const bench=new Workbench(driver,()=>{}),signal=new AbortController().signal
    try{
      const result=await bench.search('Needle',['0','3','terminal:atlas','unknown'],signal)
      expect(result).toEqual({hits:[{id:'0',role:'assistant',index:203,excerpt:'fix needle 203'}],skipped:2})
      expect(bench.page('0',undefined,200).messages[3]).toEqual(rows[203])
      expect(bench.page('0',undefined,400).messages[0]).toEqual(rows[400])
      expect(bench.page('0',undefined,600).messages).toEqual(rows.slice(600))
      await expect(bench.search('',[],signal)).rejects.toThrow('搜索')
      await expect(bench.search('q',Array(7).fill('0'),signal)).rejects.toThrow('搜索')
      expect((await bench.search('fix',['0'],AbortSignal.abort())).hits).toHaveLength(0)
    }finally{await bench.close()}
  })
  it('正文查询受同源和实例限制，读取不产生线程或模型请求',async()=>{
    const app=await server(demoDriver(),false),origin=await app.listen({host:'127.0.0.1',port:0})
    const state=async()=> (await fetch(`${origin}/api/state`,{headers:{'x-workbench':'1'}})).json()
    try{
      const original=await state(),lookup=(instance:string,site=origin)=>fetch(`${origin}/api/search`,{method:'POST',headers:{'content-type':'application/json',origin:site,'x-workbench':'1','x-workbench-instance':instance},body:JSON.stringify({query:'方向键',ids:['0']})})
      expect((await lookup('old')).status).toBe(409);expect((await lookup(original.instance,'https://example.org')).status).toBe(403)
      expect((await (await lookup(original.instance)).json()).hits[0]).toMatchObject({role:'assistant',id:'0',index:4})
      expect((await state()).threads).toEqual(original.threads)
    }finally{await app.close()}
  })
  it('同一快照越过整页并结束轮次，须同时保留滚动位置和终态补读意图',()=>{
    const last={offset:1,runId:'a'},end={offset:222}
    expect(readingChange(last,end,2460)).toEqual({pin:{from:1,top:2460},ended:true})
    expect(readingChange(last,{...end,runId:'b'},0)).toEqual({pin:{from:1,top:0},ended:true})
    // 跟随最新或翻页过程中不固定旧范围；不能以旧坐标恢复另一文件版本。
    expect(readingChange(last,end).pin).toBeUndefined()
    expect(readingChange(last,{...end,revision:'new'},2460)).toEqual({pin:undefined,ended:false})
    expect(readingChange(last,{...last,offset:2},3).ended).toBe(false)
  })
  it('历史窗口只更新与实时消息重叠的行，不冻结审批、工具回执或回答，也不改变页边界',()=>{
    const frozen:Page={offset:198,messages:[{role:'user',text:'old'},{role:'tool',text:'task',execution:{state:'waiting'}},{role:'assistant',text:'partial'}]}
    const live:Page={offset:199,messages:[{role:'tool',text:'task',execution:{state:'denied'}},{role:'assistant',text:'complete'},{role:'user',text:'next'}]}
    expect(livePage(frozen,live)).toEqual({offset:198,messages:[frozen.messages[0],...live.messages.slice(0,2)]})
    expect(livePage(undefined,live)).toBe(live)
    expect(livePage(frozen,{...live,offset:201})).toBe(frozen)
    // 同一页已确认的终态不能随着实时窗口向后滚动退回等待审批。
    const seen=livePage(frozen,live)
    const shifted=livePage(seen,{offset:200,messages:live.messages.slice(1)})
    expect(livePage(shifted,{...live,offset:230}).messages[1].execution?.state).toBe('denied')
  })
  it('恢复区只列现有草稿及未决撤回，不暴露请求标识和模型配置',async()=>{
    const bench=new Workbench(demoDriver(),()=>{})
    try{
      const base={text:'main draft',requestId:'private-id',choice:{model:'private-model',level:'off' as const},target:{project:'atlas',id:'0'}}
      const items=recoveryItems(bench.snapshot(),{'0':{...base,recall:{key:'private-key',text:'backup'}},'side:3':{...base,target:{project:'notes',id:'3'},text:'side draft',attempted:true}})
      expect(items.map(d=>[d.value,d.side,d.backup,d.pending])).toEqual([['main draft',false,false,false],['backup',false,true,false],['side draft',true,false,true]])
      expect(JSON.stringify(items)).not.toContain('private-')
    }finally{await bench.close()}
  })
  it('原文、引用、未送消息区分处理，禁止从普通错误中猜测正文',()=>{
    expect(reusable({role:'user',text:' a\nb '})).toBe(' a\nb ')
    expect(reusable({role:'assistant',text:'a\nb'})).toBe('> a\n> b\n\n')
    expect(reusable({role:'notice',text:'unsent: x',display:{kind:'steer',start:8}})).toBe('x')
    expect(reusable({role:'notice',text:'unsent: x'})).toBeUndefined()
  })
  it('启动指导仅生成转义后的绝对路径，必须主动选择额外权限',()=>{
    expect(launchCommand('relative',true,true,true)).toBe('')
    expect(launchCommand('/a\u202eb',false,false,false)).toBe('')
    expect(launchCommand("/tmp/a'b c",false,false,false)).toBe("corepack pnpm start --workspace '/tmp/a'\\''b c' --history --port 0")
    expect(launchCommand('/tmp/team',true,true,false)).toMatch(/--tools --terminal --port 0$/)
  })
})
