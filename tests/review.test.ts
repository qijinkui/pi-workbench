import {execFileSync} from 'node:child_process'
import {mkdtemp,mkdir,realpath,rm,symlink,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expect,it} from 'vitest'
import {patches} from '../apps/web/src/Review'
import {evidence} from '../apps/server/evidence'
import {historyTracker,historicalReceipt} from '../apps/server/execution-history'
import type {Message} from '../packages/protocol'
import {preview,untrackedFiles} from '../apps/server/files'
import {review} from '../apps/server/git'
import {server} from '../apps/server/http'
import {demoDriver} from '../apps/server/demo'

/** 磁盘不是信任源。跨轮同 ID 不可串写；隐藏、伪造、非本地工具和矛盾的成功不能成为实时证据。 */
it('冷启动只取可见且唯一的本地结果，额外字段和冲突结论丢弃',()=>{
  const saved={state:'ok',exit:0,tests:{pass:1,fail:0,private:'no'},stack:'private'}
  expect(historicalReceipt(saved,'wb_bash',false)).toEqual({state:'ok',history:true,exit:0,tests:{pass:1,fail:0}})
  expect(historicalReceipt(saved,'wb_bash',true)).toBeUndefined()
  expect(historicalReceipt({...saved,exit:1},'wb_bash',false)).toBeUndefined()
  expect(historicalReceipt(saved,'wb_mcp',false)).toBeUndefined()
  expect(historicalReceipt({state:'running'},'wb_bash',false)).toBeUndefined()
  const tracker=historyTracker(),row=():Message=>({role:'tool',text:'wb_bash'})
  const a=row(),b=row(),duplicate=row()
  tracker.call('same',a);tracker.result('first','same','wb_bash',false);tracker.reset()
  tracker.call('same',b);tracker.result('second','same','wb_bash',false);tracker.reset()
  tracker.call('same',duplicate);tracker.call('same',row());tracker.result('duplicate','same','wb_bash',false)
  tracker.restore('pi-workbench:executions-v1',['first','duplicate'].map(result=>({receipt:saved,result})))
  expect(a.execution?.exit).toBe(0);expect(b.execution).toBeUndefined();expect(duplicate.execution).toBeUndefined()
  // 既覆盖元数据位于冲突结果之后，也覆盖它被夹在两个结果之间的异常历史。
  for(const early of [false,true]){
    const candidate=row(),restore=()=>tracker.restore('pi-workbench:executions-v1',[{result:'ok',receipt:saved}])
    tracker.reset();tracker.call('x',candidate);tracker.result('ok','x','wb_bash',false)
    if(early)restore()
    tracker.result('failed','x','wb_bash',true);restore()
    expect(candidate.execution).toBeUndefined()
  }
})

/** 在合成仓库中检查标题样式的真实正文、末尾空格与多层新文件，不能把内容混到状态摘要里。 */
it('补丁保留 +/- 前缀、尾随空格和原文件，未跟踪预览独立授权',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'pw-changes-')))
  const git=(...args:string[])=>execFileSync('git',args,{cwd:root,env:{HOME:root,PATH:process.env.PATH,GIT_CONFIG_NOSYSTEM:'1'}})
  try{
    git('init','-q','-b','main')
    git('config','color.diff','always');git('config','color.status','always')
    await writeFile(join(root,'中文.txt'),'-- old\n');git('add','.')
    git('-c','user.name=QA','-c','user.email=qa@example.org','commit','-qm','initial')
    await writeFile(join(root,'中文.txt'),'++ new  \n');await mkdir(join(root,'new'))
    await writeFile(join(root,'new/a.txt'),'new-local')
    await writeFile(join(root,'new/hidden.key'),'skip');await writeFile(join(root,'.gitignore'),'ignore.txt\n');await writeFile(join(root,'ignore.txt'),'skip')
    await symlink('中文.txt',join(root,'linked'))
    const result=await review(root),files=patches(result.diff)
    expect(files[0]).toMatchObject({name:'中文.txt',add:1,remove:1})
    expect(files[0].code.slice(-2)).toEqual(['--- old','+++ new  ']);expect(files[0].block).toBe(result.diff)
    expect(result.status).toContain('new/a.txt');expect(result.diff).not.toContain('new-local')
    expect(result.status+result.diff).not.toContain('\x1b')
    expect(await untrackedFiles(root)).toEqual(['linked','new/a.txt'])
    await expect(preview(root,'new/a.txt')).rejects.toThrow()
    for(const path of ['中文.txt','ignore.txt','.gitignore','new/hidden.key','linked','../new/a.txt'])await expect(preview(root,path,true)).rejects.toThrow()
    expect(await preview(root,'new/a.txt',true)).toBe('new-local')
    git('add','new/a.txt');await expect(preview(root,'new/a.txt',true)).rejects.toThrow()
  }finally{await rm(root,{recursive:true,force:true})}
})

it('只认 LF 分隔的文件头，每份补丁复制后可以无损还原',()=>{
  const first='diff --git a/one b/one\n@@ -0,0 +1 @@\n+line\u2028diff --git a/fake b/fake\rdiff --git a/wrong b/wrong\n'
  const second='diff --git a/two b/two\n@@ -0,0 +1 @@\n+last  \n'
  expect(patches(first+second).map(f=>f.block)).toEqual([first,second])
})

it('仅有项目或工具权限也不能读取未跟踪正文，请求必须绑定实例和显式目录',async()=>{
  const driver=demoDriver(),app=await server(driver,false),origin=await app.listen({host:'127.0.0.1',port:0})
  try{
    const {instance}=await (await fetch(`${origin}/api/state`,{headers:{'x-workbench':'1'}})).json()
    const post=(ticket=instance)=>fetch(`${origin}/api/untracked/atlas`,{method:'POST',headers:{origin,'x-workbench':'1','x-workbench-instance':ticket,'content-type':'application/json'},body:JSON.stringify({path:'notes.txt'})})
    expect((await post()).status).toBe(403)
    driver.untracked=async()=>'only-here';driver.projects[0].discovered=true
    expect((await post()).status).toBe(403);driver.projects[0].discovered=false
    expect((await post('other')).status).toBe(409);expect(await (await post()).json()).toEqual({text:'only-here'})
  }finally{await app.close()}
})

it('只读结构化退出码和唯一汇总；拒绝从模型文本、错误或重复统计推断成功',()=>{
  const output='private\n# tests 3\n# pass 2\n# fail 1\nexit code 0'
  const result=evidence('bash',{structuredContent:{exit_code:1,output}})
  expect(result).toEqual({state:'failed',exit:1,tests:{pass:2,fail:1}})
  expect(evidence('bash',{structuredContent:{output}})).toEqual({state:'unknown'})
  expect(evidence('bash',{structuredContent:{exit_code:0,output:`${output}\n${output}`}})).toEqual({state:'ok',exit:0})
  expect(evidence('bash',{isError:true,structuredContent:{exit_code:0,output,truncated:true}})).toEqual({state:'failed',exit:0})
})
