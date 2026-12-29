// 「Orioの操作確認をすべて省略する」共通設定の確かめ。実物のAI・削除・再起動・課金は使わず、にせものと模擬だけで確かめる
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { ClaudeAdapter, CodexAdapter, CopilotAdapter, GeminiAdapter, Hub, HUB_METHODS, loadTrust, MuseAdapter, Painter, PhoneServer, VeniceAdapter } from '../dist/core.mjs'

const temp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'orio-skipall-')))
const hubs = []
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const REASON = '共通設定で許可'
const TRUST_OFF = { services: [], current: false, folders: [], kinds: [], claudeRules: [], skipAll: false }

// Venice のモデル一覧と、画像を作る SD WebUI のまね
const server = http.createServer((request, response) => {
  response.setHeader('content-type', 'application/json')
  if (request.url.startsWith('/models')) return response.end(JSON.stringify({ data: [{ id: 'code', model_spec: { name: 'V', traits: ['default_code'], capabilities: { supportsFunctionCalling: true, supportsResponseSchema: true }, pricing: { input: { usd: 1 }, output: { usd: 1 } } } }, { id: 'big', model_spec: { name: 'B', traits: [], capabilities: { supportsFunctionCalling: true, supportsResponseSchema: true }, pricing: { input: { usd: 9 }, output: { usd: 9 } } } }] }))
  if (request.url === '/sdapi/v1/txt2img') return response.end(JSON.stringify({ images: [PNG] }))
  response.end('{}')
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const url = `http://127.0.0.1:${server.address().port}`
after(async () => {
  for (const hub of hubs) hub.close()
  server.close(); server.closeAllConnections()
  await fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
})

const fake = (name) => () => ({ file: process.execPath, args: [path.resolve(`test/${name}`)] })
function fakeClaude(script) {
  return ({ prompt, options }) => {
    const closed = Promise.withResolvers()
    const run = (async function* () {
      const first = (await prompt[Symbol.asyncIterator]().next()).value
      yield { type: 'system', subtype: 'init', session_id: 's1' }
      yield* script(first, options, closed.promise)
    })()
    return Object.assign(run, { interrupt: async () => {}, close() { closed.resolve() } })
  }
}
function setup(name, claudeQuery) {
  const root = path.join(temp, name)
  const folder = path.join(root, 'work')
  fs.mkdirSync(folder, { recursive: true })
  const make = () => {
    const hub = new Hub(path.join(root, 'data'), {
      codex: new CodexAdapter(fake('fake-codex.mjs'), 300),
      venice: new VeniceAdapter(path.join(root, 'venice'), { get: () => 'test-key', set() {} }, url, fake('fake-codex.mjs'), 300),
      claude: new ClaudeAdapter(async () => claudeQuery, () => 'claude.exe'),
      gemini: new GeminiAdapter(fake('fake-gemini.mjs'), 300),
      copilot: new CopilotAdapter(fake('fake-copilot.mjs'), 300),
      muse: new MuseAdapter(fake('fake-muse.mjs'), 300),
    }, (id) => (id === 'venice' ? null : 'x'), new Painter(path.join(root, 'draw'), { comfy: url, webui: url }, []))
    hubs.push(hub)
    return hub
  }
  const hub = make()
  hub.openFolder(folder)
  return { hub, make, folder, root }
}
async function until(check) {
  for (let i = 0; i < 400; i++) { const value = check(); if (value) return value; await new Promise((r) => setTimeout(r, 20)) }
  throw new Error('時間切れ')
}
const settled = (hub, id) => until(() => hub.busy === 0 && hub.getSession(id))
const lastText = (s) => s.items.filter((x) => x.type === 'text').at(-1)?.text
const waiting = (hub, id, from = 0) => until(() => hub.getSession(id).items.slice(from).find((x) => (x.type === 'approval' || x.type === 'question') && x.status === 'waiting'))

/** 依頼を送って、確かめずに終わることを確かめる。新しく付いた記録を返す */
async function runs(hub, id, text) {
  const from = hub.getSession(id).items.length
  await hub.send(id, text)
  const s = await settled(hub, id)
  const items = s.items.slice(from)
  assert.ok(!items.some((x) => x.type === 'approval' && x.status !== 'approved'), `${text}: 確認が出た`)
  return { text: lastText(s), skipped: items.filter((x) => x.type === 'approval' && x.auto && x.reason === REASON), items }
}
/** 依頼を送って、確認が出ることを確かめ、answer で答える */
async function asks(hub, id, text, answer = 'no') {
  const from = hub.getSession(id).items.length
  await hub.send(id, text)
  const item = await waiting(hub, id, from)
  assert.equal(item.type, 'approval', text)
  assert.ok(!item.auto)
  hub.resolveApproval(id, item.id, answer)
  const s = await settled(hub, id)
  assert.ok(!s.items.slice(from).some((x) => x.reason === REASON), `${text}: 共通設定で許可された`)
  return { text: lastText(s), item }
}

test('操作確認の省略: 既定はオフ。設定画面から変更でき、不正な値は断り、解除で戻る', async () => {
  const { hub, make, folder } = setup('settings')
  assert.deepEqual(hub.state().settings.trust, TRUST_OFF)
  for (const value of ['yes', 1, null, {}]) assert.throws(() => hub.setTrust({ skipAll: value }), /省略/)
  assert.equal(hub.state().settings.trust.skipAll, false)
  // ほかの選択が空のままでも、この1つだけで入る。保存され、開き直しても残る
  hub.setTrust({ skipAll: true })
  assert.deepEqual(make().state().settings.trust, { ...TRUST_OFF, skipAll: true })
  // 壊れた値や前の版の設定は、オフに寄せる
  assert.equal(loadTrust({ skipAll: 'true' }).skipAll, false)
  assert.equal(loadTrust({ skipAll: 1 }).skipAll, false)
  assert.equal(loadTrust({}).skipAll, false)
  assert.equal(loadTrust({ skipAll: true }).skipAll, true)
  // スマホからも呼べる setSettings では、任せる範囲は変わらない
  assert.ok(HUB_METHODS.includes('setTrust') && HUB_METHODS.includes('clearTrust'))
  hub.setSettings({ trust: { ...TRUST_OFF, skipAll: false }, skipAll: false })
  assert.equal(hub.state().settings.trust.skipAll, true, 'setSettings では変わらない')
  hub.clearTrust()
  assert.deepEqual(make().state().settings.trust, TRUST_OFF)

  // AIの道具からは入れられない
  const { id } = hub.createSession(folder, 'codex')
  const trust = { ...TRUST_OFF, skipAll: true, services: ['codex'], kinds: ['edit'], current: true }
  for (const input of [{ skipAll: true }, { trust }, { image: { skipAll: true } }, { palette: 'miru', trust, skipAll: true }]) {
    await hub.send(id, `道具:change_settings ${JSON.stringify(input)}`)
    const task = await settled(hub, id)
    assert.match(lastText(task), /変えるものを書いて|ユーザーが|設定を変えました/)
    assert.deepEqual(hub.state().settings.trust, TRUST_OFF, JSON.stringify(input))
  }
  assert.equal(hub.state().settings.palette, 'miru')
})

test('操作確認の省略: 認証済みスマホから setTrust と clearTrust が使え、危ないフォルダーは断る', async () => {
  const { hub, root } = setup('phone-trust')
  const home = path.join(root, 'home'), extra = path.join(root, 'extra'), secret = path.join(home, '.ssh')
  const appData = path.join(home, 'AppData', 'Roaming'), link = path.join(root, 'link')
  for (const folder of [extra, secret, appData]) fs.mkdirSync(folder, { recursive: true })
  fs.symlinkSync(secret, link, 'junction')
  const before = process.env.USERPROFILE
  process.env.USERPROFILE = home
  const server = new PhoneServer(path.join(root, 'data'), hub, path.resolve('dist/ui'), 18789)
  try {
    await server.start()
    const at = 'http://127.0.0.1:18789'
    const post = (url, body, headers = {}) => fetch(at + url, { method: 'POST', headers: { 'X-Orio': '1', ...headers }, body: JSON.stringify(body) })
    // 未認証のスマホからは呼べない
    assert.equal((await post('/api/call', { method: 'setTrust', args: [{ skipAll: true }] })).status, 401)
    assert.equal(hub.state().settings.trust.skipAll, false)

    const { code } = server.startPairing()
    const paired = await post('/api/pair', { code, name: 'Phone' })
    assert.equal(paired.status, 200)
    const Cookie = paired.headers.get('set-cookie').split(';')[0]
    const call = async (method, ...args) => (await post('/api/call', { method, args }, { Cookie })).json()
    const set = async (patch) => assert.equal((await call('setTrust', patch)).ok, true)

    await set({ skipAll: true })
    assert.equal((await post('/api/call', { method: 'clearTrust', args: [] })).status, 401)
    assert.equal(hub.state().settings.trust.skipAll, true)
    const patch = { services: ['claude'], kinds: ['edit', 'commands'], current: true, claudeRules: ['Bash(npm test)'], folders: [extra] }
    await set({ ...patch, skipAll: false })
    const saved = { ...patch, skipAll: false }
    assert.deepEqual(hub.state().settings.trust, saved)

    // 新たな場所は、既存の場所と一緒に送っても保護された場所なら保存できない
    for (const folder of [secret, appData, link, process.env.SystemRoot, path.parse(root).root, home, path.join(root, 'data')]) {
      assert.match((await call('setTrust', { folders: [extra, folder], skipAll: true })).error, /スマホからは開けません|全体は開けません/)
      assert.deepEqual(hub.state().settings.trust, saved)
    }
    assert.match((await call('setTrust', { skipAll: 'yes' })).error, /省略/)
    for (const method of ['setVeniceKey', 'phonePair']) assert.equal((await call(method)).ok, false)

    // PC で保存済みの場所は、ほかの設定を変えるときや、別の場所を外すときに残せる
    hub.setTrust({ folders: [secret, extra] })
    await set({ skipAll: true })
    await set({ folders: [secret] })
    assert.deepEqual(hub.state().settings.trust, { ...saved, folders: [secret], skipAll: true })
    await set({ folders: [secret, extra] })
    await set({ folders: [extra] })
    assert.deepEqual(hub.state().settings.trust.folders, [extra])
    assert.match((await call('setTrust', { folders: [extra, secret] })).error, /スマホからは開けません/)

    assert.equal((await call('clearTrust')).ok, true)
    assert.deepEqual(hub.state().settings.trust, TRUST_OFF)

    // 設定ファイルへの書き込みに失敗したときは、その場でも許可の設定は変わらない
    fs.mkdirSync(path.join(root, 'data', 'settings.json.tmp'))
    assert.equal((await call('setTrust', { skipAll: true })).ok, false)
    assert.deepEqual(hub.state().settings.trust, TRUST_OFF)
  } finally {
    if (before === undefined) delete process.env.USERPROFILE
    else process.env.USERPROFILE = before
    await server.stop()
  }
})

test('操作確認の省略: オフ（既定）では、これまでどおり確認が出る', async () => {
  const { hub, folder } = setup('off')
  for (const [service, text, said] of [['codex', '確認して', '判断 decline'], ['venice', '確認して', '判断 decline'], ['gemini', 'コマンド: rm -rf x', 'deny'], ['copilot', 'コマンド: rm -rf x', 'no'], ['muse', 'コマンド: rm -rf x', 'reject']]) {
    const { id } = hub.createSession(folder, service)
    assert.equal((await asks(hub, id, text)).text, said, service)
  }
  const a = hub.createSession(folder, 'codex'), b = hub.createSession(folder, 'codex', a.work)
  hub.rename(b.id, '相手')
  await asks(hub, a.id, '道具:control_task {"task":"相手","action":"delete"}')
  assert.ok(hub.state().sessions.some((x) => x.id === b.id))
})

test('操作確認の省略: Codex と Venice は、その都度「今回だけ許可」で進め、サンドボックスや断るべきものはそのまま', async () => {
  const { hub, folder } = setup('codex-venice')
  hub.setTrust({ skipAll: true })
  for (const service of ['codex', 'venice']) {
    const { id } = hub.createSession(folder, service)
    let r = await runs(hub, id, '確認して')
    assert.equal(r.text, '判断 accept', service)
    assert.deepEqual(r.skipped.map((x) => [x.title, x.status, x.canRemember, x.risk.destructive]), [['コマンドを実行', 'approved', false, true]])
    r = await runs(hub, id, `変更を確認 ${path.join(folder, 'a.txt消す')}`)
    assert.equal(r.text, '変更 accept')
    assert.equal(r.skipped[0].title, 'ファイルを変更')
    // 権限の追加も、この会話の間ではなく、この回だけ
    r = await runs(hub, id, '権限を足して')
    assert.equal(r.text, '権限 turn')
    assert.equal(r.skipped[0].title, '権限を追加')
    r = await runs(hub, id, '拡張の確認')
    assert.equal(r.text, '拡張 accept')
    // 答えられない形、対応していない問い合わせは、これまでどおり断る
    r = await runs(hub, id, '拡張の確認 URL')
    assert.equal(r.text, '拡張 decline')
    assert.equal(r.skipped.length, 0)
    r = await runs(hub, id, '知らない問い合わせ')
    assert.equal(r.text, '未対応 error')
    assert.equal(r.skipped.length, 0)
    // サンドボックスの書き込み先も、公式の自動判定も変えない
    assert.equal((await runs(hub, id, '書ける場所')).text, '[]')
    assert.equal((await runs(hub, id, '判定は')).text, 'なし')
    // 質問は省かない
    await hub.send(id, '質問して')
    const q = await waiting(hub, id)
    assert.equal(q.type, 'question')
    hub.answerQuestion(id, q.id, { q: ['A'] })
    assert.equal(lastText(await settled(hub, id)), '答え {"q":{"answers":["A"]}}')
    // いつまでも残る許可（acceptForSession）は一度も返していない
    assert.ok(!hub.getSession(id).items.some((x) => /acceptForSession|session/.test(x.text ?? '')))
  }
})

test('操作確認の省略: Claude は今回だけ許可し、恒久の規則（updatedPermissions）を足さない。質問は省かない', async () => {
  const results = []
  const signal = new AbortController().signal
  const suggestions = [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'rm:*' }], behavior: 'allow', destination: 'localSettings' }]
  const query = fakeClaude(async function* (first, options) {
    results.push(await options.canUseTool('Bash', { command: 'rm -rf x' }, { signal, suggestions, toolUseID: 'a' }))
    results.push(await options.canUseTool('Write', { file_path: path.join(temp, 'elsewhere.txt'), content: 'x' }, { signal, suggestions, toolUseID: 'b', suppressAlwaysAllowRule: true }))
    results.push(await options.canUseTool('AskUserQuestion', { questions: [{ question: 'どれ', header: '選ぶ', multiSelect: false, options: [{ label: 'A' }] }] }, { signal, toolUseID: 'c' }))
    yield { type: 'result', is_error: false }
  })
  const { hub, folder } = setup('claude', query)
  hub.setTrust({ skipAll: true })
  const { id } = hub.createSession(folder, 'claude')
  await hub.send(id, '進めて')
  const q = await waiting(hub, id)
  assert.equal(q.type, 'question')
  hub.answerQuestion(id, q.id, { どれ: ['A'] })
  const s = await settled(hub, id)
  assert.deepEqual(results.slice(0, 2), [{ behavior: 'allow' }, { behavior: 'allow' }])
  assert.ok(results.slice(0, 2).every((x) => !('updatedPermissions' in x)))
  assert.equal(results[2].behavior, 'allow')
  const approvals = s.items.filter((x) => x.type === 'approval')
  assert.deepEqual(approvals.map((x) => [x.status, x.auto, x.reason, x.canRemember]), [['approved', true, REASON, false], ['approved', true, REASON, false]])
})

test('操作確認の省略: Gemini・Copilot・Muse は1回だけの許可を選び、それが無い確認は自動では許可しない', async () => {
  const { hub, folder } = setup('acp')
  hub.setTrust({ skipAll: true })
  const gemini = hub.createSession(folder, 'gemini').id, copilot = hub.createSession(folder, 'copilot').id, muse = hub.createSession(folder, 'muse').id
  for (const [id, said] of [[gemini, 'allow'], [copilot, 'yes'], [muse, 'allow_once']]) {
    const r = await runs(hub, id, 'コマンド: rm -rf x')
    assert.equal(r.text, said)
    assert.equal(r.skipped.length, 1)
    assert.ok(r.skipped[0].risk.destructive)
  }
  // 許すといつまでも残る（または会話の間残る）選択肢しかないときは、確かめる
  assert.equal((await asks(hub, gemini, 'いつもだけ')).text, 'deny')
  assert.equal((await asks(hub, copilot, 'いつもだけ')).text, 'no')
  assert.equal((await asks(hub, muse, '会話中だけ')).text, 'reject')
  // 許可の選択肢が無いもの、断る選択肢が無いものは、これまでどおり断る・止める
  let r = await runs(hub, gemini, '選択肢なし')
  assert.deepEqual([r.text, r.skipped.length], ['deny', 0])
  r = await runs(hub, muse, '断れない')
  assert.equal(r.skipped.length, 0)
  assert.ok(r.items.some((x) => x.type === 'notice' && /許可せずに止めました/.test(x.text)))
})

test('操作確認の省略: Orio自身の確認（削除・停止・再開・ほかのフォルダー・課金・画像・再起動）も進め、記録に残す', async () => {
  const { hub, folder, root } = setup('orio')
  let gone = 0
  hub.restarter = { check: () => '', go: () => { gone++ } }
  hub.setTrust({ skipAll: true })
  const a = hub.createSession(folder, 'codex'), meta = (id) => hub.state().sessions.find((x) => x.id === id)
  const use = (name, input) => runs(hub, a.id, `道具:${name} ${JSON.stringify(input)}`)
  const titles = (r) => r.skipped.map((x) => x.title)

  // 課金のあるタスクを立てる・モデルを変える（Venice。にせもので、実際には課金しない）
  let r = await use('create_task', { service: 'venice', title: '従量' })
  assert.deepEqual(titles(r), ['Veniceのタスクを立てる'])
  const v = await until(() => hub.state().sessions.find((x) => x.title === '従量'))
  r = await use('update_task', { task: '従量', model: 'big' })
  assert.deepEqual(titles(r), ['Veniceのモデルを変える'])
  assert.equal(meta(v.id).model, 'big')

  // ほかのフォルダー
  const other = path.join(root, 'other')
  fs.mkdirSync(other)
  const far = hub.createSession(other, 'codex')
  hub.rename(far.id, '遠く')
  r = await use('update_task', { task: '遠く', pinned: true })
  assert.deepEqual(titles(r), ['ほかのフォルダーのタスクの設定を変える'])
  assert.ok(meta(far.id).pinned)
  assert.deepEqual(r.skipped[0].risk.outside, [other])

  // 止める・再開する
  const b = hub.createSession(folder, 'gemini', a.work)
  hub.rename(b.id, '相手')
  await hub.send(b.id, '終わらない')
  await until(() => hub.getSession(b.id).activity === '考えています')
  r = await use('control_task', { task: '相手', action: 'stop' })
  assert.deepEqual(titles(r), ['タスク「相手」を止める'])
  assert.ok(!hub.busy)
  // 動いている間に届いた伝言を残したまま止めると、再開待ちになる
  await hub.send(b.id, '終わらない')
  hub.pass(a.id, b.id, 'あとで', false)
  await hub.stop(b.id)
  assert.ok(meta(b.id).held)
  r = await use('control_task', { task: '相手', action: 'resume' })
  assert.deepEqual(titles(r), ['タスク「相手」を再開する'])
  await until(() => hub.busy === 0)

  // 画像にいつも使う言葉を変える・画像を作る
  r = await use('change_settings', { image: { quality: '高品質' } })
  assert.deepEqual(titles(r), ['画像にいつも使う言葉を変える'])
  hub.setDraw({ engine: 'webui' })
  r = await use('generate_image', { prompt: 'tree', path: 'art/tree.png' })
  assert.deepEqual(titles(r), ['画像を作る'])
  assert.ok(fs.existsSync(path.join(folder, 'art', 'tree.png')))
  // 今回だけの扱いなので、次の画像でも記録が残る
  r = await use('generate_image', { prompt: 'tree', path: 'art/tree2.png' })
  assert.deepEqual(titles(r), ['画像を作る'])

  // 消す（タスク、作業）
  r = await use('control_task', { task: '相手', action: 'delete' })
  assert.deepEqual(titles(r), ['タスク「相手」を消す'])
  assert.ok(r.skipped[0].risk.destructive)
  assert.ok(!meta(b.id))
  const c = hub.createSession(other, 'codex')
  hub.renameWork(c.work, '片付け')
  r = await use('manage_work', { work: '片付け', action: 'delete' })
  assert.deepEqual(titles(r), ['作業「片付け」を消す'])
  assert.ok(!meta(c.id))

  // 再起動（模擬。実際には再起動しない）
  await hub.send(a.id, '道具:restart_orio {}')
  await until(() => gone === 1)
  const record = hub.getSession(a.id).items.filter((x) => x.type === 'approval' && x.title === 'Orioを再起動する')
  assert.deepEqual(record.map((x) => [x.status, x.auto, x.reason]), [['approved', true, REASON]])
})

test('操作確認の省略: タスクどうしのやり取りが30回続いたときの停止は省かない', async () => {
  const { hub, folder } = setup('relays')
  hub.setTrust({ skipAll: true })
  const c = hub.createSession(folder, 'codex'), d = hub.createSession(folder, 'gemini', c.work)
  hub.rename(d.id, '頼み合い')
  hub.pass(c.id, d.id, 'x', true)
  await until(() => [c, d].some((x) => hub.getSession(x.id).held))
  await until(() => hub.busy === 0)
  const all = [c, d].map((x) => hub.getSession(x.id))
  assert.ok(all.some((x) => x.held && x.items.some((i) => /30回続いた/.test(i.text ?? ''))))
})
