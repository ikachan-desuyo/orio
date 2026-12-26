// Copilot・Muse Code のつなぎと、サービス連携の確かめ方。実物のCLIは使わず、にせものだけで確かめる
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { checkLinks, CopilotAdapter, Hub, linkCommand, MuseAdapter, Painter, plainRemote } from '../dist/core.mjs'

const temp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'orio-links-')))
const hubs = []
after(() => { for (const hub of hubs) hub.close(); fs.rmSync(temp, { recursive: true, force: true }) })

const fake = (name, env = {}) => () => ({ file: process.execPath, args: [path.resolve(`test/${name}`)], env })
function setup(name, adapters, probe) {
  const root = path.join(temp, name)
  const folder = path.join(root, 'work')
  fs.mkdirSync(folder, { recursive: true })
  const hub = new Hub(path.join(root, 'data'), adapters, () => 'x', new Painter(path.join(root, 'draw'), { comfy: 'http://127.0.0.1:9', webui: 'http://127.0.0.1:9' }, []), probe)
  hubs.push(hub)
  return { hub, folder }
}
async function until(check) {
  for (let i = 0; i < 400; i++) { const value = check(); if (value) return value; await new Promise((r) => setTimeout(r, 20)) }
  throw new Error('時間切れ')
}
const settled = (hub, id) => until(() => hub.busy === 0 && hub.getSession(id))
const lastText = (s) => s.items.filter((x) => x.type === 'text').at(-1)?.text

test('Copilot: 新しい会話を始め、確認を出す進め方（agent）で答える', async () => {
  const copilot = new CopilotAdapter(fake('fake-copilot.mjs'), 300)
  const { hub, folder } = setup('copilot-new', { copilot })
  const { id } = hub.createSession(folder, 'copilot', 'ask')
  await hub.send(id, '様子を教えて', [])
  const s = await settled(hub, id)
  assert.equal(s.ref, 'cop-1')
  assert.match(lastText(s), /mode=agent/)
  assert.match(lastText(s), /--acp --stdio/)
  assert.doesNotMatch(lastText(s), /allow-all|yolo|autopilot/)
  assert.ok(copilot.seen?.ok)
  // 会話を始めたときに届いたモデルの一覧を使う
  const models = await hub.models('copilot', true)
  assert.deepEqual(models.map((x) => x.id), ['gpt-x', 'claude-y'])
  assert.ok(models.find((x) => x.id === 'gpt-x').standard)
  assert.deepEqual(models[0].efforts, ['low', 'medium', 'high'])
})

test('Copilot: 計画の段階は plan に切り替え、公式ツールの側でも書き込みとコマンドを禁じる', async () => {
  const copilot = new CopilotAdapter(fake('fake-copilot.mjs'), 300)
  const { hub, folder } = setup('copilot-plan', { copilot })
  const { id } = hub.createSession(folder, 'copilot', 'plan')
  await hub.send(id, '計画して', [])
  let s = await settled(hub, id)
  const plan = s.items.find((x) => x.type === 'plan')
  assert.equal(plan?.text, '直します')
  hub.approvePlan(id, plan.id)
  s = await until(() => hub.busy === 0 && lastText(hub.getSession(id))?.startsWith('続き') && hub.getSession(id))
  // 実行の段階では plan から戻す。autopilot は選ばない
  assert.match(lastText(s), /（agent）/)
  // 計画の段階の起動の引数
  const { hub: hub2, folder: f2 } = setup('copilot-plan-args', { copilot: new CopilotAdapter(fake('fake-copilot.mjs'), 300) })
  const t = hub2.createSession(f2, 'copilot', 'plan')
  await hub2.send(t.id, '様子を教えて', [])
  const s2 = await settled(hub2, t.id)
  const text = s2.items.find((x) => x.type === 'plan')?.text ?? lastText(s2)
  assert.match(text, /mode=plan/)
  for (const x of ['--deny-tool=write', '--deny-tool=shell', '--deny-tool=memory']) assert.ok(text.includes(x), x)
})

test('Copilot: 計画の段階では、書き込みの確認をユーザーに出さずに断る', async () => {
  const { hub, folder } = setup('copilot-plan-deny', { copilot: new CopilotAdapter(fake('fake-copilot.mjs'), 300) })
  const { id } = hub.createSession(folder, 'copilot', 'plan')
  await hub.send(id, '書き込んで', [])
  const s = await settled(hub, id)
  assert.ok(!s.items.some((x) => x.type === 'approval'))
  assert.ok(s.items.some((x) => x.type === 'tool' && x.status === 'declined'))
})

test('Copilot: 許可の確認をOrioの画面に出し、答えを公式の選択肢で返す', async () => {
  const { hub, folder } = setup('copilot-approve', { copilot: new CopilotAdapter(fake('fake-copilot.mjs'), 300) })
  const { id } = hub.createSession(folder, 'copilot', 'ask')
  await hub.send(id, 'コマンドを動かして', [])
  const asked = await until(() => hub.getSession(id).items.find((x) => x.type === 'approval' && x.status === 'waiting'))
  assert.equal(asked.title, 'コマンドを実行')
  assert.ok(asked.risk.destructive)
  hub.resolveApproval(id, asked.id, 'no')
  let s = await settled(hub, id)
  assert.equal(lastText(s), 'no')
  await hub.send(id, '書き込んで', [])
  const edit = await until(() => hub.getSession(id).items.find((x) => x.type === 'approval' && x.status === 'waiting'))
  assert.ok(edit.canRemember)
  hub.resolveApproval(id, edit.id, 'once')
  s = await settled(hub, id)
  assert.equal(lastText(s), 'yes')
})

test('Copilot: 続きの会話は session/load で開き、前の会話は出さない', async () => {
  const { hub, folder } = setup('copilot-load', { copilot: new CopilotAdapter(fake('fake-copilot.mjs'), 300) })
  const { id } = hub.createSession(folder, 'copilot', 'ask')
  await hub.send(id, 'こんにちは', [])
  await settled(hub, id)
  await hub.send(id, 'もう一度', [])
  const s = await settled(hub, id)
  assert.ok(!s.items.some((x) => x.type === 'text' && x.text.includes('前の会話')))
  assert.equal(lastText(s), 'はい')
})

test('Copilot: ログインしていなければ、そう伝え、連携の画面でも未ログインにする', async () => {
  const copilot = new CopilotAdapter(fake('fake-copilot.mjs'), 300)
  const { hub, folder } = setup('copilot-out', { copilot })
  process.env.FAKE_SIGNED_OUT = '1'
  try {
    const { id } = hub.createSession(folder, 'copilot', 'ask')
    await hub.send(id, 'こんにちは', [])
    const s = await settled(hub, id)
    assert.match(s.items.at(-1).text, /ログインしていません/)
  } finally { delete process.env.FAKE_SIGNED_OUT }
  const links = await checkLinks({ find: () => 'copilot.exe', run: async () => ({ code: 1, out: '', err: '' }), adapters: { copilot }, venice: '' }, '')
  assert.equal(links.find((x) => x.id === 'copilot').state, 'signedOut')
})

test('連携: 公式の確かめ方の結果を読み分け、実行ファイルがあるだけではログイン済みにしない', async () => {
  const calls = []
  const run = async (file, args) => {
    calls.push(`${file} ${args.join(' ')}`)
    const line = args.join(' ')
    if (file === 'codex' && line === 'login status') return { code: 1, out: 'Not logged in\n', err: '' }
    if (file === 'claude') return { code: 0, out: JSON.stringify({ loggedIn: true, email: 'a@example.com', subscriptionType: 'pro' }), err: '' }
    if (file === 'agy') return { code: 1, out: '', err: 'boom' }
    if (file === 'gh') return { code: 0, out: JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, host: 'github.com', login: 'octo', tokenSource: 'keyring', gitProtocol: 'https' }] } }), err: '' }
    if (file === 'git' && line === 'config --global --get user.name') return { code: 0, out: 'Taro\n', err: '' }
    if (file === 'git' && line === 'config --global --get user.email') return { code: 0, out: 'taro@example.com\n', err: '' }
    if (file === 'git' && line === 'remote -v') return { code: 0, out: 'origin\thttps://user:secret@github.com/o/r.git (fetch)\norigin\thttps://user:secret@github.com/o/r.git (push)\n', err: '' }
    return { code: 1, out: '', err: '' }
  }
  const find = (name) => ({ codex: 'codex', claude: 'claude', gemini: 'agy', copilot: 'copilot', gh: 'gh', git: 'git' })[name] ?? null
  const links = await checkLinks({ find, run, adapters: {}, venice: 'Veniceを使うには、APIキーを登録してください。' }, temp)
  const by = Object.fromEntries(links.map((x) => [x.id, x]))
  assert.deepEqual(links.map((x) => x.id), ['codex', 'claude', 'gemini', 'copilot', 'muse', 'venice', 'git', 'github'])
  assert.equal(by.codex.state, 'signedOut')
  assert.equal(by.claude.state, 'ready')
  assert.equal(by.claude.facts[0].value, 'a@example.com')
  assert.equal(by.gemini.state, 'unknown')
  assert.equal(by.copilot.state, 'unknown')
  assert.equal(by.muse.state, 'missing')
  assert.equal(by.venice.state, 'signedOut')
  assert.equal(by.github.state, 'ready')
  assert.equal(by.github.facts[0].value, 'octo')
  assert.equal(by.git.state, 'ready')
  // コミットの名前と、GitHubのアカウントと、リモートを分けて出す。リモートの場所から名前とパスワードを外す
  assert.ok(by.git.facts.some((x) => x.label.startsWith('コミットの名前') && x.value === 'Taro'))
  assert.ok(by.git.facts.some((x) => x.label === 'リモート origin' && x.value === 'https://github.com/o/r.git'))
  assert.ok(!JSON.stringify(links).includes('secret'))
  // トークンを出させる指定や、書き換えを伴う確かめ方は使わない
  assert.ok(calls.every((x) => !/show-token|--global user|login$|logout|switch/.test(x)), calls.join('\n'))
  assert.ok(calls.includes('gh auth status --json hosts --no-refresh'))
})

test('連携: PCで開ける操作は、決めたものだけ', () => {
  const find = (name) => `${name}.exe`
  assert.deepEqual(linkCommand('github', 'switch', find).args, ['auth', 'switch'])
  assert.deepEqual(linkCommand('codex', 'login', find).args, ['login'])
  assert.throws(() => linkCommand('codex', 'rm', find))
  assert.throws(() => linkCommand('venice', 'login', find))
  assert.throws(() => linkCommand('copilot', 'login', () => null), /見つかりません/)
  assert.equal(plainRemote('https://x:y@github.com/a'), 'https://github.com/a')
  assert.equal(plainRemote('git@github.com:a/b.git'), 'git@github.com:a/b.git')
})

test('連携: スマホからは様子を読めるが、ログインの操作は呼べない', async () => {
  const { HUB_METHODS } = await import('../dist/core.mjs')
  assert.ok(HUB_METHODS.includes('links'))
  assert.ok(!HUB_METHODS.includes('linkOpen'))
})

const muse = () => new MuseAdapter(() => ({ file: process.execPath, args: [path.resolve('test/fake-muse.mjs')] }), 300)

test('Muse Code: 毎回たずねる設定（Ask me）で始め、自動の判定や無制限は選ばない', async () => {
  const { hub, folder } = setup('muse-new', { muse: muse() })
  const { id } = hub.createSession(folder, 'muse', 'ask')
  await hub.send(id, '様子を教えて', [])
  const s = await settled(hub, id)
  assert.equal(s.ref, 'muse-1')
  assert.equal(lastText(s), 'profile=ask mode=promptUnmatched')
})

test('Muse Code: 計画の段階は読み取り専用（Read-only）で、変更の確認は出さずに断る', async () => {
  const { hub, folder } = setup('muse-plan', { muse: muse() })
  const { id } = hub.createSession(folder, 'muse', 'plan')
  await hub.send(id, '様子を教えて', [])
  let s = await settled(hub, id)
  assert.match(s.items.find((x) => x.type === 'plan').text, /profile=read-only mode=denyUnmatched/)
  const { hub: h2, folder: f2 } = setup('muse-plan2', { muse: muse() })
  const t = h2.createSession(f2, 'muse', 'plan')
  await h2.send(t.id, '書き込んで', [])
  s = await settled(h2, t.id)
  assert.ok(!s.items.some((x) => x.type === 'approval'))
  assert.match(s.items.find((x) => x.type === 'plan').text, /^reject/)
  // 了承したら、たずねる設定に戻して続ける
  const { hub: h3, folder: f3 } = setup('muse-plan3', { muse: muse() })
  const u = h3.createSession(f3, 'muse', 'plan')
  await h3.send(u.id, '計画して', [])
  const plan = (await settled(h3, u.id)).items.find((x) => x.type === 'plan')
  h3.approvePlan(u.id, plan.id)
  s = await until(() => h3.busy === 0 && lastText(h3.getSession(u.id))?.startsWith('続き') && h3.getSession(u.id))
  assert.equal(lastText(s), '続き: ask/promptUnmatched')
})

test('Muse Code: 許可の確認をOrioに出し、いつまでも残る許可は選ばない', async () => {
  const { hub, folder } = setup('muse-approve', { muse: muse() })
  const { id } = hub.createSession(folder, 'muse', 'ask')
  await hub.send(id, 'コマンドを動かして', [])
  const asked = await until(() => hub.getSession(id).items.find((x) => x.type === 'approval' && x.status === 'waiting'))
  assert.equal(asked.detail, 'rm -rf x')
  assert.ok(asked.risk.destructive && asked.canRemember)
  hub.resolveApproval(id, asked.id, 'session')
  let s = await settled(hub, id)
  assert.equal(lastText(s), 'allow_session')
  assert.equal(s.items.find((x) => x.type === 'tool')?.status, 'done')
  await hub.send(id, 'コマンドをもう一度', [])
  const again = await until(() => hub.getSession(id).items.find((x) => x.type === 'approval' && x.status === 'waiting'))
  hub.resolveApproval(id, again.id, 'no')
  s = await settled(hub, id)
  assert.equal(lastText(s), 'reject')
})

test('Muse Code: 断る選択肢のない確認は、許可せずに止める', async () => {
  const { hub, folder } = setup('muse-noreject', { muse: muse() })
  const { id } = hub.createSession(folder, 'muse', 'ask')
  await hub.send(id, '断れないもの', [])
  const s = await settled(hub, id)
  assert.ok(!s.items.some((x) => x.type === 'approval'))
  assert.ok(s.items.some((x) => x.type === 'notice' && /許可せずに止めました/.test(x.text)))
  assert.ok(!s.items.some((x) => x.type === 'text' && x.text === 'allow_once'))
})

test('Muse Code: 止める、ログインなし、モデルの一覧、ログインの様子', async () => {
  const adapter = muse()
  const { hub, folder } = setup('muse-misc', { muse: adapter })
  const a = hub.createSession(folder, 'muse', 'ask')
  await hub.send(a.id, '終わらない', [])
  await until(() => hub.getSession(a.id).status === 'running')
  await hub.stop(a.id)
  let s = await settled(hub, a.id)
  assert.equal(s.items.at(-1).text, '止めました。')
  const b = hub.createSession(folder, 'muse', 'ask')
  await hub.send(b.id, 'ログインなし', [])
  s = await settled(hub, b.id)
  assert.match(s.items.at(-1).text, /ログインしていません/)
  const models = await hub.models('muse', true)
  assert.deepEqual(models.map((x) => [x.id, x.standard, x.effort]), [['muse-spark-1.2', true, 'high']])
  assert.deepEqual(await adapter.account(), { signedIn: true, who: 'someone', note: 'muse serve の account/read で確かめました。' })
  process.env.FAKE_MUSE_ACCOUNT = 'weird'
  try { assert.equal((await adapter.account()).signedIn, null) } finally { delete process.env.FAKE_MUSE_ACCOUNT }
  // 従量課金になりうるので、チームには入れない
  assert.throws(() => hub.createTeam(folder, 'plan'), /見つかりません/)
})

test('Muse Code: Orioの道具の渡し方を断られたら、道具なしで続ける', async () => {
  const { hub, folder } = setup('muse-nomcp', { muse: muse() })
  process.env.FAKE_MUSE_NO_MCP = '1'
  try {
    const { id } = hub.createSession(folder, 'muse', 'ask')
    await hub.send(id, 'こんにちは', [])
    const s = await settled(hub, id)
    assert.equal(lastText(s), 'はい')
  } finally { delete process.env.FAKE_MUSE_NO_MCP }
})

test('Copilot・Muse Code: 任せた普段の開発コマンドとGit管理だけを確かめずに動かす', async () => {
  for (const [service, adapter, yes, no] of [['copilot', new CopilotAdapter(fake('fake-copilot.mjs'), 300), 'yes', 'no'], ['muse', muse(), 'allow_once', 'reject']]) {
    const { hub, folder } = setup(`${service}-dev`, { [service]: adapter })
    const { id } = hub.createSession(folder, service, 'ask')
    const refuse = async (text) => {
      await hub.send(id, text, [])
      const asked = await until(() => hub.getSession(id).items.find((x) => x.type === 'approval' && x.status === 'waiting'))
      hub.resolveApproval(id, asked.id, 'no')
      assert.equal(lastText(await settled(hub, id)), no, `${service}: ${text}`)
    }
    await refuse('コマンド: git status')
    hub.setTrust({ services: [service], kinds: ['dev'], current: true })
    await hub.send(id, 'コマンド: git add -A && git commit -m "x" && git push', [])
    const s = await settled(hub, id)
    assert.equal(lastText(s), yes, service)
    assert.equal(s.items.filter((x) => x.type === 'approval' && x.auto).length, 1)
    await refuse('コマンド: git push -f origin main')
    await refuse('コマンド: npm test; rm -rf dist')
  }
})
