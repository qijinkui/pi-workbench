import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, realpath } from 'node:fs/promises'
import { createServer, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { gatewayId } from '../apps/server/gateways'
import { piDriver } from '../apps/server/pi'
import { Workbench } from '../apps/server/workbench'
import type { Gateway, Thread } from '../packages/protocol'

/**
 * 只在 pi.test.ts 提供的空 HOME 内运行。三个网关复用模型名和回环源，但协议路径、认证头和回复不同。
 * 每个适配器必须真实解析两个增量及协议终态。既不能把探测当正式会话，也不能用 HTTP 200 代替回答。
 */
const home=process.env.HOME!
assert.match(home,/workbench-pi-[\w-]+$/)
assert.equal(process.env.PI_CODING_AGENT_DIR,join(home,'agent'))
const root=join(await realpath(home),'streams')
await mkdir(root)
const key=randomUUID(),model='qa-positive'
process.env.PW_MODEL_STREAM=key
const protocols:[Gateway['api'],string][]=[
  ['openai-completions','/v1/chat/completions'],['openai-responses','/v1/responses'],['anthropic-messages','/v1/messages'],
]

/** 按各 SDK 的事件边界构造最小 SSE。Responses 还会返回完整文本，避免把重复拼接误判为成功。 */
function reply(res:ServerResponse,api:Gateway['api'],text:string) {
  res.writeHead(200,{'content-type':'text/event-stream'})
  const parts=[text.slice(0,1),text.slice(1)]
  let sequence=0
  function send(type:string,fields:Record<string,unknown>={}) {
    const event={type,...fields,...(api==='openai-responses'?{sequence_number:sequence++}:{})}
    res.write(`event: ${type}\ndata: ${JSON.stringify(event)}\n\n`)
  }
  if(api==='openai-completions') {
    for(const part of [...parts,'']) {
      const chunk={id:'chatcmpl_qa',model,created:1,object:'chat.completion.chunk',
        choices:[{index:0,delta:part?{role:'assistant',content:part}:{},finish_reason:part?null:'stop'}]}
      res.write(`data: ${JSON.stringify(chunk)}\n\n`)
    }
    res.end('data: [DONE]\n\n');return
  }
  if(api==='anthropic-messages') {
    send('message_start',{message:{id:'msg_qa',type:'message',role:'assistant',model,content:[],stop_reason:null,
      stop_sequence:null,usage:{input_tokens:12,output_tokens:0}}})
    send('content_block_start',{index:0,content_block:{type:'text',text:''}})
    for(const part of parts)send('content_block_delta',{index:0,delta:{type:'text_delta',text:part}})
    send('content_block_stop',{index:0})
    send('message_delta',{delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:2}})
    send('message_stop')
  } else {
    const response={id:'resp_qa',object:'response',created_at:1,model,status:'in_progress',output:[]}
    const item={id:'msg_qa',type:'message',role:'assistant',status:'in_progress',content:[]}
    const part={type:'output_text',text:'',annotations:[]},at={output_index:0,content_index:0,item_id:item.id}
    send('response.created',{response})
    send('response.output_item.added',{output_index:0,item})
    send('response.content_part.added',{...at,part})
    for(const delta of parts)send('response.output_text.delta',{...at,delta})
    send('response.output_text.done',{...at,text})
    send('response.content_part.done',{...at,part:{...part,text}})
    const completed={...item,status:'completed',content:[{...part,text}]}
    send('response.output_item.done',{output_index:0,item:completed})
    send('response.completed',{response:{...response,status:'completed',output:[completed],usage:{input_tokens:12,output_tokens:2,total_tokens:14}}})
  }
  res.end()
}

// 只保留路径与动作。断言不回显请求正文或临时密钥；错误响应必须让对应的探测或会话失败。
const calls:string[]=[]
const peer=createServer(async(req,res)=>{
  try {
    const route=new URL(req.url!,'http://127.0.0.1').pathname
    const api=protocols.find(([,path])=>path===route)?.[0]
    assert(api&&req.method==='POST')
    const bearer=req.headers.authorization,header=req.headers['x-api-key']
    assert(api==='anthropic-messages'?header===key&&!bearer:bearer==='Bearer '+key&&!header)
    let body='';for await(const chunk of req)body+=chunk
    const data=JSON.parse(body),probe=body.includes('Reply with OK.')
    assert(data.model===model&&data.stream===true&&!body.includes(key))
    assert(body.includes('qa-user-message')===!probe&&body.includes('qa-saved-instruction')===!probe)
    calls.push(`${route}:${probe?'probe':'chat'}`)
    reply(res,api,probe?'OK':`${api}-pass`)
  }catch{calls.push('invalid');res.writeHead(400);res.end()}
})
peer.listen(0,'127.0.0.1');await once(peer,'listening')
let bench:Workbench|undefined
try {
  const address=peer.address();assert(address&&typeof address!=='string')
  const origin=`http://127.0.0.1:${address.port}`
  const driver=await piDriver([root],false,true),project=driver.projects[0].id,manager=driver.management!
  bench=new Workbench(driver,()=>{})
  const base=manager.read(project)
  const gateways:Gateway[]=protocols.map(([api],i)=>({name:`stream-${i}`,api,keyEnv:'PW_MODEL_STREAM',
    baseUrl:origin+(api==='anthropic-messages'?'':'/v1'),models:[{id:model,reasoning:false,contextWindow:32768,maxTokens:512}]}))
  manager.save(project,base.revision,{...base.config,instructions:'qa-saved-instruction',gateways})
  await bench.refresh(true)
  const state=manager.read(project)
  assert.equal(state.catalog.length,3);assert.deepEqual(calls,[])
  for(const gateway of gateways) {
    const provider=gatewayId(gateway)
    assert.deepEqual(await manager.check!(state.revision,provider,model,AbortSignal.timeout(5000)),{ok:true})
    const id=bench.start({project,text:'qa-user-message',model:`${provider}/${model}`,level:'off',access:'chat',requestId:randomUUID()})
    for(let n=0;n<100&&bench.snapshot(id).selected?.runId;n++)await pause(30)
    const thread:Thread|undefined=bench.snapshot(id).selected
    assert(thread,`${gateway.api}: missing thread`)
    assert.equal(thread.phase,'done',gateway.api)
    assert.deepEqual(thread.messages.map(m=>[m.role,m.text]),[['user','qa-user-message'],['assistant',`${gateway.api}-pass`]])
    assert(!JSON.stringify(thread).includes(key))
  }
  assert.deepEqual(calls,protocols.flatMap(([,path])=>[`${path}:probe`,`${path}:chat`]))
  console.log('gateway-streams-ok')
}finally{
  // 失败也先收回 SDK 会话，再断开回环长连接，避免故障夹具拖住整个测试进程。
  try{await bench?.close()}finally{peer.close();peer.closeAllConnections()}
}
