// 許可待ちのバーと一覧に出すもの（PCとスマホ）
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { waitingLabel, waitingScope } from '../src/ui/waiting-scope.mts'

const wait = (session, item) => ({ session: { id: session, title: session }, item: { id: item, type: 'approval', status: 'waiting' } })
const pending = [wait('a', 'a1'), wait('b', 'b1'), wait('a', 'a2'), wait('c', 'c1')]

test('PCでは、今開いているタスクの許可待ちをバーから外す', () => {
  assert.deepEqual(waitingScope(pending, { phone: false, open: 'a' }).map((x) => x.item.id), ['b1', 'c1'])
  assert.equal(waitingLabel(2, { phone: false, open: 'a' }), 'ほかのタスクで許可待ち 2件')
})

test('PCで開いているタスクにしか許可待ちがなければ、バーは出さない', () => {
  assert.deepEqual(waitingScope([wait('a', 'a1')], { phone: false, open: 'a' }), [])
})

test('PCでタスクを開いていなければ、すべて出す', () => {
  assert.equal(waitingScope(pending, { phone: false, open: '' }).length, 4)
  assert.equal(waitingLabel(4, { phone: false, open: '' }), '許可待ち 4件')
})

test('スマホは、開いているタスクに関係なくすべて出す', () => {
  assert.equal(waitingScope(pending, { phone: true, open: 'a' }).length, 4)
  assert.equal(waitingLabel(4, { phone: true, open: 'a' }), '許可待ち 4件')
})

test('許可待ちがなければ、どちらも空', () => {
  assert.deepEqual(waitingScope([], { phone: false, open: 'a' }), [])
  assert.deepEqual(waitingScope([], { phone: true, open: '' }), [])
})
