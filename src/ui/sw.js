// スマホの通知を受けて出し、タップされたら該当の許可かタスクを開く。
// 画面の読み込みは横取りしない（古い画面が残らないように）。
// 中身はいつも決まった言葉だけにする。タスク名や操作の内容は、開いて認証を通ってから見せる
const TEXTS = { approval: 'Orioで許可待ちがあります', done: 'Orioで作業が終わりました', check: 'Orioで確認待ちがあります' }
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
    if (data?.kind === 'done' || data?.kind === 'check') kind = data.kind
    if ((kind === 'approval' ? OPEN : TASK).test(data?.open ?? '')) open = data.open
  } catch {}
  // 許可と完了は分けて、それぞれ新しいもの1つにまとめる
  const tag = kind === 'approval' ? 'orio-approval' : 'orio-done'
  event.waitUntil(self.registration.showNotification('Orio', { body: TEXTS[kind], tag, renotify: true, icon: 'icon.png', badge: 'icon.png', data: { kind, open } }))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const data = event.notification.data ?? {}
  const task = data.kind === 'done' || data.kind === 'check'
  const open = (task ? TASK : OPEN).test(data.open ?? '') ? data.open : ''
  const url = new URL(task ? (open ? `./#task=${open}` : './') : `./#approval=${open}`, self.registration.scope).href
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const shown = windows.find((x) => new URL(x.url).origin === self.location.origin)
    if (shown) {
      if (task && open) shown.postMessage({ type: 'orio-task', open })
      else if (!task) shown.postMessage({ type: 'orio-approval', open })
      await shown.focus().catch(() => {})
      return
    }
    await self.clients.openWindow(url)
  })())
})
