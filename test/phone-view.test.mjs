import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import zlib from 'node:zlib'
import { acceptsGzip, CodexAdapter, Hub, Painter, PhoneServer } from '../dist/core.mjs'

const temp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'orio-view-')))
const hubs = []
after(async () => {
  for (const hub of hubs) hub.close()
  await fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
})

function make(root) {
  const hub = new Hub(path.join(root, 'data'), {
    codex: new CodexAdapter(() => ({ file: process.execPath, args: [path.resolve('test/fake-codex.mjs')] }), 300),
  }, () => 'x', new Painter(path.join(root, 'draw'), { comfy: 'http://127.0.0.1:9', webui: 'http://127.0.0.1:9' }, []))
  hubs.push(hub)
  return hub
}

/** 大きな道具の記録を持つタスクを用意する */
function seeded(name) {
  const root = path.join(temp, name)
  const folder = path.join(root, 'work')
  fs.mkdirSync(folder, { recursive: true })
  const first = make(root)
  first.openFolder(folder)
  const { id } = first.createSession(folder, 'codex', 'plan')
  first.close()
  const big = 'line of output\n'.repeat(20_000)
  const items = [
    { id: 'u1', at: 1, type: 'user', text: '調べて', images: [] },
    { id: 't1', at: 2, type: 'tool', title: 'コマンドを実行', detail: `type package-lock.json\n${big}`, output: big, status: 'done', startedAt: 2, endedAt: 5 },
    { id: 'th', at: 3, type: 'thought', text: big, status: 'done', startedAt: 3, endedAt: 4 },
    { id: 'r1', at: 6, type: 'text', text: '終わりました。' },
  ]
  fs.writeFileSync(path.join(root, 'data', 'sessions', id, 'items.json'), JSON.stringify(items))
  const hub = make(root)
  return { hub, root, folder, id, items }
}

test('Accept-Encoding の gzip を見分ける', () => {
  assert.equal(acceptsGzip('gzip, deflate, br'), true)
  assert.equal(acceptsGzip('br;q=1.0, gzip;q=0.8, *;q=0.1'), true)
  assert.equal(acceptsGzip('gzip;q=0'), false)
  assert.equal(acceptsGzip('identity'), false)
  assert.equal(acceptsGzip(undefined), false)
  assert.equal(acceptsGzip(['deflate', 'gzip']), true)
})

test('画面向けの履歴は長い本文を省き、開いたときに全文を返す。元の getSession は全文のまま', () => {
  const { hub, id, items } = seeded('hub')
  const full = hub.getSession(id)
  assert.equal(full.items[1].output, items[1].output)
  const view = hub.viewSession(id)
  assert.equal(view.items.length, items.length)
  assert.equal(view.items[1].clipped, true)
  assert.equal(view.items[1].output, '')
  assert.equal(view.items[2].clipped, true)
  assert.equal(view.items[3].text, '終わりました。')
  assert.ok(JSON.stringify(view).length * 50 < JSON.stringify(full).length)
  assert.equal(hub.getItem(id, 't1').output, items[1].output)
  assert.equal(hub.getItem(id, 'th').text, items[2].text)
  assert.throws(() => hub.getItem(id, 'nope'), /見つかりません/)
  // 省いた形を返しても、保存されている履歴は変わらない
  assert.equal(hub.getSession(id).items[1].output, items[1].output)
})

test('スマホ: 大きな応答は gzip で送り、省いた履歴と項目の全文を読める', async () => {
  const { hub, root, id, items } = seeded('phone')
  const server = new PhoneServer(path.join(root, 'data'), hub, path.resolve('dist/ui'), 18779)
  await server.start()
  try {
    const at = 'http://127.0.0.1:18779'
    const { code } = server.startPairing()
    const paired = await fetch(at + '/api/pair', { method: 'POST', headers: { 'X-Orio': '1' }, body: JSON.stringify({ code, name: 'iPhone' }) })
    const Cookie = paired.headers.get('set-cookie').split(';')[0]
    /** 自動で展開しない http で、送られてきたそのままの大きさと見出しを確かめる */
    const raw = (method, args, encoding) => new Promise((resolve, reject) => {
      const body = JSON.stringify({ method, args })
      const request = http.request(at + '/api/call', { method: 'POST', headers: { 'X-Orio': '1', Cookie, 'Content-Type': 'application/json', ...(encoding ? { 'Accept-Encoding': encoding } : {}) } }, (response) => {
        const parts = []
        response.on('data', (x) => parts.push(x))
        response.on('end', () => resolve({ headers: response.headers, body: Buffer.concat(parts) }))
      })
      request.on('error', reject)
      request.end(body)
    })
    const plain = await raw('getSession', [id])
    assert.equal(plain.headers['content-encoding'], undefined)
    const zipped = await raw('getSession', [id], 'gzip, deflate')
    assert.equal(zipped.headers['content-encoding'], 'gzip')
    assert.match(zipped.headers.vary, /Accept-Encoding/)
    assert.ok(zipped.body.length * 5 < plain.body.length, `${zipped.body.length} / ${plain.body.length}`)
    assert.deepEqual(JSON.parse(zlib.gunzipSync(zipped.body)), JSON.parse(plain.body))
    // 小さな応答は縮めない
    const small = await raw('getItem', [id, 'r1'], 'gzip')
    assert.equal(small.headers['content-encoding'], undefined)
    assert.equal(JSON.parse(small.body).value.text, '終わりました。')

    const view = await raw('viewSession', [id], 'gzip')
    const session = JSON.parse(view.headers['content-encoding'] === 'gzip' ? zlib.gunzipSync(view.body) : view.body).value
    assert.equal(session.items[1].clipped, true)
    assert.ok(view.body.length < 2000, `省いた履歴は小さい: ${view.body.length}`)
    const item = await raw('getItem', [id, 't1'], 'gzip')
    assert.equal(JSON.parse(zlib.gunzipSync(item.body)).value.output, items[1].output)

    // ブラウザーと同じく自動で展開する fetch でも読める
    const reply = await (await fetch(at + '/api/call', { method: 'POST', headers: { 'X-Orio': '1', Cookie }, body: JSON.stringify({ method: 'getSession', args: [id] }) })).json()
    assert.equal(reply.value.items[1].output, items[1].output)
  } finally {
    await server.stop()
  }
})
