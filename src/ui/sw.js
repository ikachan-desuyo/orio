// スマホの通知を受けて出し、タップされたら該当の許可かタスクを開く。
// 画面の読み込みは横取りしない（古い画面が残らないように）。
// 中身はいつも決まった言葉だけにする。タスク名や操作の内容は、開いて認証を通ってから見せる
const TEXTS = { approval: 'Orioで許可待ちがあります', done: 'Orioで作業が終わりました', check: 'Orioで確認待ちがあります', test: 'Orioのテスト通知です' }
// 許可は「タスク/項目」、完了と確認待ちは「タスク」の番号
const OPEN = /^[A-Za-z0-9-]{1,80}\/[A-Za-z0-9:_-]{1,120}$/
const TASK = /^[A-Za-z0-9-]{1,80}$/

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('push', (event) => {
  let kind = 'approval'
  let open = ''
  try {
    const data = event.data?.json()
    if (data?.kind === 'done' || data?.kind === 'check' || data?.kind === 'test') kind = data.kind
    if (kind !== 'test' && (kind === 'approval' ? OPEN : TASK).test(data?.open ?? '')) open = data.open
  } catch {}
  // 決まった tag で置き換えると、iPhone（WebKit）では前の通知が残っている間、2回目からバナーや音が出ないことがある。
  // 通知ごとに別の tag にして、毎回知らせる
  const tag = `orio-${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  event.waitUntil(self.registration.showNotification('Orio', { body: TEXTS[kind], tag, icon: 'icon.png', badge: 'icon.png', data: { kind, open } }))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const data = event.notification.data ?? {}
  // テスト通知は、Orioを前に出すだけにする
  const test = data.kind === 'test'
  const task = data.kind === 'done' || data.kind === 'check'
  const open = !test && (task ? TASK : OPEN).test(data.open ?? '') ? data.open : ''
  const url = new URL(test ? './' : task ? (open ? `./#task=${open}` : './') : `./#approval=${open}`, self.registration.scope).href
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const shown = windows.find((x) => new URL(x.url).origin === self.location.origin)
    if (shown) {
      if (task && open) shown.postMessage({ type: 'orio-task', open })
      else if (!task && !test) shown.postMessage({ type: 'orio-approval', open })
      await shown.focus().catch(() => {})
      return
    }
    await self.clients.openWindow(url)
  })())
})
