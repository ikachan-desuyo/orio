import type { PushState } from '../shared.ts'
import { web } from './web.ts'

/** 通知を受け取れるか。受け取れないときは、その理由と、どうすればよいか */
export function pushProblem(): string {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  const standalone = matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true
  if (ios && !standalone) return 'iPhoneやiPadでは、Safariの共有ボタンから「ホーム画面に追加」を選び、ホーム画面のOrioから開くと通知を使えます（iOS 16.4以降）。'
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'このブラウザーは通知に対応していません。'
  if (Notification.permission === 'denied') return ios ? '通知が許可されていません。iPhoneの「設定」→「通知」→「Orio」で許可してください。' : '通知が許可されていません。ブラウザーのサイトの設定で、通知を許可してください。'
  return ''
}

let ready: Promise<ServiceWorkerRegistration> | null = null
/** 通知を受けるための仕組みを用意する。通知を使わないときも、タップで開く先を受けるために置いておく */
export function register() {
  if (!('serviceWorker' in navigator)) return null
  ready ??= navigator.serviceWorker.register('sw.js', { scope: './' }).then(() => navigator.serviceWorker.ready)
  return ready
}

const bytes = (key: string) => {
  const text = atob(key.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (key.length % 4)) % 4))
  return Uint8Array.from(text, (x) => x.charCodeAt(0))
}

export async function pushState(): Promise<PushState> {
  const state = await web.push('status')
  if (!state.on || pushProblem()) return state
  // スマホ側で通知をやめていたら、PCに残った届け先も消す
  const registration = await register()
  const current = await registration?.pushManager.getSubscription()
  if (!current || Notification.permission !== 'granted') return web.push('unsubscribe')
  return state
}

/** ボタンを押したときだけ呼ぶ。iOSは、利用者の操作の中でないと許可を求められない */
export async function enablePush(): Promise<PushState> {
  const problem = pushProblem()
  if (problem) throw new Error(problem)
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') throw new Error(pushProblem() || '通知が許可されませんでした。')
  const { key } = await web.push('status')
  const registration = await register()
  if (!registration) throw new Error('このブラウザーは通知に対応していません。')
  let subscription = await registration.pushManager.getSubscription()
  // PCの鍵が変わっていたら、作り直す
  const same = subscription?.options.applicationServerKey && new Uint8Array(subscription.options.applicationServerKey).join() === bytes(key).join()
  if (subscription && !same) { await subscription.unsubscribe(); subscription = null }
  subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) })
  return web.push({ subscribe: subscription.toJSON() })
}

/** 何を知らせるかを、この端末について変える。届け先はそのまま */
export const choosePush = (choice: { approval?: boolean; done?: boolean }) => web.push({ choose: choice })

/** この端末にだけ、決まった言葉のテスト通知を送る。結果は last に入る */
export const testPush = () => web.push('test')

export async function disablePush(): Promise<PushState> {
  const state = await web.push('unsubscribe')
  const registration = await register()
  await (await registration?.pushManager.getSubscription())?.unsubscribe().catch(() => false)
  return state
}
