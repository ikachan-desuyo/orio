import assert from 'node:assert/strict'
import { test } from 'node:test'
import { earlierBoundary, historyStart, rowId, visibleConversation } from '../src/ui/conversation-window.mts'
import { groupConversation } from '../src/ui/work-group.mts'

const messages = (count) => Array.from({ length: count }, (_, i) => ({ type: 'text', id: `m${i}` }))
const tool = (id) => ({ type: 'tool', id })

test('最新の24行から始まり、順番を保って最後まで前のページを追加できる', () => {
  const items = messages(100)
  const rows = groupConversation(items)
  let boundary = earlierBoundary(rows)
  for (const count of [24, 48, 72, 96, 100]) {
    const start = historyStart(rows, boundary)
    assert.deepEqual(visibleConversation(rows, start).map(rowId), items.slice(-count).map((item) => item.id))
    boundary = earlierBoundary(rows, start)
  }
  assert.equal(boundary, null)
  assert.equal(historyStart([], earlierBoundary([])), 0)
})

test('多数のコマンドからなる作業グループは、ページの境目でも分割されない', () => {
  const items = messages(50)
  const tools = Array.from({ length: 500 }, (_, i) => tool(`t${i}`))
  items.splice(27, 0, ...tools)
  const rows = groupConversation(items)
  const visible = visibleConversation(rows, historyStart(rows, earlierBoundary(rows)))
  assert.equal(visible.length, 24)
  assert.deepEqual(visible[0].items, tools)
})

test('ストリーミングの追記や行の削除で、表示済みの先頭を隠さない', () => {
  const items = messages(50)
  const boundary = earlierBoundary(groupConversation(items))
  const next = groupConversation([...items.slice(1), { type: 'text', id: 'next' }])
  assert.equal(next[historyStart(next, boundary)].item.id, 'm26')
  assert.equal(visibleConversation(next, historyStart(next, boundary)).at(-1).item.id, 'next')

  const joined = groupConversation([...items.slice(0, 25), tool('a'), tool('b'), ...items.slice(27)])
  assert.deepEqual(joined[historyStart(joined, boundary)].items.map((item) => item.id), ['a', 'b'])
})

test('ページ外の未回答カードも表示し、古いページを開いても二重に出さない', () => {
  const pending = ['approval', 'question'].map((type) => ({ id: type, type, status: 'waiting' }))
  const closed = { id: 'closed', type: 'approval', status: 'approved' }
  // 前の版で了承待ちのまま残った計画は、もう答えられないので前に寄せない
  const legacy = { id: 'plan', type: 'plan', text: '古い計画', status: 'waiting' }
  const items = [closed, pending[0], legacy, pending[1], ...messages(50)]
  const rows = groupConversation(items)
  const start = historyStart(rows, earlierBoundary(rows))
  const visible = visibleConversation(rows, start).map(rowId)
  assert.deepEqual(visible.slice(0, 2), pending.map((item) => item.id))
  assert.ok(!visible.includes(closed.id))
  assert.ok(!visible.includes(legacy.id))
  const all = visibleConversation(rows, 0).map(rowId)
  assert.deepEqual(all, items.map((item) => item.id))
})
