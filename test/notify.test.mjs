// 依頼が終わったときの通知（PCとスマホ）
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { CHECK_TEXT, CodexAdapter, DONE_TEXT, GeminiAdapter, Hub, Painter, pcNotice, PhoneServer, PUSH_TEXT, pushFailure, shouldNotifyPc, TEST_TEXT } from '../dist/core.mjs'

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

function assertPushTopic(topic, expected) {
  assert.match(topic, /^(?:[A-Za-z0-9_-]{4}){1,8}$/, 'Topic は URL-safe Base64 の文字を4文字単位で32文字以内にする')
  assert.equal(topic, expected)
}

test('PCの通知: 文面と、出すとき', () => {
  assert.deepEqual(pcNotice('done', '調べ役', 'Orioの調整'), { title: 'Orio・Orioの調整', body: '「調べ役」の作業が終わりました' })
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
  const a = hub.createSession(folder, 'gemini')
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

  // 質問の答え待ち
  const p = hub.createSession(folder, 'codex')
  await hub.send(p.id, '質問して')
  await until(() => hub.getSession(p.id).status === 'waiting')
  assert.deepEqual(told, [[p.id, 'question']])
})

test('知らせる区切り: 依頼元に返事をするだけの完了は知らせない', async () => {
  const { hub, folder, told } = setup('relay')
  const a = hub.createSession(folder, 'gemini')
  const b = hub.createSession(folder, 'gemini', a.work)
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
  const a = hub.createSession(folder, 'gemini')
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

    const a = hub.createSession(folder, 'gemini')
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
    assertPushTopic(sent[0].topic, 'orio-updated')
    assert.equal(sent[0].target.endpoint, endpoint)
    assert.ok(!/秘密|gemini|はい/i.test(sent[0].raw))

    // 質問の答え待ちは「確認待ち」
    const p = hub.createSession(folder, 'codex')
    hub.rename(p.id, '秘密の質問')
    await hub.send(p.id, '質問して')
    await until(() => sent.length === 2)
    assert.deepEqual(sent[1].payload, { kind: 'check', body: CHECK_TEXT, open: p.id })
    assertPushTopic(sent[1].topic, 'orio-updated')
    const question = hub.getSession(p.id).items.find((x) => x.type === 'question')
    hub.answerQuestion(p.id, question.id, { q: ['A'] })
    await quiet(hub)
    await until(() => sent.length === 3)

    // 許可待ちは今までどおり。完了だけ選ばない端末には、許可待ちだけが届く
    sent.length = 0
    await post({ do: 'choose', done: false })
    await hub.send(a.id, 'コマンド')
    await until(() => sent.length === 1)
    assert.deepEqual(Object.keys(sent[0].payload).sort(), ['body', 'open'])
    assert.equal(sent[0].payload.body, PUSH_TEXT)
    assertPushTopic(sent[0].topic, 'orio-approve')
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

test('スマホの通知: 失敗の理由は短く、届け先や鍵を含めない', () => {
  assert.equal(pushFailure(Object.assign(new Error('x'), { statusCode: 403, body: '{"reason":"BadJwtToken"}' })), '403 配信サービスに断られました（鍵が変わった可能性があります）（{"reason":"BadJwtToken"}）')
  const leaked = pushFailure(Object.assign(new Error('x'), { statusCode: 400, body: `bad https://web.push.apple.com/${'Q'.repeat(60)} token ${'k'.repeat(40)}` }))
  assert.match(leaked, /^400 /)
  assert.ok(!/apple\.com|QQQQ|kkkk/.test(leaked), leaked)
  assert.ok(pushFailure(Object.assign(new Error('x'), { statusCode: 500, body: 'z'.repeat(500) })).length <= 160)
  assert.equal(pushFailure(new Error('connect ETIMEDOUT')), 'connect ETIMEDOUT')
  assert.equal(pushFailure(null), '配信サービスにつながりませんでした')
})

test('スマホの通知: テスト通知と、送れなかったときの記録', async () => {
  const token = crypto.randomBytes(32).toString('base64url')
  const endpoint = 'https://web.push.apple.com/test-endpoint-abc'
  const keys = { p256dh: 'B' + 'x'.repeat(86), auth: 'a'.repeat(22) }
  const { hub, folder, root } = setup('push-test', (data) => fs.writeFileSync(path.join(data, 'phone.json'), JSON.stringify({
    enabled: true,
    devices: [{ id: 'd1', name: 'iPhone', createdAt: 1, lastSeen: 1, hash: crypto.createHash('sha256').update(token).digest('hex'), push: { endpoint, keys }, notifyDone: true }],
  })))
  const sent = []
  let fail = null
  const server = new PhoneServer(path.join(root, 'data'), hub, path.resolve('dist/ui'), 18782, async (target, payload, vapid, topic) => {
    sent.push({ target, payload: JSON.parse(payload), raw: payload, topic, vapid })
    if (fail) throw fail
  })
  server.publicOrigin = 'https://pc.example.ts.net:8443'
  await server.start()
  const saved = () => JSON.parse(fs.readFileSync(path.join(root, 'data', 'phone.json'), 'utf8')).devices[0]
  try {
    const post = (body) => fetch('http://127.0.0.1:18782/api/push', { method: 'POST', headers: { 'X-Orio': '1', Cookie: `orio_device=${token}` }, body: JSON.stringify(body) }).then((x) => x.json())
    // 成功: 押した端末にだけ、決まった言葉を送り、その場で結果を返す
    const ok = await post({ do: 'test' })
    assert.equal(ok.ok, true)
    assert.equal(sent.length, 1)
    assert.deepEqual(sent[0].payload, { kind: 'test', body: TEST_TEXT })
    assert.equal(TEST_TEXT, 'Orioのテスト通知です')
    assertPushTopic(sent[0].topic, 'orio-testing')
    assert.equal(sent[0].vapid.subject, 'https://ikachan-desuyo.github.io/orio/')
    assert.equal(ok.value.on, true)
    assert.equal(ok.value.last.ok, true)
    assert.equal(ok.value.lastOk, ok.value.last.at)
    const firstOk = ok.value.lastOk
    // 記録は画面に出すだけ。端末の一覧には出さない
    assert.deepEqual(Object.keys(server.devices[0]).sort(), ['createdAt', 'id', 'lastSeen', 'name'])

    // 失敗（400・403）: 理由を返し、記録し、届け先はそのまま
    for (const code of [400, 403]) {
      fail = Object.assign(new Error('Received unexpected response code'), { statusCode: code, body: `{"reason":"Bad"} ${endpoint}`, endpoint })
      const bad = await post({ do: 'test' })
      assert.equal(bad.ok, true)
      assert.equal(bad.value.on, true)
      assert.equal(bad.value.last.ok, false)
      assert.match(bad.value.last.note, new RegExp(`^${code} `))
      assert.ok(!bad.value.last.note.includes('apple.com') && !JSON.stringify(bad.value).includes(endpoint))
      // 最後に送れた時刻は残る
      assert.equal(bad.value.lastOk, firstOk)
      assert.equal(saved().lastPush.ok, false)
      assert.equal((await post({ do: 'status' })).value.last.note, bad.value.last.note)
    }

    for (const { topic } of sent) assertPushTopic(topic, 'orio-testing')

    // 普段の通知の失敗も、握りつぶさずに記録する
    sent.length = 0
    fail = Object.assign(new Error('x'), { statusCode: 403, body: 'forbidden' })
    const a = hub.createSession(folder, 'gemini')
    await hub.send(a.id, 'こんにちは')
    await until(() => sent.length === 1)
    await until(async () => (await post({ do: 'status' })).value.last.note === '403 配信サービスに断られました（鍵が変わった可能性があります）（forbidden）')
    assert.equal(sent[0].payload.kind, 'done')
    assertPushTopic(sent[0].topic, 'orio-updated')
    sent.length = 0

    // 404・410: 届け先を消す（今までどおり）
    for (const code of [404, 410]) {
      fail = null
      if (!saved().push) await post({ do: 'subscribe', subscription: { endpoint, keys } })
      fail = Object.assign(new Error('gone'), { statusCode: code })
      const gone = await post({ do: 'test' })
      assert.equal(gone.ok, true)
      assert.equal(gone.value.on, false)
      assert.match(gone.value.last.note, new RegExp(`^${code} 届け先が無くなりました`))
      assert.equal(saved().push, undefined)
    }
    for (const { topic } of sent) assertPushTopic(topic, 'orio-testing')

    // 通知が有効でない端末には送らない
    sent.length = 0
    const off = await post({ do: 'test' })
    assert.equal(off.ok, false)
    assert.match(off.error, /有効になっていません/)
    assert.deepEqual(sent, [])
  } finally { await server.stop() }
})

test('スマホの通知: Orioを前に出して見ている端末には送らない', async () => {
  const hash = (x) => crypto.createHash('sha256').update(x).digest('hex')
  const keys = { p256dh: 'B' + 'x'.repeat(86), auth: 'a'.repeat(22) }
  const t1 = crypto.randomBytes(32).toString('base64url')
  const t2 = crypto.randomBytes(32).toString('base64url')
  const e1 = 'https://web.push.apple.com/front-1'
  const e2 = 'https://fcm.googleapis.com/fcm/send/front-2'
  const { hub, folder, root } = setup('push-front', (data) => fs.writeFileSync(path.join(data, 'phone.json'), JSON.stringify({
    enabled: true,
    devices: [
      { id: 'd1', name: 'iPhone', createdAt: 1, lastSeen: 1, hash: hash(t1), push: { endpoint: e1, keys }, notifyDone: true },
      { id: 'd2', name: 'Android', createdAt: 1, lastSeen: 1, hash: hash(t2), push: { endpoint: e2, keys }, notifyDone: true },
    ],
  })))
  const sent = []
  const server = new PhoneServer(path.join(root, 'data'), hub, path.resolve('dist/ui'), 18783, async (target, payload) => { sent.push({ to: target.endpoint, kind: JSON.parse(payload).kind ?? 'approval' }) })
  server.publicOrigin = 'https://pc.example.ts.net:8443'
  await server.start()
  const saved = () => JSON.parse(fs.readFileSync(path.join(root, 'data', 'phone.json'), 'utf8')).devices
  const post = (token, body) => fetch('http://127.0.0.1:18783/api/push', { method: 'POST', headers: { 'X-Orio': '1', Cookie: `orio_device=${token}` }, body: JSON.stringify(body) }).then((x) => x.json())
  /** 画面とのつながり（SSE）。届いた知らせをためる */
  const open = async (token) => {
    const stop = new AbortController()
    const response = await fetch('http://127.0.0.1:18783/api/events', { headers: { Cookie: `orio_device=${token}` }, signal: stop.signal })
    const stream = { text: '', close: () => stop.abort() }
    void (async () => { try { for await (const part of response.body) stream.text += Buffer.from(part).toString() } catch {} })()
    return stream
  }
  const to = (endpoint) => sent.filter((x) => x.to === endpoint).map((x) => x.kind)
  try {
    const s1 = await open(t1)
    await open(t2)
    // 1台目だけ前に出す
    assert.equal((await post(t1, { do: 'front', visible: true })).ok, true)
    assert.equal((await post(t1, { do: 'front', visible: 'yes' })).ok, false)

    // 完了: 前の端末には送らず、裏の端末には送る
    const a = hub.createSession(folder, 'gemini')
    await hub.send(a.id, 'こんにちは')
    await until(() => to(e2).length === 1)
    await pause()
    assert.deepEqual(to(e1), [])
    assert.deepEqual(to(e2), ['done'])

    // 許可待ち: 前の端末には送らないが、画面への知らせ（SSE）とアプリ内の許可待ちはそのまま
    await hub.send(a.id, 'コマンド')
    await until(() => hub.pendingApprovals().length === 1)
    await until(() => to(e2).length === 2)
    await until(() => s1.text.includes('"type":"approval"'))
    await pause()
    assert.deepEqual(to(e1), [])
    assert.deepEqual(to(e2), ['done', 'approval'])
    hub.resolveApproval(a.id, hub.pendingApprovals()[0].item.id, 'no')
    await quiet(hub)
    await until(() => to(e2).length === 3)

    // 確認待ち
    const p = hub.createSession(folder, 'codex')
    await hub.send(p.id, '質問して')
    await until(() => to(e2).length === 4)
    await pause()
    assert.deepEqual(to(e1), [])
    assert.equal(to(e2)[3], 'check')
    hub.answerQuestion(p.id, hub.getSession(p.id).items.find((x) => x.type === 'question').id, { q: ['A'] })
    await quiet(hub)
    await until(() => to(e2).length === 5)
    assert.deepEqual(to(e1), [])
    // 送らなかったことは、失敗として残さない
    assert.equal(saved()[0].lastPush, undefined)
    assert.equal((await post(t1, { do: 'status' })).value.last, undefined)

    // テスト通知は前に出ていても送る
    const tested = await post(t1, { do: 'test' })
    assert.equal(tested.value.last.ok, true)
    assert.deepEqual(to(e1), ['test'])

    // 裏に回したら、また送る
    sent.length = 0
    await post(t1, { do: 'front', visible: false })
    await hub.send(a.id, 'こんにちは')
    await until(() => to(e1).length === 1 && to(e2).length === 1)
    assert.deepEqual(to(e1), ['done'])

    // 画面とのつながりが切れたら、「裏に回った」が届かなくても送る
    sent.length = 0
    await post(t1, { do: 'front', visible: true })
    s1.close()
    await pause(300)
    await hub.send(a.id, 'こんにちは')
    await until(() => to(e1).length === 1 && to(e2).length === 1)

    // 知らせ直しが途切れて期限が切れたら、つながっていても送る
    sent.length = 0
    const s3 = await open(t1)
    server.frontMs = 300
    await post(t1, { do: 'front', visible: true })
    await hub.send(a.id, 'こんにちは')
    await until(() => to(e2).length === 1)
    await pause()
    assert.deepEqual(to(e1), [], '期限内は送らない')
    await pause(400)
    await hub.send(a.id, 'こんにちは')
    await until(() => to(e1).length === 1 && to(e2).length === 2)
    s3.close()
  } finally { await server.stop() }
})

test('スマホの通知: 通知を出す仕組みは、決まった言葉と、毎回別の tag を使う', () => {
  const sw = fs.readFileSync(path.resolve('src/ui/sw.js'), 'utf8')
  assert.match(sw, /test: 'Orioのテスト通知です'/)
  assert.ok(sw.includes(`approval: '${PUSH_TEXT}'`) && sw.includes(`done: '${DONE_TEXT}'`) && sw.includes(`check: '${CHECK_TEXT}'`))
  // 決まった tag で上書きすると、iPhoneで2回目からバナーや音が出ないことがある
  assert.ok(!/tag = kind === 'approval' \? 'orio-approval'/.test(sw))
  assert.match(sw, /const tag = `orio-\$\{kind\}-\$\{Date\.now\(\)\}/)
  assert.ok(!/renotify/.test(sw))
})
