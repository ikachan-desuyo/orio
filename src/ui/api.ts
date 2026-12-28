import type { Bridge, Hub, Shell } from '../bridge.ts'
import { web } from './web.ts'

const local = (window as unknown as { orio?: Bridge }).orio
/** スマホなどのブラウザーで開いているか */
export const phone = !local
export const bridge: Bridge = local ?? web

const remote = <T extends object>(target: 'hub' | 'shell') => new Proxy({} as T, {
  get: (_, method: string) => async (...args: unknown[]) => {
    const reply = await bridge.invoke(target, method, args)
    if (!reply.ok) throw new Error(reply.error)
    return reply.value
  },
})
export const hub = remote<Hub>('hub')

/** 取りやめられる呼び出し。別のタスクに移ったときに、前のタスクの読み込みを止めて回線を空ける */
export async function hubWith<K extends keyof Hub>(signal: AbortSignal, method: K, ...args: Parameters<Hub[K]>): Promise<Awaited<ReturnType<Hub[K]>>> {
  const reply = await bridge.invoke('hub', method, args, signal)
  if (signal.aborted) throw new DOMException('取りやめました。', 'AbortError')
  if (!reply.ok) throw new Error(reply.error)
  return reply.value as Awaited<ReturnType<Hub[K]>>
}
export const shell = remote<Shell>('shell')
