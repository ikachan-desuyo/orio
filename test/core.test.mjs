import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { after, test } from 'node:test'
import { crc32 } from 'node:zlib'
import { checkRule, childEnv, ClaudeAdapter, CodexAdapter, commandRisk, Desk, devCommand, GeminiAdapter, groupModels, Hub, isInside, isNoise, layout, loadTrust, movesFolder, Painter, PhoneServer, pickService, readableCommand, resolveTrust, searchPlaces, takeLoras, tree, trusted, VeniceAdapter } from '../dist/core.mjs'

const temp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'orio-test-')))
const hubs = []
after(async () => {
  for (const hub of hubs) hub.close()
  await fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
})
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

function setup(name, claudeQuery, painter, claudeWaits = []) {
  const root = path.join(temp, name)
  const folder = path.join(root, 'work')
  fs.mkdirSync(folder, { recursive: true })
  const make = () => {
    const hub = new Hub(path.join(root, 'data'), {
      codex: new CodexAdapter(() => ({ file: process.execPath, args: [path.resolve('test/fake-codex.mjs')] }), 300),
      claude: new ClaudeAdapter(async () => claudeQuery, () => 'claude.exe', ...claudeWaits),
      gemini: new GeminiAdapter(() => ({ file: process.execPath, args: [path.resolve('test/fake-gemini.mjs')] }), 300),
    }, () => 'x', painter ?? new Painter(path.join(root, 'draw'), { comfy: 'http://127.0.0.1:9', webui: 'http://127.0.0.1:9' }, []))
    hubs.push(hub)
    return hub
  }
  return { hub: make(), make, folder, root }
}
async function until(check) {
  for (let i = 0; i < 300; i++) { const value = check(); if (value) return value; await new Promise((r) => setTimeout(r, 20)) }
  throw new Error('時間切れ')
}
async function waitFor(check) {
  for (let i = 0; i < 300; i++) { const value = await check(); if (value) return value; await new Promise((r) => setTimeout(r, 20)) }
  throw new Error('時間切れ')
}
const settled = (hub, id) => until(() => hub.busy === 0 && hub.getSession(id))
const kinds = (session) => session.items.map((x) => x.type).join()

test('フォルダーの内外を見分ける', () => {
  assert.ok(isInside('C:\\work\\a', 'b\\c.txt'))
  assert.ok(isInside('C:\\work\\a', '..name.txt'))
  assert.ok(!isInside('C:\\work\\a', '..\\b'))
  assert.ok(!isInside('C:\\work\\a', 'C:\\work\\ab'))
  assert.ok(!isInside('C:\\work\\a', 'D:\\x'))
})

test('コマンドの注意点を見つける', () => {
  const at = (command) => commandRisk('C:\\work\\a', command)
  assert.deepEqual(at('npm test'), { outside: [], destructive: false })
  assert.deepEqual(at('curl https://example.com/a/b'), { outside: [], destructive: false })
  assert.deepEqual(at('type C:\\work\\a\\x.txt').outside, [])
  assert.deepEqual(at('type C:\\work\\b\\x.txt').outside, ['C:\\work\\b\\x.txt'])
  assert.deepEqual(at('cat "C:/Program Files/x y.txt"').outside, ['C:/Program Files/x y.txt'])
  assert.deepEqual(at('cat /c/work/b/x').outside, ['c:/work/b/x'])
  assert.deepEqual(at('cat ../b/x').outside, ['../b/x'])
  assert.deepEqual(at('cat ~/x').outside, ['~/x'])
  assert.equal(at('"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "ls"').outside.length, 0)
  for (const x of ['rm -rf dist', 'Remove-Item x', 'cd a && del x', 'git reset --hard', 'git push --force', "python -c \"import os; os.unlink('x')\"", "powershell -Command 'rd x'"]) assert.ok(at(x).destructive, x)
  for (const x of ['git status', 'npm run format', 'echo model', 'git push']) assert.ok(!at(x).destructive, x)
})

test('新しいタスクのサービスを、確かめられた利用枠の残りで選ぶ', () => {
  const at = (service, ...used) => ({ service, limits: used.map((x, i) => ({ label: String(i), used: x, resetsAt: null })), note: '' })
  // Codexは5時間枠が残り13%なので避け、週間も含めて一番少ない残りで比べる
  assert.equal(pickService([at('codex', 87, 10), at('claude', 30, 60), at('gemini', 20, 50)], ['codex', 'claude', 'gemini']).service, 'gemini')
  // 枠の分からないものは十分と扱わない。従量課金は選ばない
  assert.equal(pickService([at('codex', 50), at('copilot'), at('muse')], ['codex', 'copilot', 'muse']).service, 'codex')
  assert.equal(pickService([at('copilot'), at('muse', 0)], ['copilot', 'muse']).service, null)
  // どれも残りが少なければ、手で選んでもらう
  assert.match(pickService([at('codex', 87), at('claude', 95)], ['codex', 'claude']).note, /少なく/)
  assert.equal(pickService([at('codex', 87), at('claude', 95)], ['codex', 'claude']).service, null)
  // 使えないものは選ばない
  assert.equal(pickService([at('codex', 0), at('claude', 50)], ['claude']).service, 'claude')
})

test('APIキーを渡さない', () => {
  process.env.ANTHROPIC_API_KEY = 'x'; process.env.OPENAI_API_KEY = 'x'
  const env = childEnv()
  assert.ok(!('ANTHROPIC_API_KEY' in env) && !('OPENAI_API_KEY' in env) && Object.keys(env).length > 5)
})

test('Codex: 計画の段階は無く、いつも書き込めるサンドボックスでそのまま進める', async () => {
  const { hub, folder } = setup('codex-run')
  const { id } = hub.createSession(folder, 'codex')
  assert.equal('mode' in hub.state().sessions.find((x) => x.id === id), false)
  assert.equal(typeof hub.approvePlan, 'undefined')
  assert.equal(typeof hub.setMode, 'undefined')
  await hub.send(id, '変えて')
  let session = await settled(hub, id)
  assert.equal(kinds(session), 'user,text')
  assert.equal(session.title, '変えて')
  assert.equal(session.status, 'idle')
  assert.equal(session.items[1].text, '実行しました workspaceWrite')
  // AIへの指示にも、計画の段階の話は出さない
  await hub.send(id, '指示は')
  session = await settled(hub, id)
  assert.doesNotMatch(session.items.at(-1).text, /計画/)
  assert.ok(!session.items.some((x) => x.type === 'plan'))
})

test('Codex: 許可の確認、停止、異常終了からの復帰', async () => {
  const { hub, folder } = setup('codex-ask')
  const { id } = hub.createSession(folder, 'codex')
  for (const [answer, expected] of [['no', 'decline'], ['once', 'accept'], ['session', 'acceptForSession']]) {
    await hub.send(id, '確認して')
    const item = await until(() => hub.getSession(id).items.find((x) => x.type === 'approval' && x.status === 'waiting'))
    assert.deepEqual(item.risk, { outside: ['C:\\other\\x.txt'], destructive: true })
    assert.equal(hub.getSession(id).status, 'waiting')
    hub.resolveApproval(id, item.id, answer)
    assert.equal((await settled(hub, id)).items.at(-1).text, `判断 ${expected}`)
  }
  await hub.send(id, '待って')
  await assert.rejects(hub.send(id, '二重'), /作業中/)
  await new Promise((r) => setTimeout(r, 100))
  await hub.stop(id)
  assert.equal(hub.getSession(id).items.at(-1).text, '止めました。')
  assert.equal(hub.getSession(id).status, 'idle')
  await hub.send(id, '落ちて')
  let session = await settled(hub, id)
  assert.equal(session.items.at(-1).level, 'error')
  await hub.send(id, 'もう一度')
  session = await settled(hub, id)
  assert.match(session.items.at(-1).text, /^実行しました/)
})

test('Codex: 中断に応じないときは、プロセスごと止めて次から使える', async () => {
  const { hub, folder } = setup('codex-stubborn')
  const { id } = hub.createSession(folder, 'codex')
  for (const text of ['応じない', '返事なし']) {
    await hub.send(id, text)
    const notice = await until(() => hub.getSession(id).items.findLast((x) => x.type === 'notice' && x.text.startsWith('pid ')))
    const stopped = await Promise.race([hub.stop(id).then(() => true), new Promise((r) => setTimeout(r, 5000, false))])
    assert.ok(stopped, `${text}: 止まらない`)
    assert.equal(hub.getSession(id).items.at(-1).text, '止めました。')
    assert.throws(() => process.kill(Number(notice.text.slice(4)), 0), text)
    await hub.send(id, 'もう一度')
    assert.match((await settled(hub, id)).items.at(-1).text, /^実行しました/)
  }
})

test('壊れた履歴は、控えを残して知らせる', async () => {
  const { hub, make, folder, root } = setup('broken')
  const { id } = hub.createSession(folder, 'codex')
  await hub.send(id, '教えて')
  await settled(hub, id)
  hub.close()
  const at = path.join(root, 'data', 'sessions', id)
  fs.writeFileSync(path.join(at, 'items.json'), '[{"壊れた')
  const next = make()
  assert.match(next.getSession(id).items[0].text, /読み取れませんでした/)
  const copies = fs.readdirSync(at).filter((x) => x.startsWith('items.broken-'))
  assert.equal(copies.length, 1)
  assert.equal(fs.readFileSync(path.join(at, copies[0]), 'utf8'), '[{"壊れた')
  await next.send(id, '教えて')
  assert.equal(kinds(await settled(next, id)), 'notice,user,text')
  // 一時的に読めないだけのときは、空として扱わない
  next.close()
  fs.rmSync(path.join(at, 'items.json')); fs.mkdirSync(path.join(at, 'items.json'))
  assert.throws(() => make().getSession(id), /開けません/)
})

test('画像: 保存、受け渡し、履歴と一緒に削除', async () => {
  const { hub, folder, root } = setup('image')
  const { id } = hub.createSession(folder, 'codex')
  await hub.send(id, 'images', [{ mime: 'image/png', data: PNG }, { mime: 'image/png', data: PNG }])
  const session = await settled(hub, id)
  assert.equal(session.items[1].text, '2枚')
  assert.equal(await hub.image(id, session.items[0].images[0]), `data:image/png;base64,${PNG}`)
  await assert.rejects(hub.image(id, '..\\meta.json'), /正しくありません/)
  await assert.rejects(hub.send(id, 'x', [{ mime: 'image/svg+xml', data: PNG }]), /使えません/)
  await hub.deleteSession(id)
  assert.equal(fs.readdirSync(path.join(root, 'data', 'sessions')).length, 0)
  assert.throws(() => hub.getSession(id), /見つかりません/)
})

test('再起動: 履歴は残り、途中の作業は止まった扱いになる。前の版の進め方と計画の了承待ちも読める', async () => {
  const { hub, make, folder, root } = setup('restart')
  const old = hub.createSession(folder, 'codex')
  await hub.send(old.id, '変えて')
  await settled(hub, old.id)
  const busy = hub.createSession(folder, 'codex')
  await hub.send(busy.id, '確認して')
  await until(() => hub.getSession(busy.id).items.find((x) => x.type === 'approval'))
  hub.close()
  // 前の版の記録: 設定とタスクに進め方（mode）があり、計画の了承を待っていた。伝言の印（careful、go）も残っている
  const data = path.join(root, 'data'), at = path.join(data, 'sessions', old.id)
  const settings = JSON.parse(fs.readFileSync(path.join(data, 'settings.json'), 'utf8'))
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ ...settings, mode: 'plan' }))
  const saved = JSON.parse(fs.readFileSync(path.join(at, 'meta.json'), 'utf8'))
  const from = { id: busy.id, title: 'b', service: 'codex' }
  fs.writeFileSync(path.join(at, 'meta.json'), JSON.stringify({ ...saved, mode: 'plan', status: 'waiting', activity: '計画の確認待ち', held: true, inbox: [{ id: 'm', at: 1, from, text: '古い伝言', reply: false, ask: false, careful: true, go: true }] }))
  const items = JSON.parse(fs.readFileSync(path.join(at, 'items.json'), 'utf8'))
  const plans = [{ id: 'p1', at: 1, type: 'plan', text: '# 前の計画', status: 'approved' }, { id: 'p2', at: 2, type: 'plan', text: '# 了承待ちの計画', status: 'waiting' }]
  fs.writeFileSync(path.join(at, 'items.json'), JSON.stringify([...items, ...plans]))

  const next = make()
  assert.equal(next.getSession(busy.id).status, 'idle')
  assert.equal(next.getSession(busy.id).items.find((x) => x.type === 'approval').status, 'closed')
  // 了承の仕組みは無いので、待ちを閉じて、話しかければ続けられるようにする
  const back = next.getSession(old.id)
  assert.equal(back.status, 'idle')
  assert.equal(back.activity, '')
  assert.equal('mode' in back, false)
  assert.equal('mode' in next.state().settings, false)
  assert.deepEqual(back.items.filter((x) => x.type === 'plan').map((x) => [x.text, x.status]), [['# 前の計画', 'approved'], ['# 了承待ちの計画', 'closed']])
  assert.match(back.items.at(-1).text, /計画の了承を待つ進め方は無くなりました/)
  // 画面向けの形でも、計画は省かずに過去の記録として読める
  assert.deepEqual(next.viewSession(old.id).items.filter((x) => x.type === 'plan').map((x) => x.text), ['# 前の計画', '# 了承待ちの計画'])
  // 前の版の印が付いた伝言も、そのまま渡せる
  next.deliver(old.id)
  assert.match((await settled(next, old.id)).items.at(-1).text, /^実行しました workspaceWrite/)
  await next.send(old.id, '続けて')
  assert.match((await settled(next, old.id)).items.at(-1).text, /^実行しました/)
  assert.deepEqual(next.state().settings.recent, [folder])
  next.close()
  assert.equal('mode' in JSON.parse(fs.readFileSync(path.join(at, 'meta.json'), 'utf8')), false)
})

test('ファイル一覧はフォルダーの外を見せない', async () => {
  const { hub, folder } = setup('files')
  fs.mkdirSync(path.join(folder, 'sub')); fs.writeFileSync(path.join(folder, 'a.txt'), ''); fs.mkdirSync(path.join(folder, '.git'))
  await assert.rejects(hub.listFiles(folder, ''), /開いていない/)
  hub.openFolder(folder.toUpperCase())
  assert.equal(hub.state().settings.recent[0], folder)
  assert.deepEqual((await hub.listFiles(folder, '')).map((x) => x.name), ['sub', 'a.txt'])
  // 変更の一覧と同じ区切りでないと、変わったファイルの印が付かない
  fs.writeFileSync(path.join(folder, 'sub', 'b.txt'), '')
  assert.deepEqual((await hub.listFiles(folder, 'sub')).map((x) => x.path), ['sub/b.txt'])
  await assert.rejects(hub.listFiles(folder, '..'), /外は/)
})

// ---------------------------------------------------------------- Claude

function fakeClaude(script) {
  const calls = []
  const query = ({ prompt, options }) => {
    calls.push(options)
    const closed = Promise.withResolvers()
    const run = (async function* () {
      const first = (await prompt[Symbol.asyncIterator]().next()).value
      yield { type: 'system', subtype: 'init', session_id: 's1' }
      yield* script(first, options, closed.promise)
    })()
    return Object.assign(run, { interrupt: async () => {}, close() { closed.resolve() } })
  }
  return { query, calls }
}
const signal = { signal: new AbortController().signal, toolUseID: 'x', requestId: 'x' }

test('Claude: 逐次表示を二重に出さず、計画の段階なしで始めて続きから話す', async () => {
  const prompts = []
  const { query, calls } = fakeClaude(async function* (first) {
    prompts.push(first.message.content)
    yield { type: 'stream_event', event: { type: 'message_start', message: { id: 'm' } } }
    yield { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text' } } }
    yield { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '調べました' } } }
    yield { type: 'assistant', uuid: 'a', message: { content: [{ type: 'text', text: '調べました' }] } }
    yield { type: 'result', is_error: false }
  })
  const { hub, folder } = setup('claude-run', query)
  const { id } = hub.createSession(folder, 'claude')
  await hub.send(id, 'やって')
  let session = await settled(hub, id)
  assert.equal(kinds(session), 'user,text')
  assert.equal(session.status, 'idle')
  await hub.send(id, '続けて')
  session = await settled(hub, id)
  assert.equal(kinds(session), 'user,text,user,text')
  assert.deepEqual(prompts, ['やって', '続けて'])
  assert.deepEqual(calls.map((x) => x.permissionMode), ['default', 'default'])
  assert.ok(calls.every((x) => !('planModeInstructions' in x)))
  assert.equal(calls[1].resume, 's1')
})

test('Claude: 質問、フォルダーの外への書き込みの許可、会話中だけの許可、画像', async () => {
  const seen = []
  const { query } = fakeClaude(async function* (first, options) {
    seen.push(first.message.content.map((x) => x.type).join())
    seen.push(await options.canUseTool('AskUserQuestion', { questions: [{ question: '色は？', header: '色', options: [{ label: '赤' }, { label: '青' }] }] }, signal))
    seen.push(await options.canUseTool('Write', { file_path: 'D:\\x.txt', content: 'x' }, { ...signal, suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'userSettings' }] }))
    yield { type: 'result', is_error: false }
  })
  const { hub, folder } = setup('claude-ask', query)
  const { id } = hub.createSession(folder, 'claude')
  await hub.send(id, 'やって', [{ mime: 'image/png', data: PNG }])
  const waiting = (type) => until(() => hub.getSession(id).items.find((x) => x.type === type && x.status === 'waiting'))
  hub.answerQuestion(id, (await waiting('question')).id, { '色は？': ['青'] })
  const approval = await waiting('approval')
  assert.deepEqual(approval.risk.outside, ['D:\\x.txt'])
  hub.resolveApproval(id, approval.id, 'session')
  await settled(hub, id)
  assert.equal(seen[0], 'image,text')
  assert.deepEqual(seen[1].updatedInput.answers, { '色は？': '青' })
  assert.equal(seen[2].updatedPermissions[0].destination, 'session')
})

test('Claude: 返答の後もバックグラウンドの処理を待ち、完了を受けた続きの返答まで受け取る', async () => {
  const said = (session) => session.items.filter((x) => x.type === 'text').map((x) => x.text)
  const { query, calls } = fakeClaude(async function* (first, options, closed) {
    const kind = first.message.content
    yield { type: 'system', subtype: 'task_started', task_id: 't1', is_backgrounded: true, description: 'テスト' }
    yield { type: 'assistant', uuid: 'a1', message: { content: [{ type: 'text', text: '終わったら知らせます' }] } }
    yield { type: 'result', is_error: false }
    if (kind === '続き') {
      // 完了の知らせを受けて、Claude Code が自分で続きの返答を始める
      yield { type: 'system', subtype: 'task_notification', task_id: 't1', status: 'completed', output_file: '', summary: '' }
      yield { type: 'system', subtype: 'background_tasks_changed', tasks: [] }
      yield { type: 'assistant', uuid: 'a2', message: { content: [{ type: 'text', text: 'テストが通りました' }] } }
      yield { type: 'result', is_error: false }
      await closed
    } else if (kind === '静か') {
      // 続きの返答はなく、すべて終わった知らせだけが届く
      yield { type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'w', ambient: true }] }
      yield { type: 'system', subtype: 'session_state_changed', state: 'idle' }
      await closed
    } else if (kind === '知らせなし') {
      yield { type: 'system', subtype: 'task_notification', task_id: 't1', status: 'completed', output_file: '', summary: '' }
      await closed
    } else await closed
  })
  const { hub, folder } = setup('claude-background', query, undefined, [300, 50])
  const { id } = hub.createSession(folder, 'claude')

  await hub.send(id, '続き')
  let session = await settled(hub, id)
  assert.deepEqual(said(session), ['終わったら知らせます', 'テストが通りました'])
  assert.equal(calls[0].env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS, '1')

  await hub.send(id, '静か')
  session = await settled(hub, id)
  assert.equal(session.status, 'idle')

  await hub.send(id, '知らせなし')
  session = await settled(hub, id)
  assert.equal(session.status, 'idle')
  assert.ok(!session.items.some((x) => x.type === 'notice'))

  // いつまでも終わらない処理は、上限まで待って止める
  await hub.send(id, '終わらない')
  session = await settled(hub, id)
  assert.equal(session.status, 'idle')
  assert.match(session.items.at(-1).text, /待つのをやめて/)
})

test('Codexのコマンドは中身だけを見せ、分からない形は元のまま見せる', () => {
  const ps = '"C:\\\\WINDOWS\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe" -Command '
  assert.equal(readableCommand(`${ps}'$a = '"'x'\n"'$b'`), "$a = 'x'\n$b")
  assert.equal(readableCommand(`${ps}"Get-Content \\"a b\\""`), 'Get-Content "a b"')
  assert.equal(readableCommand(`${ps}'a' b`), `${ps}'a' b`)
  assert.equal(readableCommand('git status'), 'git status')
})

// ---------------------------------------------------------------- 段階2

test('ファイルと差分: Gitの変更、文字コード、フォルダーの外', async () => {
  const { hub, folder, root } = setup('git')
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', ...args], { cwd: root, stdio: 'pipe' })
  hub.openFolder(folder)
  assert.match((await hub.changes(folder)).note, /Gitで管理されていない/)
  for (const [name, text] of [['変更.txt', 'a\nb\n'], ['消す.txt', 'x\n'], ['旧.txt', '同じ中身の長い文章です\n'.repeat(5)]]) fs.writeFileSync(path.join(folder, name), text)
  fs.writeFileSync(path.join(root, '外.txt'), 'x')
  git('init', '-q'); git('config', 'core.autocrlf', 'true'); git('add', 'work', '外.txt'); git('commit', '-qm', 'x')
  fs.writeFileSync(path.join(folder, '変更.txt'), 'a\r\nc\r\n')
  fs.rmSync(path.join(folder, '消す.txt'))
  git('mv', 'work/旧.txt', 'work/新.txt')
  fs.mkdirSync(path.join(folder, 'sub')); fs.writeFileSync(path.join(folder, 'sub', '追加 1.txt'), 'n')
  fs.writeFileSync(path.join(root, '外.txt'), 'y')
  const list = Object.fromEntries((await hub.changes(folder)).files.map((x) => [x.path, x]))
  assert.deepEqual(Object.keys(list).sort(), ['sub/追加 1.txt', '変更.txt', '新.txt', '消す.txt'].sort())
  assert.deepEqual([list['変更.txt'].state, list['消す.txt'].state, list['新.txt'].state, list['新.txt'].from, list['sub/追加 1.txt'].state], ['changed', 'deleted', 'renamed', '旧.txt', 'added'])
  assert.deepEqual(['変更.txt', '消す.txt', '新.txt', 'sub/追加 1.txt'].map((x) => [list[x].added, list[x].removed]), [[1, 1], [0, 1], [0, 0], [1, 0]])
  assert.deepEqual(await hub.diff(folder, '変更.txt'), { before: 'a\nb\n', after: 'a\nc\n', note: '' })
  assert.deepEqual(await hub.diff(folder, '消す.txt'), { before: 'x\n', after: '', note: '' })
  assert.match((await hub.diff(folder, '新.txt', '旧.txt')).note, /変わっていません/)
  await assert.rejects(hub.diff(folder, '../外.txt'), /外は/)
  await assert.rejects(hub.readFile(folder, '../外.txt'), /外は/)
  fs.symlinkSync(root, path.join(folder, 'link'), 'junction')
  await assert.rejects(hub.readFile(folder, 'link/外.txt'), /外は/)
  await assert.rejects(hub.listFiles(folder, 'link'), /外は/)
  fs.writeFileSync(path.join(folder, 'sjis.txt'), Buffer.from([0x93, 0xfa, 0x96, 0x7b]))
  assert.equal((await hub.readFile(folder, 'sjis.txt')).text, '日本')
  fs.writeFileSync(path.join(folder, 'bin'), Buffer.from([1, 0, 2]))
  assert.equal((await hub.readFile(folder, 'bin')).kind, 'none')
  fs.writeFileSync(path.join(folder, 'a.png'), Buffer.from(PNG, 'base64'))
  assert.equal((await hub.readFile(folder, 'a.png')).url, `data:image/png;base64,${PNG}`)
})

test('履歴の線: 枝分かれと合流', () => {
  const rows = layout([['m', 'b', 'f'], ['f', 'a'], ['b', 'a'], ['a']].map(([hash, ...parents]) => ({ hash, parents })))
  assert.deepEqual(rows.map((x) => x.at), [0, 1, 0, 0])
  assert.deepEqual(rows[0].edges.map((x) => [x.part, x.from, x.to]), [['bottom', 0, 0], ['bottom', 0, 1]])
  assert.deepEqual(rows[1].edges.map((x) => [x.part, x.from, x.to]), [['full', 0, 0], ['top', 1, 1], ['bottom', 1, 1]])
  assert.deepEqual(rows[3].edges.map((x) => [x.part, x.from, x.to]), [['top', 0, 0], ['top', 1, 0]])
  assert.deepEqual(rows[3].after, [])
  // つながりの無い枝は、空いた列を使い直す
  assert.deepEqual(layout([{ hash: 'x', parents: [] }, { hash: 'y', parents: [] }]).map((x) => x.at), [0, 0])
})

test('履歴の線: コミット前の変更と、フォルダーごとのまとめ', () => {
  const rows = layout([{ hash: '*', parents: ['b'] }, { hash: 'b', parents: ['a'] }, { hash: 'a', parents: [] }])
  assert.deepEqual(rows.map((x) => [x.at, x.color]), [[0, -1], [0, 0], [0, 0]])
  assert.deepEqual(rows[1].edges.map((x) => [x.part, x.color]), [['top', -1], ['bottom', 0]])
  const show = (nodes) => nodes.map((x) => (x.file ? x.name : [x.name, show(x.children)]))
  assert.deepEqual(show(tree(['z.txt', 'src/core/b.ts', 'src/core/a.ts', 'test/x/1.txt', 'test/y.txt'].map((path) => ({ path })))), [['src / core', ['a.ts', 'b.ts']], ['test', [['x', ['1.txt']], 'y.txt']], 'z.txt'])
})

test('履歴: ブランチ、合流、改名、最初のコミット、フォルダーの外', async () => {
  const { hub, folder, root } = setup('history')
  let clock = 1_700_000_000
  const git = (...args) => execFileSync('git', ['-c', 'user.name=作者', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args],
    { cwd: root, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_DATE: `${++clock} +0000`, GIT_COMMITTER_DATE: `${clock} +0000` } }).toString().trim()
  const write = (name, text) => fs.writeFileSync(path.join(root, name), text)
  await assert.rejects(hub.history(folder, 10), /開いていない/)
  hub.openFolder(folder)
  assert.match((await hub.history(folder, 10)).note, /Gitで管理されていない/)
  git('init', '-q', '-b', 'main')
  assert.match((await hub.history(folder, 10)).note, /まだありません/)
  write('work/旧.txt', '同じ中身の長い文章です\n'.repeat(5)); write('外.txt', 'x')
  git('add', 'work', '外.txt'); git('commit', '-qm', '最初\n\n詳しい説明')
  git('tag', 'v1'); git('checkout', '-qb', 'feature/a')
  git('mv', 'work/旧.txt', 'work/新.txt'); git('commit', '-qm', '改名')
  git('checkout', '-q', 'main'); write('work/b.txt', 'b\n'); write('外.txt', 'y'); git('add', 'work/b.txt', '外.txt'); git('commit', '-qm', '追加')
  git('merge', '-q', '--no-ff', '-m', '合流', 'feature/a')
  git('update-ref', 'refs/remotes/origin/main', 'HEAD~1')
  const { commits, more } = await hub.history(folder, 10)
  assert.equal(more, false)
  assert.deepEqual(commits.map((x) => x.subject), ['合流', '追加', '改名', '最初'])
  assert.deepEqual(commits.map((x) => x.parents.length), [2, 1, 1, 0])
  assert.equal(commits[0].author, '作者')
  assert.deepEqual(commits.map((x) => x.refs), [[{ name: 'main', kind: 'branch', current: true }], [{ name: 'origin/main', kind: 'remote', current: false }], [{ name: 'feature/a', kind: 'branch', current: false }], [{ name: 'v1', kind: 'tag', current: false }]])
  const part = await hub.history(folder, 2)
  assert.deepEqual([part.commits.length, part.more], [2, true])
  const [merge, add, rename, first] = await Promise.all(commits.map((x) => hub.commit(folder, x.hash)))
  assert.equal(first.message, '最初\n\n詳しい説明')
  assert.deepEqual(first.files.map((x) => [x.path, x.state]), [['旧.txt', 'added']])
  assert.deepEqual(add.files.map((x) => [x.path, x.state]), [['b.txt', 'added']])
  for (const x of [merge, rename]) assert.deepEqual(x.files.map((f) => [f.path, f.from, f.state]), [['新.txt', '旧.txt', 'renamed']])
  assert.deepEqual([first, add, rename].map((x) => [x.files[0].added, x.files[0].removed]), [[5, 0], [1, 0], [0, 0]])
  assert.deepEqual([first.authorEmail, first.committer, first.committerEmail], ['t@example.com', '作者', 't@example.com'])
  // 今の内容ではなく、そのコミットの内容を比べる
  write('work/b.txt', '今')
  assert.deepEqual(await hub.diff(folder, 'b.txt', undefined, commits[1].hash), { before: '', after: 'b\n', note: '' })
  assert.match((await hub.diff(folder, '新.txt', '旧.txt', commits[2].hash)).note, /変わっていません/)
  await assert.rejects(hub.diff(folder, '../外.txt', undefined, commits[1].hash), /外は/)
  for (const bad of ['--output=x', 'HEAD', '']) await assert.rejects(hub.commit(folder, bad), /正しくありません/)
  git('checkout', '-qf', '--detach', 'v1')
  assert.deepEqual((await hub.history(folder, 10)).commits.at(-1).refs.map((x) => x.name), ['HEAD', 'v1'])
})

test('ファイル名の一覧と、文字の検索', async () => {
  const { hub, folder, root } = setup('search')
  await assert.rejects(hub.search(folder, 'x'), /開いていない/)
  await assert.rejects(hub.allFiles(folder), /開いていない/)
  hub.openFolder(folder)
  const write = (name, text) => { fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true }); fs.writeFileSync(path.join(folder, name), text) }
  write('a.txt', 'なし\r\n  Hello 世界\r\nhello hello'); write('src/日本 語.ts', `${'x'.repeat(300)}HELLO`); write('node_modules/m.js', 'hello'); write('out/x.txt', 'hello'); write('bin', Buffer.from([0, 104])); write('.gitignore', 'out/\nnode_modules/\n')
  fs.writeFileSync(path.join(root, '外.txt'), 'hello'); fs.symlinkSync(root, path.join(folder, 'link'), 'junction')
  assert.deepEqual((await hub.allFiles(folder)).sort(), ['.gitignore', 'a.txt', 'bin', 'out/x.txt', 'src/日本 語.ts'].sort())
  execFileSync('git', ['init', '-q'], { cwd: folder })
  const names = await hub.allFiles(folder)
  assert.ok(names.includes('src/日本 語.ts') && !names.includes('out/x.txt') && !names.some((x) => x.startsWith('node_modules')))
  const { hits, note } = await hub.search(folder, 'hello')
  assert.equal(note, '')
  assert.deepEqual(hits.filter((x) => x.path === 'a.txt'), [{ path: 'a.txt', line: 2, text: 'Hello 世界', at: 0 }, { path: 'a.txt', line: 3, text: 'hello hello', at: 0 }])
  const long = hits.find((x) => x.path === 'src/日本 語.ts')
  assert.equal(long.text.slice(long.at, long.at + 5), 'HELLO')
  assert.ok(hits.every((x) => !x.path.includes('外')))
  assert.deepEqual((await hub.search(folder, '.*')).hits, [])
  assert.deepEqual((await hub.search(folder, '  ')).hits, [])
  write('many.txt', 'zz\n'.repeat(600))
  assert.deepEqual([(await hub.search(folder, 'ZZ')).hits.length, /500件/.test((await hub.search(folder, 'zz')).note)], [500, true])
})

test('スマホ: 登録、断るべき呼び出し、知らせ、登録の取り消し', async () => {
  const { hub, folder, root } = setup('phone')
  hub.openFolder(folder)
  const server = new PhoneServer(path.join(root, 'data'), hub, path.resolve('dist/ui'), 18771)
  server.publicOrigin = 'https://pc.example.ts.net:8443'
  await server.start()
  try {
    const at = 'http://127.0.0.1:18771'
    const post = (url, body, headers = {}) => fetch(at + url, { method: 'POST', headers: { 'X-Orio': '1', ...headers }, body: JSON.stringify(body) })
    assert.equal((await fetch(at + '/')).status, 200)
    assert.equal((await fetch(at + '/../phone.json')).status, 404)
    assert.equal((await fetch(at + '/api/events')).status, 401)
    assert.equal((await post('/api/call', { method: 'state', args: [] })).status, 401)
    assert.equal((await post('/api/pair', { code: 'X' })).status, 403)
    // 5回間違えると、正しい番号も使えなくなる
    let { code } = server.startPairing()
    for (let i = 0; i < 5; i++) assert.equal((await post('/api/pair', { code: 'WRONG' })).status, 403)
    assert.equal((await post('/api/pair', { code })).status, 403)
    ;({ code } = server.startPairing())
    const paired = await post('/api/pair', { code: code.toLowerCase(), name: 'iPhone' })
    const set = paired.headers.get('set-cookie')
    assert.match(set, /^orio_device=.*HttpOnly; Secure; SameSite=Strict$/)
    assert.equal((await post('/api/pair', { code })).status, 403)
    const Cookie = set.split(';')[0]
    assert.ok(!fs.readFileSync(path.join(root, 'data', 'phone.json'), 'utf8').includes(Cookie.split('=')[1]))
    const call = async (method, ...args) => (await post('/api/call', { method, args }, { Cookie })).json()
    assert.equal((await call('state')).value.settings.recent[0], folder)
    assert.equal((await post('/api/call', { method: 'state', args: [] }, { Cookie, 'X-Orio': '' })).status, 403)
    assert.equal((await post('/api/call', { method: 'state', args: [] }, { Cookie, Origin: 'https://pc.example.ts.net' })).status, 403)
    assert.equal((await post('/api/call', { method: 'state', args: [] }, { Cookie, Origin: server.publicOrigin })).status, 200)
    // 前の版の計画の了承と進め方の切り替えは、もう受け付けない
    for (const method of ['close', 'forgetFolder', 'constructor', 'listen', 'approvePlan', 'setMode']) assert.equal((await call(method)).ok, false, method)
    assert.match((await call('openFolder', path.join(root, 'data'))).error, /スマホからは開けません/)
    assert.match((await call('createSession', root, 'codex')).error, /先にフォルダー/)
    assert.equal(hub.state().settings.recent.length, 1)

    const stream = await fetch(at + '/api/events', { headers: { Cookie } })
    let received = ''
    const reading = (async () => { for await (const x of stream.body.pipeThrough(new TextDecoderStream())) received += x })().catch(() => {})
    const { value: meta } = await call('createSession', folder, 'codex')
    assert.equal((await call('send', meta.id, '変えて', [{ mime: 'image/png', data: PNG }])).ok, true)
    assert.match((await settled(hub, meta.id)).items.at(-1).text, /^実行しました/)
    await until(() => received.includes('実行しました') && received.includes('"idle"'))

    server.forget(server.devices[0].id)
    await reading
    assert.equal((await post('/api/call', { method: 'state', args: [] }, { Cookie })).status, 401)
  } finally { await server.stop() }
})

test('スマホ: フォルダーを選ぶ、新しく作る、開けない場所を断る', async () => {
  const { hub, folder, root } = setup('phone-folders')
  const server = new PhoneServer(path.join(root, 'data'), hub, path.resolve('dist/ui'), 18773)
  const home = path.join(root, 'home'), code = path.join(root, 'code'), before = process.env.USERPROFILE
  for (const x of ['.ssh', 'AppData/Roaming', 'Documents']) fs.mkdirSync(path.join(home, x), { recursive: true })
  for (const x of ['b10', 'b2', '.secret', 'node_modules']) fs.mkdirSync(path.join(code, x), { recursive: true })
  fs.writeFileSync(path.join(code, 'file.txt'), '')
  fs.symlinkSync(path.join(home, '.ssh'), path.join(code, 'link'), 'junction')
  process.env.USERPROFILE = home
  const call = (...args) => server.call(args[0], args.slice(1))
  try {
    hub.openFolder(folder)
    const start = await call('browse', '')
    assert.deepEqual(start.folders.slice(0, 2).map((x) => x.path), [root, home])
    assert.ok(start.folders.some((x) => /^[A-Z]:\\$/.test(x.path)))
    const inside = await call('browse', code)
    assert.deepEqual([inside.folders.map((x) => x.name), inside.parent, inside.problem], [['b2', 'b10'], root, ''])
    const mine = await call('browse', home)
    assert.deepEqual(mine.folders.map((x) => x.name), ['Documents'])
    assert.match(mine.problem, /ユーザーのフォルダー全体/)
    for (const x of [path.join(home, '.ssh'), path.join(home, 'AppData', 'Roaming'), path.join(root, 'data'), path.join(code, 'link'), process.env.SystemRoot, '\\\\host\\share', '//host/share', 'relative', '', path.join(root, 'none'), path.parse(root).root, home, path.join(code, 'file.txt'), null]) {
      await assert.rejects(call('openFolder', x), undefined, String(x))
    }
    for (const x of [path.join(home, '.ssh'), process.env.SystemRoot, '\\\\host\\share', path.join(code, 'link')]) await assert.rejects(call('browse', x), undefined, x)
    for (const x of ['', '..', 'a/b', 'a\\b', '.git', 'x.', 'CON', 'nul.txt', 'a:b', 'b2']) await assert.rejects(call('makeFolder', code, x), undefined, x)
    await assert.rejects(call('makeFolder', path.join(home, '.ssh'), 'x'))
    const made = await call('makeFolder', code, ' 新しい企画 ')
    assert.equal(made, path.join(code, '新しい企画'))
    assert.equal(await call('openFolder', made), made)
    assert.equal(hub.state().settings.recent[0], made)
    assert.equal((await call('createSession', made, 'codex')).folder, made)
    assert.equal(await call('openFolder', path.join(code, 'b2')), path.join(code, 'b2'))
  } finally { process.env.USERPROFILE = before }
})

test('スマホ: 許可待ちの一覧と、許可待ちの通知', async () => {
  const { hub, folder, root } = setup('push')
  hub.openFolder(folder)
  const sent = []
  let fail = null
  const server = new PhoneServer(path.join(root, 'data'), hub, path.resolve('dist/ui'), 18772, async (target, payload, vapid, topic) => {
    sent.push({ target, payload, vapid, topic })
    if (fail) throw fail
  })
  server.publicOrigin = 'https://pc.example.ts.net:8443'
  await server.start()
  try {
    const at = 'http://127.0.0.1:18772'
    const post = (url, body, headers = {}) => fetch(at + url, { method: 'POST', headers: { 'X-Orio': '1', ...headers }, body: JSON.stringify(body) })
    assert.equal((await fetch(at + '/sw.js')).status, 200)
    assert.equal((await post('/api/push', { do: 'status' })).status, 401)
    const { code } = server.startPairing()
    const Cookie = (await post('/api/pair', { code, name: 'iPhone' })).headers.get('set-cookie').split(';')[0]
    assert.equal((await post('/api/push', { do: 'status' }, { Cookie, 'X-Orio': '' })).status, 403)
    assert.equal((await post('/api/push', { do: 'status' }, { Cookie, Origin: 'https://evil.example' })).status, 403)
    const push = async (body) => (await post('/api/push', body, { Cookie })).json()
    const call = async (method, ...args) => (await post('/api/call', { method, args }, { Cookie })).json()
    const status = await push({ do: 'status' })
    assert.equal(status.value.on, false)
    assert.match(status.value.key, /^[A-Za-z0-9_-]{80,}$/)
    const keys = { p256dh: 'B' + 'x'.repeat(86), auth: 'a'.repeat(22) }
    // 正規の配信先以外には送らない
    for (const endpoint of ['https://evil.example.com/push', 'http://fcm.googleapis.com/fcm/send/a', 'https://fcm.googleapis.com.evil.com/a', 'https://web.push.apple.com:8443/a', 'javascript:alert(1)']) {
      assert.equal((await push({ do: 'subscribe', subscription: { endpoint, keys } })).ok, false, endpoint)
    }
    assert.equal((await push({ do: 'subscribe', subscription: { endpoint: 'https://web.push.apple.com/abc', keys: { p256dh: '<script>', auth: 'a' } } })).ok, false)
    assert.equal((await push({ do: 'subscribe', subscription: { endpoint: 'https://web.push.apple.com/abc', keys } })).value.on, true)
    assert.equal(server.devices[0].push, undefined)

    // 画面がつながっていても送る
    const stream = await fetch(at + '/api/events', { headers: { Cookie } })
    const reading = (async () => { for await (const _ of stream.body) {} })().catch(() => {})
    const a = hub.createSession(folder, 'gemini')
    const b = hub.createSession(folder, 'gemini')
    hub.rename(a.id, '秘密のタスク名')
    await hub.send(a.id, 'コマンド')
    await hub.send(b.id, 'コマンド')
    const list = await waitFor(async () => { const x = await call('pendingApprovals'); return x.value.length === 2 && x.value })
    assert.deepEqual(list.map((x) => x.session.id).sort(), [a.id, b.id].sort())
    assert.ok(list.every((x) => x.item.status === 'waiting' && x.item.detail === 'rm -rf x' && x.item.risk.destructive))
    await until(() => sent.length === 2)
    for (const x of sent) {
      assert.equal(x.target.endpoint, 'https://web.push.apple.com/abc')
      assert.equal(x.topic, 'orio-approve')
      const data = JSON.parse(x.payload)
      assert.deepEqual(Object.keys(data).sort(), ['body', 'open'])
      assert.equal(data.body, 'Orioで許可待ちがあります')
      assert.ok(!/秘密|rm -rf|gemini/i.test(x.payload))
      assert.ok(list.some((p) => data.open === `${p.session.id}/${p.item.id}`))
      assert.equal(x.vapid.subject, 'https://ikachan-desuyo.github.io/orio/')
    }
    // PCで先に答えたら、スマホからの返事は断られ、一覧からも消える
    const first = list.find((x) => x.session.id === a.id)
    hub.resolveApproval(a.id, first.item.id, 'no')
    const late = await call('resolveApproval', a.id, first.item.id, 'once')
    assert.equal(late.ok, false)
    assert.match(late.error, /もう終わっています/)
    await until(() => hub.getSession(a.id).status === 'idle')
    assert.deepEqual((await call('pendingApprovals')).value.map((x) => x.session.id), [b.id])
    // スマホから答える
    const second = list.find((x) => x.session.id === b.id)
    assert.equal((await call('resolveApproval', b.id, second.item.id, 'no')).ok, true)
    await settled(hub, b.id)
    assert.deepEqual((await call('pendingApprovals')).value, [])
    assert.equal(sent.length, 2)

    // 止めたタスクの許可は残らない
    await hub.send(a.id, 'コマンド')
    await until(() => hub.pendingApprovals().length === 1)
    await hub.stop(a.id)
    assert.deepEqual(hub.pendingApprovals(), [])
    assert.equal(sent.length, 3)

    // 届け先が無くなっていたら、消す
    fail = Object.assign(new Error('gone'), { statusCode: 410 })
    await hub.send(a.id, 'コマンド')
    await until(() => sent.length === 4)
    await waitFor(async () => (await push({ do: 'status' })).value.on === false)
    await hub.stop(a.id)
    fail = null

    // 通知をやめたら送らない
    assert.equal((await push({ do: 'subscribe', subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys } })).value.on, true)
    assert.equal((await push({ do: 'unsubscribe' })).value.on, false)
    await hub.send(a.id, 'コマンド')
    await until(() => hub.pendingApprovals().length === 1)
    await new Promise((r) => setTimeout(r, 100))
    assert.equal(sent.length, 4)
    await hub.stop(a.id)

    // 登録を消した端末にも送らない
    assert.equal((await push({ do: 'subscribe', subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys } })).value.on, true)
    server.forget(server.devices[0].id)
    await reading
    assert.ok(!fs.readFileSync(path.join(root, 'data', 'phone.json'), 'utf8').includes('fcm.googleapis.com'))
    await hub.send(a.id, 'コマンド')
    await until(() => hub.pendingApprovals().length === 1)
    await new Promise((r) => setTimeout(r, 100))
    assert.equal(sent.length, 4)
    await hub.stop(a.id)
    assert.equal((await post('/api/push', { do: 'status' }, { Cookie })).status, 401)
  } finally { await server.stop() }
})

test('Gemini: 答え・続きの会話・許可・停止。計画の進め方には切り替えない', async () => {
  const { hub, folder } = setup('gemini')
  const { id } = hub.createSession(folder, 'gemini')
  await hub.send(id, '教えて')
  let session = await settled(hub, id)
  assert.equal(kinds(session), 'user,tool,text')
  assert.equal(session.items[1].title, 'a.txt を読む')
  assert.equal(session.items[2].text, '答え')
  assert.ok(session.ref)
  // 前の版で計画の進め方にした会話も、普通の進め方に戻す。続きから始めたときに送り直される前の会話は、二重に出さない
  await hub.send(id, '進め方は')
  session = await settled(hub, id)
  assert.equal(session.items.at(-1).text, 'default')
  assert.equal(session.status, 'idle')
  assert.ok(!session.items.some((x) => x.text === '前の会話' || x.type === 'plan'))

  hub.rename(id, '改名')
  // 名前を変えたら、続きの会話の先頭にルールの念押しを付ける。次からは付けない
  await hub.send(id, '念押しは')
  assert.match((await settled(hub, id)).items.at(-1).text, /^［念押し］作業「教えて」のタスク「改名」。日本語で/)
  await hub.send(id, '念押しは')
  assert.equal((await settled(hub, id)).items.at(-1).text, 'なし')
  for (const [decision, status, said] of [['once', 'done', 'allow'], ['no', 'declined', 'deny']]) {
    await hub.send(id, 'コマンド')
    const ask = await until(() => hub.getSession(id).items.find((x) => x.type === 'approval' && x.status === 'waiting'))
    assert.equal(ask.detail, 'rm -rf x')
    assert.ok(ask.risk.destructive)
    hub.resolveApproval(id, ask.id, decision)
    session = await settled(hub, id)
    assert.equal(session.items.at(-1).text, said)
    assert.equal(session.items.findLast((x) => x.type === 'tool').status, status)
  }
  await hub.send(id, '終わらない')
  await until(() => hub.getSession(id).activity === '考えています')
  await hub.stop(id)
  assert.equal(hub.getSession(id).items.at(-1).text, '止めました。')
})

test('作業とタスク: 名前、ピン止め、削除、前の形からの引っ越し', async () => {
  const { hub, make, folder, root } = setup('works')
  const first = hub.createSession(folder, 'codex')
  await hub.send(first.id, '最初の依頼')
  await settled(hub, first.id)
  const second = hub.createSession(folder, 'gemini', first.work)
  assert.equal(second.work, first.work)
  assert.deepEqual(hub.state().works.map((x) => x.title), ['最初の依頼'])
  hub.renameWork(first.work, '作業A')
  hub.pin(second.id, true)
  assert.throws(() => hub.createSession(root, 'codex', first.work), /別のフォルダー/)
  assert.throws(() => hub.createSession(folder, 'codex', 'x'), /見つかりません/)
  hub.close()

  // 作業とタスクが分かれる前の記録
  const old = path.join(root, 'data', 'sessions', first.id, 'meta.json')
  const { work: _, pinned: __, ...meta } = JSON.parse(fs.readFileSync(old, 'utf8'))
  fs.writeFileSync(old, JSON.stringify(meta))
  for (let i = 0; i < 2; i++) {
    const next = make()
    const { works, sessions } = next.state()
    assert.deepEqual(works.map((x) => x.title).sort(), ['作業A', '最初の依頼'].sort())
    assert.equal(sessions.find((x) => x.id === first.id).work, first.id)
    assert.equal(sessions.find((x) => x.id === second.id).pinned, true)
    assert.equal(next.getSession(first.id).items[0].text, '最初の依頼')
    next.close()
  }
  const last = make()
  await last.deleteWork(first.id)
  assert.deepEqual(last.state().sessions.map((x) => x.id), [second.id])
  assert.equal(last.state().works.length, 1)
})

test('ファイルの編集: 改行と印を保ち、ほかの変更を上書きしない', async () => {
  const { hub, folder } = setup('edit')
  hub.openFolder(folder)
  const file = (name) => path.join(folder, name)
  fs.writeFileSync(file('w.txt'), '\ufeffa\r\nb\r\n')
  let view = await hub.readFile(folder, 'w.txt')
  assert.equal(view.locked, '')
  const stamp = await hub.writeFile(folder, 'w.txt', 'a\nあ\n', view.stamp)
  assert.equal(fs.readFileSync(file('w.txt'), 'utf8'), '\ufeffa\r\nあ\r\n')
  assert.equal((await hub.readFile(folder, 'w.txt')).stamp, stamp)
  await assert.rejects(hub.writeFile(folder, 'w.txt', 'x', view.stamp), /ほかで変更/)
  fs.writeFileSync(file('mixed.txt'), 'a\r\nb\nc\r\nd\n')
  view = await hub.readFile(folder, 'mixed.txt')
  await hub.writeFile(folder, 'mixed.txt', 'a\nb\nnew\nc\nd\n', view.stamp)
  assert.match(fs.readFileSync(file('mixed.txt'), 'utf8'), /^a\r\nb\nnew\r?\nc\r\nd\n$/)
  view = await hub.readFile(folder, 'mixed.txt')
  await hub.writeFile(folder, 'mixed.txt', 'A\nb\nnew\nc\nD', view.stamp)
  assert.match(fs.readFileSync(file('mixed.txt'), 'utf8'), /^A\r\nb\nnew\r?\nc\r\nD$/)
  for (const [name, data] of [['sjis.txt', Buffer.from([0x82, 0xa0])], ['mac.txt', 'a\rb']]) {
    fs.writeFileSync(file(name), data)
    view = await hub.readFile(folder, name)
    assert.ok(view.locked)
    await assert.rejects(hub.writeFile(folder, name, 'x', view.stamp), /編集できません/)
  }
  await hub.createFile(folder, 'd/new.txt', false)
  await assert.rejects(hub.createFile(folder, 'd/new.txt', false), /すでに/)
  await hub.renameFile(folder, 'd', 'e')
  assert.ok(fs.existsSync(file('e/new.txt')))
  await assert.rejects(hub.renameFile(folder, 'e/new.txt', 'w.txt'), /すでに/)
  for (const bad of ['../x.txt', '.git/hooks/x', 'a:b', 'C:/x.txt']) await assert.rejects(hub.createFile(folder, bad, false), /使えません|外には/)
  await assert.rejects(hub.writeFile(folder, '../data/settings.json', 'x', ''), /外は/)
})

test('Gitの操作: ブランチ、合流の重なり、戻す、退避、リモート', async () => {
  const { hub, folder, root } = setup('gitact')
  const git = (...args) => execFileSync('git', args, { cwd: folder, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const write = (name, text) => fs.writeFileSync(path.join(folder, name), text)
  const commit = (name, text, subject) => { write(name, text); git('add', '.'); git('commit', '-qm', subject); return git('rev-parse', 'HEAD') }
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 't'); git('config', 'user.email', 't@example.com'); git('config', 'commit.gpgsign', 'false'); git('config', 'core.autocrlf', 'false')
  hub.openFolder(folder)
  const act = (action) => hub.git(folder, action)
  const one = commit('a.txt', '1\n', 'one')
  await act({ do: 'branch', name: 'topic', hash: one, checkout: true })
  assert.equal(git('branch', '--show-current'), 'topic')
  const side = commit('a.txt', 'topic\n', 'side')
  await act({ do: 'checkout', name: 'main' })
  commit('a.txt', 'main\n', 'two')

  // 重なって止まり、取りやめ、直して続ける
  const target = { kind: 'branch', name: 'topic' }
  assert.match((await act({ do: 'merge', target, noFf: true })).note, /止まりました/)
  assert.equal((await hub.history(folder, 50)).doing, 'merge')
  assert.equal((await hub.changes(folder)).files[0].state, 'conflict')
  await act({ do: 'abort' })
  assert.equal((await hub.history(folder, 50)).doing, '')
  await act({ do: 'merge', target, noFf: true })
  await assert.rejects(act({ do: 'continue' }), /重なりが残って/)
  await assert.rejects(act({ do: 'cherryPick', hash: side }), /途中で止まって/)
  write('a.txt', 'both\n')
  await act({ do: 'continue' })
  assert.match(git('log', '-1', '--format=%s'), /Merge branch 'topic'/)

  const three = commit('b.txt', 'b\n', 'three')
  commit('c.txt', 'c\n', 'four')
  await act({ do: 'drop', hash: three })
  assert.ok(!fs.existsSync(path.join(folder, 'b.txt')) && fs.existsSync(path.join(folder, 'c.txt')))
  await assert.rejects(act({ do: 'drop', hash: three }), /入っていない/)
  await act({ do: 'cherryPick', hash: three })
  await act({ do: 'revert', hash: git('rev-parse', 'HEAD') })
  assert.ok(!fs.existsSync(path.join(folder, 'b.txt')))
  await act({ do: 'reset', hash: three + '', mode: 'hard' })
  assert.equal(git('rev-parse', 'HEAD'), three)

  // 退避は、元のコミットのすぐ上に出る
  write('a.txt', 'work\n'); write('new.txt', 'n')
  await act({ do: 'stash', message: 'メモ', untracked: true })
  assert.ok(!fs.existsSync(path.join(folder, 'new.txt')))
  await assert.rejects(act({ do: 'stash', message: '', untracked: true }), /退避する変更がありません/)
  const { commits } = await hub.history(folder, 50)
  const at = commits.findIndex((x) => x.refs[0]?.kind === 'stash')
  assert.match(commits[at].subject, /メモ/)
  assert.ok(at >= 0 && at < commits.findIndex((x) => x.hash === three))
  await act({ do: 'stashPop', hash: commits[at].hash })
  assert.equal(fs.readFileSync(path.join(folder, 'new.txt'), 'utf8'), 'n')
  await assert.rejects(act({ do: 'stashDrop', hash: commits[at].hash }), /もうありません/)
  await act({ do: 'reset', hash: three, mode: 'hard' })

  // リモート
  const far = path.join(root, 'far.git')
  execFileSync('git', ['init', '-q', '--bare', far])
  git('remote', 'add', 'origin', far)
  await act({ do: 'push', name: 'topic', remote: 'origin', force: false })
  await act({ do: 'tag', name: 'v1', hash: one, message: '' })
  await act({ do: 'pushTag', name: 'v1', remote: 'origin' })
  await assert.rejects(act({ do: 'deleteBranch', name: 'main', force: true }))
  await act({ do: 'deleteBranch', name: 'topic', force: true })
  await act({ do: 'checkoutRemote', name: 'origin/topic', as: 'topic2' })
  assert.equal(git('rev-parse', 'HEAD'), side)
  await act({ do: 'pull', name: 'origin/topic' })
  await act({ do: 'renameBranch', name: 'topic2', to: 'topic3' })
  await act({ do: 'fetch' })
  assert.deepEqual((await hub.history(folder, 50)).remotes, ['origin'])
  await act({ do: 'deleteRemoteBranch', name: 'origin/topic' })
  await act({ do: 'rebase', target: { kind: 'branch', name: 'main' } }).then((x) => x.note && act({ do: 'abort' }))
  await act({ do: 'detach', hash: one })
  assert.equal(git('branch', '--show-current'), '')

  // Gitの指定と取り違える名前や番号は断る
  for (const name of ['--force', '-D', 'a b', '..', '']) await assert.rejects(act({ do: 'checkout', name }), /使えません/)
  await assert.rejects(act({ do: 'reset', hash: '--hard', mode: 'hard' }), /番号/)
  await assert.rejects(act({ do: 'push', name: 'main', remote: '--mirror', force: false }), /リモートが見つかりません/)

  // タスクが動いている間は、ファイルが変わる操作だけを断る
  const { id } = hub.createSession(folder, 'gemini')
  await hub.send(id, '終わらない')
  await assert.rejects(act({ do: 'checkout', name: 'main' }), /作業中/)
  await act({ do: 'tag', name: 'v2', hash: one, message: '説明' })
  await hub.stop(id)
  await act({ do: 'checkout', name: 'main' })
})

const said = (hub, id) => hub.getSession(id).items.filter((x) => x.type === 'user' || x.type === 'text').map((x) => `${x.from ? (x.reply ? '返事:' : '伝言:') : ''}${x.text}`)
const quiet = async (hub) => { await until(() => hub.busy === 0 && hub.state().sessions.every((x) => x.held || !x.inbox.length)) }

test('タスクどうし: 頼む、返事が届く、新しく立てる', async () => {
  const { hub, folder } = setup('team')
  const a = hub.createSession(folder, 'codex')
  await hub.send(a.id, '道具:list_tasks {}')
  await quiet(hub)
  assert.match(said(hub, a.id)[1], /まだありません/)
  await hub.send(a.id, '道具:create_task {"service":"gemini","title":"調べ役","message":"こんにちは"} 道具:list_tasks {}')
  await quiet(hub)
  const b = hub.state().sessions.find((x) => x.title === '調べ役')
  assert.equal(b.work, a.work)
  assert.equal(b.service, 'gemini')
  assert.match(said(hub, a.id)[3], /立てて、頼みました[^]*調べ役/)
  assert.deepEqual(said(hub, b.id), ['伝言:こんにちは', 'はい'])
  assert.equal(said(hub, a.id)[4], '返事:はい')
  assert.deepEqual(hub.getSession(b.id).askers, [])
  // 使うAIの設定は、AIが立てたタスクでは変わらない
  assert.equal(hub.state().settings.service, 'codex')
  await hub.send(a.id, '道具:send_to_task {"task":"ない","message":"x"}')
  await quiet(hub)
  assert.match(said(hub, a.id).at(-1), /見つかりません/)

  // 人が渡す。返事を頼まなければ戻らない
  const count = said(hub, a.id).length
  hub.pass(a.id, b.id, '見て', false)
  await quiet(hub)
  assert.equal(said(hub, b.id).at(-2), '伝言:見て')
  assert.equal(said(hub, a.id).length, count)
  const other = hub.createSession(folder, 'gemini')
  assert.throws(() => hub.pass(a.id, other.id, 'x', true), /同じ作業/)
})

test('タスクどうし: 頼まれた側もそのまま始め、許可が要るところだけ確かめて返事を返す', async () => {
  const { hub, folder } = setup('relay-run')
  const a = hub.createSession(folder, 'codex')
  const b = hub.createSession(folder, 'gemini', a.work)
  await hub.send(a.id, `道具:send_to_task {"task":"${b.id.slice(0, 8)}","message":"コマンド"}`)
  const ask = await until(() => hub.getSession(b.id).items.find((x) => x.type === 'approval' && x.status === 'waiting'))
  assert.deepEqual(hub.getSession(b.id).askers, [{ id: a.id }])
  assert.ok(!hub.getSession(b.id).items.some((x) => x.type === 'plan'))
  hub.resolveApproval(b.id, ask.id, 'once')
  await until(() => said(hub, a.id).some((x) => x === '返事:allow'))
})

test('タスクどうし: 終わらないやり取りは止まり、止めた作業は勝手に動かない', async () => {
  const { hub, folder } = setup('loop')
  const a = hub.createSession(folder, 'gemini'), b = hub.createSession(folder, 'gemini', a.work)
  // 相手が作業中に届いたものは、終わってから渡る
  hub.rename(b.id, '相手'); hub.renameWork(a.work, '試し')
  await hub.send(b.id, '終わらない')
  hub.pass(a.id, b.id, 'あとで', true)
  assert.equal(hub.getSession(b.id).inbox.length, 1)
  await hub.stop(b.id)
  assert.equal(hub.getSession(b.id).inbox.length, 1)
  assert.ok(hub.getSession(b.id).held)
  hub.deliver(b.id)
  await quiet(hub)
  assert.equal(said(hub, a.id)[0], '返事:はい')

  await hub.send(b.id, '終わらない')
  hub.pass(a.id, b.id, 'まだ', true)
  await hub.stopWork(a.work)
  assert.equal(hub.busy, 0)
  hub.dropInbox(b.id)
  assert.equal(hub.busy, 0)
  assert.match(hub.getSession(a.id).inbox[0].text, /取り消した/)
  hub.dropInbox(a.id)

  // 返事が来るたびに、また頼み続ける
  const c = hub.createSession(folder, 'codex'), d = hub.createSession(folder, 'gemini', c.work)
  hub.rename(d.id, '頼み合い')
  hub.pass(c.id, d.id, 'x', true)
  await quiet(hub)
  const all = [c, d].map((x) => hub.getSession(x.id))
  assert.ok(all.some((x) => x.held && x.inbox.length && x.items.some((i) => /30回続いた/.test(i.text ?? ''))))
  assert.ok(all.flatMap((x) => x.items).filter((x) => x.type === 'user').length >= 30)
})

test('タスクどうし: 頼んだ先がさらに頼んだら、その返事を待ってから返す', async () => {
  const { hub, folder } = setup('chain')
  const a = hub.createSession(folder, 'gemini'), b = hub.createSession(folder, 'codex', a.work), c = hub.createSession(folder, 'gemini', a.work)
  hub.pass(a.id, b.id, `道具:send_to_task {"task":"${c.id.slice(0, 8)}","message":"どう?"}`, true)
  await quiet(hub)
  assert.equal(said(hub, c.id)[0], '伝言:どう?')
  assert.ok(said(hub, b.id).includes('返事:はい'))
  // aに届く返事は1つだけで、cの返事を受けたあとのもの
  assert.equal(said(hub, a.id).filter((x) => x.startsWith('返事:')).length, 1)
  assert.doesNotMatch(said(hub, a.id)[0], /送りました/)
  // 消したタスクを待ち続けない
  await hub.send(c.id, '終わらない')
  hub.pass(a.id, c.id, 'x', true)
  await hub.deleteSession(c.id)
  await quiet(hub)
  assert.ok(said(hub, a.id).some((x) => /消された/.test(x)))
})

test('チーム、受け口の守り、前の版の記録', async (t) => {
  const { hub, make, folder, root } = setup('desk')
  const lead = hub.createTeam(folder)
  assert.ok(lead.lead && lead.pinned)
  assert.deepEqual(hub.state().sessions.map((x) => x.title).sort(), ['Claude Codeの担当', 'Codexの担当', 'Geminiの担当', 'まとめ役'].sort())
  await hub.send(hub.state().sessions.find((x) => x.service === 'gemini').id, '依頼')
  await quiet(hub)
  assert.ok(hub.state().sessions.some((x) => x.title === 'Geminiの担当'))
  assert.equal(hub.state().works[0].title, '依頼')

  const desk = new Desk((session, tool) => `${session} ${tool}`)
  t.after(() => desk.close())
  const { url, authorization } = await desk.access('s')
  const call = (headers, body) => fetch(url, { method: 'POST', headers, body: JSON.stringify(body) })
  assert.equal((await call({}, {})).status, 403)
  assert.equal((await call({ authorization: 'Bearer x' }, {})).status, 403)
  assert.equal((await call({ authorization, origin: 'http://evil.example' }, {})).status, 403)
  assert.equal((await call({ authorization }, { method: 'notifications/initialized' })).status, 202)
  assert.equal((await (await call({ authorization }, { id: 1, method: 'tools/list' })).json()).result.tools.length, 12)
  assert.equal(JSON.parse(/^data: (.*)$/m.exec(await (await call({ authorization }, { id: 1, method: 'tools/call', params: { name: 'x' } })).text())[1]).result.content[0].text, 's x')

  hub.close()
  const file = path.join(root, 'data', 'sessions', lead.id, 'meta.json')
  const { inbox: _, askers: __, held: ___, model: ____, ...old } = JSON.parse(fs.readFileSync(file, 'utf8'))
  fs.writeFileSync(file, JSON.stringify(old))
  assert.deepEqual(make().getSession(lead.id).inbox, [])
})

test('再起動: 動いている作業を待ち、断られた・止めた・壊れているときはしない', async () => {
  const { hub, make, folder } = setup('restart')
  const pause = () => new Promise((r) => setTimeout(r, 450))
  assert.throws(() => hub.restart(), /再起動できません/)
  let gone = 0, problem = ''
  const told = []
  hub.listen((x) => { if (x.type === 'restart') told.push([x.waiting, x.problem ?? '']) })
  hub.restarter = { check: () => problem, go: () => { gone++ } }
  const a = hub.createSession(folder, 'codex'), b = hub.createSession(folder, 'gemini', a.work)
  const asked = (id) => until(() => hub.getSession(id).items.find((x) => x.type === 'approval' && x.status === 'waiting'))
  const last = (h, id) => h.getSession(id).items.at(-1).text

  // 断られたら、予約しない
  await hub.send(a.id, '道具:restart_orio {}')
  hub.resolveApproval(a.id, (await asked(a.id)).id, 'no')
  await settled(hub, a.id)
  assert.match(last(hub, a.id), /許可しませんでした/)
  assert.ok(!hub.state().restart)

  // 頼んだタスクが終わっても、ほかのタスクが動いている間は待つ。取り消せる
  await hub.send(b.id, '終わらない')
  await hub.send(a.id, '道具:restart_orio {}')
  const ask = await asked(a.id)
  assert.match(ask.detail, /ほかのタスク1件/)
  hub.resolveApproval(a.id, ask.id, 'once')
  await until(() => hub.busy === 1)
  await pause()
  assert.deepEqual([gone, hub.state().restart], [0, true])
  hub.cancelRestart()
  assert.match(last(hub, a.id), /取り消されました/)
  await hub.stop(b.id)
  await pause()
  assert.deepEqual([gone, hub.state().restart], [0, false])

  // 待っている間にビルドが壊れたら、取りやめて知らせる
  hub.restart()
  problem = '本体がありません。'
  await pause()
  assert.deepEqual([gone, told.at(-1)], [0, [false, '本体がありません。']])
  assert.throws(() => hub.restart(), /本体がありません/)
  problem = ''

  // 止めてあるタスクに届いた依頼は、再起動しても残る。返事を待っている相手も忘れない
  const c = hub.createSession(folder, 'gemini', a.work)
  await hub.send(c.id, '終わらない')
  await until(() => hub.getSession(c.id).activity === '考えています')
  await hub.stop(c.id)
  await hub.send(a.id, `道具:send_to_task {"task":"${c.id.slice(0, 8)}","message":"あとで見て"}`)
  await settled(hub, a.id)
  await hub.send(a.id, '道具:restart_orio {}')
  hub.resolveApproval(a.id, (await asked(a.id)).id, 'once')
  await until(() => gone === 1)
  assert.equal(hub.busy, 0)
  hub.close()
  const next = make()
  assert.ok(next.state().restarted && !next.state().restart)
  assert.match(last(next, a.id), /再起動しました/)
  assert.deepEqual([next.getSession(c.id).status, next.getSession(c.id).held, next.getSession(c.id).inbox.map((x) => [x.from.id, x.ask])], ['idle', true, [[a.id, true]]])
  next.close()
  assert.ok(!make().state().restarted)
})

test('モデルと利用枠', async () => {
  const asked = []
  const { hub, folder } = setup('models', ({ options }) => ({
    close() {}, async supportedModels() { return [{ value: 'default', resolvedModel: 'c1', displayName: 'Default' }, { value: 'opus', resolvedModel: 'c1', displayName: 'Opus', supportedEffortLevels: ['low'] }] },
    async usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET() { return { rate_limits: { five_hour: { utilization: 40, resets_at: '2026-01-01T00:00:00Z' }, seven_day: null } } },
    async *[Symbol.asyncIterator]() { asked.push(options); yield { type: 'result' } },
  }))
  assert.deepEqual((await hub.models('codex')).map((x) => [x.id, x.standard]), [['m1', true], ['m2', false]])
  assert.deepEqual(await hub.models('claude'), [{ id: 'opus', label: 'Opus', efforts: ['low'], effort: '', standard: true }])
  const [codex, claude, gemini] = await hub.limits()
  assert.deepEqual(codex.limits, [{ label: '5時間', used: 12, resetsAt: 1000000 }, { label: '1週間', used: 3, resetsAt: null }])
  assert.deepEqual(claude.limits, [{ label: '5時間', used: 40, resetsAt: Date.parse('2026-01-01T00:00:00Z') }])
  assert.ok(gemini.note)
  // 新しいタスクの画面は控えを使い、利用枠の画面は確かめ直す
  const kept = hub.limits(true)
  assert.equal(hub.limits(true), kept)
  assert.notEqual(hub.limits(), kept)
  // 画面で選んだモデルで、最初の依頼から始める
  assert.equal(hub.createSession(folder, 'codex', undefined, false, { model: 'm2', effort: '' }).model, 'm2')
  assert.throws(() => hub.createSession(folder, 'codex', undefined, false, { model: '--x', effort: '' }), /正しくありません/)

  assert.deepEqual(groupModels('Fetching...\ng-4-high\tG 4 (High)\r\ng-4-xhigh\tG 4 (XHigh)\ng-4-medium\tG 4 (Medium)\norch\tOrch (Neon)\n'), [
    { id: 'g-4', label: 'G 4', efforts: ['medium', 'high', 'xhigh'], effort: 'medium', standard: false }, { id: 'orch', label: 'Orch (Neon)', efforts: [], effort: '', standard: false }])

  // Geminiの利用枠は、公式ツールが weekly → 5h の順で返しても、各グループ内で 5時間 → 1週間 → その他（元の順）に並べる
  const geminiArgs = []
  const sortedGemini = new GeminiAdapter(undefined, 300, async (args) => {
    geminiArgs.push(args)
    return JSON.stringify({
      command: {
        data: {
          groups: [
            {
              name: 'Gemini models',
              buckets: [
                { window: 'monthly', name: '1か月', remaining_fraction: 0.9, reset_time: null },
                { window: 'weekly', name: 'Weekly', remaining_fraction: 0.75, reset_time: '2026-01-08T00:00:00Z' },
                { window: 'daily', name: '1日', remaining_fraction: 0.8, reset_time: null },
                { window: '5h', name: '5h', remaining_fraction: 0.6, reset_time: '2026-01-01T05:00:00Z' },
                { window: '5h', name: 'skip', remaining_fraction: null, reset_time: null },
              ],
            },
            {
              name: 'Claude and GPT models',
              buckets: [
                { window: 'weekly', name: 'Weekly', remaining_fraction: 0.5, reset_time: '2026-01-08T00:00:00Z' },
                { window: '5h', name: '5h', remaining_fraction: 0.25, reset_time: '2026-01-01T05:00:00Z' },
              ],
            },
          ],
        },
      },
    })
  })
  assert.deepEqual(await sortedGemini.limits(), [
    { label: 'Gemini 5時間', used: 40, resetsAt: Date.parse('2026-01-01T05:00:00Z') },
    { label: 'Gemini 1週間', used: 25, resetsAt: Date.parse('2026-01-08T00:00:00Z') },
    { label: 'Gemini 1か月', used: 10, resetsAt: null },
    { label: 'Gemini 1日', used: 20, resetsAt: null },
    { label: 'Claude・GPT 5時間', used: 75, resetsAt: Date.parse('2026-01-01T05:00:00Z') },
    { label: 'Claude・GPT 1週間', used: 50, resetsAt: Date.parse('2026-01-08T00:00:00Z') },
  ])
  assert.deepEqual(geminiArgs, [['usage', '--json']])

  hub.setSettings({ models: { codex: { model: 'm2', effort: '' } } })
  const { id, model } = hub.createSession(folder, 'codex')
  assert.equal(model, 'm2')
  await hub.send(id, 'モデルは'); await settled(hub, id)
  hub.setModel(id, 'm1', 'high')
  await hub.send(id, 'モデルは'); await settled(hub, id)
  hub.setModel(id, '', '')
  await hub.send(id, 'モデルは')
  assert.equal((await settled(hub, id)).items.at(-1).text, 'm2/high m1/high m1/low')
  assert.throws(() => hub.setModel(id, '--x', ''), /正しくありません/)

  const c = hub.createSession(folder, 'claude')
  hub.setModel(c.id, 'opus', 'low')
  await hub.send(c.id, 'x'); await settled(hub, c.id)
  assert.equal(asked[0].model, 'opus'); assert.equal(asked[0].effort, 'low')
  assert.equal(asked[0].mcpServers.orio.type, 'http')
  assert.match(asked[0].systemPrompt.append, /タスク「x」/)
})

test('AIからOrioを操作する。戻せるものはすぐ行い、重いものは確かめる', async () => {
  const { hub, folder, root } = setup('operate')
  const a = hub.createSession(folder, 'codex'), b = hub.createSession(folder, 'codex', a.work)
  hub.rename(b.id, '相手')
  const meta = (id) => hub.state().sessions.find((x) => x.id === id), shown = []
  hub.listen((x) => { if (x.type === 'show') shown.push([x.session === a.id, x.show]) })
  /** answer を省いたときは、確認が出ないはず */
  const use = async (name, input, answer) => {
    const from = hub.getSession(a.id).items.length
    await hub.send(a.id, `道具:${name} ${JSON.stringify(input)}`)
    if (answer) {
      const item = await until(() => hub.getSession(a.id).items.slice(from).find((x) => x.type === 'approval' && x.status === 'waiting'))
      hub.resolveApproval(a.id, item.id, answer)
    }
    await until(() => !['running', 'waiting'].includes(meta(a.id)?.status))
    const items = meta(a.id) ? hub.getSession(a.id).items.slice(from) : []
    if (meta(a.id)) assert.equal(items.some((x) => x.type === 'approval'), !!answer, name)
    return items.at(-1)?.text
  }
  // 戻せる操作は、確かめずにそのまま行う
  assert.match(await use('update_task', { task: 'self', pinned: true, title: '管理' }), /ピン留め/)
  assert.deepEqual([meta(a.id).pinned, meta(a.id).title], [true, '管理'])
  await use('update_task', { task: '相手', model: 'm1', effort: 'high' })
  assert.deepEqual([meta(b.id).model, meta(b.id).effort], ['m1', 'high'])
  assert.match(await use('update_task', { task: '相手', model: 'zzz' }), /ありません/)
  await use('manage_work', { action: 'rename', title: '新しい名前' })
  assert.equal(hub.state().works[0].title, '新しい名前')
  await use('change_settings', { palette: 'miru', zoom: 'in', image: { steps: 30 } })
  assert.deepEqual([hub.state().settings.palette, hub.state().settings.draw.steps], ['miru', 30])
  assert.match(await use('change_settings', { image: { comfyFolder: 'C:/x' } }), /ユーザーが/)
  fs.writeFileSync(path.join(folder, 'a.txt'), 'x')
  await use('show', { view: 'file', path: 'a.txt', line: 2 })
  await use('show', { view: 'file', path: '../out.txt' })
  assert.deepEqual(shown, [[true, { zoom: 'in' }], [true, { view: 'file', path: 'a.txt', line: 2 }]])
  assert.match(await use('list_models', { service: 'codex' }), /m1（M1） 標準/)
  assert.match(await use('usage_limits', {}), /Codex: 5時間 残り88%/)
  await use('create_task', { service: 'codex', title: '空' })
  assert.ok(hub.state().sessions.some((x) => x.title === '空' && x.work === a.work))
  // サービスとモデルの指定と、自動選択
  const task = (title) => hub.state().sessions.find((x) => x.title === title)
  assert.match(await use('create_task', { title: '省く' }), /service を書いて/)
  assert.match(await use('create_task', { service: 'auto', title: '自動' }), /自動選択: Codexを選びました/)
  assert.equal(task('自動').service, 'codex')
  await use('create_task', { service: 'codex', title: '指定', model: 'm2', effort: '' })
  assert.equal(task('指定').model, 'm2')
  assert.match(await use('create_task', { service: 'codex', title: '無い', model: 'nope' }), /そのモデルはありません/)
  assert.ok(!task('無い'))
  hub.setSettings({ autoService: true, autoModel: true, models: { codex: { model: 'm2', effort: '' } } })
  await use('create_task', { title: '設定で' })
  assert.deepEqual([task('設定で').service, task('設定で').model], ['codex', ''])
  hub.setSettings({ autoService: false, autoModel: false })

  // 前の版の進め方（mode）は、もう変えるものとして扱わない
  assert.match(await use('update_task', { task: 'self', mode: 'ask' }), /変えるものを書いて/)
  assert.equal('mode' in meta(a.id), false)

  // 確かめるもの
  await use('control_task', { task: '相手', action: 'delete' }, 'no')
  assert.ok(meta(b.id))
  await use('control_task', { task: '相手', action: 'delete' }, 'once')
  assert.ok(!meta(b.id))
  await use('create_task', { service: 'codex', title: '別', work: 'new', work_title: '別の作業' }, 'once')
  assert.ok(hub.state().works.some((x) => x.title === '別の作業'))
  const other = path.join(root, 'other')
  fs.mkdirSync(other)
  const far = hub.createSession(other, 'codex')
  hub.rename(far.id, '遠く')
  assert.match(await use('list_tasks', { all: true }), /遠く/)
  await use('read_task', { task: '遠く' }, 'no')
  await use('update_task', { task: '遠く', pinned: true }, 'once')
  assert.ok(meta(far.id).pinned)
  await use('control_task', { task: 'self', action: 'delete' }, 'once')
  await until(() => !meta(a.id))
})

test('完了したタスクを、会話を残したまま閉じて戻す', async () => {
  const { hub, make, folder } = setup('close')
  const a = hub.createSession(folder, 'codex'), b = hub.createSession(folder, 'codex', a.work)
  hub.rename(b.id, '相手')
  const meta = (h, id) => h.state().sessions.find((x) => x.id === id)
  // 許可の確認を待っているタスクや、返答を終えただけのタスクを、勝手に閉じない
  await hub.send(b.id, '確認して')
  const ask = await until(() => hub.getSession(b.id).items.find((x) => x.type === 'approval' && x.status === 'waiting'))
  assert.equal(meta(hub, b.id).status, 'waiting')
  assert.throws(() => hub.closeTask(b.id), /作業中|確認を待っている/)
  assert.ok(!meta(hub, a.id).closed && !meta(hub, b.id).closed)
  hub.resolveApproval(b.id, ask.id, 'once'); await settled(hub, b.id)
  await hub.send(b.id, 'こんにちは'); await settled(hub, b.id)
  // ピン止めしているものは閉じない。閉じたものをピン止めすると、一覧に戻る
  hub.pin(b.id, true)
  assert.throws(() => hub.closeTask(b.id), /ピン止めしている/)
  assert.ok(!meta(hub, b.id).closed)
  hub.pin(b.id, false)
  hub.closeTask(b.id)
  hub.pin(b.id, true)
  assert.deepEqual([meta(hub, b.id).closed, meta(hub, b.id).pinned], [0, true])
  hub.pin(b.id, false)
  hub.closeTask(b.id)
  // 再起動のあとも閉じたままで、会話は読める
  const next = make()
  assert.ok(meta(next, b.id).closed > 0)
  assert.ok(next.getSession(b.id).items.some((x) => x.type === 'user'))
  // 道具から: 一覧から外れ、closed で見え、戻せる
  await next.send(a.id, '道具:list_tasks {}'); await settled(next, a.id)
  assert.match(next.getSession(a.id).items.at(-1).text, /閉じたタスク1件は省きました/)
  await next.send(a.id, '道具:list_tasks {"closed":true}'); await settled(next, a.id)
  assert.match(next.getSession(a.id).items.at(-1).text, /相手」.*完了済み/)
  await next.send(a.id, '道具:control_task {"task":"相手","action":"reopen"}'); await settled(next, a.id)
  assert.ok(!meta(next, b.id).closed)
  await next.send(a.id, '道具:control_task {"task":"相手","action":"close"}'); await settled(next, a.id)
  assert.ok(meta(next, b.id).closed > 0)
  await next.send(a.id, '道具:control_task {"task":"self","action":"close"}'); await settled(next, a.id)
  assert.ok(!meta(next, a.id).closed)
  // 閉じたタスクに話しかけると、一覧に戻る
  await next.send(b.id, 'もう一度'); await settled(next, b.id)
  assert.equal(meta(next, b.id).closed, 0)
})

/** テスト用のHTTPサーバーを開き、失敗しても必ず閉じる（開いたままだとテストのプロセスが終わらない） */
async function serve(t, handler) {
  const server = http.createServer(handler)
  t.after(() => { server.close(); server.closeAllConnections() })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return server
}

test('Venice: キーを確かめて登録し、使用料を出し、AIが立てるときは確かめる', async (t) => {
  const spec = (more) => ({ name: 'V', availableContextTokens: 1000, privacy: 'private', pricing: { input: { usd: 2 }, output: { usd: 4 } }, traits: [], capabilities: { supportsFunctionCalling: true, supportsResponseSchema: true }, ...more })
  const list = [{ id: 'big', model_spec: spec({ pricing: { input: { usd: 9 }, output: { usd: 9 } } }) }, { id: 'code', model_spec: spec({ traits: ['default_code'], capabilities: { supportsFunctionCalling: true, supportsResponseSchema: true, reasoningEffortOptions: ['low', 'high'], defaultReasoningEffort: 'low' } }) },
    { id: 'e2ee-x', model_spec: spec() }, { id: 'chat', model_spec: spec({ capabilities: {} }) }, { id: 'gone', model_spec: spec({ deprecation: { removesAt: '2020-01-01' } }) }]
  const server = await serve(t, (request, response) => {
    if (request.url.endsWith('rate_limits')) { response.statusCode = request.headers.authorization === 'Bearer good-key-123' ? 200 : 401; return response.end(JSON.stringify({ data: { accessPermitted: true, balances: { USD: 5.5 } } })) }
    response.end(JSON.stringify({ data: list }))
  })
  const root = path.join(temp, 'venice'), home = path.join(root, 'home')
  fs.mkdirSync(path.join(root, 'work'), { recursive: true })
  let key = ''
  const fake = () => ({ file: process.execPath, args: [path.resolve('test/fake-codex.mjs')] })
  const hub = new Hub(path.join(root, 'data'), { codex: new CodexAdapter(fake, 300), venice: new VeniceAdapter(home, { get: () => key, set: (x) => { key = x } }, `http://127.0.0.1:${server.address().port}`, fake, 300) }, (id) => (id === 'codex' ? 'x' : null))
  hubs.push(hub)
  const folder = hub.openFolder(path.join(root, 'work')), venice = () => hub.state().services.find((x) => x.id === 'venice')
  assert.match(venice().hint, /キーを登録/)
  await assert.rejects(hub.setVeniceKey('bad-key-1234'), /使えませんでした/)
  assert.equal(key, '')
  const told = []
  hub.listen((x) => { if (x.type === 'services') told.push(x.services.at(-1).found) })
  assert.equal(await hub.setVeniceKey(' good-key-123 '), '残高 $5.50')
  assert.deepEqual([key, venice().found, told], ['good-key-123', true, [true]])
  assert.deepEqual((await hub.models('venice')).map((x) => [x.id, x.standard, x.note]), [['code', true, '$2 / $4'], ['big', false, '$9 / $9']])
  assert.equal((await hub.limits()).at(-1).note, '残高 $5.50')

  const { id } = hub.createSession(folder, 'venice')
  await hub.send(id, 'モデルは')
  assert.deepEqual((await settled(hub, id)).items.slice(-2).map((x) => x.text), ['code/low', 'Veniceの使用料: 約 $0.0020（概算）'])
  const config = fs.readFileSync(path.join(home, 'config.toml'), 'utf8')
  assert.ok(config.includes('exclude = ["VENICE_API_KEY"]') && !config.includes(key))
  await hub.send(id, '見て', [{ mime: 'image/png', data: PNG }])
  assert.match((await settled(hub, id)).items.at(-1).text, /画像を読めません/)
  // Veniceにだけ、画像を読み込み直さないよう伝える
  await hub.send(id, '指示は')
  assert.match((await settled(hub, id)).items.at(-2).text, /view_image などで読み込まないで[\s\S]*!\[説明\]\(相対パス\)[\s\S]*送信サイズの上限/)
  const plain = hub.createSession(folder, 'codex')
  await hub.send(plain.id, '指示は')
  const plainText = (await settled(hub, plain.id)).items.at(-1).text
  assert.match(plainText, /日本語で書いて/)
  assert.doesNotMatch(plainText, /送信サイズの上限/)
  // 送信サイズの上限を超えたときは、HTMLを見せずに案内する
  await hub.send(id, '大きすぎ')
  const tooLarge = (await settled(hub, id)).items.at(-1).text
  assert.match(tooLarge, /合計サイズが大きすぎるため、Veniceが受け付けられませんでした。[\s\S]*新しいタスク/)
  assert.doesNotMatch(tooLarge, /<html|nginx/)

  // 料金がかかるので、チームには入れず、AIが立てるときは確かめる
  const lead = hub.createTeam(folder)
  assert.deepEqual(hub.state().sessions.filter((x) => x.work === lead.work).map((x) => x.service), ['codex', 'codex'])
  hub.setTrust({ services: ['codex', 'venice'], kinds: ['orio'], current: true })
  await hub.send(lead.id, '道具:create_task {"service":"venice","title":"x","message":"x"}')
  const ask = await until(() => hub.getSession(lead.id).items.find((x) => x.type === 'approval' && x.status === 'waiting'))
  assert.match(ask.detail, /料金/)
  hub.resolveApproval(lead.id, ask.id, 'no')
  assert.match((await settled(hub, lead.id)).items.at(-1).text, /許可しませんでした/)
  await hub.send(lead.id, `道具:update_task ${JSON.stringify({ task: id, model: 'big' })}`)
  const change = await until(() => hub.getSession(lead.id).items.find((x) => x.type === 'approval' && x.status === 'waiting'))
  assert.equal(change.title, 'Veniceのモデルを変える')
  hub.resolveApproval(lead.id, change.id, 'no')
  assert.match((await settled(hub, lead.id)).items.at(-1).text, /許可しませんでした/)
  await hub.setVeniceKey('')
  assert.ok(!venice().found)
  await hub.send(id, 'x')
  assert.match((await settled(hub, id)).items.at(-1).text, /キーを登録/)
})

test('任せる範囲: CodexとVeniceでの開発コマンドとVeniceでの画像生成', async (t) => {
  const server = await serve(t, (request, response) => {
    response.setHeader('content-type', 'application/json')
    if (request.url.startsWith('/models?')) return response.end(JSON.stringify({ data: [{ id: 'code', model_spec: {
      name: 'V', traits: ['default_code'], capabilities: { supportsFunctionCalling: true, supportsResponseSchema: true }, pricing: { input: { usd: 1 }, output: { usd: 1 } },
    } }] }))
    if (request.url === '/sdapi/v1/txt2img') return response.end(JSON.stringify({ images: [PNG] }))
    response.end('{}')
  })
  const root = path.join(temp, 'trust-codex-venice'), folder = path.join(root, 'work')
  fs.mkdirSync(folder, { recursive: true })
  const url = `http://127.0.0.1:${server.address().port}`
  const fake = () => ({ file: process.execPath, args: [path.resolve('test/fake-codex.mjs')] })
  const painter = new Painter(path.join(root, 'draw'), { comfy: url, webui: url }, [])
  const hub = new Hub(path.join(root, 'data'), {
    codex: new CodexAdapter(fake, 300),
    venice: new VeniceAdapter(path.join(root, 'venice'), { get: () => 'test-key', set() {} }, url, fake, 300),
  }, (id) => (id === 'codex' ? 'x' : null), painter)
  t.after(() => hub.close())
  hub.openFolder(folder)
  const codex = hub.createSession(folder, 'codex').id, venice = hub.createSession(folder, 'venice').id

  const approveCommands = async (id, commands, manual) => {
    const session = () => hub.getSession(id)
    const start = session().items.length
    await hub.send(id, `コマンド確認: ${JSON.stringify(commands.map((x) => typeof x === 'string' ? { command: x } : x))}`)
    for (const [detail, answer, title = 'コマンドを実行'] of manual) {
      const item = await until(() => session().items.find((x) => x.type === 'approval' && x.status === 'waiting') ?? (hub.busy === 0 && session().items.at(-1)))
      assert.equal(item.type, 'approval', item.text)
      assert.equal(item.status, 'waiting')
      assert.deepEqual([item.detail, item.title], [detail, title])
      hub.resolveApproval(id, item.id, answer)
    }
    const items = (await settled(hub, id)).items.slice(start)
    const decisions = JSON.parse(items.find((x) => x.type === 'text').text)
    const auto = items.filter((x) => x.type === 'approval' && x.auto)
    assert.ok(auto.every((x) => x.status === 'approved' && x.reason.includes('普段の開発コマンドとGit管理')))
    return [decisions, auto.map((x) => x.detail)]
  }

  for (const id of [codex, venice]) {
    assert.deepEqual(await approveCommands(id, ['git status'], [['git status', 'no']]), [['decline'], []])
  }
  hub.setTrust({ services: ['codex', 'venice'], kinds: ['dev', 'image'], current: true })
  const shell = path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  for (const id of [codex, venice]) {
    const result = await approveCommands(id, [
      'git status', `"${shell}" -Command 'npm run check'`,
      'git push --force', { command: 'git status', cwd: root },
      { command: 'git fetch', networkApprovalContext: { host: 'example.test' } },
      { command: 'npm run check', additionalPermissions: { network: { enabled: true } } },
      "other-powershell -Command 'git status'",
      'cd ..', 'git status', `"${shell}" -Command 'Set-Location ..'`, 'git status',
    ], [
      ['git push --force', 'no'], ['git status', 'no'], ['git fetch', 'no', 'example.test への通信'],
      ['npm run check', 'no'], ['git status', 'no'],
      ['cd ..', 'no'], ['Set-Location ..', 'once'], ['git status', 'no'],
    ])
    assert.deepEqual(result, [
      ['accept', 'accept', 'decline', 'decline', 'decline', 'decline', 'decline', 'decline', 'accept', 'accept', 'decline'],
      ['git status', 'npm run check', 'git status'],
    ])
    assert.deepEqual(await approveCommands(id, ['git status'], []), [['accept'], ['git status']])
  }

  hub.setDraw({ engine: 'webui' })
  await hub.send(venice, '道具:generate_image {"prompt":"tree","path":"art/tree.png"}')
  const items = (await settled(hub, venice)).items
  const image = items.filter((x) => x.type === 'approval' && x.title === '画像を作る')
  assert.deepEqual(image.map((x) => [x.status, x.auto]), [['approved', true]])
  assert.ok(fs.existsSync(path.join(folder, 'art', 'tree.png')))
})

test('画像: ComfyUIとSD WebUIで作って保存し、AIからは許可を得て作る', async (t) => {
  assert.deepEqual(takeLoras('a, <lora:x y:0.5>, b, <lora:z>'), { text: 'a, b', loras: [{ name: 'x y', weight: 0.5 }, { name: 'z', weight: 1 }] })
  const asked = [], stopped = []
  let slow = false
  const server = await serve(t, async (request, response) => {
    let body = ''
    for await (const x of request) body += x
    const json = (x) => { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify(x)) }
    const where = request.url.split('?')[0]
    if (where === '/prompt') { asked.push(JSON.parse(body).prompt); return json({ prompt_id: 'p' }) }
    if (where === '/history/p') return json(slow ? {} : { p: { status: { completed: true }, outputs: { 9: { images: [{ filename: 'a.png', type: 'temp' }] } } } })
    if (where === '/view') return response.end(Buffer.from(PNG, 'base64'))
    if (where === '/interrupt') { stopped.push(JSON.parse(body)); return json({}) }
    if (where === '/sdapi/v1/txt2img') { asked.push(JSON.parse(body)); return json({ images: [PNG] }) }
    json({})
  })
  const url = `http://127.0.0.1:${server.address().port}`
  const { hub, folder, root } = setup('draw', null, new Painter(path.join(temp, 'draw', 'log'), { comfy: url, webui: url }, [path.join(temp, 'draw', 'AI')]))
  const models = path.join(temp, 'draw', 'AI', 'ComfyUI_windows_portable', 'ComfyUI', 'models')
  for (const x of ['checkpoints/m1.safetensors', 'checkpoints/m2.safetensors', 'loras/flat.safetensors', '../main.py', '../../python_embeded/python.exe']) { fs.mkdirSync(path.dirname(path.join(models, x)), { recursive: true }); fs.writeFileSync(path.join(models, x), '') }
  hub.openFolder(folder)
  hub.setDraw({ quality: 'good', negative: 'bad' })
  const state = await hub.drawState()
  assert.deepEqual([state.models, state.loras, state.engines[0].folder.endsWith('ComfyUI_windows_portable'), state.engines[0].running, state.engines[0].ours], [['m1.safetensors', 'm2.safetensors'], ['flat'], true, true, false])

  const made = await hub.draw(folder, { prompt: 'lake, <lora:flat:0.5>', size: 'landscape', seed: 7 })
  assert.match(made.path, /^generated_images\/\d{8}-\d{6}\.png$/)
  assert.ok(fs.existsSync(path.join(folder, made.path)))
  const flow = asked[0]
  assert.equal(flow[6].inputs.text, 'good, lake'); assert.equal(flow[7].inputs.text, 'bad')
  assert.deepEqual([flow[3].inputs.seed, flow[5].inputs.width, flow[4].inputs.ckpt_name, flow[100].inputs.strength_model, flow[3].inputs.model[0]], [7, 1216, 'm1.safetensors', 0.5, '100'])
  assert.deepEqual([flow[5].inputs.height, flow[3].inputs.sampler_name, flow[3].inputs.scheduler], [832, 'euler_ancestral', 'normal'])
  assert.deepEqual(flow[8].inputs.vae, ['4', 2])
  assert.ok(!Object.values(flow).some((x) => x.class_type === 'VAELoader'))
  await assert.rejects(hub.draw(folder, { prompt: 'x', size: 'square', model: 'none' }), /ありません/)
  await assert.rejects(hub.draw(folder, { prompt: '', size: 'square' }), /書いて/)
  assert.throws(() => hub.draw(root, { prompt: 'x', size: 'square' }), /開いていない/)
  assert.throws(() => hub.setDraw({ other: 1 }), /正しくありません/)

  // 場所を指定したら、そこだけを見る。前の版が保存した決め打ちの場所は使わない
  hub.setDraw({ comfyFolder: path.join(root, 'none') })
  assert.deepEqual((await hub.drawState()).engines.map((x) => x.folder), ['', ''])
  hub.setDraw({ comfyFolder: '' })
  const old = path.join(temp, 'draw-old')
  fs.mkdirSync(old, { recursive: true })
  fs.writeFileSync(path.join(old, 'settings.json'), JSON.stringify({ draw: { steps: 30, comfyFolder: 'C:\\AI\\ComfyUI_windows_portable', webuiLauncher: 'x.ps1' } }), 'utf8')
  const oldHub = new Hub(old, {})
  t.after(() => oldHub.close())
  const moved = oldHub.state().settings.draw
  assert.deepEqual([moved.steps, moved.comfyFolder, moved.webuiFolder, 'webuiLauncher' in moved], [30, '', '', false])
  assert.deepEqual([moved.width, moved.height, moved.seed, moved.comfySampler, moved.comfyScheduler, moved.webuiSampler], [1024, 1024, null, 'euler_ancestral', 'normal', 'Euler a'])
  assert.deepEqual([moved.vae, moved.webuiScheduler], ['', 'Automatic'])

  slow = true
  const late = hub.draw(folder, { prompt: 'x', size: 'square' })
  await until(() => asked.length === 2)
  await new Promise((r) => setTimeout(r, 100))
  await hub.cancelDraw()
  await assert.rejects(late, /中止/)
  assert.deepEqual(stopped, [{ prompt_id: 'p' }])
  slow = false

  hub.setDraw({ width: 888, height: 1160, seed: 0, steps: 32, cfg: 5.25, comfySampler: 'dpmpp_2m', comfyScheduler: 'karras', webuiSampler: 'Heun' })
  await hub.draw(folder, { prompt: 'x', width: 896 })
  assert.deepEqual(asked.at(-1)[5].inputs, { width: 896, height: 1160, batch_size: 1 })
  const sampler = asked.at(-1)[3].inputs
  assert.deepEqual([sampler.seed, sampler.steps, sampler.cfg, sampler.sampler_name, sampler.scheduler], [0, 32, 5.25, 'dpmpp_2m', 'karras'])
  await hub.draw(folder, { prompt: 'x', size: 'portrait', height: 1200, model: 'm2.safetensors', seed: 4294967295, steps: 15, cfg: 7.5, sampler_name: 'euler', scheduler: 'simple' })
  const tuned = asked.at(-1)
  assert.deepEqual(tuned[5].inputs, { width: 832, height: 1200, batch_size: 1 })
  assert.equal(tuned[4].inputs.ckpt_name, 'm2.safetensors')
  assert.deepEqual([tuned[3].inputs.seed, tuned[3].inputs.steps, tuned[3].inputs.cfg, tuned[3].inputs.sampler_name, tuned[3].inputs.scheduler], [4294967295, 15, 7.5, 'euler', 'simple'])

  hub.setDraw({ engine: 'webui', model: 'm2.safetensors' })
  await hub.draw(folder, { prompt: 'x' })
  const web = asked.at(-1)
  assert.deepEqual([web.width, web.height, web.seed, web.steps, web.cfg_scale, web.sampler_name], [888, 1160, 0, 32, 5.25, 'Heun'])
  assert.equal(web.override_settings.sd_model_checkpoint, 'm2.safetensors')
  assert.equal(web.scheduler, 'Automatic')
  assert.ok(!('sd_vae' in web.override_settings))
  const random = await hub.draw(folder, { prompt: 'x', model: 'm1.safetensors', seed: null })
  assert.ok(random.seed > 0)
  assert.equal(asked.at(-1).seed, random.seed)
  assert.equal(asked.at(-1).override_settings.sd_model_checkpoint, 'm1.safetensors')
  assert.equal(asked.at(-1).override_settings_restore_afterwards, true)
  assert.equal(hub.state().settings.draw.model, 'm2.safetensors')

  // AIから。作る前に許可を求める
  const ask = '道具:generate_image {"prompt":"tree","size":"square","path":"art/tree.png"}'
  const { id } = hub.createSession(folder, 'codex')
  for (const [answer, file] of [['no', null], ['once', 'art/tree.png'], ['once', 'art/tree-2.png']]) {
    const custom = file === 'art/tree-2.png'
    await hub.send(id, custom ? '道具:generate_image {"prompt":"tree","path":"art/tree.png","width":768,"height":960,"seed":13,"steps":21,"cfg":8.5,"sampler_name":"Euler"}' : ask)
    const item = await until(() => hub.getSession(id).items.find((x) => x.type === 'approval' && x.status === 'waiting'))
    assert.equal(item.title, '画像を作る')
    hub.resolveApproval(id, item.id, answer)
    const text = (await settled(hub, id)).items.at(-1).text
    if (file) {
      assert.ok(text.includes(file), text)
      assert.ok(fs.existsSync(path.join(folder, file)))
      const made = asked.at(-1)
      assert.deepEqual([made.width, made.height, made.seed, made.steps, made.cfg_scale, made.sampler_name], custom ? [768, 960, 13, 21, 8.5, 'Euler'] : [1024, 1024, 0, 32, 5.25, 'Heun'])
    } else assert.match(text, /許可しませんでした/)
  }
  await hub.send(id, ask.replace('art/tree', '../out'))
  assert.match((await settled(hub, id)).items.at(-1).text, /外には/)
})

test('画像: ワークフローの入力判定、API候補と代替候補、不正値を扱う', async (t) => {
  const submitted = []
  let comfyRunning = true, webuiCandidates = true
  const server = await serve(t, async (request, response) => {
    const json = (value, status = 200) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)) }
    switch (request.url.split('?')[0]) {
      case '/system_stats': return json({}, comfyRunning ? 200 : 503)
      case '/object_info/KSampler': return json({ KSampler: { input: { required: { sampler_name: [['euler', 'euler', 'lcm']], scheduler: [['normal', 'beta']] } } } })
      case '/object_info/VAELoader': return json({ VAELoader: { input: { required: { vae_name: [['from-comfy.safetensors']] } } } })
      case '/sdapi/v1/samplers': return webuiCandidates ? json([{ name: 'Euler a' }, { name: 'Restart' }, {}]) : json({}, 503)
      case '/sdapi/v1/schedulers': return webuiCandidates ? json([{ name: 'automatic', label: 'Automatic' }, { name: 'beta', label: 'Beta' }]) : json({}, 503)
      case '/sdapi/v1/sd-vae': return json([{ model_name: 'from-webui.pt' }])
      case '/prompt': {
        let body = ''
        for await (const part of request) body += part
        submitted.push(JSON.parse(body).prompt)
        return json({ prompt_id: 'p' })
      }
      case '/history/p': return json({ p: { status: { completed: true }, outputs: { 9: { images: [{ filename: 'a.png', type: 'temp' }] } } } })
      case '/view': return response.end(Buffer.from(PNG, 'base64'))
      default: return json({})
    }
  })
  const url = `http://127.0.0.1:${server.address().port}`
  const { hub, folder, root } = setup('draw-workflow', null, new Painter(path.join(temp, 'draw-workflow', 'log'), { comfy: url, webui: url }, []))
  hub.openFolder(folder)
  const state = await hub.drawState()
  assert.deepEqual([state.choices.comfy.samplers, state.choices.comfy.schedulers, state.choices.webui.samplers, state.choices.webui.schedulers], [['euler', 'lcm'], ['normal', 'beta'], ['Euler a', 'Restart'], ['Automatic', 'Beta']])
  assert.deepEqual([state.vaes, state.choices.webui.vaes], [['from-comfy.safetensors'], ['from-webui.pt']])
  comfyRunning = false
  webuiCandidates = false
  const fallback = await hub.drawState()
  assert.deepEqual(fallback.engines.map((x) => x.running), [false, true])
  assert.ok(fallback.choices.comfy.samplers.includes('euler_ancestral'))
  assert.ok(fallback.choices.comfy.schedulers.includes('karras'))
  assert.ok(fallback.choices.webui.samplers.includes('DDIM'))
  assert.ok(fallback.choices.webui.schedulers.includes('SGM Uniform'))
  comfyRunning = true

  const workflow = path.join(root, 'flow.json')
  const save = (flow) => fs.writeFileSync(workflow, JSON.stringify(flow), 'utf8')
  save({
    1: { class_type: 'Example', inputs: { text: 'prefix {prompt} / {negative}', size: ['{width}', 720], detail: { seed: '{seed}', steps: '{steps}', cfg: 9 }, ckpt: '{model}', sampler_name: '{sampler_name}', scheduler: '{scheduler}', literal: 'keep {height}' }, _meta: { title: '{height} {cfg}' } },
  })
  hub.setDraw({ workflow, width: 960, height: 1136, seed: 17, model: 'm.safetensors', steps: 24, quality: 'good', negative: 'bad' })
  assert.deepEqual(new Set((await hub.drawState()).workflow.fields), new Set(['prompt', 'negative', 'width', 'seed', 'steps', 'model', 'sampler_name', 'scheduler']))
  const made = await hub.draw(folder, { prompt: 'tree {negative}', negative: 'text', size: 'portrait', width: 800, height: 1000, cfg: 4.5, sampler_name: 'lcm', scheduler: 'beta' })
  assert.equal(made.seed, 17)
  assert.deepEqual(submitted[0][1].inputs, { text: 'prefix good, tree {negative} / bad, text', size: [800, 720], detail: { seed: 17, steps: 24, cfg: 9 }, ckpt: 'm.safetensors', sampler_name: 'lcm', scheduler: 'beta', literal: 'keep {height}' })

  save({ 1: { class_type: 'Example', inputs: { text: '{prompt}', height: '{height}', cfg: '{cfg}', seed: 42 } } })
  assert.deepEqual(new Set((await hub.drawState()).workflow.fields), new Set(['prompt', 'height', 'cfg']))
  const fixed = await hub.draw(folder, { prompt: 'x', cfg: 4.5, seed: 12 })
  assert.equal(fixed.seed, null)
  assert.deepEqual(submitted[1][1].inputs, { text: 'good, x', height: 1136, cfg: 4.5, seed: 42 })
  assert.deepEqual(readDrawMetadata(path.join(folder, fixed.path)), {
    engine: 'comfy', model: null, vae: null, sampler_name: null, scheduler: null, seed: null, steps: null, cfg: 4.5,
    width: null, height: 1136, prompt: 'good, x', negative: null,
  })

  for (const [patch, error] of [[{ width: 801 }, /幅.*8の倍数/], [{ height: 2056 }, /高さ/], [{ width: '800' }, /幅/], [{ height: null }, /高さ/], [{ steps: 1.5 }, /ステップ数/], [{ cfg: NaN }, /CFG/], [{ seed: 4294967296 }, /シード/], [{ size: 'large' }, /大きさ/], [{ sampler_name: 1 }, /画像の指定/], [{ vae: 1 }, /画像の指定/], [{ engine: 'other' }, /対応していない/]]) {
    await assert.rejects(hub.draw(folder, { prompt: 'x', ...patch }), error)
  }
  assert.throws(() => hub.setDraw({ width: 1000, height: 1 }), /高さ/)
  assert.equal(hub.state().settings.draw.width, 960)
  assert.throws(() => hub.setDraw({ steps: Infinity }), /ステップ数/)
  save({ 1: { class_type: 'Example', inputs: { text: 'fixed' }, _meta: { title: '{prompt}' } } })
  assert.match((await hub.drawState()).workflow.error, /\{prompt\}/)
  await assert.rejects(hub.draw(folder, { prompt: 'x' }), /\{prompt\}/)
  hub.setDraw({ engine: 'webui' })
  assert.equal((await hub.drawState()).workflow, null)
  assert.equal(submitted.length, 2)
})

/** tEXtのCRCと、元のチャンクがすべて同じ順序・バイト列で残っていることを調べる */
function readDrawMetadata(file, expected = Buffer.from(PNG, 'base64')) {
  const data = fs.readFileSync(file)
  const original = [data.subarray(0, 8)], recorded = []
  for (let at = 8; at < data.length;) {
    const size = data.readUInt32BE(at)
    const end = at + 8 + size
    assert.equal(data.readUInt32BE(end), crc32(data.subarray(at + 4, end)))
    const text = data.toString('latin1', at + 8, end)
    if (data.toString('ascii', at + 4, at + 8) === 'tEXt' && text.startsWith('Orio\0')) recorded.push(text.slice(5))
    else original.push(data.subarray(at, end + 4))
    at = end + 4
  }
  assert.deepEqual(Buffer.concat(original), expected)
  assert.equal(recorded.length, 1)
  return JSON.parse(recorded[0])
}

test('画像: generate_imageの既定値、VAE、エンジン切替、表記変換、PNG記録', async (t) => {
  const comfy = [], webui = []
  const png = Buffer.from(PNG, 'base64')
  const text = Buffer.from('tEXtparameters\0existing metadata', 'ascii')
  const chunk = Buffer.alloc(text.length + 8)
  chunk.writeUInt32BE(text.length - 4, 0)
  text.copy(chunk, 4)
  chunk.writeUInt32BE(crc32(text), chunk.length - 4)
  const image = Buffer.concat([png.subarray(0, -12), chunk, png.subarray(-12)])
  const server = await serve(t, async (request, response) => {
    const json = (value) => { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify(value)) }
    let body = ''
    for await (const part of request) body += part
    switch (request.url.split('?')[0]) {
      case '/prompt': comfy.push(JSON.parse(body).prompt); return json({ prompt_id: 'p' })
      case '/history/p': return json({ p: { status: { completed: true }, outputs: { 9: { images: [{ filename: 'a.png', type: 'temp' }] } } } })
      case '/view': return response.end(image)
      case '/sdapi/v1/txt2img': {
        const sent = JSON.parse(body)
        webui.push(sent)
        const { prompt, negative_prompt, width, height, cfg_scale, steps, seed, sampler_name, scheduler, override_settings } = sent
        const info = {
          prompt, negative_prompt, width, height, cfg_scale, steps, seed, sampler_name,
          sd_model_name: override_settings?.sd_model_checkpoint?.replace(/\.[^.]+$/, '') ?? 'active-model',
          sd_vae_name: override_settings?.sd_vae ?? null,
          ...(webui.length === 1 ? { extra_generation_params: { 'Schedule type': scheduler } } : { infotexts: [`fake\nSteps: ${steps}, Schedule type: ${scheduler}`] }),
        }
        return json({ images: [image.toString('base64')], info: JSON.stringify(info) })
      }
      default: return json({})
    }
  })
  const url = `http://127.0.0.1:${server.address().port}`
  const { hub, folder, root, make } = setup('draw-tool', null, new Painter(path.join(temp, 'draw-tool', 'log'), { comfy: url, webui: url }, []))
  const comfyFolder = path.join(root, 'ComfyUI_windows_portable'), webuiFolder = path.join(root, 'stable-diffusion-webui')
  const vae = 'sdxl_vae_fp16_fix.safetensors', webVae = 'webvae.pt', model = 'selected.safetensors'
  for (const file of [
    path.join(comfyFolder, 'python_embeded/python.exe'), path.join(comfyFolder, 'ComfyUI/main.py'),
    path.join(comfyFolder, 'ComfyUI/models/checkpoints/first.safetensors'), path.join(comfyFolder, 'ComfyUI/models/checkpoints', model),
    path.join(comfyFolder, 'ComfyUI/models/vae', vae), path.join(webuiFolder, 'venv/Scripts/python.exe'),
    path.join(webuiFolder, 'launch.py'), path.join(webuiFolder, 'models/VAE/nested', webVae),
  ]) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '', 'utf8')
  }
  hub.openFolder(folder)
  const metadata = (file) => readDrawMetadata(path.join(folder, file), image)
  const defaults = { comfyFolder, webuiFolder, model, vae, width: 896, height: 1152, seed: 0, cfg: 6.75, steps: 25,
    comfySampler: '  DPM++   2m  ', comfyScheduler: ' sgm  UNIFORM ', webuiSampler: 'dpm_2_ancestral', webuiScheduler: 'kl_optimal', quality: '高品質', negative: '文字' }
  hub.setDraw(defaults)
  const reloaded = make()
  assert.deepEqual(reloaded.state().settings.draw, hub.state().settings.draw)
  const { id } = reloaded.createSession(folder, 'codex')
  const use = async (name, input) => {
    await reloaded.send(id, `道具:${name} ${JSON.stringify(input)}`)
    if (name === 'generate_image') {
      const item = await until(() => reloaded.getSession(id).items.find((x) => x.type === 'approval' && x.status === 'waiting'))
      reloaded.resolveApproval(id, item.id, 'once')
    }
    return (await settled(reloaded, id)).items.at(-1).text
  }
  const state = await reloaded.drawState()
  assert.deepEqual(state.vaes, [vae])
  assert.deepEqual(state.choices.webui.vaes, [vae, webVae])
  assert.match(await use('image_models', {}), /VAE:\n- sdxl_vae_fp16_fix\.safetensors/)
  assert.match(await use('image_models', { engine: 'webui' }), /VAE:\n- sdxl_vae_fp16_fix\.safetensors\n- webvae\.pt/)

  const prompt = '湖 🌲', finalPrompt = `高品質, ${prompt}`
  const result = await use('generate_image', { prompt, path: 'default.png' })
  assert.match(result, /default\.png.*\nComfyUI.*selected\.safetensors.*sdxl_vae_fp16_fix\.safetensors.*896×1152.*dpmpp_2m \/ sgm_uniform.*Steps 25.*CFG 6.75.*シード 0/)
  // 表示はMarkdownだけで足り、読み込み直さないよう伝える
  assert.match(result, /\n表示するには !\[説明\]\(default\.png\) と書くだけで足ります。.*view_image などで読み込まないで/)
  const flow = comfy[0], sample = flow[3].inputs
  assert.deepEqual(flow[10], { class_type: 'VAELoader', inputs: { vae_name: vae } })
  assert.deepEqual(flow[8].inputs.vae, ['10', 0])
  assert.deepEqual([flow[4].inputs.ckpt_name, flow[5].inputs.width, flow[5].inputs.height, flow[6].inputs.text, flow[7].inputs.text], [model, 896, 1152, finalPrompt, '文字'])
  assert.deepEqual([sample.sampler_name, sample.scheduler, sample.steps, sample.cfg, sample.seed], ['dpmpp_2m', 'sgm_uniform', 25, 6.75, 0])
  assert.deepEqual(metadata('default.png'), {
    engine: 'comfy', model, vae, width: 896, height: 1152, sampler_name: 'dpmpp_2m', scheduler: 'sgm_uniform', steps: 25, cfg: 6.75, seed: 0, prompt: finalPrompt, negative: '文字',
  })

  const switched = await use('generate_image', { prompt, path: 'web.png', engine: 'webui', vae: webVae, sampler_name: ' DPMpp_2m ', scheduler: '  sgm_uniform ' })
  assert.match(switched, /SD WebUI.*selected.*webvae\.pt.*DPM\+\+ 2M \/ SGM Uniform/)
  assert.equal(reloaded.state().settings.draw.engine, 'comfy')
  assert.equal(reloaded.state().settings.draw.vae, vae)
  assert.deepEqual(webui[0].override_settings, { sd_model_checkpoint: model, sd_vae_overrides_per_model_preferences: true, sd_vae: webVae })
  assert.equal(webui[0].override_settings_restore_afterwards, true)
  assert.deepEqual([webui[0].sampler_name, webui[0].scheduler], ['DPM++ 2M', 'SGM Uniform'])
  assert.deepEqual(metadata('web.png'), {
    engine: 'webui', model: 'selected', vae: webVae, width: 896, height: 1152, sampler_name: 'DPM++ 2M', scheduler: 'SGM Uniform', steps: 25, cfg: 6.75, seed: 0, prompt: finalPrompt, negative: '文字',
    adetailer: { enabled: false },
  })
  // 顔補正を使わないときは、ADetailerの指定を送らない
  assert.ok(!('alwayson_scripts' in webui[0]))

  await use('generate_image', { prompt, path: 'web-embedded.png', engine: 'webui', vae: '' })
  assert.ok(!('sd_vae' in webui[1].override_settings))
  assert.deepEqual([webui[1].sampler_name, webui[1].scheduler], ['DPM2 a', 'KL Optimal'])
  assert.equal(metadata('web-embedded.png').vae, 'embedded')

  assert.match(await use('change_settings', { image: { engine: 'webui', vae: webVae, size: 'portrait', width: 880, sampler_name: 'uni_pc', scheduler: 'ddim_uniform' } }), /設定を変えました/)
  await use('generate_image', { prompt, path: 'web-default.png' })
  assert.deepEqual([webui[2].width, webui[2].height, webui[2].sampler_name, webui[2].scheduler, webui[2].override_settings.sd_vae], [880, 1216, 'UniPC', 'DDIM', webVae])
  assert.equal(metadata('web-default.png').scheduler, 'DDIM')

  await use('generate_image', { prompt, path: 'comfy-embedded.png', engine: 'comfy', vae: '', size: 'landscape', height: 840, sampler_name: '  dPm 2  a ', scheduler: ' KARRAS ' })
  assert.equal(reloaded.state().settings.draw.engine, 'webui')
  assert.deepEqual(comfy[1][8].inputs.vae, ['4', 2])
  assert.ok(!comfy[1][10])
  assert.deepEqual([comfy[1][5].inputs.width, comfy[1][5].inputs.height, comfy[1][3].inputs.sampler_name, comfy[1][3].inputs.scheduler], [1216, 840, 'dpm_2_ancestral', 'karras'])
  assert.equal(metadata('comfy-embedded.png').vae, 'embedded')
  // 空白や丸括弧を含む名前でも、そのまま書けるMarkdownを返す
  assert.match(await use('generate_image', { prompt, path: 'a b (1).png' }), /!\[説明\]\(a%20b%20%281%29\.png\)/)
})

test('画像: SD WebUIのADetailer（顔補正）の送信、記録、ComfyUIでの断り、古い設定と不正値', async (t) => {
  const sent = [], comfy = []
  let scripts = ['adetailer', 'dynamic prompts']
  const server = await serve(t, async (request, response) => {
    const json = (value, status = 200) => { response.statusCode = status; response.setHeader('content-type', 'application/json'); response.end(JSON.stringify(value)) }
    let body = ''
    for await (const part of request) body += part
    switch (request.url.split('?')[0]) {
      case '/sdapi/v1/scripts': return json({ txt2img: scripts, img2img: scripts })
      case '/adetailer/v1/ad_model': return json({ ad_model: ['None', 'face_yolov8n.pt', 'person_yolov8s-seg.pt'] })
      case '/prompt': comfy.push(JSON.parse(body).prompt); return json({ prompt_id: 'p' })
      case '/history/p': return json({ p: { status: { completed: true }, outputs: { 9: { images: [{ filename: 'a.png' }] } } } })
      case '/view': return response.end(Buffer.from(PNG, 'base64'))
      case '/sdapi/v1/txt2img': {
        const x = JSON.parse(body)
        sent.push(x)
        const face = x.alwayson_scripts?.ADetailer?.args?.[2]
        const info = { seed: x.seed, ...(face && { extra_generation_params: { 'ADetailer model': face.ad_model, 'ADetailer denoising strength': face.ad_denoising_strength } }) }
        return json({ images: [PNG], info: JSON.stringify(info) })
      }
      default: return json({})
    }
  })
  const url = `http://127.0.0.1:${server.address().port}`
  const { hub, folder, root, make } = setup('draw-adetailer', null, new Painter(path.join(temp, 'draw-adetailer', 'log'), { comfy: url, webui: url }, []))
  const comfyFolder = path.join(root, 'ComfyUI_windows_portable')
  for (const file of [path.join(comfyFolder, 'python_embeded/python.exe'), path.join(comfyFolder, 'ComfyUI/main.py'), path.join(comfyFolder, 'ComfyUI/models/checkpoints/m.safetensors')]) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '', 'utf8')
  }

  // 古い設定（ADetailerの項目なし）は既定値で読み、壊れた値は既定値に戻す
  const data = path.join(root, 'data', 'settings.json')
  const saved = fs.existsSync(data) ? JSON.parse(fs.readFileSync(data, 'utf8')) : {}
  fs.writeFileSync(data, JSON.stringify({ ...saved, draw: { engine: 'webui', steps: 20, comfyFolder } }), 'utf8')
  let loaded = make().state().settings.draw
  assert.deepEqual([loaded.adetailer, loaded.adetailerModel, loaded.adetailerDenoise, loaded.steps], [false, 'face_yolov8n.pt', 0.4, 20])
  fs.writeFileSync(data, JSON.stringify({ ...saved, draw: { engine: 'webui', comfyFolder, adetailer: 'yes', adetailerModel: '  ', adetailerDenoise: 3 } }), 'utf8')
  loaded = make().state().settings.draw
  assert.deepEqual([loaded.adetailer, loaded.adetailerModel, loaded.adetailerDenoise], [false, 'face_yolov8n.pt', 0.4])
  const reloaded = make()

  // 設定の検証
  assert.throws(() => reloaded.setDraw({ adetailerDenoise: 0 }), /ADetailerの強さは 0.05〜1/)
  assert.throws(() => reloaded.setDraw({ adetailerDenoise: Number.NaN }), /ADetailerの強さ/)
  assert.throws(() => reloaded.setDraw({ adetailer: 'on' }), /オンかオフ/)
  assert.throws(() => reloaded.setDraw({ adetailerModel: ' ' }), /ADetailerのモデルを選んで/)
  reloaded.setDraw({ adetailer: true, adetailerModel: ' face_yolov8s.pt ', adetailerDenoise: 0.35 })
  assert.deepEqual([reloaded.state().settings.draw.adetailerModel, reloaded.state().settings.draw.adetailerDenoise], ['face_yolov8s.pt', 0.35])

  // 起動中のSD WebUIでは、APIで導入とモデルを確かめる
  const state = await reloaded.drawState()
  assert.deepEqual(state.adetailer, { installed: true, models: ['face_yolov8n.pt', 'person_yolov8s-seg.pt'], note: '' })

  const painter = new Painter(path.join(temp, 'draw-adetailer', 'log2'), { comfy: url, webui: url }, [])
  const settings = reloaded.state().settings.draw
  const metadata = (made) => { const file = path.join(folder, `ad-${sent.length}-${comfy.length}.png`); fs.writeFileSync(file, made.data); return readDrawMetadata(file) }
  // 既定でオンなら、公式の alwayson_scripts の形で送り、PNGに記録する
  let made = await painter.draw({ prompt: 'girl' }, settings)
  assert.deepEqual(sent[0].alwayson_scripts, { ADetailer: { args: [true, false, { ad_model: 'face_yolov8s.pt', ad_denoising_strength: 0.35 }] } })
  assert.deepEqual(made.conditions.adetailer, { enabled: true, model: 'face_yolov8s.pt', denoise: 0.35 })
  assert.deepEqual(metadata(made).adetailer, { enabled: true, model: 'face_yolov8s.pt', denoise: 0.35 })
  // 生成ごとの上書き
  made = await painter.draw({ prompt: 'girl', adetailer_model: 'hand_yolov8n.pt', adetailer_denoise: 0.6 }, settings)
  assert.deepEqual(sent[1].alwayson_scripts.ADetailer.args[2], { ad_model: 'hand_yolov8n.pt', ad_denoising_strength: 0.6 })
  // オフなら送らず、オフと記録する
  made = await painter.draw({ prompt: 'girl', adetailer: false }, settings)
  assert.ok(!('alwayson_scripts' in sent[2]))
  assert.deepEqual(metadata(made).adetailer, { enabled: false })
  // 不正値は送る前に断る
  await assert.rejects(painter.draw({ prompt: 'girl', adetailer_denoise: 1.5 }, settings), /ADetailerの強さは 0.05〜1/)
  await assert.rejects(painter.draw({ prompt: 'girl', adetailer: 'on' }, settings), /true か false/)
  await assert.rejects(painter.draw({ prompt: 'girl', adetailer_model: '' }, settings), /モデルの名前/)
  assert.equal(sent.length, 3)

  // ComfyUIで、はっきりオンと言われたときだけ断る。既定のオンは影響しない
  await assert.rejects(painter.draw({ prompt: 'girl', engine: 'comfy', adetailer: true }, settings), /ADetailerはSD WebUIでのみ使えます/)
  assert.equal(comfy.length, 0)
  made = await painter.draw({ prompt: 'girl', engine: 'comfy' }, settings)
  assert.equal(comfy.length, 1)
  assert.ok(!('adetailer' in made.conditions))

  // ADetailerが入っていないSD WebUIには、送る前に分かりやすく断る
  scripts = ['dynamic prompts']
  await assert.rejects(painter.draw({ prompt: 'girl' }, settings), /ADetailerが入っていません/)
  assert.equal(sent.length, 3)
  assert.equal((await reloaded.drawState()).adetailer.installed, false)
  scripts = ['adetailer']

  // AIの道具: change_settings と generate_image、image_models
  reloaded.openFolder(folder)
  const { id } = reloaded.createSession(folder, 'codex')
  const use = async (name, input) => {
    await reloaded.send(id, `道具:${name} ${JSON.stringify(input)}`)
    if (name === 'generate_image') {
      const item = await until(() => reloaded.getSession(id).items.find((x) => x.type === 'approval' && x.status === 'waiting'))
      reloaded.resolveApproval(id, item.id, 'once')
    }
    return (await settled(reloaded, id)).items.at(-1).text
  }
  assert.match(await use('change_settings', { image: { adetailer: false, adetailer_model: 'face_yolov8n.pt', adetailer_denoise: 0.5 } }), /設定を変えました/)
  assert.deepEqual([reloaded.state().settings.draw.adetailer, reloaded.state().settings.draw.adetailerDenoise], [false, 0.5])
  assert.match(await use('image_models', { engine: 'webui' }), /ADetailer（顔補正.*入っています。既定はオフ\n- face_yolov8n\.pt\n- person_yolov8s-seg\.pt/)
  assert.match(await use('generate_image', { prompt: 'girl', path: 'ad-on.png', adetailer: true, adetailer_denoise: 0.25 }), /SD WebUI.*\| ADetailer face_yolov8n\.pt（強さ 0\.25）\n/)
  assert.deepEqual(sent.at(-1).alwayson_scripts.ADetailer.args, [true, false, { ad_model: 'face_yolov8n.pt', ad_denoising_strength: 0.25 }])
  assert.deepEqual(readDrawMetadata(path.join(folder, 'ad-on.png')).adetailer, { enabled: true, model: 'face_yolov8n.pt', denoise: 0.25 })
  assert.match(await use('generate_image', { prompt: 'girl', path: 'ad-off.png' }), /\| ADetailer なし\n/)
  assert.match(await use('generate_image', { prompt: 'girl', path: 'ad-comfy.png', engine: 'comfy', adetailer: true }), /ADetailerはSD WebUIでのみ使えます/)
})

test('画像: 止まっているSD WebUIのADetailerは、フォルダーで確かめる', async () => {
  const { hub, root } = setup('draw-adetailer-folder')
  const webuiFolder = path.join(root, 'stable-diffusion-webui')
  for (const file of [path.join(webuiFolder, 'venv/Scripts/python.exe'), path.join(webuiFolder, 'launch.py'), path.join(webuiFolder, 'models/adetailer/my_face.pt')]) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '', 'utf8')
  }
  hub.setDraw({ webuiFolder })
  let state = await hub.drawState()
  assert.equal(state.adetailer.installed, false)
  assert.match(state.adetailer.note, /ADetailerが入っていません/)
  assert.deepEqual(state.adetailer.models, ['my_face.pt', 'face_yolov8n.pt', 'face_yolov8s.pt', 'hand_yolov8n.pt', 'mediapipe_face_full'])
  fs.mkdirSync(path.join(webuiFolder, 'extensions', 'adetailer'), { recursive: true })
  state = await hub.drawState()
  assert.deepEqual([state.adetailer.installed, state.adetailer.note], [true, ''])
})

// ---------------------------------------------------------------- 任せる範囲

const TRUST_OFF = { services: [], current: false, folders: [], kinds: [], claudeRules: [], skipAll: false }

test('任せる範囲: 既定では任せず、場所・種類・守る場所・規則を見分ける', () => {
  const root = path.join(temp, 'trust-unit'), folder = path.join(root, 'work'), data = path.join(root, 'data')
  fs.mkdirSync(folder, { recursive: true })
  assert.equal(resolveTrust(TRUST_OFF, 'claude', folder, data), null)
  assert.equal(resolveTrust({ ...TRUST_OFF, services: ['codex'], current: true, kinds: ['edit'] }, 'claude', folder, data), null)
  const trust = resolveTrust({ ...TRUST_OFF, services: ['claude'], current: true, kinds: ['edit'] }, 'claude', folder, data)
  assert.ok(trusted(trust, 'edit', ['a.txt', path.join(folder, 'sub', 'b.txt')], folder))
  assert.ok(!trusted(trust, 'read', ['a.txt'], folder), '任せていない種類')
  assert.ok(!trusted(trust, 'edit', [path.join(root, 'x.txt')], folder), '範囲の外')
  assert.ok(!trusted(trust, 'edit', ['a.txt', '..\\x.txt'], folder), '1つでも外なら確かめる')
  for (const x of ['.git/config', '.claude/settings.json', 'sub/.codex/config.toml', '~/x']) assert.ok(!trusted(trust, 'edit', [x], folder), x)
  assert.ok(!trusted(trust, 'edit', [], folder))
  assert.ok(!trusted(null, 'edit', ['a.txt'], folder))
  for (const x of ['Bash(npm run test:*)', 'Bash(npm test)', 'PowerShell(git status)', 'Bash(npm run build *)']) assert.equal(checkRule(x), '', x)
  for (const x of ['Bash', 'Bash(*)', 'Bash(:*)', 'Bash(npm *test)', 'Bash(npm test && rm x)', 'Bash(npm test; curl x)', 'Write(*)', 'Bash(npm $(x))']) assert.ok(checkRule(x), x)
})

test('任せる範囲: 検索は、パターンに書かれた場所も見る', async () => {
  const outside = path.join(temp, 'trust-search-out').replaceAll('\\', '/')
  const good = [['Glob', { pattern: '**/*.{ts,tsx}' }], ['Glob', { pattern: 'src/*.ts', path: 'sub' }], ['Grep', { pattern: '\\.\\./x' }], ['Grep', { pattern: 'x', glob: '*.js' }]]
  const bad = [
    ...[`${outside}/*.txt`, '../*.txt', 'a/../../*', '/x/*', '~/x/*', '{a,../b}/*', '{.,x}./*', '[.][.]/*', '.{,x}./*', `{${outside},x}/*`, '.git/*', 'link/*', undefined].map((pattern) => ['Glob', { pattern }]),
    ['Glob', { pattern: '*', path: outside }], ['Grep', { pattern: 'x', path: outside }], ['Grep', { pattern: 'x', path: '~/x' }], ['Grep', { pattern: 'x', glob: '.claude/**' }],
  ]
  const seen = []
  const { query } = fakeClaude(async function* (first, options) {
    for (const [name, input] of [...good, ...bad]) seen.push([name, input, (await options.canUseTool(name, input, signal)).behavior])
    yield { type: 'result', is_error: false }
  })
  const { hub, folder } = setup('trust-search', query)
  fs.mkdirSync(outside, { recursive: true })
  fs.symlinkSync(path.resolve(outside), path.join(folder, 'link'), 'junction')
  hub.setTrust({ services: ['claude'], kinds: ['read'], current: true })
  const { id } = hub.createSession(folder, 'claude')
  await hub.send(id, '探して')
  for (const _ of bad) hub.resolveApproval(id, (await until(() => hub.getSession(id).items.find((x) => x.type === 'approval' && x.status === 'waiting'))).id, 'no')
  await settled(hub, id)
  assert.deepEqual(seen, [...good.map((x) => [...x, 'allow']), ...bad.map((x) => [...x, 'deny'])])
  assert.equal(searchPlaces('Glob', {}, folder), null)
})

test('任せる範囲: 設定の確かめ、保存、解除', (t) => {
  const { hub, make, folder, root } = setup('trust-settings')
  const extra = path.join(root, 'extra'), testHome = path.join(root, 'home')
  fs.mkdirSync(extra)
  fs.mkdirSync(testHome)
  t.mock.method(os, 'homedir', () => testHome)
  assert.deepEqual(hub.state().settings.trust, TRUST_OFF)
  assert.throws(() => hub.setTrust({ folders: [testHome] }), /ホーム/)
  assert.throws(() => hub.setTrust({ folders: [path.parse(folder).root] }), /ドライブ/)
  assert.throws(() => hub.setTrust({ folders: [path.join(root, 'data')] }), /Orioのデータ/)
  assert.throws(() => hub.setTrust({ folders: ['relative'] }), /ドライブから/)
  assert.throws(() => hub.setTrust({ claudeRules: ['Bash(*)'] }), /広すぎる/)
  assert.throws(() => hub.setTrust({ kinds: ['delete'] }), /操作/)
  assert.throws(() => hub.setTrust({ services: ['other'] }), /AI/)
  hub.setTrust({ services: ['claude'], kinds: ['edit'], current: true, folders: [extra], claudeRules: ['Bash(npm test)'] })
  assert.deepEqual(make().state().settings.trust, { services: ['claude'], kinds: ['edit'], current: true, folders: [extra], claudeRules: ['Bash(npm test)'], skipAll: false })
  hub.clearTrust()
  assert.deepEqual(make().state().settings.trust, TRUST_OFF)
})

test('任せる範囲: Claude は公式の設定で渡し、範囲の中の読み書きだけを確かめない', async () => {
  const seen = []
  const { query, calls } = fakeClaude(async function* (first, options) {
    for (const [name, input] of [['Write', { file_path: 'a.txt', content: 'x' }], ['Write', { file_path: '.git/config', content: 'x' }], ['Bash', { command: 'npm test' }], ['Write', { file_path: 'b.txt' }]]) {
      seen.push((await options.canUseTool(name, input, name === 'Write' && input.file_path === 'b.txt' ? { ...signal, suppressAlwaysAllowRule: true } : signal)).behavior)
    }
    yield { type: 'result', is_error: false }
  })
  const { hub, folder, root } = setup('trust-claude', query)
  const extra = path.join(root, 'extra')
  fs.mkdirSync(extra)
  const { id } = hub.createSession(folder, 'claude')
  const answerAll = async (expected) => {
    for (let i = 0; i < expected; i++) {
      const item = await until(() => hub.getSession(id).items.find((x) => x.type === 'approval' && x.status === 'waiting'))
      hub.resolveApproval(id, item.id, 'no')
    }
  }
  // 既定では今までどおり、すべて確かめ、公式の設定も足さない
  await hub.send(id, 'やって')
  await answerAll(4)
  await settled(hub, id)
  assert.equal(calls[0].additionalDirectories, undefined)
  assert.equal(calls[0].allowedTools, undefined)
  assert.deepEqual(seen.splice(0), ['deny', 'deny', 'deny', 'deny'])

  hub.setTrust({ services: ['claude'], kinds: ['read', 'edit', 'commands'], current: true, folders: [extra], claudeRules: ['Bash(npm test)'] })
  await hub.send(id, 'もう一度')
  // 守る場所、コマンド、安全のための確認の3つだけを確かめる
  await answerAll(3)
  const session = await settled(hub, id)
  assert.deepEqual(calls[1].additionalDirectories, [extra])
  assert.deepEqual(calls[1].allowedTools, ['Bash(npm test)'])
  assert.deepEqual(seen.splice(0), ['allow', 'deny', 'deny', 'deny'])
  const auto = session.items.filter((x) => x.type === 'approval' && x.auto)
  assert.equal(auto.length, 1)
  assert.equal(auto[0].status, 'approved')
  assert.equal(hub.pendingApprovals().length, 0)
  assert.ok(calls.every((x) => x.permissionMode === 'default'))
})

test('任せる範囲: 自動判定は、範囲の中のタスクだけを公式の機能に任せ、Orioの設定は守る', async () => {
  const { query, calls } = fakeClaude(async function* () { yield { type: 'result', is_error: false } })
  const { hub, folder, root } = setup('trust-auto', query)
  const claude = hub.createSession(folder, 'claude').id, codex = hub.createSession(folder, 'codex').id
  const judge = async () => { await hub.send(codex, '判定は'); return (await settled(hub, codex)).items.at(-1).text }
  const go = async () => { await hub.send(claude, 'やって'); await settled(hub, claude); return calls.at(-1) }
  assert.equal((await go()).permissionMode, 'default')
  assert.equal(await judge(), 'なし')

  hub.setTrust({ services: ['claude', 'codex'], kinds: ['auto'], current: true })
  const auto = await go()
  assert.equal(auto.permissionMode, 'auto')
  assert.ok(auto.askWhenAutoModeCannotCheck)
  assert.ok(auto.disallowedTools.some((x) => /^Edit\(\/\/[a-z]\/.*\/trust-auto\/data\/\*\*\)$/.test(x)), String(auto.disallowedTools))
  assert.equal(await judge(), 'auto_review')

  // 作業フォルダーが範囲の外なら任せない
  const extra = path.join(root, 'extra')
  fs.mkdirSync(extra)
  hub.setTrust({ current: false, folders: [extra] })
  assert.equal((await go()).permissionMode, 'default')
  assert.equal(await judge(), 'user')
  for (const x of ['gemini', 'venice']) assert.ok(!resolveTrust({ ...TRUST_OFF, services: [x], kinds: ['auto'], current: true }, x, folder, path.join(root, 'data')).auto)
})

test('任せる範囲: ほかのタスクに立てて頼んだものは、そのまま始めて返事を返す', async () => {
  const { hub, folder } = setup('trust-go')
  const boss = hub.createSession(folder, 'codex').id
  await hub.send(boss, `道具:create_task ${JSON.stringify({ service: 'gemini', title: '調べ', message: 'お願い' })}`)
  const made = await until(() => hub.state().sessions.find((x) => x.title === '調べ'))
  const done = await until(() => { const x = hub.getSession(made.id); return hub.busy === 0 && x.items.length > 1 && x })
  assert.equal(kinds(done), 'user,text')
  assert.equal(done.items.at(-1).text, 'はい')
})

test('Orioの外での変更とコミットを、開いている画面に知らせる', async () => {
  assert.deepEqual(['a.txt', '.git/index', '.git\\refs\\heads\\main', '.git/objects/ab', '.git/index.lock', 'x/node_modules/y'].map(isNoise), [false, false, false, true, true, true])
  const { hub, folder } = setup('watch')
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: folder, stdio: 'ignore' })
  git('init')
  // リポジトリの途中のフォルダーを開いても、コミットに気付く
  const inner = hub.openFolder((fs.mkdirSync(path.join(folder, 'inner')), path.join(folder, 'inner')))
  let count = 0
  hub.listen((event) => { if (event.type === 'files' && event.folder === inner) count++ })
  await hub.changes(inner)
  await new Promise((r) => setTimeout(r, 500))
  fs.writeFileSync(path.join(inner, 'a.txt'), 'x')
  await until(() => count === 1)
  assert.equal((await hub.changes(inner)).files.length, 1)
  await new Promise((r) => setTimeout(r, 1300))
  // 件数を調べること自体では、知らせが出ない（読み直しが止まらなくなるのを防ぐ）
  assert.equal(count, 1)
  git('add', '.')
  git('commit', '-m', 'x')
  await until(() => count >= 2)
  assert.equal((await hub.changes(inner)).files.length, 0)
})

test('任せる範囲: Codex は書き込める場所を足し、範囲の中の変更だけを確かめない', async () => {
  const { hub, folder, root } = setup('trust-codex')
  const extra = path.join(root, 'extra')
  fs.mkdirSync(extra)
  const { id } = hub.createSession(folder, 'codex')
  const last = async () => (await settled(hub, id)).items.at(-1).text
  await hub.send(id, '書ける場所')
  assert.equal(await last(), '[]')
  await hub.send(id, `変更を確認 ${path.join(folder, 'a.txt')}`)
  hub.resolveApproval(id, (await until(() => hub.getSession(id).items.find((x) => x.type === 'approval' && x.status === 'waiting'))).id, 'no')
  assert.equal(await last(), '変更 decline')

  hub.setTrust({ services: ['codex'], kinds: ['edit'], current: true, folders: [extra] })
  await hub.send(id, '書ける場所')
  assert.equal(await last(), JSON.stringify([extra]))
  await hub.send(id, `変更を確認 ${path.join(extra, 'a.txt')}`)
  assert.equal(await last(), '変更 accept')
  // 削除と範囲の外は確かめる
  for (const file of [path.join(folder, 'a.txt消す'), path.join(root, 'out.txt')]) {
    await hub.send(id, `変更を確認 ${file}`)
    hub.resolveApproval(id, (await until(() => hub.getSession(id).items.find((x) => x.type === 'approval' && x.status === 'waiting'))).id, 'no')
    assert.equal(await last(), '変更 decline')
  }
  // 任せていないAIには効かない
  hub.setTrust({ services: ['claude'] })
  await hub.send(id, '書ける場所')
  assert.equal(await last(), '[]')
})

test('任せる範囲: Gemini は作業場所を足し、範囲の中の編集だけを確かめない', async () => {
  const { hub, folder, root } = setup('trust-gemini')
  const extra = path.join(root, 'extra')
  fs.mkdirSync(extra)
  const { id } = hub.createSession(folder, 'gemini')
  const last = async () => (await settled(hub, id)).items.at(-1).text
  await hub.send(id, '作業場所')
  assert.equal(await last(), 'なし')
  await hub.send(id, '編集して: a.txt')
  hub.resolveApproval(id, (await until(() => hub.getSession(id).items.find((x) => x.type === 'approval' && x.status === 'waiting'))).id, 'no')
  assert.equal(await last(), 'deny')

  hub.setTrust({ services: ['gemini'], kinds: ['edit'], current: true, folders: [extra] })
  await hub.send(id, '作業場所')
  assert.equal(await last(), `--add-dir ${extra}`)
  await hub.send(id, '編集して: a.txt')
  assert.equal(await last(), 'allow')
  // 検索は、場所が範囲の中と分かるときだけ確かめない
  hub.setTrust({ kinds: ['read', 'edit'] })
  await hub.send(id, '検索して: sub')
  assert.equal(await last(), 'allow')
  for (const place of ['不明', path.join(root, 'out')]) {
    await hub.send(id, `検索して: ${place}`)
    hub.resolveApproval(id, (await until(() => hub.getSession(id).items.find((x) => x.type === 'approval' && x.status === 'waiting'))).id, 'no')
    assert.equal(await last(), 'deny')
  }
  // コマンドは任せても確かめる
  await hub.send(id, 'コマンド')
  hub.resolveApproval(id, (await until(() => hub.getSession(id).items.find((x) => x.type === 'approval' && x.status === 'waiting'))).id, 'no')
  assert.equal(await last(), 'deny')
})

const gitWithExitGuards = 'git status -s; git add -A; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; git commit -m "日本語メッセージ"; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; git push'

test('任せる範囲: 普段の開発コマンドとGit管理は、知っている形で範囲の中のものだけを通す', () => {
  const root = path.join(temp, 'trust-dev'), folder = path.join(root, 'work'), data = path.join(root, 'data'), out = path.join(root, 'out')
  fs.mkdirSync(path.join(folder, 'sub'), { recursive: true })
  fs.mkdirSync(out, { recursive: true })
  const trust = resolveTrust({ ...TRUST_OFF, services: ['gemini'], current: true, kinds: ['dev'] }, 'gemini', folder, data)
  const ok = (command, cwd = folder) => devCommand(trust, command, cwd, folder)
  for (const x of [
    'git status', 'git status --short', 'git diff', 'git diff --stat HEAD~1', 'git diff --cached -- src/a.ts', 'git log --oneline -n 10', 'git log --format="%h %s" -5',
    'git show HEAD:src/a.ts', 'git branch', 'git branch -a', 'git branch feature/x', 'git rev-parse --abbrev-ref HEAD', 'git add .', 'git add -A', 'git add src/a.ts', 'git add src/*.ts',
    'git commit -m "日本語のメッセージ"', "git commit -am 'fix: x'", 'git push', 'git push -u origin main', 'git pull --ff-only', 'git fetch --prune', 'git switch -c feature/y',
    'git checkout -b z', 'git stash', 'git stash list', 'git config user.name', 'git --no-pager log -3', 'git.exe status',
    'npm test', 'npm run build', 'npm run check', 'npm run test -- test/core.test.mjs', 'node --test test/a.test.mjs', 'node build.mjs', 'tsc --noEmit', 'cargo test --release', 'go test ./...', 'python -m pytest -q tests',
    'Get-ChildItem -Recurse src', 'Get-Content src/a.ts -Tail 20', 'ls -la',
    'exit', 'exit 0', 'exit 1', 'exit $lastexitcode', 'EXIT $LastExitCode',
    // つないだもの
    'git add -A; git commit -m "x"; git push', gitWithExitGuards, 'npm run check && npm test', 'git add . && git commit -m "x" && git push origin main',
    'npm run build; if ($LASTEXITCODE -eq 0) { git add -A; git commit -m "build" } else { echo "失敗" }', 'npm run check\nnpm test', 'if (-not $?) { echo "ng" }',
    'npm test 2>&1 | Select-Object -Last 20', 'git log --oneline | head -n 5', 'Get-Content src/a.ts | Select-String "foo"', `git add "${path.join(folder, 'a.txt')}"`,
  ]) assert.ok(ok(x), x)
  assert.ok(ok('git status', path.join(folder, 'sub')), '範囲の中の別の場所')
  for (const x of [
    // 壊す・書き換えるGitの操作
    'git push --force', 'git push -f', 'git push --force-with-lease', 'git push origin +main', 'git push origin :main', 'git push --delete origin x', 'git push origin main -f',
    'git push ../other main', 'git push https://example.com/x.git main', 'git reset --hard', 'git reset HEAD~1', 'git clean -fd', 'git branch -D x', 'git branch -d x', 'git branch -m a b',
    'git checkout -- a.txt', 'git checkout main', 'git restore a.txt', 'git rebase main', 'git commit --amend -m x', 'git commit --no-verify -m x', 'git -c core.pager=x log',
    'git -C ../other status', 'git config user.name x', 'git config --unset user.name', 'git stash drop', 'git stash clear', 'git tag -d v1', 'git rm a.txt', 'git mv a b', 'git merge --abort',
    'git add ../out.txt', 'git add .git/config', `git add ${out}`, 'git diff --output=x.patch', 'git diff --no-index a b', 'git show HEAD:../x', 'git add -f x', 'git add -- --force x',
    // 消す・外に出る・知らないコマンド
    'rm -rf x', 'del x', 'Remove-Item x', 'npm install', 'npm i x', 'npx tsc', 'node -e "1"', 'node', 'npm run build --prefix ../x', 'npm test -- --script-shell x', 'curl https://example.com',
    'cat ~/.ssh/id_rsa', 'type C:\\Windows\\win.ini', 'Get-Content ..\\secret.txt', 'cd ..', 'cmd /c git status', 'powershell -Command git status', '.\\run.ps1', 'C:\\Git\\git.exe status',
    // 危ないつなぎ方・読み切れない書き方
    'git status; rm -rf x', 'git status && curl http://x', 'git status || del x', 'git status | Set-Content x', 'git status > out.txt', 'git status 2> err.txt', 'git status >> log.txt',
    'git log $(rm x)', 'git commit -m "$(rm x)"', 'git commit -m "`whoami`"', 'git commit -m `whoami`', 'echo $env:USERPROFILE', 'git status & calc', 'git status # x', '& git status',
    'git status`; rm x', 'if (Test-Path x) { git push }', 'git status \\" ; rm -rf x ; \\"', 'git commit -m \u201cx\u201d ; rm y', 'git add *', '{ git status }', '(git status)',
    'git status; (rm x)', 'if ($?) { git status', 'echo "x" | git commit -F -', 'git status\\\nrm x', 'FOO=1 npm test', '',
    // exit は終了コードの決まった形だけを受け付ける
    'exit foo', 'exit -1', 'exit --help', 'exit 1 2', 'exit (1 + 2)', 'exit 1-2', 'exit "1"', "exit '1'", 'exit 1"2"',
    'exit $env:PATH', 'exit $?', 'exit $LASTEXITCODE 1', 'echo $LASTEXITCODE', 'echo hi | exit 1', 'exit 1 | out-string',
    'exit.exe 1', '"exit" 1', 'exit 1 2>&1', 'exit; git rebase main', 'git reset --hard; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }',
  ]) assert.ok(!ok(x), x)
  assert.ok(!ok('git status', out), '作業場所が範囲の外')
  assert.ok(!ok('git status', path.join(folder, '.git')), '作業場所が守る場所')
  assert.ok(!devCommand(resolveTrust({ ...TRUST_OFF, services: ['gemini'], current: true, kinds: ['read', 'edit'] }, 'gemini', folder, data), 'git status', folder, folder), '任せていない')
  assert.ok(!devCommand(null, 'git status', folder, folder))
  assert.ok(!devCommand(trust, { toString: () => 'git status' }, folder, folder))
  for (const x of ['cd ..', 'git status; Set-Location ..', 'pushd x', 'sl x']) assert.ok(movesFolder(x), x)
  for (const x of ['git status', 'npm run cdk', 'git commit -m "abcd"']) assert.ok(!movesFolder(x), x)
})

test('任せる範囲: 普段の開発コマンドの種類を保存し、前の版や壊れた設定は寄せる', () => {
  const { hub, make } = setup('trust-dev-settings')
  hub.setTrust({ services: ['gemini', 'copilot', 'muse'], kinds: ['dev'], current: true })
  assert.deepEqual(make().state().settings.trust.kinds, ['dev'])
  assert.deepEqual(loadTrust({ kinds: ['dev', 'shell', 1], services: ['gemini', 'x'] }).kinds, ['dev'])
  assert.deepEqual(loadTrust({}).kinds, [])
  hub.clearTrust()
  assert.deepEqual(make().state().settings.trust, TRUST_OFF)
})

test('任せる範囲: Gemini は普段の開発コマンドとGit管理だけを確かめずに動かし、記録を残す', async () => {
  const { hub, folder, root } = setup('trust-gemini-dev')
  const outside = path.join(root, 'out')
  fs.mkdirSync(outside)
  const { id } = hub.createSession(folder, 'gemini')
  const last = async () => (await settled(hub, id)).items.at(-1).text
  const refuse = async (text) => {
    await hub.send(id, text)
    const asked = await until(() => hub.getSession(id).items.find((x) => x.type === 'approval' && x.status === 'waiting'))
    hub.resolveApproval(id, asked.id, 'no')
    assert.equal(await last(), 'deny', text)
    return asked
  }
  // 既定では、いつもどおり確かめる
  await refuse('コマンド: git status')

  hub.setTrust({ services: ['gemini'], kinds: ['read', 'edit', 'dev'], current: true })
  for (const command of ['git status', 'git add -A; git commit -m "x"; git push', gitWithExitGuards, 'npm run build; if ($LASTEXITCODE -eq 0) { npm test }']) {
    await hub.send(id, `コマンド: ${command}`)
    assert.equal(await last(), 'allow', command)
    const auto = hub.getSession(id).items.filter((x) => x.type === 'approval' && x.auto).at(-1)
    assert.equal(auto.detail, command)
    assert.equal(auto.status, 'approved')
  }
  // 強制プッシュ、危ないつなぎ方、範囲の外は、任せていても確かめる
  const force = await refuse('コマンド: git push --force')
  assert.ok(force.risk.destructive)
  await refuse('コマンド: git status; rm -rf x')
  await refuse(`コマンド: git status @ ${outside}`)
  await refuse('コマンド: git reset --hard')
  assert.equal(hub.pendingApprovals().length, 0)
})
