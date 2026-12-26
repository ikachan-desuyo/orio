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
export const shell = remote<Shell>('shell')
