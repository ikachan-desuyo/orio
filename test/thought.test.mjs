import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { ClaudeAdapter, CodexAdapter, GeminiAdapter, Hub } from '../dist/core.mjs'
import { finishedToolTime } from '../src/ui/tool-time.mts'

function setup(t, adapters) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'orio-thought-')))
  const folder = path.join(root, 'work')
  fs.mkdirSync(folder)
  const hubs = []
  t.after(() => {
    for (const hub of hubs) hub.close()
    fs.rmSync(root, { recursive: true, force: true })
  })
  const make = () => {
    const hub = new Hub(root, adapters, () => 'x')
    hubs.push(hub)
    return hub
  }
  return { hub: make(), folder, make, root }
}
async function until(check) {
  for (let i = 0; i < 300; i++) { const value = check(); if (value) return value; await new Promise((r) => setTimeout(r, 20)) }
  throw new Error('時間切れ')
}
const settled = (hub, id) => until(() => hub.busy === 0 && hub.getSession(id))
const kinds = (session) => session.items.map((x) => x.type).join()
const thoughts = (session) => session.items.filter((x) => x.type === 'thought')

test('思考の時間を記録し、返答・道具・ターンの終わり・停止で閉じる。依頼の経過時間も持つ', async (t) => {
  const startedAt = Date.now()
  let now = startedAt
  t.mock.method(Date, 'now', () => now)
  const step = { ready: Promise.withResolvers(), go: Promise.withResolvers() }
  const { hub, folder, make } = setup(t, {
    codex: {
      close() {},
      async run({ sink, signal, text }) {
        if (text === '止める') {
          sink.thought('a', '止まる前')
          step.ready.resolve()
          await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
          return { plan: null }
        }
        sink.thought('a', '一つ目')
        now += 2000
        sink.thought('a', '一つ目の続き')
        now += 1000
        sink.text('m1', '返答')
        sink.thought('b', '')
        now += 4000
        sink.tool('c1', { title: 'コマンドを実行', detail: 'ls', status: 'running' })
        sink.tool('c1', { status: 'done' })
        sink.thought('c', '最後')
        now += 5000
        sink.thought('d', 'すぐ閉じる')
        now += 1000
        sink.thought('d', 'すぐ閉じる。', true)
        sink.thought('e', '終わりまで')
        now += 3000
        return { plan: null }
      },
    },
  })
  const { id } = hub.createSession(folder, 'codex', 'ask')
  const seen = []
  hub.listen((event) => { if (event.type === 'session' && event.meta.id === id) seen.push(event.meta.runningSince) })
  await hub.send(id, '考えて')
  let session = await settled(hub, id)
  assert.ok(seen.includes(startedAt), '始めた時刻を画面に送る')
  assert.equal(session.runningSince, 0)
  assert.equal(kinds(session), 'user,thought,text,thought,tool,thought,thought,thought')
  assert.deepEqual(thoughts(session).map((x) => [x.text, x.status, finishedToolTime(x)]), [
    ['一つ目の続き', 'done', 3000], ['', 'done', 4000], ['最後', 'done', 5000], ['すぐ閉じる。', 'done', 1000], ['終わりまで', 'done', 3000],
  ])
  // 返答として扱うのは、本当の返答だけ
  assert.deepEqual(session.items.filter((x) => x.type === 'text').map((x) => x.text), ['返答'])

  await hub.send(id, '止める')
  await step.ready.promise
  assert.equal(hub.getSession(id).activity, '考えています')
  assert.ok(hub.getSession(id).runningSince > 0)
  now += 6000
  await hub.stop(id)
  session = hub.getSession(id)
  const stopped = thoughts(session).at(-1)
  assert.deepEqual([stopped.status, finishedToolTime(stopped)], ['done', 6000])
  assert.equal(session.runningSince, 0)

  // 履歴から読み直しても、時間はそのまま
  hub.close()
  assert.deepEqual(thoughts(make().getSession(id)).map(finishedToolTime), [3000, 4000, 5000, 1000, 3000, 6000])
})

test('考えている途中で途切れた履歴は、時間の推測なしで閉じる', (t) => {
  const { hub, folder, make, root } = setup(t, { codex: { close() {}, async run() { return { plan: null } } } })
  const { id } = hub.createSession(folder, 'codex', 'ask')
  hub.close()
  const at = Date.now() - 60_000
  fs.writeFileSync(path.join(root, 'sessions', id, 'items.json'), JSON.stringify([{ id: 'x', at, type: 'thought', text: '途中', status: 'running', startedAt: at }]), 'utf8')
  const [item] = thoughts(make().getSession(id))
  assert.equal(item.status, 'done')
  assert.equal(finishedToolTime(item), null)
})

test('思考の中身が長いときは、後ろを残して切り詰める', async (t) => {
  const { hub, folder } = setup(t, { codex: { close() {}, async run({ sink }) { sink.thought('a', 'あ'.repeat(30_000)); return { plan: null } } } })
  const { id } = hub.createSession(folder, 'codex', 'ask')
  await hub.send(id, '長く')
  const [item] = thoughts(await settled(hub, id))
  assert.ok(item.text.length < 21_000)
  assert.match(item.text, /^…（前を省略）/)
})

test('Gemini: 思考の中身を受け取り、道具や返答に移ったら閉じる。計画や返答には混ぜない', async (t) => {
  const { hub, folder } = setup(t, { gemini: new GeminiAdapter(() => ({ file: process.execPath, args: [path.resolve('test/fake-gemini.mjs')] }), 300) })
  const { id } = hub.createSession(folder, 'gemini', 'ask')
  await hub.send(id, '思考して')
  let session = await settled(hub, id)
  assert.equal(kinds(session), 'user,thought,tool,thought,text')
  assert.deepEqual(thoughts(session).map((x) => [x.text, x.status]), [['まずa.txt を読む', 'done'], ['次に答える', 'done']])
  assert.ok(thoughts(session).every((x) => finishedToolTime(x) !== null))
  assert.equal(session.items.at(-1).text, '答え')
  // 返答のないまま終わっても、考えていた時間は閉じる
  await hub.send(id, '考えたまま')
  session = await settled(hub, id)
  assert.deepEqual([session.items.at(-1).type, session.items.at(-1).text, session.items.at(-1).status], ['thought', '途中', 'done'])
})

test('Codex: 思考の要約を段落ごとに受け取り、要約が無いものは中身なしで閉じる。計画には混ぜない', async (t) => {
  const { hub, folder } = setup(t, { codex: new CodexAdapter(() => ({ file: process.execPath, args: [path.resolve('test/fake-codex.mjs')] }), 300) })
  const ask = hub.createSession(folder, 'codex', 'ask')
  await hub.send(ask.id, '思考して')
  let session = await settled(hub, ask.id)
  assert.equal(kinds(session), 'user,thought,thought,text')
  assert.deepEqual(thoughts(session).map((x) => [x.text, x.status]), [['**計画**を立てる\n\n確かめる', 'done'], ['', 'done']])
  assert.equal(session.items.at(-1).text, '答え')

  const plan = hub.createSession(folder, 'codex', 'plan')
  await hub.send(plan.id, '思考して')
  session = await settled(hub, plan.id)
  assert.equal(kinds(session), 'user,thought,thought,plan')
  assert.equal(session.items.at(-1).text, '計画の本文')
})

test('Codex: 思考の要約を頼む。自分の設定で決めているときと、ほかのサービスにつないでいるときは頼まない', async (t) => {
  const fake = (env) => () => ({ file: process.execPath, args: [path.resolve('test/fake-codex.mjs')], env: { ...process.env, ...env } })
  const host = { name: 'つなぎ先', async models() { return [{ id: 'm1', label: 'M1', efforts: [], standard: true }] }, async thread() { return {} }, explain: (x) => x, async spent() {} }
  const { hub, folder } = setup(t, {
    codex: new CodexAdapter(fake({}), 300),
    claude: new CodexAdapter(fake({ FAKE_CODEX_SUMMARY: 'detailed' }), 300),
    gemini: new CodexAdapter(fake({}), 300, host),
  })
  const reply = async (agent) => {
    const { id } = hub.createSession(folder, agent, 'ask')
    await hub.send(id, '要約は')
    return (await settled(hub, id)).items.at(-1).text
  }
  assert.equal(await reply('codex'), 'auto')
  assert.equal(await reply('claude'), 'なし')
  assert.equal(await reply('gemini'), 'なし')
})

test('Claude: 思考のまとまりを逐次受け取り、終わりの知らせで閉じる', async (t) => {
  const query = ({ prompt }) => {
    const run = (async function* () {
      await prompt[Symbol.asyncIterator]().next()
      yield { type: 'system', subtype: 'init', session_id: 's1' }
      const stream = (event) => ({ type: 'stream_event', event })
      yield stream({ type: 'message_start', message: { id: 'm' } })
      yield stream({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } })
      yield stream({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '考え' } })
      yield stream({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '中' } })
      yield stream({ type: 'content_block_stop', index: 0 })
      // 中身を見せないモデルでは、空の思考が届く
      yield stream({ type: 'content_block_start', index: 1, content_block: { type: 'thinking', thinking: '' } })
      yield stream({ type: 'content_block_stop', index: 1 })
      yield stream({ type: 'content_block_start', index: 2, content_block: { type: 'text' } })
      yield stream({ type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: '答え' } })
      yield { type: 'assistant', uuid: 'a', message: { content: [{ type: 'thinking', thinking: '考え中' }, { type: 'text', text: '答え' }] } }
      yield { type: 'result', is_error: false }
    })()
    return Object.assign(run, { interrupt: async () => {}, close() {} })
  }
  const { hub, folder } = setup(t, { claude: new ClaudeAdapter(async () => query, () => 'claude.exe') })
  const { id } = hub.createSession(folder, 'claude', 'ask')
  await hub.send(id, 'やって')
  const session = await settled(hub, id)
  assert.equal(kinds(session), 'user,thought,thought,text')
  assert.deepEqual(thoughts(session).map((x) => [x.text, x.status]), [['考え中', 'done'], ['', 'done']])
  assert.deepEqual(session.items.filter((x) => x.type === 'text').map((x) => x.text), ['答え'])
})
