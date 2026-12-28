import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CLIP_OVER, lightItem, lightSession } from '../src/session-view.mts'
import { groupConversation, summarizeWork, workLabel } from '../src/ui/work-group.mts'
import { finishedToolTime } from '../src/ui/tool-time.mts'
import { shouldReconnect, STALE_MS } from '../src/ui/link-health.mts'
import { touchesFolder } from '../src/ui/folder-events.mts'

const big = 'x'.repeat(CLIP_OVER * 10)
const tool = (extra = {}) => ({ id: 't1', at: 1, type: 'tool', title: 'コマンドを実行', detail: `npm test\n${big}`, output: big, status: 'done', startedAt: 1000, endedAt: 4000, ...extra })

test('閉じて表示する道具は、1行目と時間と状態だけを残して本文を省く', () => {
  const item = lightItem(tool())
  assert.equal(item.clipped, true)
  assert.equal(item.output, '')
  assert.equal(item.detail, 'npm test')
  assert.equal(item.status, 'done')
  assert.equal(item.title, 'コマンドを実行')
  assert.equal(finishedToolTime(item), 3000)
  // 作業のまとめ（件数・最長時間・失敗）は、省く前と同じになる
  const failed = tool({ id: 't2', status: 'failed' })
  const before = summarizeWork([tool(), failed])
  const after = summarizeWork([lightItem(tool()), lightItem(failed)])
  assert.deepEqual(after, before)
  assert.deepEqual(workLabel(after), workLabel(before))
})

test('1行目が長い・空の詳細も、見出しの出し方を変えない', () => {
  const long = lightItem(tool({ detail: 'a'.repeat(5000) }))
  assert.ok(long.detail.length < 300 && long.detail.endsWith('…'))
  const blank = lightItem(tool({ detail: `\n${big}` }))
  // 元が「1行目が空で、続きがある」なら、省いたあとも空ではない（見出しの出し分けが同じ）
  assert.equal(blank.detail.indexOf('\n'), 0)
  assert.ok(blank.detail)
})

test('短いもの・動いているもの・返答や許可カードは、そのまま送る', () => {
  const small = tool({ detail: 'ls', output: 'a.txt' })
  assert.equal(lightItem(small), small)
  const running = tool({ status: 'running', endedAt: undefined })
  assert.equal(lightItem(running), running)
  const thinking = { id: 'th', at: 1, type: 'thought', text: big, status: 'running' }
  assert.equal(lightItem(thinking), thinking)
  const text = { id: 'x', at: 1, type: 'text', text: big }
  assert.equal(lightItem(text), text)
  const card = { id: 'a', at: 1, type: 'approval', title: '実行', detail: big, reason: '', risk: { outside: [], destructive: false }, canRemember: false, status: 'waiting' }
  assert.equal(lightItem(card), card)
  const plan = { id: 'p', at: 1, type: 'plan', text: big, status: 'waiting' }
  assert.equal(lightItem(plan), plan)
})

test('終わった思考は開ける見出しのまま本文を省き、自動許可は説明を短くする', () => {
  const thought = lightItem({ id: 'th', at: 1, type: 'thought', text: big, status: 'done', startedAt: 1, endedAt: 2 })
  assert.equal(thought.clipped, true)
  assert.ok(thought.text && thought.text.length < 300)
  const auto = lightItem({ id: 'a', at: 1, type: 'approval', title: '実行', detail: big, reason: '', risk: { outside: [], destructive: false }, canRemember: false, status: 'approved', auto: true })
  assert.ok(auto.detail.length <= CLIP_OVER + 1)
  assert.equal(auto.status, 'approved')
})

test('会話の並びとまとめ方は、省く前と変わらない', () => {
  const items = [
    { id: 'u', at: 1, type: 'user', text: 'hi', images: [] },
    tool({ id: 'a' }), tool({ id: 'b', title: 'ファイルを読む' }),
    { id: 'r', at: 2, type: 'text', text: 'ok' },
    tool({ id: 'c' }),
  ]
  const session = { id: 's', items }
  const light = lightSession(session)
  assert.equal(session.items[1].output, big, '元の履歴は書き換えない')
  const shape = (rows) => rows.map((r) => r.kind === 'work' ? r.items.map((x) => x.id).join('+') : r.item.id)
  assert.deepEqual(shape(groupConversation(light.items)), shape(groupConversation(items)))
  assert.ok(JSON.stringify(light).length < JSON.stringify(session).length / 10)
})

test('スマホに戻ったときは、切れているか長く何も届いていないときだけつなぎ直す', () => {
  const now = 1_000_000
  assert.equal(shouldReconnect(1, now - 5_000, now), false)
  assert.equal(shouldReconnect(0, now - 5_000, now), false)
  assert.equal(shouldReconnect(2, now - 5_000, now), true)
  assert.equal(shouldReconnect(undefined, now, now), true)
  assert.equal(shouldReconnect(1, now - STALE_MS - 1, now), true)
})

test('ほかのフォルダーのタスクの知らせでは、今のフォルダーを調べ直さない', () => {
  const sessions = [{ id: 'a', folder: 'C:\\work\\orio' }, { id: 'b', folder: 'C:\\AI\\image_create' }]
  const item = (session) => ({ type: 'item', session, item: { id: 'i', at: 1, type: 'tool', title: 't', detail: '', output: '', status: 'done' } })
  assert.equal(touchesFolder(item('a'), 'C:\\work\\orio', sessions), true)
  assert.equal(touchesFolder(item('b'), 'C:\\work\\orio', sessions), false)
  // まだ一覧に無いタスクは、念のため調べ直す
  assert.equal(touchesFolder(item('new'), 'C:\\work\\orio', sessions), true)
  assert.equal(touchesFolder({ type: 'session', meta: sessions[1] }, 'C:\\work\\orio', sessions), false)
  assert.equal(touchesFolder({ type: 'session', meta: sessions[0] }, 'C:\\work\\orio', sessions), true)
  assert.equal(touchesFolder(item('a'), '', sessions), false)
})
