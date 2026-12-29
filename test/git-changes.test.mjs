import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { CodexAdapter, GeminiAdapter, Hub, Painter, PhoneServer } from '../dist/core.mjs'

const temp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'orio-git-changes-')))
const hubs = []
after(async () => {
  for (const hub of hubs) hub.close()
  await fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
})

function setup(name) {
  const root = path.join(temp, name)
  const folder = path.join(root, 'work')
  fs.mkdirSync(folder, { recursive: true })
  const hub = new Hub(path.join(root, 'data'), {
    codex: new CodexAdapter(() => ({ file: process.execPath, args: [path.resolve('test/fake-codex.mjs')] }), 300),
    gemini: new GeminiAdapter(() => ({ file: process.execPath, args: [path.resolve('test/fake-gemini.mjs')] }), 300),
  }, () => 'x', new Painter(path.join(root, 'draw'), { comfy: 'http://127.0.0.1:9', webui: 'http://127.0.0.1:9' }, []))
  hubs.push(hub)
  return { hub, folder, root }
}

function initRepo(cwd) {
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 't')
  git('config', 'user.email', 't@example.com')
  git('config', 'commit.gpgsign', 'false')
  git('config', 'core.autocrlf', 'false')
  return git
}

async function until(check) {
  for (let i = 0; i < 300; i++) {
    const value = check()
    if (value) return value
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error('時間切れ')
}

test('初回コミット前: changes・diff・stage・unstage・commit が安全に動く', async () => {
  const { hub, folder } = setup('unborn')
  const git = initRepo(folder)
  hub.openFolder(folder)

  // コミットが1つも無くてもブランチ名が取れ、ahead/behind は 0
  let ch = await hub.changes(folder)
  assert.equal(ch.branch, 'main')
  assert.equal(ch.head, '')
  assert.equal(ch.upstream, '')
  assert.equal(ch.ahead, 0)
  assert.equal(ch.behind, 0)
  assert.deepEqual([ch.files.length, ch.staged.length, ch.unstaged.length, ch.conflict.length], [0, 0, 0, 0])

  // 未追跡ファイルの作成 → unstaged に出る
  fs.writeFileSync(path.join(folder, 'first.txt'), 'line1\nline2\n')
  fs.writeFileSync(path.join(folder, 'second.txt'), 'hello\n')
  ch = await hub.changes(folder)
  assert.deepEqual(ch.unstaged.map((x) => [x.path, x.state, x.untracked, x.added, x.removed]), [
    ['first.txt', 'added', true, 2, 0],
    ['second.txt', 'added', true, 1, 0],
  ])
  assert.deepEqual(await hub.diff(folder, 'first.txt', undefined, undefined, 'unstaged'), { before: '', after: 'line1\nline2\n', note: '' })

  // 単体ステージ → staged に移動し、staged 差分が見える
  await hub.git(folder, { do: 'stage', paths: ['first.txt'] })
  ch = await hub.changes(folder)
  assert.deepEqual(ch.staged.map((x) => [x.path, x.state, x.added, x.removed]), [['first.txt', 'added', 2, 0]])
  assert.deepEqual(ch.unstaged.map((x) => x.path), ['second.txt'])
  assert.deepEqual(await hub.diff(folder, 'first.txt', undefined, undefined, 'staged'), { before: '', after: 'line1\nline2\n', note: '' })

  // ステージしたファイルをさらに編集（AM状態）→ 両方に出る
  fs.writeFileSync(path.join(folder, 'first.txt'), 'line1\nline2\nline3\n')
  ch = await hub.changes(folder)
  assert.deepEqual(ch.staged.map((x) => x.path), ['first.txt'])
  assert.deepEqual(ch.unstaged.map((x) => x.path).sort(), ['first.txt', 'second.txt'])
  assert.deepEqual(await hub.diff(folder, 'first.txt', undefined, undefined, 'staged'), { before: '', after: 'line1\nline2\n', note: '' })
  assert.deepEqual(await hub.diff(folder, 'first.txt', undefined, undefined, 'unstaged'), { before: 'line1\nline2\n', after: 'line1\nline2\nline3\n', note: '' })

  // 初回コミット前（HEAD無し）の単体 unstage と全 unstage
  await hub.git(folder, { do: 'unstage', paths: ['first.txt'] })
  ch = await hub.changes(folder)
  assert.equal(ch.staged.length, 0)
  assert.deepEqual(ch.unstaged.map((x) => x.path).sort(), ['first.txt', 'second.txt'])

  await hub.git(folder, { do: 'stage', paths: 'all' })
  assert.equal((await hub.changes(folder)).staged.length, 2)
  await hub.git(folder, { do: 'unstage', paths: 'all' })
  assert.equal((await hub.changes(folder)).staged.length, 0)

  // 初回コミット
  await hub.git(folder, { do: 'stage', paths: ['first.txt'] })
  await hub.git(folder, { do: 'commit', message: '初回コミット\n\n詳細メモ' })
  assert.equal(git('log', '-1', '--format=%B').trim(), '初回コミット\n\n詳細メモ')
  ch = await hub.changes(folder)
  assert.ok(ch.head.length >= 7)
  assert.equal(ch.staged.length, 0)
  assert.deepEqual(ch.unstaged.map((x) => x.path), ['second.txt'])
})

test('changes と diff: MM（両方変更）・削除・改名・未追跡・ステージ済み差分と未ステージ差分', async () => {
  const { hub, folder } = setup('states')
  const git = initRepo(folder)
  hub.openFolder(folder)

  const write = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true })
    fs.writeFileSync(path.join(folder, name), text)
  }
  write('both.txt', 'base\n')
  write('del.txt', 'gone\n')
  write('old.txt', '同じ内容の長い行\n'.repeat(5))
  write('-dash.txt', 'dash0\n')
  git('add', '.')
  git('commit', '-qm', 'base')

  // MM: ステージに "staged\n"、作業ツリーに "work\n"
  write('both.txt', 'staged\n')
  await hub.git(folder, { do: 'stage', paths: ['both.txt'] })
  write('both.txt', 'work\n')

  // 削除（未ステージ）
  fs.rmSync(path.join(folder, 'del.txt'))

  // 改名（ステージ済み）
  git('mv', 'old.txt', 'new.txt')

  // 未追跡
  write('sub/untracked.txt', 'u1\nu2\n')

  // オプション風のファイル名も -- 経由で安全にステージできる
  write('-dash.txt', 'dash1\n')
  await hub.git(folder, { do: 'stage', paths: ['-dash.txt'] })

  const ch = await hub.changes(folder)
  // 後方互換の files には重複なし
  assert.equal(ch.files.filter((x) => x.path === 'both.txt').length, 1)
  assert.deepEqual(ch.staged.map((x) => [x.path, x.state, x.from]).sort(), [
    ['-dash.txt', 'changed', undefined],
    ['both.txt', 'changed', undefined],
    ['new.txt', 'renamed', 'old.txt'],
  ])
  assert.deepEqual(ch.unstaged.map((x) => [x.path, x.state, !!x.untracked]).sort(), [
    ['both.txt', 'changed', false],
    ['del.txt', 'deleted', false],
    ['sub/untracked.txt', 'added', true],
  ])

  // diff: staged と unstaged と head のそれぞれが正しい
  assert.deepEqual(await hub.diff(folder, 'both.txt', undefined, undefined, 'staged'), { before: 'base\n', after: 'staged\n', note: '' })
  assert.deepEqual(await hub.diff(folder, 'both.txt', undefined, undefined, 'unstaged'), { before: 'staged\n', after: 'work\n', note: '' })
  assert.deepEqual(await hub.diff(folder, 'both.txt'), { before: 'base\n', after: 'work\n', note: '' })
  assert.deepEqual(await hub.diff(folder, 'del.txt', undefined, undefined, 'unstaged'), { before: 'gone\n', after: '', note: '' })
  assert.deepEqual(await hub.diff(folder, 'sub/untracked.txt', undefined, undefined, 'unstaged'), { before: '', after: 'u1\nu2\n', note: '' })
  assert.match((await hub.diff(folder, 'new.txt', 'old.txt', undefined, 'staged')).note, /差分はありません/)

  // 改名ファイルの単体 unstage（from も一緒に渡して元に戻る）
  await hub.git(folder, { do: 'unstage', paths: ['new.txt', 'old.txt'] })
  assert.ok(!(await hub.changes(folder)).staged.some((x) => x.path === 'new.txt'))
})

test('discard と commit: 追跡済み復元・MM保持・未追跡削除・パストラバーサル拒否・コミット条件', async () => {
  const { hub, folder, root } = setup('discard-commit')
  const git = initRepo(folder)
  hub.openFolder(folder)

  const write = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true })
    fs.writeFileSync(path.join(folder, name), text)
  }
  write('a.txt', 'v1\n')
  write('b.txt', 'b1\n')
  git('add', '.')
  git('commit', '-qm', 'init')

  // MM 状態で未ステージ分だけ discard → ステージ済み（v2）に復元され、ステージ済みは残る
  write('a.txt', 'v2\n')
  await hub.git(folder, { do: 'stage', paths: ['a.txt'] })
  write('a.txt', 'v3\n')
  await hub.git(folder, { do: 'discard', paths: ['a.txt'] })
  assert.equal(fs.readFileSync(path.join(folder, 'a.txt'), 'utf8'), 'v2\n')
  let ch = await hub.changes(folder)
  assert.deepEqual(ch.staged.map((x) => x.path), ['a.txt'])
  assert.equal(ch.unstaged.length, 0)

  // 未追跡ファイルの単体 discard → 削除される
  write('temp.txt', 'hello\n')
  await hub.git(folder, { do: 'discard', paths: ['temp.txt'] })
  assert.equal(fs.existsSync(path.join(folder, 'temp.txt')), false)

  // 一括 discard（追跡済み復元＋未追跡削除、ステージ済みは保持）
  write('b.txt', 'b2\n')
  write('sub/new.txt', 'n\n')
  await hub.git(folder, { do: 'discard', paths: 'all' })
  assert.equal(fs.readFileSync(path.join(folder, 'b.txt'), 'utf8'), 'b1\n')
  assert.equal(fs.existsSync(path.join(folder, 'sub/new.txt')), false)
  assert.deepEqual((await hub.changes(folder)).staged.map((x) => x.path), ['a.txt'])

  // パストラバーサル・フォルダー外・.git・ジャンクション経由の外抜けをすべて拒否
  fs.writeFileSync(path.join(root, 'outside.txt'), 'secret\n')
  fs.symlinkSync(root, path.join(folder, 'escape'), 'junction')
  for (const bad of ['../outside.txt', 'sub/../../outside.txt', path.join(root, 'outside.txt'), '.git/config', 'escape/outside.txt', '']) {
    for (const op of ['stage', 'unstage', 'discard']) {
      await assert.rejects(hub.git(folder, { do: op, paths: [bad] }), /外は操作できません/, `${op} ${bad}`)
    }
  }
  assert.equal(fs.readFileSync(path.join(root, 'outside.txt'), 'utf8'), 'secret\n')
  fs.unlinkSync(path.join(folder, 'escape'))

  // 空・空白のみのコミットメッセージは拒否
  for (const badMsg of ['', '   \n\t  ']) {
    await assert.rejects(hub.git(folder, { do: 'commit', message: badMsg }), /メッセージ/)
  }

  // ステージ済みのみコミット（未ステージの b.txt は含まれない）
  write('b.txt', 'b-unstaged\n')
  await hub.git(folder, { do: 'commit', message: 'aだけコミット' })
  assert.equal(git('show', '--name-only', '--format=', 'HEAD').trim(), 'a.txt')
  ch = await hub.changes(folder)
  assert.equal(ch.staged.length, 0)
  assert.deepEqual(ch.unstaged.map((x) => x.path), ['b.txt'])

  // ステージが空で stageAll なしなら拒否
  await assert.rejects(hub.git(folder, { do: 'commit', message: '空ステージ' }), /ステージ済みの変更がありません/)

  // stageAll: true で未ステージの変更をすべてステージしてコミット
  write('c.txt', 'c1\n')
  await hub.git(folder, { do: 'commit', message: 'すべてコミット', stageAll: true })
  assert.deepEqual(git('show', '--name-only', '--format=', 'HEAD').trim().split(/\r?\n/).sort(), ['b.txt', 'c.txt'])
  ch = await hub.changes(folder)
  assert.equal(ch.files.length, 0)
})

test('ブランチ・ahead/behind・sync（初回プッシュと同期）・detached HEAD・競合', async () => {
  const { hub, folder, root } = setup('remote-sync')
  const git = initRepo(folder)
  const bare = path.join(root, 'remote.git')
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare])
  git('remote', 'add', 'origin', bare)
  hub.openFolder(folder)

  fs.writeFileSync(path.join(folder, 'a.txt'), '1\n')
  await hub.git(folder, { do: 'commit', message: 'first', stageAll: true })

  // upstream 未設定時の初回 sync で upstream が設定されてプッシュされる
  let ch = await hub.changes(folder)
  assert.deepEqual([ch.branch, ch.upstream, ch.ahead, ch.behind], ['main', '', 0, 0])
  assert.deepEqual(ch.remotes, ['origin'])
  await hub.git(folder, { do: 'sync' })
  ch = await hub.changes(folder)
  assert.deepEqual([ch.branch, ch.upstream, ch.ahead, ch.behind], ['main', 'origin/main', 0, 0])

  // ローカルで1コミット進む → ahead = 1
  fs.writeFileSync(path.join(folder, 'a.txt'), '2\n')
  await hub.git(folder, { do: 'commit', message: 'local', stageAll: true })
  assert.equal((await hub.changes(folder)).ahead, 1)

  // 別クローンからリモートへ1コミット進める → fetch 後に behind = 1, ahead = 1
  const other = path.join(root, 'other')
  execFileSync('git', ['clone', '-q', bare, other])
  execFileSync('git', ['config', 'user.name', 'o'], { cwd: other })
  execFileSync('git', ['config', 'user.email', 'o@example.com'], { cwd: other })
  execFileSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: other })
  fs.writeFileSync(path.join(other, 'remote.txt'), 'r\n')
  execFileSync('git', ['add', '.'], { cwd: other })
  execFileSync('git', ['commit', '-qm', 'remote commit'], { cwd: other })
  execFileSync('git', ['push', '-q', 'origin', 'main'], { cwd: other })

  await hub.git(folder, { do: 'fetch' })
  ch = await hub.changes(folder)
  assert.deepEqual([ch.ahead, ch.behind], [1, 1])

  // sync で pull → push が完了し ahead/behind が 0 になる
  await hub.git(folder, { do: 'sync' })
  ch = await hub.changes(folder)
  assert.deepEqual([ch.ahead, ch.behind], [0, 0])
  assert.equal(fs.existsSync(path.join(folder, 'remote.txt')), true)

  // detached HEAD でも安全に changes が返る
  const tip = git('rev-parse', 'HEAD')
  await hub.git(folder, { do: 'detach', hash: tip })
  ch = await hub.changes(folder)
  assert.equal(ch.branch, '')
  assert.ok(ch.head.length >= 7)
  await assert.rejects(hub.git(folder, { do: 'sync' }), /ブランチに切り替えて/)

  // 競合と途中停止中の操作（doing）も changes に出る
  await hub.git(folder, { do: 'checkout', name: 'main' })
  await hub.git(folder, { do: 'branch', name: 'side', hash: tip, checkout: true })
  fs.writeFileSync(path.join(folder, 'a.txt'), 'side\n')
  await hub.git(folder, { do: 'commit', message: 'side', stageAll: true })
  await hub.git(folder, { do: 'checkout', name: 'main' })
  fs.writeFileSync(path.join(folder, 'a.txt'), 'main-edit\n')
  await hub.git(folder, { do: 'commit', message: 'main-edit', stageAll: true })
  const merged = await hub.git(folder, { do: 'merge', target: { kind: 'branch', name: 'side' }, noFf: true })
  assert.match(merged.note, /止まりました/)
  ch = await hub.changes(folder)
  assert.equal(ch.doing, 'merge')
  assert.deepEqual(ch.conflict.map((x) => x.path), ['a.txt'])
  await assert.rejects(hub.git(folder, { do: 'commit', message: 'blocked' }), /途中で止まって/)
  await hub.git(folder, { do: 'abort' })
  assert.equal((await hub.changes(folder)).doing, '')
})

test('排他制御とスマホ制限: AI作業中は変更系Git操作を拒否、スマホAPIはgitを拒否しchanges/diffのみ許可', async () => {
  const { hub, folder, root } = setup('guards')
  const git = initRepo(folder)
  const bare = path.join(root, 'remote.git')
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare])
  git('remote', 'add', 'origin', bare)
  hub.openFolder(folder)

  fs.writeFileSync(path.join(folder, 'a.txt'), '1\n')
  await hub.git(folder, { do: 'commit', message: 'init', stageAll: true })
  await hub.git(folder, { do: 'push', name: 'main', remote: 'origin', force: false })
  fs.writeFileSync(path.join(folder, 'a.txt'), '2\n')

  // AIタスク作業中は stage/unstage/discard/commit/sync が拒否され、fetch/push は通る
  const { id } = hub.createSession(folder, 'gemini')
  await hub.send(id, '終わらない')
  await until(() => hub.getSession(id).activity === '考えています')
  for (const action of [
    { do: 'stage', paths: ['a.txt'] },
    { do: 'unstage', paths: 'all' },
    { do: 'discard', paths: ['a.txt'] },
    { do: 'commit', message: 'x', stageAll: true },
    { do: 'sync' },
  ]) {
    await assert.rejects(hub.git(folder, action), /作業中/, action.do)
  }
  await hub.git(folder, { do: 'fetch' })
  await hub.git(folder, { do: 'push', name: 'main', remote: 'origin', force: false })
  await hub.stop(id)

  // 停止後は操作できる
  await hub.git(folder, { do: 'stage', paths: ['a.txt'] })

  // スマホ API からは git が拒否され、changes / diff は閲覧できる
  const server = new PhoneServer(path.join(root, 'data'), hub, path.resolve('dist/ui'), 18781)
  await assert.rejects(server.call('git', [folder, { do: 'stage', paths: 'all' }]), /スマホからはできない/)
  await assert.rejects(server.call('git', [folder, { do: 'commit', message: 'x' }]), /スマホからはできない/)
  await assert.rejects(server.call('git', [folder, { do: 'discard', paths: 'all' }]), /スマホからはできない/)
  await assert.rejects(server.call('git', [folder, { do: 'sync' }]), /スマホからはできない/)
  const phoneChanges = await server.call('changes', [folder])
  assert.equal(phoneChanges.staged.length, 1)
  const phoneDiff = await server.call('diff', [folder, 'a.txt', undefined, undefined, 'staged'])
  assert.deepEqual(phoneDiff, { before: '1\n', after: '2\n', note: '' })
})
