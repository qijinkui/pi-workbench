import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Snapshot } from '../../../packages/protocol'
import {failure,responseError,UiError,type Feedback} from './feedback'

// 当前文档生命周期内只接受首个服务实例，重连不会自动把旧草稿或权限移交给新进程。
let instance: string | undefined

/** 只允许相对 API 路径；网络失败时不重发可能已被接受的写请求。 */
export async function api<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(15000)
  const result = await fetch(`/api/${path}`, { method: body === undefined ? 'GET' : 'POST', signal:signal ? AbortSignal.any([signal,timeout]) : timeout,
    headers: { 'x-workbench': '1', ...(instance ? { 'x-workbench-instance': instance } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: JSON.stringify(body) })
  if (!result.ok) throw responseError((await result.json()).error,result.status)
  return result.status === 204 ? undefined as T : result.json()
}

/**
 * 订阅只做失效提示，数据来自同源快照。每个选择周期只有一个在途 GET；读取期间收到的通知
 * 合并到下一次读取。切换会话、断线与卸载均不能让旧响应覆盖新线程，也不会取消服务端任务。
 */
export function useWorkspace(id: string | undefined, initial: Snapshot) {
  const [snapshot, setSnapshot] = useState<Snapshot>(initial)
  const [error, setError] = useState<Feedback>('')
  const [connected, setConnected] = useState(false)
  const refresh = useRef(() => {})
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let reading = false, dirty = false, retry = 500
    let timer = 0, socket: WebSocket | undefined
    async function update() {
      if (reading) { dirty = true; return }
      reading = true
      do {
        dirty = false
        try {
          const next = await api<Snapshot>(`state${id ? `?thread=${encodeURIComponent(id)}` : ''}`, undefined, signal)
          if (!signal.aborted) {
            instance ??= next.instance
            if (instance !== next.instance) throw new UiError('服务实例已变更，请重新加载页面','Service instance changed. Reload the page.')
            setSnapshot(next); setError('')
          }
        } catch (e) {
          if (!signal.aborted) setError(failure(e))
        }
      } while (dirty && !signal.aborted)
      reading = false
    }
    function connect() {
      // 协议跟随页面，不把 HTTPS 降级为明文；开发版 HTTP 只容许回环地址。
      // 这里仅接收失效通知，全部操作、正文与凭证仍通过同源 HTTP 接口处理。
      if (location.protocol!=='https:' && location.hostname!=='127.0.0.1') return
      const url=new URL('/events',location.origin)
      url.protocol=location.protocol==='https:'?'wss:':'ws:'
      socket = new WebSocket(url)
      socket.onmessage = update
      socket.onopen = () => { if (!signal.aborted) { retry = 500; setConnected(true); void update() } }
      socket.onclose = () => {
        if (signal.aborted) return
        setConnected(false)
        timer = window.setTimeout(connect, retry)
        retry = Math.min(retry * 2, 8000)
      }
    }
    refresh.current = update
    void update()
    connect()
    window.addEventListener('focus', update)
    // 某些 WebKit 版本对回环 WebSocket 的同源判断不同；断线时仍能通过 GET 看见审批并停止。
    const fallback = window.setInterval(()=>{ if(socket?.readyState!==WebSocket.OPEN) void update() },3000)
    return () => {
      window.clearInterval(fallback)
      controller.abort(); window.clearTimeout(timer); socket?.close()
      window.removeEventListener('focus', update)
    }
  }, [id])
  return { snapshot, error, connected, refresh: useCallback(() => refresh.current(), []) }
}

/** 先绑定后端实例，再读取页面存储。服务重启或复用端口后，旧草稿不能发送到新工作区。 */
export async function bootstrap() {
  const first=await api<Snapshot>('state')
  instance=first.instance
  return first
}

/** 仅在当前标签页恢复视图、草稿与幂等键。没有正文写入 localStorage，不恢复任何工具授权。 */
export function useSessionValue<T>(name:string, initial:T) {
  const key=`pi-workbench:${instance}:${name}`
  const [value,set]=useState<T>(()=>{
    try {return JSON.parse(sessionStorage.getItem(key)??'null')??initial} catch {return initial}
  })
  // 撤回会从服务端清掉正文，调用方可在同步提交后检查本标签是否已写入恢复点；普通输入仍允许只用内存。
  const persisted=useRef(false)
  useLayoutEffect(()=>{
    try {sessionStorage.setItem(key,JSON.stringify(value));persisted.current=true} catch {persisted.current=false}
  },[key,value])
  return [value,set,persisted] as const
}

/** 只持久化界面偏好；禁用存储时退回内存，不阻止聊天。 */
export function usePreference<T>(key: string, initial: T) {
  const storageKey = `pi-workbench:v1:${key}`
  const [value, set] = useState<T>(() => {
    try { return JSON.parse(localStorage.getItem(storageKey) ?? 'null') ?? initial } catch { return initial }
  })
  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(value)) } catch { /* 私密窗口仍可使用当前偏好 */ }
  }, [storageKey, value])
  return [value, set] as const
}
