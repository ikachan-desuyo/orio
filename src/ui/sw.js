// スマホの通知を受けて出し、タップされたら該当の許可を開く。
// 画面の読み込みは横取りしない（古い画面が残らないように）。
const TEXT = 'Orioで許可待ちがあります'
const OPEN = /^[A-Za-z0-9-]{1,80}\/[A-Za-z0-9:_-]{1,120}$/

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('push', (event) => {
  let open = ''
  try { const data = event.data?.json(); if (OPEN.test(data?.open ?? '')) open = data.open } catch {}
  // 中身はいつも決まった言葉だけにする。タスク名や操作の内容は、開いて認証を通ってから見せる
  event.waitUntil(self.registration.showNotification('Orio', { body: TEXT, tag: 'orio-approval', renotify: true, icon: 'icon.png', badge: 'icon.png', data: { open } }))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const open = OPEN.test(event.notification.data?.open ?? '') ? event.notification.data.open : ''
  const url = new URL(`./#approval=${open}`, self.registration.scope).href
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const shown = windows.find((x) => new URL(x.url).origin === self.location.origin)
    if (shown) {
      shown.postMessage({ type: 'orio-approval', open })
      await shown.focus().catch(() => {})
      return
    }
    await self.clients.openWindow(url)
  })())
})
