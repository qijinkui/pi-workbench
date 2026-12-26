import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

/** 子进程只能在本次隔离夹具中落盘。记录协议动作和进程号以验证拒绝、取消、环境隔离以及资源回收。 */
if (!/workbench-pi-[\w-]+\/mcp-project$/.test(process.cwd()) || process.env.PI_CODING_AGENT_DIR || process.env.NODE_OPTIONS) process.exit(2)
for await (const line of createInterface({input:process.stdin})) {
  const {id,method,params}=JSON.parse(line)
  appendFileSync('events',`${process.pid} ${method}\n`)
  if (id===undefined || params?.arguments?.wait) continue
  const result=method==='initialize'?{protocolVersion:params.protocolVersion,serverInfo:{name:'lab',version:'1'},capabilities:{tools:{}}}:
    method==='tools/list'?{tools:[{name:'double',description:'fixture-double',inputSchema:{type:'object'}}]}:
    {content:[{type:'text',text:'double-result:'+2*params.arguments.n}]}
  console.log(JSON.stringify({jsonrpc:'2.0',id,result}))
}
