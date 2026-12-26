// 依頼が終わったときの通知（PCとスマホ）
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { CHECK_TEXT, CodexAdapter, DONE_TEXT, GeminiAdapter, Hub, Painter, pcNotice, PhoneServer, PUSH_TEXT, shouldNotifyPc } from '../dist/core.mjs'

const temp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'orio-notify-')))
const hubs = []
after(() => { for (const hub of hubs) hub.close(); fs.rmSync(temp, { recursive: true, force: true }) })

function setup(name, before) {
  const root = path.join(temp, name)
  const folder = path.join(root, 'work')
  fs.mkdirSync(folder, { recursive: true })
  fs.mkdirSync(path.join(root, 'data'), { recursive: true })
  before?.(path.join(root, 'data'))
  const hub = new Hub(path.join(root, 'data'), {
    codex: new CodexAdapter(() => ({ file: process.execPath, args: [path.resolve('test/fake-codex.mjs')] }), 300),
    gemini: new GeminiAdapter(() => ({ file: process.execPath, args: [path.resolve('test/fake-gemini.mjs')] }), 300),
  }, () => 'x', new Painter(path.join(root, 'draw'), { comfy: 'http://127.0.0.1:9', webui: 'http://127.0.0.1:9' }, []))
  hubs.push(hub)
  hub.openFolder(folder)
  const told = []
  hub.listen((x) => { if (x.type === 'attention') told.push([x.session, x.kind]) })
  return { hub, folder, root, told }
}
async function until(check) {
  for (let i = 0; i < 300; i++) { const value = await check(); if (value) return value; await new Promise((r) => setTimeout(r, 20)) }
  throw new Error('時間切れ')
}
const quiet = (hub) => until(() => hub.busy === 0 && hub.state().sessions.every((x) => x.held || !x.inbox.length))
const pause = (ms = 150) => new Promise((r) => setTimeout(r, ms))

test('PCの通知: 文面と、出すとき', () => {
  assert.deepEqual(pcNotice('done', '調べ役', 'Orioの調整'), { title: 'Orio・Orioの調整', body: '「調べ役」の作業が終わりました' })
  assert.equal(pcNotice('plan', 'a').body, '「a」の計画の確認を待っています')
  assert.equal(pcNotice('question', 'a').title, 'Orio')
  assert.match(pcNotice('approval', 'a').body, /許可を待って/)
  assert.match(pcNotice('failed', 'a').body, /問題が起きて/)
  // 長い名前は短くする
  const long = pcNotice('done', 'あ'.repeat(200), 'い'.repeat(200))
  assert.ok(long.body.length < 60 && long.title.length < 50)
  assert.equal(pcNotice('done', '  ').body, '「タスク」の作業が終わりました')
  // 窓を前で見ているときは出さない。隠れている、最小化、ほかの窓を見ているときは出す
  const view = (x) => ({ visible: true, focused: true, minimized: false, ...x })
  assert.equal(shouldNotifyPc(true, view({})), false)
  assert.equal(shouldNotifyPc(true, view({ focused: false })), true)
  assert.equal(shouldNotifyPc(true, view({ visible: false })), true)
  assert.equal(shouldNotifyPc(true, view({ minimized: true })), true)
  assert.equal(shouldNotifyPc(true, null), true)
  assert.equal(shouldNotifyPc(false, view({ visible: false })), false)
})

test('PCの通知の設定: 前の版の設定でも読め、切り替えられる', () => {
  const { hub, root } = setup('settings', (data) => fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ palette: 'budou', recent: [] })))
  assert.equal(hub.state().settings.notifyPc, true)
  assert.equal(hub.state().settings.palette, 'budou')
  hub.setSettings({ notifyPc: false })
  assert.equal(hub.state().settings.notifyPc, false)
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'data', 'settings.json'), 'utf8')).notifyPc, false)
  assert.throws(() => hub.setSettings({ notifyPc: 'yes' }), /通知の設定/)
})

test('知らせる区切り: 完了、確認待ち、手で止めたとき', async () => {
  const { hub, folder, told } = setup('attention')
  const a = hub.createSession(folder, 'gemini', 'ask')
  await hub.send(a.id, 'こんにちは')
  await quiet(hub)
  assert.deepEqual(told, [[a.id, 'done']])

  // 許可待ちは、待ち始めたときに1度。答えて終わったら完了
  told.length = 0
  await hub.send(a.id, 'コマンド')
  await until(() => hub.pendingApprovals().length === 1)
  assert.deepEqual(told, [[a.id, 'approval']])
  hub.resolveApproval(a.id, hub.pendingApprovals()[0].item.id, 'no')
  await quiet(hub)
  assert.deepEqual(told, [[a.id, 'approval'], [a.id, 'done']])

  // 手で止めたときは知らせない
  told.length = 0
  await hub.send(a.id, '終わらない')
  await until(() => hub.getSession(a.id).status === 'running')
  await hub.stop(a.id)
  await quiet(hub)
  await pause()
  assert.deepEqual(told, [])

  // 計画の確認待ち
  const p = hub.createSession(folder, 'gemini', 'plan')
  await hub.send(p.id, '計画して')
  await until(() => hub.getSession(p.id).status === 'waiting')
  assert.deepEqual(told, [[p.id, 'plan']])
})

test('知らせる区切り: 依頼元に返事をするだけの完了は知らせない', async () => {
  const { hub, folder, told } = setup('relay')
  const a = hub.createSession(folder, 'gemini', 'ask')
  const b = hub.createSession(folder, 'gemini', 'ask', a.work)
  // b が終わって a に返事をし、a が続きを終えたときだけ知らせる
  hub.pass(a.id, b.id, 'お願い', true)
  await quiet(hub)
  await pause()
  assert.ok(hub.getSession(a.id).items.some((x) => x.type === 'user' && x.reply))
  assert.deepEqual(told, [[a.id, 'done']])

  // 返事を頼まない渡し方なら、b の完了がそのまま区切りになる
  told.length = 0
  hub.pass(a.id, b.id, '見て', false)
  await quiet(hub)
  await pause()
  assert.deepEqual(told, [[b.id, 'done']])
})

test('知らせる区切り: 再起動で戻したタスクは知らせない', async () => {
  const { hub, folder, root } = setup('restore')
  const a = hub.createSession(folder, 'gemini', 'ask')
  await hub.send(a.id, '終わらない')
  await until(() => hub.getSession(a.id).status === 'running')
  hub.close()
  const told = []
  const again = new Hub(path.join(root, 'data'), {}, () => 'x', new Painter(path.join(root, 'draw2'), { comfy: 'http://127.0.0.1:9', webui: 'http://127.0.0.1:9' }, []))
  hubs.push(again)
  again.listen((x) => { if (x.type === 'attention') told.push(x) })
  assert.equal(again.getSession(a.id).status, 'idle')
  await pause()
  assert.deepEqual(told, [])
})

test('スマホの通知: 完了の通知は選んだ端末にだけ、決まった言葉で送る', async () => {
  const token = crypto.randomBytes(32).toString('base64url')
  const endpoint = 'https://web.push.apple.com/abc'
  const keys = { p256dh: 'B' + 'x'.repeat(86), auth: 'a'.repeat(22) }
  // 前の版で登録し、許可待ちの通知を受けていた端末
  const { hub, folder, root } = setup('push', (data) => fs.writeFileSync(path.join(data, 'phone.json'), JSON.stringify({
    enabled: true,
    devices: [{ id: 'd1', name: 'iPhone', createdAt: 1, lastSeen: 1, hash: crypto.createHash('sha256').update(token).digest('hex'), push: { endpoint, keys } }],
  })))
  const sent = []
  const server = new PhoneServer(path.join(root, 'data'), hub, path.resolve('dist/ui'), 18781, async (target, payload, vapid, topic) => { sent.push({ target, payload: JSON.parse(payload), raw: payload, topic }) })
  server.publicOrigin = 'https://pc.example.ts.net:8443'
  await server.start()
  try {
    const post = (body) => fetch('http://127.0.0.1:18781/api/push', { method: 'POST', headers: { 'X-Orio': '1', Cookie: `orio_device=${token}` }, body: JSON.stringify(body) }).then((x) => x.json())
    // 前の版の端末は、許可待ちだけを受ける
    const status = (await post({ do: 'status' })).value
    assert.deepEqual([status.on, status.approval, status.done], [true, true, false])
    assert.deepEqual(Object.keys(server.devices[0]).sort(), ['createdAt', 'id', 'lastSeen', 'name'])

    const a = hub.createSession(folder, 'gemini', 'ask')
    hub.rename(a.id, '秘密のタスク名')
    await hub.send(a.id, '秘密の依頼')
    await quiet(hub)
    await pause()
    assert.deepEqual(sent, [])

    // 完了も選ぶ
    const chosen = (await post({ do: 'choose', done: true })).value
    assert.deepEqual([chosen.approval, chosen.done], [true, true])
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'data', 'phone.json'), 'utf8')).devices[0].notifyDone, true)
    assert.equal((await post({ do: 'choose', done: 'yes' })).ok, false)
    await hub.send(a.id, '秘密の依頼')
    await until(() => sent.length === 1)
    assert.deepEqual(sent[0].payload, { kind: 'done', body: DONE_TEXT, open: a.id })
    assert.equal(sent[0].topic, 'orio-done')
    assert.equal(sent[0].target.endpoint, endpoint)
    assert.ok(!/秘密|gemini|はい/i.test(sent[0].raw))

    // 計画の確認待ちは「確認待ち」
    const p = hub.createSession(folder, 'gemini', 'plan')
    hub.rename(p.id, '秘密の計画')
    await hub.send(p.id, '計画して')
    await until(() => sent.length === 2)
    assert.deepEqual(sent[1].payload, { kind: 'check', body: CHECK_TEXT, open: p.id })

    // 許可待ちは今までどおり。完了だけ選ばない端末には、許可待ちだけが届く
    sent.length = 0
    await post({ do: 'choose', done: false })
    await hub.send(a.id, 'コマンド')
    await until(() => sent.length === 1)
    assert.deepEqual(Object.keys(sent[0].payload).sort(), ['body', 'open'])
    assert.equal(sent[0].payload.body, PUSH_TEXT)
    assert.equal(sent[0].topic, 'orio-approval')
    hub.resolveApproval(a.id, hub.pendingApprovals()[0].item.id, 'no')
    await quiet(hub)
    await pause()
    assert.equal(sent.length, 1)

    // 許可待ちを切ると、許可待ちも送らない
    await post({ do: 'choose', approval: false, done: true })
    sent.length = 0
    await hub.send(a.id, 'コマンド')
    await until(() => hub.pendingApprovals().length === 1)
    await pause()
    assert.deepEqual(sent, [])
    // 手で止めたら、完了も送らない
    await hub.stop(a.id)
    await quiet(hub)
    await pause()
    assert.deepEqual(sent, [])

    // 通知をやめた端末には送らない
    await post({ do: 'unsubscribe' })
    await hub.send(a.id, 'こんにちは')
    await quiet(hub)
    await pause()
    assert.deepEqual(sent, [])
  } finally { await server.stop() }
})
