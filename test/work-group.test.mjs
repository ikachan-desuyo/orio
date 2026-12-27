import assert from 'node:assert/strict'
import { test } from 'node:test'
import { groupConversation, isWorkItem, summarizeWork, workLabel } from '../src/ui/work-group.mts'

let n = 0
const base = () => ({ id: `i${++n}`, at: 1000 })
const command = (status = 'done', startedAt = 1000, endedAt = 2000) => ({ ...base(), type: 'tool', title: 'コマンドを実行', detail: 'npm test', output: '', status, startedAt, endedAt: status === 'running' ? undefined : endedAt })
const read = (status = 'done') => ({ ...base(), type: 'tool', title: 'ファイルを読む', detail: 'a.ts', output: '', status, startedAt: 1000, endedAt: 1500 })
const thought = (status = 'done', startedAt = 1000) => ({ ...base(), type: 'thought', text: '', status, startedAt, endedAt: status === 'running' ? undefined : startedAt + 100 })
const approval = (auto) => ({ ...base(), type: 'approval', title: 'コマンドを実行', detail: 'ls', reason: '', risk: { outside: [], destructive: false }, canRemember: true, status: auto ? 'approved' : 'waiting', ...(auto ? { auto: true } : {}) })
const text = () => ({ ...base(), type: 'text', text: 'はい' })
const user = () => ({ ...base(), type: 'user', text: 'お願い', images: [] })
const plan = () => ({ ...base(), type: 'plan', text: '計画', status: 'waiting' })
const question = () => ({ ...base(), type: 'question', questions: [], answers: {}, status: 'waiting' })
const notice = () => ({ ...base(), type: 'notice', text: '注意', level: 'info' })

const shape = (rows) => rows.map((row) => row.kind === 'work' ? row.items.map((x) => x.type[0]) : row.item.type)

test('作業過程は道具・思考・自動許可だけ', () => {
  assert.equal(isWorkItem(command()), true)
  assert.equal(isWorkItem(read()), true)
  assert.equal(isWorkItem(thought()), true)
  assert.equal(isWorkItem(approval(true)), true)
  for (const item of [approval(false), text(), user(), plan(), question(), notice()]) assert.equal(isWorkItem(item), false)
})

test('思考を挟んで続くコマンドと自動許可は1つにまとまる', () => {
  const items = [user(), command(), thought(), command(), approval(true), read(), thought(), command(), text()]
  const rows = groupConversation(items)
  assert.deepEqual(shape(rows), ['user', ['t', 't', 't', 'a', 't', 't', 't'], 'text'])
  assert.equal(rows[1].items[0], items[1])
})

test('手動の許可カード・返答・計画・質問・通知で区切られる', () => {
  for (const separator of [approval(false), text(), plan(), question(), notice(), user()]) {
    const rows = groupConversation([command(), thought(), separator, thought(), command()])
    assert.equal(rows.length, 3)
    assert.equal(rows[0].kind, 'work')
    assert.equal(rows[1].item, separator)
    assert.equal(rows[2].kind, 'work')
  }
})

test('1件だけの作業過程は包まない', () => {
  const lone = thought()
  const rows = groupConversation([user(), lone, text(), command(), command()])
  assert.deepEqual(shape(rows), ['user', 'thought', 'text', ['t', 't']])
  assert.equal(rows[1].item, lone)
  assert.deepEqual(groupConversation([]), [])
})

test('内訳と失敗・不許可・最長時間を数える', () => {
  const s = summarizeWork([command('done', 0, 42_000), command('failed', 0, 3000), command('declined', 0, 1000), read(), read('failed'), thought(), thought(), approval(true)])
  assert.equal(s.commands, 3)
  assert.equal(s.operations, 2)
  assert.equal(s.thoughts, 2)
  assert.equal(s.autos, 1)
  assert.equal(s.failed, 2)
  assert.equal(s.declined, 1)
  assert.equal(s.longest, 42_000)
  assert.equal(s.runningTools, 0)
  assert.equal(s.thinking, false)
  assert.deepEqual(workLabel(s), { title: '作業の経過', breakdown: 'コマンド 3件・操作 2件・思考 2回・自動許可 1件' })
})

test('0件の項目は内訳から省く', () => {
  assert.equal(workLabel(summarizeWork([command(), command()])).breakdown, 'コマンド 2件')
  assert.equal(workLabel(summarizeWork([read(), thought()])).breakdown, '操作 1件・思考 1回')
})

test('実行中のコマンドを優先し、最も早く始まったものの時刻を使う', () => {
  const s = summarizeWork([thought('running', 9000), command('running', 5000), command('running', 3000), command('done', 0, 100)])
  assert.equal(s.runningTools, 2)
  assert.equal(s.runningToolStart, 3000)
  assert.equal(s.thinking, true)
  assert.equal(s.thinkingStart, 9000)
  assert.equal(workLabel(s).title, '作業中')
})

test('実行中のコマンドが無ければ、考えている時間を使う', () => {
  const s = summarizeWork([command('done', 0, 100), thought('running', 7000)])
  assert.equal(s.runningTools, 0)
  assert.equal(s.thinking, true)
  assert.equal(s.thinkingStart, 7000)
  assert.equal(workLabel(s).title, '作業中')
})
