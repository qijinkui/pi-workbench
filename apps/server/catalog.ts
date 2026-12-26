import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { getAgentDir, ModelRuntime, SettingsManager } from '@earendil-works/pi-coding-agent'
import { clampThinkingLevel, getSupportedThinkingLevels } from '@earendil-works/pi-ai/compat'
import type { Model, Problem, Summary } from '../../packages/protocol'

/** 只读全局设置。发现一个历史 cwd 不代表用户信任了该目录的 .pi/settings.json。 */
export function globalSettings() {
  return SettingsManager.create(process.cwd(),getAgentDir(),{projectTrusted:false})
}

/** 只取三个配置文件的版本；不解析或转发任何凭据，定时兜底覆盖 SDK 自己管理的其他认证来源。 */
function fingerprint() {
  return ['settings.json','models.json','auth.json'].map(file=>{
    const stat=statSync(join(getAgentDir(),file),{bigint:true,throwIfNoEntry:false})
    return stat && `${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`
  }).join('|')
}

/** 各轮运行时独立于目录快照，目录重载绝不销毁正在流式响应的模型。 */
export class Catalog {
  models: Model[]=[]
  warning?: Problem
  sessionDir?: string
  settingsReady=false
  private version?: string
  private loaded=0
  private configured?: string

  /** 优先使用启动环境和有效配置，其次参考最近的实际模型；仅为新输入框提供初值。 */
  preferred(history: Summary[],models=this.models) {
    const ids=new Set(models.map(m=>m.id))
    const env=`${process.env.PI_PROVIDER}/${process.env.PI_MODEL}`
    return [env,this.configured,...history.map(t=>t.model)].find(id=>id && ids.has(id)) ?? models[0]?.id
  }

  /** 目录读取失败或配置损坏时关闭新发送，不把旧凭据的可用性当作新授权；允许手工立即重试。 */
  async refresh(force:boolean,signal:AbortSignal) {
    try {
      const version=fingerprint()
      if (!force && this.version===version && Date.now()-this.loaded<60000) return
      const settings=globalSettings()
      // 兼容 Pi CLI 的环境变量优先级。配置正在替换或损坏时不猜测默认目录，避免意外扩大读取范围。
      this.settingsReady=false
      if (settings.drainErrors().length) throw new Error('invalid settings')
      const dir=process.env.PI_CODING_AGENT_SESSION_DIR || settings.getSessionDir()
      this.sessionDir=dir?resolve(dir==='~'?homedir():dir.startsWith('~/')?join(homedir(),dir.slice(2)):dir):undefined
      this.settingsReady=true
      const runtime=await ModelRuntime.create({allowModelNetwork:false,signal})
      try {
        const available=await runtime.getAvailable(undefined,{signal})
        if (runtime.getError()) throw new Error('invalid catalog')
        const models=available.map(m=>{
          const preferred=settings.getModelThinkingLevel(m.provider,m.id) ?? settings.getDefaultThinkingLevel() ?? 'medium'
          return {provider:m.provider,name:m.id,id:`${m.provider}/${m.id}`,context:m.contextWindow,
            levels:getSupportedThinkingLevels(m),preferred:clampThinkingLevel(m,preferred)}
        })
        // provider/id 是提交契约；有歧义时不能靠列表顺序决定请求发给谁。
        if (new Set(models.map(m=>m.id)).size!==models.length) throw new Error('ambiguous catalog')
        this.configured=`${settings.getDefaultProvider()}/${settings.getDefaultModel()}`
        this.models=models
        this.warning=undefined
        this.version=version
        this.loaded=Date.now()
      } finally { await runtime.dispose() }
    } catch {
      signal.throwIfAborted()
      this.models=[]
      this.version=undefined
      this.warning=this.settingsReady?'模型目录读取失败。请检查 Pi 配置后刷新。':'Pi 设置读取失败，已暂停同步和发送。'
    }
  }
}
