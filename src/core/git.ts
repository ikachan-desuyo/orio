import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { GitAction, GitDoing, GitResult } from '../shared.ts'
import { isInside } from './risk.ts'
import { childEnv } from './tools.ts'

const LOCAL = 600_000, NETWORK = 180_000

interface Output { code: number; out: string; error: string }
/** 状態を変える操作に使う。編集の画面や、文字での問い合わせは出さない */
function run(folder: string, args: string[], timeout = LOCAL): Promise<Output> {
  return new Promise((resolve, reject) => {
    execFile('git', ['-c', 'core.fsmonitor=false', ...args], {
      cwd: folder, env: childEnv({ GIT_EDITOR: 'true', GIT_SEQUENCE_EDITOR: 'true', GIT_TERMINAL_PROMPT: '0' }), maxBuffer: 30_000_000, windowsHide: true, timeout,
    }, (error, out, err) => {
      if (error && typeof error.code !== 'number') reject(new Error(error.killed ? '時間がかかりすぎたため、止めました。' : error.message))
      else resolve({ code: (error?.code as number | undefined) ?? 0, out, error: err })
    })
  })
}
const problem = (x: Output) => (x.error.trim() || x.out.trim() || 'Gitの操作が失敗しました。').replace(/^(error|fatal): /gm, '').slice(0, 800)
async function must(folder: string, args: string[], timeout?: number): Promise<string> {
  const result = await run(folder, args, timeout)
  if (result.code) throw new Error(problem(result))
  return result.out
}

export function checkHash(hash: string) { if (typeof hash !== 'string' || !/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(hash)) throw new Error('コミットの番号が正しくありません。') }

/** 途中で止まっている操作 */
export async function doing(folder: string): Promise<GitDoing> {
  const place = (await must(folder, ['rev-parse', '--absolute-git-dir'])).trim()
  const has = (name: string) => fs.access(path.join(place, name)).then(() => true, () => false)
  if (await has('rebase-merge') || await has('rebase-apply')) return 'rebase'
  if (await has('MERGE_HEAD')) return 'merge'
  if (await has('CHERRY_PICK_HEAD')) return 'cherry-pick'
  if (await has('REVERT_HEAD')) return 'revert'
  return ''
}

export const remotes = async (folder: string) => (await must(folder, ['remote'])).split(/\r?\n/).filter(Boolean)

/** 渡された相対パスがフォルダーの中であることを確かめる。リンクで外へ抜ける親や .git の中も断る */
async function safePaths(folder: string, paths: string[]): Promise<string[]> {
  if (!Array.isArray(paths) || !paths.length) throw new Error('対象のファイルを指定してください。')
  const root = path.resolve(folder)
  const rootReal = await fs.realpath(root)
  const out: string[] = []
  for (const raw of paths) {
    if (typeof raw !== 'string' || !raw || raw.includes('\0') || path.isAbsolute(raw) || /^[A-Za-z]:/.test(raw)) {
      throw new Error('フォルダーの外は操作できません。')
    }
    const normalized = raw.replaceAll('\\', '/')
    const segments = normalized.split('/')
    if (segments.some((seg) => !seg || seg === '.' || seg === '..' || seg === '.git')) {
      throw new Error('フォルダーの外は操作できません。')
    }
    const full = path.resolve(root, normalized)
    if (!isInside(root, full) || full === root) throw new Error('フォルダーの外は操作できません。')
    // 存在する一番近い親が、リンクをたどった先でもフォルダーの中にあることを確かめる
    let ancestor = path.dirname(full)
    while (!(await fs.lstat(ancestor).catch(() => null))) {
      const next = path.dirname(ancestor)
      if (next === ancestor) break
      ancestor = next
    }
    const ancestorReal = await fs.realpath(ancestor)
    if (!isInside(rootReal, ancestorReal)) throw new Error('フォルダーの外は操作できません。')
    // ファイル自体が存在し、リンクでない通常の実体なら、それも内側であることを確かめる
    const stat = await fs.lstat(full).catch(() => null)
    if (stat && !stat.isSymbolicLink()) {
      const real = await fs.realpath(full)
      if (!isInside(rootReal, real)) throw new Error('フォルダーの外は操作できません。')
    }
    out.push(normalized)
  }
  return out
}

/** 現在のフォルダー配下の未ステージ状態を分類する */
async function unstagedStatus(folder: string): Promise<{ tracked: Set<string>; untracked: Set<string>; conflict: Set<string> }> {
  const prefix = (await must(folder, ['rev-parse', '--show-prefix'])).trim()
  const local = (name: string) => (name.startsWith(prefix) ? name.slice(prefix.length) : path.posix.relative(prefix, name))
  const parts = (await must(folder, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.'])).split('\0')
  const tracked = new Set<string>(), untracked = new Set<string>(), conflict = new Set<string>()
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]!
    if (!entry) continue
    const code = entry.slice(0, 2)
    const file = local(entry.slice(3))
    if (/[RC]/.test(code)) i++
    if (/U|AA|DD/.test(code)) conflict.add(file)
    else if (code === '??') untracked.add(file)
    else if (code[1] && code[1] !== ' ') tracked.add(file)
  }
  return { tracked, untracked, conflict }
}

/** 未追跡ファイルをフォルダー内検証のうえで安全に削除する */
async function removeUntracked(folder: string, relative: string) {
  const [safe] = await safePaths(folder, [relative])
  const full = path.resolve(folder, safe!)
  const stat = await fs.lstat(full).catch(() => null)
  if (!stat) return
  if (stat.isDirectory()) throw new Error(`フォルダーは削除できません: ${safe}`)
  await fs.unlink(full)
}

/** 作業中のファイルを変えない操作。AIが動いている間にしてもよい */
const QUIET = new Set<GitAction['do']>(['branch', 'renameBranch', 'deleteBranch', 'deleteRemoteBranch', 'tag', 'deleteTag', 'pushTag', 'push', 'fetch', 'stashDrop'])
export const touchesFiles = (action: GitAction) => !QUIET.has(action.do) || (action.do === 'branch' && action.checkout)

/** 履歴の画面からの操作。名前や番号は、Gitの指定（-で始まるもの）と取り違えないように、先に確かめる */
export async function act(folder: string, action: GitAction): Promise<GitResult> {
  const name = async (value: string, kind: 'heads' | 'tags' = 'heads') => {
    if (typeof value !== 'string' || value.startsWith('-') || value === 'HEAD' || (await run(folder, ['check-ref-format', `refs/${kind}/${value}`])).code) throw new Error(`この名前は使えません: ${value}`)
    return value
  }
  const remote = async (value: string) => { if (!(await remotes(folder)).includes(value)) throw new Error(`リモートが見つかりません: ${value}`); return value }
  /** origin/main を origin と main に分ける。リモートの名前に / が入ることもある */
  const split = async (value: string) => {
    const found = (await remotes(folder)).filter((x) => value.startsWith(`${x}/`)).sort((a, b) => b.length - a.length)[0]
    if (!found) throw new Error(`リモートのブランチが見つかりません: ${value}`)
    return { remote: found, branch: await name(value.slice(found.length + 1)) }
  }
  const target = async (x: { kind: 'branch' | 'remote' | 'commit'; name: string }) => {
    if (x.kind === 'commit') { checkHash(x.name); return x.name }
    return `refs/${x.kind === 'branch' ? 'heads' : 'remotes'}/${await name(x.name)}`
  }
  const stash = async (hash: string) => {
    checkHash(hash)
    const at = (await must(folder, ['stash', 'list', '--format=%H'])).split(/\r?\n/).indexOf(hash)
    if (at < 0) throw new Error('この退避は、もうありません。')
    return `stash@{${at}}`
  }
  const parents = async (hash: string) => { checkHash(hash); return (await must(folder, ['log', '-1', '--format=%P', hash, '--'])).trim().split(' ').filter(Boolean) }
  /** 重なる変更で止まることのある操作 */
  const may = async (args: string[], timeout?: number): Promise<GitResult> => {
    const before = await doing(folder)
    if (before) throw new Error('途中で止まっている操作があります。先に「続ける」か「取りやめる」を選んでください。')
    const result = await run(folder, args, timeout)
    if (!result.code) return { note: '' }
    if (await doing(folder)) return { note: '同じ場所への変更が重なったか、確認が必要なため、途中で止まりました。' }
    throw new Error(problem(result))
  }

  switch (action.do) {
    case 'fetch': await must(folder, ['fetch', '--all'], NETWORK); break
    case 'stage': {
      if (action.paths === 'all') await must(folder, ['add', '-A', '--', '.'])
      else {
        const list = await safePaths(folder, action.paths)
        await must(folder, ['add', '-A', '--', ...list])
      }
      break
    }
    case 'unstage': {
      const hasHead = !(await run(folder, ['rev-parse', '--verify', '--quiet', 'HEAD'])).code
      if (action.paths === 'all') {
        await must(folder, hasHead ? ['reset', 'HEAD', '--', '.'] : ['rm', '--cached', '-f', '-r', '--ignore-unmatch', '--', '.'])
      } else {
        const list = await safePaths(folder, action.paths)
        await must(folder, hasHead ? ['reset', 'HEAD', '--', ...list] : ['rm', '--cached', '-f', '-r', '--ignore-unmatch', '--', ...list])
      }
      break
    }
    case 'discard': {
      const state = await unstagedStatus(folder)
      if (action.paths === 'all') {
        const tracked = [...state.tracked]
        const untracked = [...state.untracked]
        if (tracked.length) await must(folder, ['checkout', '--', ...tracked])
        for (const file of untracked) await removeUntracked(folder, file)
      } else {
        const list = await safePaths(folder, action.paths)
        const tracked: string[] = [], untracked: string[] = []
        for (const file of list) {
          if (state.conflict.has(file)) throw new Error(`変更の重なりがあるファイルは破棄できません: ${file}`)
          if (state.untracked.has(file)) untracked.push(file)
          else if (state.tracked.has(file) || !(await run(folder, ['ls-files', '--error-unmatch', '--', file])).code) tracked.push(file)
          else throw new Error(`対象のファイルが見つかりません: ${file}`)
        }
        if (tracked.length) await must(folder, ['checkout', '--', ...tracked])
        for (const file of untracked) await removeUntracked(folder, file)
      }
      break
    }
    case 'commit': {
      if (typeof action.message !== 'string' || !action.message.trim()) throw new Error('コミットメッセージを入力してください。')
      if (await doing(folder)) throw new Error('途中で止まっている操作があります。先に「続ける」か「取りやめる」を選んでください。')
      const message = action.message.replace(/\r\n/g, '\n').trim()
      if (action.stageAll) await must(folder, ['add', '-A', '--', '.'])
      const stagedOut = await must(folder, ['diff', '--cached', '--name-only', '-z'])
      if (!stagedOut.split('\0').some(Boolean)) {
        throw new Error(action.stageAll ? 'コミットする変更がありません。' : 'ステージ済みの変更がありません。先にファイルをステージしてください。')
      }
      await must(folder, ['commit', '-m', message])
      break
    }
    case 'sync': {
      if (await doing(folder)) throw new Error('途中で止まっている操作があります。先に「続ける」か「取りやめる」を選んでください。')
      const current = (await must(folder, ['branch', '--show-current'])).trim()
      if (!current) throw new Error('ブランチに切り替えてから同期してください。')
      const up = (await run(folder, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'])).out.trim()
      if (up) {
        const x = await split(up)
        const pulled = await may(['pull', '--no-rebase', '--no-edit', x.remote, x.branch], NETWORK)
        if (pulled.note) return pulled
        await must(folder, ['push', x.remote, `refs/heads/${current}:refs/heads/${x.branch}`], NETWORK)
      } else {
        const hasHead = !(await run(folder, ['rev-parse', '--verify', '--quiet', 'HEAD'])).code
        if (!hasHead) throw new Error('まだコミットがありません。先にコミットしてください。')
        const list = await remotes(folder)
        if (!list.length) throw new Error('リモートが設定されていません。')
        const targetRemote = action.remote ? await remote(action.remote) : list.includes('origin') ? 'origin' : list[0]!
        await must(folder, ['push', '--set-upstream', targetRemote, `refs/heads/${current}:refs/heads/${current}`], NETWORK)
      }
      break
    }
    case 'checkout': await must(folder, ['switch', '--no-guess', await name(action.name)]); break
    case 'checkoutRemote': await split(action.name); await must(folder, ['switch', '-c', await name(action.as), '--track', `refs/remotes/${action.name}`]); break
    case 'detach': checkHash(action.hash); await must(folder, ['switch', '--detach', action.hash]); break
    case 'branch':
      checkHash(action.hash)
      await must(folder, action.checkout ? ['switch', '-c', await name(action.name), action.hash] : ['branch', '--no-track', await name(action.name), action.hash])
      break
    case 'renameBranch': await must(folder, ['branch', '-m', await name(action.name), await name(action.to)]); break
    case 'deleteBranch': await must(folder, ['branch', action.force ? '-D' : '-d', await name(action.name)]); break
    case 'deleteRemoteBranch': { const x = await split(action.name); await must(folder, ['push', x.remote, '--delete', `refs/heads/${x.branch}`], NETWORK); break }
    case 'merge': {
      const { kind, name: label } = action.target, from = await target(action.target)
      const now = (await must(folder, ['branch', '--show-current'])).trim()
      const said = `Merge ${{ branch: 'branch', remote: 'remote-tracking branch', commit: 'commit' }[kind]} '${label}'${now && !['main', 'master'].includes(now) ? ` into ${now}` : ''}`
      return may(['merge', '-m', said, ...(action.noFf ? ['--no-ff'] : []), from])
    }
    case 'rebase': return may(['rebase', await target(action.target)])
    case 'tag':
      checkHash(action.hash)
      await must(folder, ['tag', ...(action.message.trim() ? ['-a', '-m', action.message] : []), await name(action.name, 'tags'), action.hash])
      break
    case 'deleteTag': await must(folder, ['tag', '-d', await name(action.name, 'tags')]); break
    case 'pushTag': await must(folder, ['push', await remote(action.remote), `refs/tags/${await name(action.name, 'tags')}`], NETWORK); break
    case 'push': {
      const branch = await name(action.name)
      await must(folder, ['push', '--set-upstream', ...(action.force ? ['--force-with-lease'] : []), await remote(action.remote), `refs/heads/${branch}:refs/heads/${branch}`], NETWORK)
      break
    }
    case 'pull': { const x = await split(action.name); return may(['pull', '--no-rebase', '--no-edit', x.remote, x.branch], NETWORK) }
    // 合流のコミットは、1つ目の親から見た変更を使う
    case 'cherryPick': return may(['cherry-pick', ...((await parents(action.hash)).length > 1 ? ['-m', '1'] : []), action.hash])
    case 'revert': return may(['revert', '--no-edit', ...((await parents(action.hash)).length > 1 ? ['-m', '1'] : []), action.hash])
    case 'drop': {
      const above = await parents(action.hash)
      if (above.length !== 1) throw new Error('最初のコミットと合流のコミットは、取り除けません。')
      if ((await run(folder, ['merge-base', '--is-ancestor', action.hash, 'HEAD'])).code) throw new Error('今のブランチに入っていないコミットは、取り除けません。')
      if ((await must(folder, ['rev-list', '--merges', '--max-count=1', `${action.hash}..HEAD`])).trim()) throw new Error('このコミットより新しい所に合流があるため、取り除けません。')
      return may(['rebase', '--onto', above[0]!, action.hash])
    }
    case 'reset':
      checkHash(action.hash)
      if (!['soft', 'mixed', 'hard'].includes(action.mode)) throw new Error('戻し方が正しくありません。')
      await must(folder, ['reset', `--${action.mode}`, action.hash, '--'])
      break
    case 'stash': {
      const out = await must(folder, ['stash', 'push', ...(action.untracked ? ['--include-untracked'] : []), ...(action.message.trim() ? ['-m', action.message] : [])])
      if (/No local changes/i.test(out)) throw new Error('退避する変更がありません。')
      break
    }
    case 'stashApply': await must(folder, ['stash', 'apply', await stash(action.hash)]); break
    case 'stashPop': await must(folder, ['stash', 'pop', await stash(action.hash)]); break
    case 'stashDrop': await must(folder, ['stash', 'drop', await stash(action.hash)]); break
    case 'stashBranch': await must(folder, ['stash', 'branch', await name(action.name), await stash(action.hash)]); break
    case 'abort': {
      const now = await doing(folder)
      if (!now) throw new Error('途中で止まっている操作はありません。')
      await must(folder, [now, '--abort'])
      break
    }
    case 'continue': {
      const now = await doing(folder)
      if (!now) throw new Error('途中で止まっている操作はありません。')
      const top = (await must(folder, ['rev-parse', '--show-toplevel'])).trim()
      const open = (await must(top, ['diff', '--name-only', '--diff-filter=U', '-z'])).split('\0').filter(Boolean)
      const left: string[] = []
      for (const file of open) if (/^(<{7}|>{7})( |$)/m.test(await fs.readFile(path.join(top, file), 'utf8').catch(() => ''))) left.push(file)
      if (left.length) throw new Error(`まだ重なりが残っています: ${left.join('、')}`)
      if (open.length) await must(top, ['add', '-A', '--', ...open])
      const result = await run(folder, now === 'merge' ? ['commit', '--no-edit'] : [now, '--continue'])
      if (!result.code) break
      if (now === 'rebase' && (await must(folder, ['ls-files', '--unmerged'])).trim()) return { note: '次のコミットでも変更が重なったため、また止まりました。' }
      throw new Error(problem(result))
    }
    default: throw new Error('対応していない操作です。')
  }
  return { note: '' }
}
