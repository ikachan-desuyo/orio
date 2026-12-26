import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { ClaudeAdapter, CodexAdapter, CopilotAdapter, GeminiAdapter, Hub, MuseAdapter } from '../dist/core.mjs'
import { normalizeProgress, progressSummary } from '../src/progress.mts'

const expected = [
  { text: '調査', status: 'done' },
  { text: '実装', status: 'doing' },
  { text: '確認', status: 'pending' },
]

test('進捗の集計と現在のステップ', () => {
  assert.deepEqual(progressSummary(expected), { done: 1, total: 3, percent: 33, current: '実装' })
  assert.deepEqual(progressSummary(expected.slice(0, 1)), { done: 1, total: 1, percent: 100, current: undefined })
  assert.deepEqual(progressSummary(), { done: 0, total: 0, percent: 0, current: undefined })
})

test('進捗の正規化は、状態と1行表示をそろえて長さと件数を制限する', () => {
  assert.deepEqual(normalizeProgress([
    { step: ' 調査\r\n ', status: 'completed' },
    { step: '実装', status: 'inProgress' },
    { step: '確認', status: 'pending' },
    null, { step: ' ', status: 'completed' }, { step: 10, status: 'pending' }, { step: '不明', status: 'other' },
  ], 'step'), expected)
  assert.deepEqual(normalizeProgress([{ content: 'テスト\tを\n追加', status: 'in_progress' }], 'content'), [{ text: 'テスト を 追加', status: 'doing' }])
  const long = '🐈'.repeat(161)
  const capped = normalizeProgress(Array.from({ length: 70 }, () => ({ text: long, status: 'pending' })), 'text')
  assert.equal(capped.length, 30)
  assert.equal(capped[0].text, `${'🐈'.repeat(159)}…`)
  assert.deepEqual(normalizeProgress([], 'step'), [])
  assert.equal(normalizeProgress({}, 'step'), null)
})

const command = (id) => () => ({ file: process.execPath, args: [fileURLToPath(new URL(`fake-${id}.mjs`, import.meta.url))] })
const adapter = {
  codex: () => new CodexAdapter(command('codex'), 300),
  gemini: () => new GeminiAdapter(command('gemini'), 300),
  copilot: () => new CopilotAdapter(command('copilot'), 300),
  muse: () => new MuseAdapter(command('muse'), 300),
  claude: () => fakeClaude(async function* (text, interrupted) {
    const todos = ['調査', '実装', '確認'].map((content, i) => ({ content, status: ['completed', 'in_progress', 'pending'][i] }))
    yield toolCall('todo', 'TodoWrite', { todos })
    yield toolResult('todo', { newTodos: todos })
    if (text.includes('保留')) {
      await interrupted
      yield toolCall('late', 'TodoWrite', { todos })
    }
    yield { type: 'result', is_error: false }
  }),
}

function fakeClaude(script) {
  const query = ({ prompt }) => {
    const interrupted = Promise.withResolvers()
    const events = (async function* () {
      const { value } = await prompt[Symbol.asyncIterator]().next()
      yield { type: 'system', subtype: 'init', session_id: 'claude-session' }
      yield* script(value.message.content, interrupted.promise)
    })()
    return Object.assign(events, { interrupt: async () => interrupted.resolve(), close: () => interrupted.resolve() })
  }
  return new ClaudeAdapter(async () => query, () => 'claude.exe')
}

const toolCall = (id, name, input) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } })
const toolResult = (id, result) => ({ type: 'user', tool_use_result: result, message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } })

function setup(t, service, fake = adapter[service]()) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'orio-progress-')))
  const data = path.join(root, 'data')
  const hub = new Hub(data, { [service]: fake }, () => 'x')
  const events = []
  hub.listen((event) => {
    // スマホに渡すJSONと同じ形でも、進捗の追加と取り消しが届く
    if (event.type === 'session') events.push(JSON.parse(JSON.stringify(event.meta)))
  })
  t.after(async () => {
    for (const meta of hub.state().sessions) await hub.stop(meta.id)
    hub.close()
    await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
  })
  return { hub, root, data, events }
}

async function until(check) {
  for (let i = 0; i < 250; i++) {
    const value = check()
    if (value) return value
    await delay(20)
  }
  assert.fail('進捗の通知を待って時間切れ')
}

for (const service of Object.keys(adapter)) {
  test(`進捗 ${service}: 実行中に配信し、完了と停止で消す`, async (t) => {
    const { hub, root, events } = setup(t, service)
    const { id } = hub.createSession(root, service, 'ask')
    await hub.send(id, '進捗サンプル')
    await until(() => hub.getSession(id).status === 'idle')
    const update = events.find((event) => event.progress?.length)
    assert.deepEqual(update?.progress, expected)
    assert.equal(update.status, 'running')
    assert.equal(update.activity, '実装')
    assert.equal(hub.getSession(id).progress, undefined)
    assert.equal(events.at(-1).progress, undefined)
    if (service === 'claude') assert.equal(hub.getSession(id).items.some((item) => item.type === 'tool'), false)

    await hub.send(id, '進捗サンプルを表示して保留')
    const active = await until(() => {
      const session = hub.getSession(id)
      return session.progress?.length && session
    })
    assert.deepEqual(active.progress, expected)
    const beforeStop = events.length
    const stopping = hub.stop(id)
    assert.equal(hub.getSession(id).progress, undefined)
    await stopping
    assert.ok(events.length > beforeStop)
    assert.ok(events.slice(beforeStop).every((event) => event.progress === undefined))
    assert.equal(hub.getSession(id).status, 'idle')
  })
}

test('進捗 Gemini: 空の計画を実行中にも配信する', async (t) => {
  const { hub, root, events } = setup(t, 'gemini')
  const { id } = hub.createSession(root, 'gemini', 'ask')
  await hub.send(id, '進捗サンプルを表示して空にする')
  await until(() => hub.getSession(id).status === 'idle')
  const at = events.findIndex((event) => event.progress?.length)
  assert.ok(at >= 0)
  assert.equal(events[at + 1].status, 'running')
  assert.equal(events[at + 1].progress, undefined)
})

test('進捗 Codex: 計画の了承待ちと再起動後に進捗を持ち越さない', async (t) => {
  const { hub, root, data, events } = setup(t, 'codex')
  const { id } = hub.createSession(root, 'codex', 'plan')
  await hub.send(id, '進捗サンプル')
  await until(() => hub.getSession(id).status === 'waiting')
  assert.deepEqual(events.find((event) => event.progress?.length)?.progress, expected)
  assert.equal(hub.getSession(id).progress, undefined)
  hub.close()

  const file = path.join(data, 'sessions', id, 'meta.json')
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
  fs.writeFileSync(file, JSON.stringify({ ...saved, progress: expected }), 'utf8')
  const reopened = new Hub(data, {})
  try {
    assert.equal(reopened.getSession(id).status, 'waiting')
    assert.equal(reopened.getSession(id).progress, undefined)
    assert.equal(reopened.state().sessions[0].progress, undefined)
  } finally { reopened.close() }
})

test('進捗 Claude: TaskList、作成、更新と削除の結果を反映する', async (t) => {
  const fake = fakeClaude(async function* () {
    yield toolCall('list', 'TaskList', {})
    yield toolResult('list', { tasks: [{ id: '1', subject: '調査', status: 'completed' }] })
    yield toolCall('create', 'TaskCreate', { subject: '実装' })
    yield toolResult('create', { task: { id: '2', subject: '実装' } })
    yield toolCall('update', 'TaskUpdate', { taskId: '2', status: 'in_progress', subject: '実装中' })
    yield toolResult('update', { success: true, taskId: '2', statusChange: { from: 'pending', to: 'in_progress' } })
    yield toolCall('delete', 'TaskUpdate', { taskId: '1', status: 'deleted' })
    yield toolResult('delete', { success: true, taskId: '1' })
    yield { type: 'result', is_error: false }
  })
  const { hub, root, events } = setup(t, 'claude', fake)
  const { id } = hub.createSession(root, 'claude', 'ask')
  await hub.send(id, '進捗サンプル')
  await until(() => hub.getSession(id).status === 'idle')
  const updates = events.flatMap((event) => event.progress ? [event.progress] : [])
  assert.ok(updates.some((steps) => steps[1]?.text === '実装' && steps[1].status === 'pending'))
  assert.ok(updates.some((steps) => steps[1]?.text === '実装中' && steps[1].status === 'doing'))
  assert.deepEqual(updates.at(-1), [{ text: '実装中', status: 'doing' }])
})
