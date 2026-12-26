import { useCallback, useEffect, useRef, useState } from 'react'
import type { Snapshot } from '../../../packages/protocol'

// 当前文档生命周期内只接受首个服务实例，重连不会自动把旧草稿或权限移交给新进程。
let instance: string | undefined

/** 只允许相对 API 路径；网络失败时不重发可能已被接受的写请求。 */
export async function api<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const result = await fetch(`/api/${path}`, { method: body === undefined ? 'GET' : 'POST', signal,
    headers: { 'x-workbench': '1', ...(instance ? { 'x-workbench-instance': instance } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: JSON.stringify(body) })
  if (!result.ok) throw new Error((await result.json()).error || '请求失败')
  return result.status === 204 ? undefined as T : result.json()
}

/**
 * 订阅只做失效提示，数据来自同源快照。每个选择周期只有一个在途 GET；读取期间收到的通知
 * 合并到下一次读取。切换会话、断线与卸载均不能让旧响应覆盖新线程，也不会取消服务端任务。
 */
export function useWorkspace(id?: string) {
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [error, setError] = useState('')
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
            if (instance !== next.instance) throw new Error('服务实例已变更，请重新加载页面')
            setSnapshot(next); setError('')
          }
        } catch (e) {
          if (!signal.aborted) setError(e instanceof Error ? e.message : '读取失败')
        }
      } while (dirty && !signal.aborted)
      reading = false
    }
    function connect() {
      socket = new WebSocket('/events')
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
    return () => {
      controller.abort(); window.clearTimeout(timer); socket?.close()
      window.removeEventListener('focus', update)
    }
  }, [id])
  return { snapshot, error, connected, refresh: useCallback(() => refresh.current(), []) }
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
