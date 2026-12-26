import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { Hub } from '../dist/core.mjs'
import { finishedToolTime, formatElapsed, toolStart } from '../src/ui/tool-time.mts'

const command = { type: 'tool', title: 'コマンドを実行', detail: 'npm test', output: '' }

function setup(t, run) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'orio-tool-time-')))
  const folder = path.join(root, 'work')
  fs.mkdirSync(folder)
  const hubs = []
  t.after(() => {
    for (const hub of hubs) hub.close()
    fs.rmSync(root, { recursive: true, force: true })
  })
  const make = () => {
    const hub = new Hub(root, { codex: { run, close() {} } }, () => 'x')
    hubs.push(hub)
    return hub
  }
  return { hub: make(), folder, make, root }
}

test('経過時間を秒・分・時間で表す', () => {
  for (const [ms, expected] of [
    [0, '0s'], [999, '0s'], [23_999, '23s'], [60_000, '1m 00s'],
    [623_000, '10m 23s'], [3_600_000, '1h 00m 00s'], [3_725_000, '1h 02m 05s'],
  ]) assert.equal(formatElapsed(ms), expected)
})

test('実行中の古い記録は表示時刻を使い、終了した記録は開始と終了がそろっているときだけ時間を出す', () => {
  const old = { ...command, id: 'old', at: 10_000 }
  assert.equal(toolStart({ ...old, status: 'running' }), old.at)
  assert.equal(finishedToolTime({ ...old, status: 'done' }), null)
  assert.equal(finishedToolTime({ ...old, status: 'done', endedAt: 20_000 }), null)
  assert.equal(finishedToolTime({ ...old, status: 'failed', startedAt: old.at }), null)
  assert.equal(finishedToolTime({ ...old, status: 'done', startedAt: old.at, endedAt: 9000 }), null)
  assert.equal(finishedToolTime({ ...old, status: 'done', startedAt: NaN, endedAt: 20_000 }), null)
  assert.equal(finishedToolTime({ ...old, status: 'running', startedAt: old.at, endedAt: 20_000 }), null)
  assert.equal(finishedToolTime({ ...old, status: 'done', startedAt: old.at, endedAt: old.at }), 0)
})

test('ツールの開始と最初の終了を記録し、出力の追記や停止の後も復元できる', async (t) => {
  // 時計を進めて、実時間の待ちを入れずに確かめる
  const startedAt = Date.now()
  let now = startedAt
  t.mock.method(Date, 'now', () => now)
  const ready = Promise.withResolvers()
  const { hub, folder, make } = setup(t, async ({ signal, sink }) => {
    const stopped = new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
    for (const key of ['done', 'failed', 'declined', 'stopped']) sink.tool(key, { title: command.title, detail: key, status: 'running' })
    ready.resolve(sink)
    await stopped
    return { plan: null }
  })
  const { id } = hub.createSession(folder, 'codex', 'ask')
  const tools = (hub) => hub.getSession(id).items.filter((item) => item.type === 'tool')
  await hub.send(id, '実行して')
  const sink = await ready.promise
  assert.deepEqual(tools(hub).map((item) => [item.status, item.at, item.startedAt, item.endedAt]),
    Array.from({ length: 4 }, () => ['running', startedAt, startedAt, undefined]))

  now += 4000
  for (const status of ['done', 'failed', 'declined']) sink.tool(status, { status })
  sink.tool('finished-only', { title: command.title, detail: 'finished-only', status: 'done' })
  now += 3000
  sink.tool('done', { status: 'running' })
  sink.tool('done', { status: 'done', output: 'late output' })
  assert.equal(tools(hub)[0].endedAt, startedAt + 4000)
  assert.equal(tools(hub)[0].output, 'late output')
  await hub.stop(id)

  const saved = tools(hub)
  assert.deepEqual(saved.map(({ status, startedAt, endedAt }) => [status, startedAt, endedAt]), [
    ['done', startedAt, startedAt + 4000], ['failed', startedAt, startedAt + 4000],
    ['declined', startedAt, startedAt + 4000], ['failed', startedAt, startedAt + 7000],
    ['done', undefined, startedAt + 4000],
  ])
  hub.close()
  now += 60_000
  const restored = tools(make())
  assert.deepEqual(restored, saved)
  assert.deepEqual(restored.map(finishedToolTime), [4000, 4000, 4000, 7000, null])
})

test('古い履歴を読み込み、異常終了した実行を終了時刻の推測なしで閉じる', (t) => {
  const { hub, folder, make, root } = setup(t)
  const busy = hub.createSession(folder, 'codex', 'ask')
  const idle = hub.createSession(folder, 'codex', 'ask', busy.work)
  hub.close()
  const at = Date.now() - 15 * 60_000
  const old = { ...command, id: 'old', at, status: 'done' }
  const inProgress = { ...command, id: 'in-progress', at, status: 'running', startedAt: at }
  const legacyRunning = { ...command, id: 'legacy-running', at, status: 'running' }
  const file = (id, name) => path.join(root, 'sessions', id, name)
  fs.writeFileSync(file(busy.id, 'meta.json'), JSON.stringify({ ...busy, status: 'running' }), 'utf8')
  for (const { id } of [busy, idle]) fs.writeFileSync(file(id, 'items.json'), JSON.stringify([old, inProgress, legacyRunning]), 'utf8')

  const next = make()
  for (const { id } of [busy, idle]) {
    const session = next.getSession(id)
    assert.equal(session.status, 'idle')
    const items = session.items.filter((item) => item.type === 'tool')
    assert.deepEqual(items, [old, { ...inProgress, status: 'failed' }, { ...legacyRunning, status: 'failed' }])
    assert.deepEqual(items.map(finishedToolTime), [null, null, null])
  }
  assert.match(next.getSession(busy.id).items.at(-1).text, /ここで止まりました/)
  next.close()
  const saved = JSON.parse(fs.readFileSync(file(idle.id, 'items.json'), 'utf8'))
  assert.deepEqual(saved.map(({ status }) => status), ['done', 'failed', 'failed'])
})
