import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { handoffMemo, handoffTitle, Hub, nextRules, Painter, readRange, reminder, RULE_EVERY } from '../dist/core.mjs'

const temp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'orio-handoff-')))
const hubs = []
after(async () => {
  for (const hub of hubs) hub.close()
  await fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
})

/** Orioの道具を、AIのツールと同じ形で呼ぶ */
async function callDesk(desk, name, args) {
  const response = await fetch(desk.url, { method: 'POST', headers: { authorization: desk.authorization, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })
  const data = JSON.parse((await response.text()).split('data: ')[1])
  return `${data.result.isError ? 'エラー:' : ''}${data.result.content[0].text}`
}

/** 渡された依頼を runs に残す、にせのAI。「道具:名前 {引数}」があれば最後のものを使い、「計画して」なら計画を出し、「待って」なら止められるまで待つ */
function fakeAdapter(runs) {
  return {
    async run(run) {
      runs.push(run)
      if (!run.ref) run.sink.ref(`ref-${runs.length}`)
      if (run.text.includes('待って')) { await new Promise((resolve) => run.signal.addEventListener('abort', resolve)); return { plan: null } }
      if (run.stage === 'plan' && run.text.includes('計画して')) return { plan: '直します' }
      const call = [...run.text.matchAll(/道具:(\w+) (\{.*?\})(?=$|\n)/gm)].at(-1)
      run.sink.text('a', call && run.desk ? await callDesk(run.desk, call[1], JSON.parse(call[2])) : 'はい')
      return { plan: null }
    },
    async models() { return [{ id: 'm1', label: 'M1', efforts: ['high'], effort: '', standard: true }] },
    async limits() { return [] },
    close() {},
  }
}

function setup(name) {
  const root = path.join(temp, name), folder = path.join(root, 'work'), runs = []
  fs.mkdirSync(folder, { recursive: true })
  const make = () => {
    const adapter = fakeAdapter(runs)
    const hub = new Hub(path.join(root, 'data'), { codex: adapter, claude: adapter, gemini: adapter, copilot: adapter, muse: adapter }, () => 'x', new Painter(path.join(root, 'draw'), { comfy: 'http://127.0.0.1:9', webui: 'http://127.0.0.1:9' }, []))
    hubs.push(hub)
    return hub
  }
  return { hub: make(), make, folder, runs }
}
async function until(check) {
  for (let i = 0; i < 300; i++) { const value = check(); if (value) return value; await new Promise((r) => setTimeout(r, 20)) }
  throw new Error('時間切れ')
}
const settled = (hub) => until(() => hub.busy === 0)
const meta = (hub, id) => hub.state().sessions.find((x) => x.id === id)
const lastText = (hub, id) => hub.getSession(id).items.findLast((x) => x.type === 'text')?.text
const today = () => { const now = new Date(); return `${now.getMonth() + 1}/${now.getDate()}` }

test('引き継ぎ: 名前・設定・ピン留め・まとめ役を移し、メモを作り、次の送信まで動かない', async () => {
  const { hub, make, folder, runs } = setup('normal')
  const a = hub.createSession(folder, 'codex', 'plan', undefined, true, { model: 'm1', effort: 'high' })
  hub.rename(a.id, 'タスク管理用')
  await hub.send(a.id, '最初の依頼です'); await settled(hub)
  await hub.send(a.id, '計画して'); await until(() => meta(hub, a.id).status === 'waiting')
  assert.match(hub.handoffBlocker(a.id), /確認を待っている/)
  assert.throws(() => hub.handoff(a.id), /確認を待っている/)
  hub.approvePlan(a.id, hub.getSession(a.id).items.findLast((x) => x.type === 'plan').id); await settled(hub)
  hub.setMode(a.id, 'ask')
  await hub.send(a.id, '二つ目の依頼'); await settled(hub)
  const before = runs.length, other = hub.createSession(folder, 'gemini', 'ask', a.work)

  assert.equal(hub.handoffBlocker(a.id), '')
  const made = hub.handoff(a.id)
  const old = meta(hub, a.id), fresh = meta(hub, made.id)
  assert.equal(fresh.title, 'タスク管理用')
  assert.equal(old.title, `タスク管理用（〜${today()}）`)
  assert.ok(old.closed > 0)
  assert.deepEqual([old.pinned, old.lead, old.next, old.handingOff || ''], [false, false, made.id, ''])
  assert.deepEqual([fresh.prev, fresh.pinned, fresh.lead, fresh.model, fresh.effort, fresh.mode, fresh.work, fresh.folder, fresh.service, fresh.picked], [a.id, true, true, 'm1', 'high', 'ask', a.work, a.folder, 'codex', true])
  assert.deepEqual([fresh.ref, fresh.status, fresh.handoffPending], ['', 'idle', true])
  // メモはOrioが機械的に作る。前のタスクのAIには頼まない
  assert.equal(hub.busy, 0)
  assert.equal(runs.length, before)
  const memo = hub.getSession(made.id).items
  assert.deepEqual(memo.map((x) => x.type), ['handoff'])
  assert.deepEqual(memo[0].from, { id: a.id, title: old.title, service: 'codex' })
  for (const x of [a.id.slice(0, 8), 'read_task', '最初の依頼です', '二つ目の依頼', '最新の計画', '直します', '許可', /全\d+件/, /#\d+/]) assert.match(memo[0].text, x instanceof RegExp ? x : new RegExp(x))
  // 届いた伝言は、すぐには渡さない
  await hub.send(other.id, `道具:send_to_task {"task":"タスク管理用","message":"よろしく"}`); await settled(hub)
  assert.match(lastText(hub, other.id), /引き継いだばかり/)
  assert.equal(meta(hub, made.id).inbox.length, 1)
  assert.equal(hub.busy, 0)
  assert.equal(runs.filter((x) => x.text.includes('からの伝言】')).length, 0)

  // 伝言が残っている間は引き継げない。取り消してから、同じ日の2回目は #2 を付ける
  assert.match(hub.handoffBlocker(made.id), /伝言/)
  hub.dropInbox(made.id); await settled(hub)
  const again = hub.handoff(made.id)
  assert.equal(meta(hub, made.id).title, `タスク管理用（〜${today()} #2）`)
  assert.equal(meta(hub, again.id).title, 'タスク管理用')
  assert.equal(meta(hub, again.id).prev, made.id)

  // 最初の送信で、メモと一緒に新しい会話として始める
  await hub.send(again.id, '続きをお願い'); await settled(hub)
  const first = runs.at(-1)
  assert.equal(first.ref, '')
  assert.match(first.text, /^【引き継ぎメモ[^]*【ここからが今回の依頼です】\n続きをお願い$/)
  // 引き継ぎを重ねたときは、さらに前のタスクもたどれる
  assert.match(first.text, new RegExp(`さらに前のタスク「タスク管理用（〜[^」]+）」（番号 ${a.id.slice(0, 8)}）`))
  assert.equal(meta(hub, again.id).handoffPending, false)
  // 画面に出す自分の発言には、メモを混ぜない
  assert.equal(hub.getSession(again.id).items.find((x) => x.type === 'user').text, '続きをお願い')
  await hub.send(again.id, 'もう一つ'); await settled(hub)
  assert.equal(runs.at(-1).text, 'もう一つ')
  // 画面向けの軽い形でも壊れない
  assert.equal(hub.viewSession(again.id).items[0].type, 'handoff')

  // 再起動しても残る
  const next = make()
  assert.equal(meta(next, a.id).next, made.id)
  assert.equal(meta(next, made.id).next, again.id)
  assert.equal(next.getSession(again.id).items[0].type, 'handoff')
})

test('引き継ぎ: 落ち着いていないタスクと、引き継ぎ済み・閉じたタスクは断る', async () => {
  const { hub, folder } = setup('blocked')
  const a = hub.createSession(folder, 'codex', 'ask'), b = hub.createSession(folder, 'codex', 'ask', a.work)
  await hub.send(a.id, '待って')
  assert.match(hub.handoffBlocker(a.id), /作業中/)
  assert.throws(() => hub.handoff(a.id), /作業中/)
  await hub.stop(a.id); await settled(hub)
  // ピン留めは、閉じるときと違って引き継ぎを止めない
  hub.pin(a.id, true)
  assert.equal(hub.handoffBlocker(a.id), '')
  const x = meta(hub, a.id), y = meta(hub, b.id)
  y.askers = [{ id: a.id, careful: false }]
  assert.match(hub.handoffBlocker(b.id), /ほかのタスクが返事を待っている/)
  assert.match(hub.handoffBlocker(a.id), /ほかのタスクの返事を待っている/)
  y.askers = []
  x.inbox = [{ id: 'm', at: 1, from: { id: b.id, title: 'b', service: 'codex' }, text: 'x', reply: false, ask: false, careful: false }]
  assert.match(hub.handoffBlocker(a.id), /伝言/)
  x.inbox = []
  hub.pin(a.id, false)
  hub.closeTask(a.id)
  assert.match(hub.handoffBlocker(a.id), /閉じて/)
  hub.reopenTask(a.id)
  const made = hub.handoff(a.id)
  assert.match(hub.handoffBlocker(a.id), /もう引き継いで/)
  assert.throws(() => hub.handoff(a.id), /もう引き継いで/)
  assert.equal(hub.handoffBlocker(made.id), '')
})

test('引き継ぎ: 途中で止まっても、起動したときに終わらせる', async () => {
  // 1つ目の印だけが残った: 新しいタスクを、決めてあった番号で作る
  const one = setup('crash-before')
  const a = one.hub.createSession(one.folder, 'codex', 'ask')
  one.hub.rename(a.id, '途中')
  await one.hub.send(a.id, '依頼'); await settled(one.hub)
  const planned = crypto.randomUUID()
  meta(one.hub, a.id).handingOff = planned
  one.hub.pin(a.id, true)
  one.hub.close()
  const back = one.make()
  const old = meta(back, a.id), made = meta(back, planned)
  assert.ok(made)
  assert.deepEqual([made.title, made.prev, made.pinned, made.handoffPending], ['途中', a.id, true, true])
  assert.deepEqual([old.title, old.next, !!old.closed, old.pinned, old.handingOff || ''], [`途中（〜${today()}）`, planned, true, false, ''])
  assert.equal(back.getSession(planned).items[0].type, 'handoff')
  assert.match(back.getSession(planned).items[0].text, /依頼/)

  // 新しいタスクまで書けていた: 作り直さずに、元のタスクの片付けだけをする
  const two = setup('crash-after')
  const b = two.hub.createSession(two.folder, 'codex', 'ask')
  two.hub.rename(b.id, '後半')
  const done = two.hub.handoff(b.id)
  Object.assign(meta(two.hub, b.id), { title: '後半', closed: 0, next: '', handingOff: done.id, pinned: true })
  two.hub.rename(b.id, '後半')
  two.hub.close()
  const again = two.make()
  assert.equal(again.state().sessions.length, 2)
  const old2 = meta(again, b.id)
  assert.deepEqual([old2.title, old2.next, !!old2.closed, old2.pinned, old2.handingOff || ''], [`後半（〜${today()}）`, done.id, true, false, ''])
  assert.equal(meta(again, done.id).title, '後半')
})

test('引き継ぎ済みのタスクには送れず、引き継ぎ先を案内する。読むことはでき、名前では閉じていないほうを選ぶ', async () => {
  const { hub, folder } = setup('refuse')
  const a = hub.createSession(folder, 'codex', 'ask'), c = hub.createSession(folder, 'codex', 'ask', a.work)
  hub.rename(a.id, '元')
  await hub.send(a.id, '前の会話で決めたこと'); await settled(hub)
  const made = hub.handoff(a.id), short = made.id.slice(0, 8)
  const guide = new RegExp(`番号 ${short}）に引き継ぎ済み[^]*引き継ぎ先に送って`)
  await assert.rejects(hub.send(a.id, 'x'), guide)
  assert.throws(() => hub.pass(c.id, a.id, 'x', true), guide)
  assert.throws(() => hub.reopenTask(a.id), /引き継ぎ済み/)
  assert.throws(() => hub.pin(a.id, true), /引き継ぎ済み/)
  await hub.send(c.id, `道具:send_to_task {"task":"${a.id.slice(0, 8)}","message":"x"}`); await settled(hub)
  assert.match(lastText(hub, c.id), new RegExp(`^エラー:[^]*番号 ${short}）に引き継ぎ済み`))
  assert.ok(meta(hub, a.id).closed && !meta(hub, a.id).inbox.length)
  // 元の番号のまま読める
  await hub.send(c.id, `道具:read_task {"task":"${a.id.slice(0, 8)}"}`); await settled(hub)
  assert.match(lastText(hub, c.id), /前の会話で決めたこと[^]*全2件中 1〜2件目/)
  // 引き継ぎ済み一覧には、引き継ぎ先が出る
  await hub.send(c.id, '道具:list_tasks {"closed":true}'); await settled(hub)
  assert.match(lastText(hub, c.id), new RegExp(`${short}「元」に引き継ぎ済み`))

  // 名前で探すとき、閉じたタスクと閉じていないタスクが同じ名前なら、閉じていないほうを選ぶ
  const d = hub.createSession(folder, 'codex', 'ask', a.work), e = hub.createSession(folder, 'codex', 'ask', a.work)
  hub.rename(d.id, '同じ'); hub.rename(e.id, '同じ')
  hub.closeTask(d.id)
  await hub.send(c.id, '道具:send_to_task {"task":"同じ","message":"届いて"}'); await settled(hub)
  assert.ok(hub.getSession(e.id).items.some((x) => x.type === 'user' && x.text === '届いて'))
  assert.ok(!hub.getSession(d.id).items.length)
  // 番号なら、閉じたほうも指せる
  await hub.send(c.id, `道具:read_task {"task":"${d.id.slice(0, 8)}"}`); await settled(hub)
  assert.match(lastText(hub, c.id), /まだやり取りはありません/)
  // 引き継ぎ先を消したら、元のタスクは閉じたまま、また戻せる
  await hub.deleteSession(made.id)
  assert.equal(meta(hub, a.id).next, '')
  hub.reopenTask(a.id)
  assert.equal(meta(hub, a.id).closed, 0)
})

const conversation = (n, size = 10) => Array.from({ length: n }, (_, i) => (i % 2
  ? { id: `t${i}`, at: i, type: 'text', text: `返答${i + 1}`.padEnd(size, '.') }
  : { id: `u${i}`, at: i, type: 'user', text: `依頼${i + 1}`.padEnd(size, '.'), images: [] }))

test('read_task: 範囲指定、総件数、続きの案内、前の呼び方との互換', async () => {
  const items = [...conversation(30), { id: 'x', at: 99, type: 'tool', title: 't', detail: '', output: '', status: 'done' }]
  const plain = readRange(items, {}, 20_000)
  assert.match(plain, /^【#19 ユーザー】\n依頼19/)
  assert.match(plain, /【#30 返答】\n返答30/)
  assert.match(plain, /（全30件中 19〜30件目。さらに前は before: 19 で読めます）$/)
  assert.match(readRange(items, { before: 19, count: 5 }, 20_000), /^【#14 返答】[^]*【#18 返答】[^]*全30件中 14〜18件目。さらに前は before: 14、続きは from: 19/)
  assert.match(readRange(items, { from: 1, count: 3 }, 20_000), /^【#1 ユーザー】[^]*全30件中 1〜3件目。続きは from: 4/)
  assert.match(readRange(items, { from: '29' }, 20_000), /全30件中 29〜30件目。さらに前は before: 29/)
  assert.match(readRange(items, { before: 1 }, 20_000), /範囲に発言はありません[^]*1〜30/)
  assert.throws(() => readRange(items, { before: 5, from: 2 }, 20_000), /どちらか一方/)
  assert.throws(() => readRange(items, { count: 'たくさん' }, 20_000), /番号/)
  assert.equal(readRange([], {}, 20_000), 'まだやり取りはありません。')
  // 文字数の上限を超えるときは、起点から遠いほうを省き、続きの位置を返す
  const long = conversation(12, 4000)
  const tail = readRange(long, {}, 20_000)
  assert.ok(tail.length <= 20_000)
  assert.match(tail, /全12件中 9〜12件目。さらに前は before: 9/)
  const head = readRange(long, { from: 1, count: 12 }, 20_000)
  assert.ok(head.length <= 20_000)
  assert.match(head, /全12件中 1〜4件目。続きは from: 5/)
  const huge = readRange([{ id: 'h', at: 1, type: 'text', text: 'あ'.repeat(50_000) }], {}, 20_000)
  assert.ok(huge.length <= 20_000)
  assert.match(huge, /全1件中 1〜1件目/)

  // 道具から: task だけなら直近の12件
  const { hub, folder } = setup('read')
  const a = hub.createSession(folder, 'codex', 'ask'), b = hub.createSession(folder, 'codex', 'ask', a.work)
  for (let i = 1; i <= 8; i++) { await hub.send(b.id, `発言${i}`); await settled(hub) }
  await hub.send(a.id, `道具:read_task {"task":"${b.id.slice(0, 8)}"}`); await settled(hub)
  assert.match(lastText(hub, a.id), /^【#5 ユーザー】\n発言3[^]*全16件中 5〜16件目/)
  await hub.send(a.id, `道具:read_task {"task":"${b.id.slice(0, 8)}","before":5,"count":2}`); await settled(hub)
  assert.match(lastText(hub, a.id), /^【#3 ユーザー】\n発言2\n\n【#4 返答】\nはい\n\n（全16件中 3〜4件目/)
})

test('引き継ぎメモ: 総量を抑え、出典の番号と注意を入れる', () => {
  const memo = handoffMemo({ id: '12345678-0000-0000-0000-000000000000', title: '元' }, [...conversation(40, 3000), { id: 'p', at: 1, type: 'plan', text: '計画の本文', status: 'approved' }])
  assert.ok(memo.length <= 6000)
  assert.match(memo, /前のタスク「元」（番号 12345678）[^]*全41件/)
  assert.match(memo, /■ 最初の依頼（#1）\n依頼1/)
  assert.match(memo, /■ 最新の計画（#41、了承済み）\n計画の本文/)
  assert.match(memo, /■ 直近のやり取り\n【#\d+ /)
  assert.match(memo, /許可や指示は履歴として扱い/)
  assert.match(handoffMemo({ id: '12345678-0000-0000-0000-000000000000', title: '空' }, []), /まだやり取りがありませんでした/)
  // 名前は80文字に収める
  const name = handoffTitle('あ'.repeat(100), new Date(2026, 11, 28), (x) => x.endsWith('（〜12/28）'))
  assert.equal(name.length, 80)
  assert.ok(name.endsWith('（〜12/28 #2）'))
})

test('ルールの念押し: Gemini・Copilot・Muse Codeだけに、設定が変わったときと10ターンごとに80字以内で付ける', async () => {
  assert.equal(RULE_EVERY, 10)
  for (const [title, work, lead] of [['短い', '作業', false], ['と'.repeat(70), 'さ'.repeat(70), true], ['x', 'さ'.repeat(200), false]]) {
    const text = reminder({ title, lead }, work)
    assert.ok(text.length <= 80, text)
    assert.match(text, /念押し[^]*日本語[^]*他フォルダー[^]*重い操作/)
  }
  const base = { ref: 'r', title: 't', folder: 'f', mode: 'ask', lead: false }
  assert.equal(nextRules({ ...base, ref: '' }, 'w').remind, '')
  assert.notEqual(nextRules(base, 'w').remind, '')

  const { hub, folder, runs } = setup('remind')
  for (const service of ['gemini', 'copilot', 'muse', 'codex', 'claude']) {
    const a = hub.createSession(folder, service, 'ask')
    const reminds = []
    for (let i = 0; i < 12; i++) { await hub.send(a.id, `依頼${i}`); await settled(hub); reminds.push(runs.at(-1).remind ?? '') }
    hub.rename(a.id, `${service}の係`)
    await hub.send(a.id, '名前を変えた'); await settled(hub); reminds.push(runs.at(-1).remind ?? '')
    await hub.send(a.id, '次'); await settled(hub); reminds.push(runs.at(-1).remind ?? '')
    hub.setMode(a.id, 'plan')
    await hub.send(a.id, '進め方を変えた'); await settled(hub); reminds.push(runs.at(-1).remind ?? '')
    const on = reminds.map((x, i) => (x ? i : -1)).filter((x) => x >= 0)
    if (service === 'codex' || service === 'claude') assert.deepEqual(on, [], service)
    else {
      // 1回目はルールの全文を渡すので要らない。そこから10ターン目と、名前・進め方を変えた直後に付ける
      assert.deepEqual(on, [10, 12, 14], service)
      assert.match(reminds[12], new RegExp(`${service}の係`))
      for (const x of reminds) assert.ok(x.length <= 80)
    }
  }
})
