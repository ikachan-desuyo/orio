import type { Bridge, Reply } from '../bridge.ts'
import type { HubEvent, PushState } from '../shared.ts'
import { shouldReconnect } from './link-health.mts'

/** スマホ用の窓口。PC版の preload と同じ形を、HTTPで用意する */
export const web: Bridge & {
  state(listener: (state: 'ok' | 'lost' | 'unpaired') => void): void
  pair(code: string): Promise<void>
  /** このスマホへの通知を調べる・切り替える */
  /** choose は、何を知らせるか（許可待ち、作業の完了と確認待ち）を、この端末について変える */
  /** test は、この端末にだけテスト通知を送り、配信サービスが受け取ったかを last に入れて返す */
  push(action: 'status' | 'unsubscribe' | 'test' | { subscribe: PushSubscriptionJSON } | { choose: { approval?: boolean; done?: boolean } }): Promise<PushState>
  /** 作業フォルダー内のファイルをダウンロードする（使い捨てトークンを受け取ってからGETで取得する） */
  download(folder: string, path: string): Promise<void>
} = (() => {
  const events = new Set<(event: HubEvent) => void>()
  const states = new Set<(state: 'ok' | 'lost' | 'unpaired') => void>()
  let source: EventSource | null = null
  let refused = false
  const tell = (state: 'ok' | 'lost' | 'unpaired') => { for (const x of states) x(state) }
  const post = (path: string, body: unknown, signal?: AbortSignal) => fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Orio': '1' }, body: JSON.stringify(body), signal })

  /**
   * 画面を前に出しているか・裏に回したかをPCに知らせる。前に出している間、PCはこの端末へ通知を送らない。
   * 裏に回るときはページが止められる前に届くよう keepalive で送る。届かなくても、PCは知らせ直しが途切れれば通知を戻す
   */
  const front = (visible: boolean) => {
    if (refused) return
    void fetch('/api/push', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Orio': '1' }, body: JSON.stringify({ do: 'front', visible }), keepalive: !visible }).catch(() => {})
  }
  const shown = () => document.visibilityState === 'visible'
  /** PCの FRONT_MS より十分短く */
  const FRONT_BEAT_MS = 20_000
  let beat: ReturnType<typeof setInterval> | undefined
  const watchFront = () => {
    if (beat) return
    beat = setInterval(() => { if (shown() && source?.readyState === EventSource.OPEN) front(true) }, FRONT_BEAT_MS)
    document.addEventListener('visibilitychange', () => front(shown()))
    window.addEventListener('pagehide', () => front(false))
    window.addEventListener('pageshow', () => { if (shown()) front(true) })
  }

  /** 最後に何かが届いた時刻。裏にいる間に切られたのに気づいていない接続を見分ける */
  let lastSeen = 0
  function connect() {
    source?.close()
    if (refused) return
    const stream = (source = new EventSource('/api/events'))
    lastSeen = Date.now()
    // つながり直したときは、切れていた間の分を画面側で読み直す
    // つながりが切れるとPCは前に出ている扱いをやめるので、つながり直したら知らせ直す
    stream.onopen = () => { lastSeen = Date.now(); tell('ok'); if (shown()) front(true) }
    stream.onmessage = (message) => { lastSeen = Date.now(); const event = JSON.parse(message.data); for (const x of events) x(event) }
    stream.addEventListener('ping', () => { lastSeen = Date.now() })
    stream.onerror = () => {
      if (refused) return
      tell('lost')
      if (stream.readyState !== EventSource.CLOSED) return
      // 登録を消されたのか、PCが止まっているだけなのかを確かめる
      void call('state', [])
      setTimeout(() => { if (source === stream) connect() }, 3000)
    }
  }
  async function call(method: string, args: unknown[], signal?: AbortSignal): Promise<Reply> {
    try {
      const response = await post('/api/call', { method, args }, signal)
      if (response.status === 401) { refused = true; source?.close(); tell('unpaired') }
      return await response.json()
    } catch {
      if (signal?.aborted) return { ok: false, error: '取りやめました。' }
      return { ok: false, error: 'PCのOrioにつながりません。' }
    }
  }
  // 画面に戻るたびにつなぎ直すと、そのたびに開いている会話を丸ごと読み直すので、切れているときだけにする
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && source && shouldReconnect(source.readyState, lastSeen, Date.now())) connect()
  })

  return {
    async invoke(target, method, args, signal): Promise<Reply> {
      if (target === 'shell') return method === 'startFolder' || method === 'titleBar' ? { ok: true, value: null } : { ok: false, error: 'PCのOrioで操作してください。' }
      return call(method, args, signal)
    },
    onEvent(listener) { events.add(listener); watchFront(); if (!source) connect() },
    onOpenFolder() {},
    onTerminal: () => () => {},
    pathOf: () => '',
    state(listener) { states.add(listener) },
    async pair(code) {
      const name = /iPhone|iPad|Android/.exec(navigator.userAgent)?.[0] ?? 'ブラウザー'
      const reply = await (await post('/api/pair', { code, name })).json()
      if (!reply.ok) throw new Error(reply.error)
    },
    async push(action) {
      const body = typeof action === 'string' ? { do: action } : 'choose' in action ? { do: 'choose', ...action.choose } : { do: 'subscribe', subscription: action.subscribe }
      let reply: Reply
      try {
        const response = await post('/api/push', body)
        if (response.status === 401) { refused = true; source?.close(); tell('unpaired') }
        reply = await response.json()
      } catch { reply = { ok: false, error: 'PCのOrioにつながりません。' } }
      if (!reply.ok) throw new Error(reply.error)
      return reply.value as PushState
    },
    async download(folder, filePath) {
      let reply: Reply
      try {
        const response = await post('/api/download', { folder, path: filePath })
        if (response.status === 401) { refused = true; source?.close(); tell('unpaired') }
        reply = await response.json()
      } catch { reply = { ok: false, error: 'PCのOrioにつながりません。' } }
      if (!reply.ok) throw new Error(reply.error)
      const { token, name } = reply.value as { token: string; name: string }
      const a = document.createElement('a')
      a.href = `/api/download?token=${encodeURIComponent(token)}`
      a.download = name
      a.rel = 'noopener'
      a.style.display = 'none'
      document.body.append(a)
      a.click()
      setTimeout(() => a.remove(), 0)
    },
  }
})()
