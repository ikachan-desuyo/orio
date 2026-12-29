import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileImageMime } from '../file-images.mts'
import { emptyChanges, type Changes, type Commit, type CommitDetail, type CommitFile, type CommitRef, type DiffScope, type FileDiff, type FileView, type History, type SearchResult } from '../shared.ts'
import { checkHash, doing, remotes } from './git.ts'
import { isInside } from './risk.ts'
import { childEnv } from './tools.ts'

const MAX_TEXT = 2_000_000
const MAX_IMAGE = 15_000_000
/** スマホからダウンロードできるファイルの上限 */
export const MAX_DOWNLOAD = 500_000_000
const MAX_CHANGES = 500
/** まだGitが知らないファイルの行数を数えるときの上限 */
const MAX_COUNT_FILES = 200, MAX_COUNT_SIZE = 1_000_000
/** 一覧と検索で見せない場所 */
export const HIDDEN = new Set(['.git', 'node_modules', '__pycache__', '.venv'])
const MAX_FILES = 20_000
const MAX_HITS = 500
const SEARCH_TIME = 10_000
const MAX_COMMITS = 10_000

export class DownloadError extends Error {
  constructor(readonly code: number, message: string) { super(message) }
}

/** 名前の見た目だけでなく、リンクをたどった先もフォルダーの中かを確かめる */
export async function locate(folder: string, relative: string): Promise<string> {
  const full = path.resolve(folder, relative)
  if (!isInside(folder, full)) throw new Error('フォルダーの外は表示できません。')
  let real: string
  try { real = await fs.realpath(full) } catch { throw new Error(`ファイルが見つかりません: ${relative}`) }
  if (!isInside(await fs.realpath(folder), real)) throw new Error('フォルダーの外は表示できません。')
  return real
}

/** ダウンロードするファイルの場所と大きさを確かめる。フォルダーの外、リンクで外へ抜ける先、フォルダー自体、大きすぎるものは断る */
export async function resolveDownload(folder: string, relative: string, maxSize = MAX_DOWNLOAD): Promise<{ file: string; name: string; size: number }> {
  if (typeof relative !== 'string' || !relative || relative.includes('\0') || /[\\/]$/.test(relative)) {
    throw new DownloadError(400, 'ファイルの指定が正しくありません。')
  }
  const full = path.resolve(folder, relative)
  if (!isInside(folder, full)) throw new DownloadError(403, 'フォルダーの外はダウンロードできません。')
  if (path.isAbsolute(relative) || /^[A-Za-z]:/.test(relative)) throw new DownloadError(400, 'ファイルの指定が正しくありません。')
  let real: string
  try { real = await fs.realpath(full) } catch { throw new DownloadError(404, `ファイルが見つかりません: ${relative}`) }
  let rootReal: string
  try { rootReal = await fs.realpath(folder) } catch { throw new DownloadError(404, 'フォルダーが見つかりません。') }
  if (!isInside(rootReal, real)) throw new DownloadError(403, 'フォルダーの外はダウンロードできません。')
  let stat: Awaited<ReturnType<typeof fs.stat>>
  try { stat = await fs.stat(real) } catch { throw new DownloadError(404, `ファイルが見つかりません: ${relative}`) }
  if (stat.isDirectory()) throw new DownloadError(400, 'フォルダーはダウンロードできません。')
  if (!stat.isFile()) throw new DownloadError(400, 'このファイルはダウンロードできません。')
  if (stat.size > maxSize) throw new DownloadError(413, `大きすぎるためダウンロードできません（${(stat.size / 1e6).toFixed(1)}MB）。`)
  const name = path.basename(relative.replaceAll('\\', '/'))
  if (!name || name === '.' || name === '..') throw new DownloadError(400, 'ファイルの指定が正しくありません。')
  return { file: real, name, size: stat.size }
}

function decode(data: Buffer): string | null {
  if (data.subarray(0, 8000).includes(0)) return null
  try { return new TextDecoder('utf-8', { fatal: true }).decode(data) } catch { return new TextDecoder('shift_jis').decode(data) }
}

export async function readFile(folder: string, relative: string): Promise<FileView> {
  const file = await locate(folder, relative)
  const { size } = await fs.stat(file)
  const mime = fileImageMime(file)
  if (mime && size <= MAX_IMAGE) return { kind: 'image', url: `data:${mime};base64,${(await fs.readFile(file)).toString('base64')}` }
  if (mime || size > MAX_TEXT) return { kind: 'none', note: `大きいため表示しません（${(size / 1e6).toFixed(1)}MB）。` }
  const data = await fs.readFile(file)
  const text = decode(data)
  return text === null ? { kind: 'none', note: '文字のファイルではないため表示できません。' } : { kind: 'text', text, stamp: stampOf(data), locked: lockOf(data) }
}

const stampOf = (data: Buffer) => crypto.createHash('sha256').update(data).digest('hex')
const BOM = Buffer.from([0xef, 0xbb, 0xbf])
/** 触っていない所まで変わってしまうファイルは、編集させない */
function lockOf(data: Buffer): string {
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(data) } catch { return 'UTF-8ではないため、編集できません。' }
  return /\r(?!\n)/.test(text) ? '改行が特殊な形のため、編集できません。' : ''
}

/** 改行の種類が混ざったファイルでも、変えていない行の改行は元のまま残す。変えた行は、近くの元の行に合わせる */
function withEndings(old: string, text: string): string {
  const before = old.split('\n').map((x) => ({ text: x.replace(/\r$/, ''), windows: x.endsWith('\r') }))
  before.at(-1)!.windows = false
  const after = text.split('\n')
  const windows = before.filter((x) => x.windows).length
  if (!windows || windows === before.length - 1) return windows ? text.replaceAll('\n', '\r\n') : text
  let head = 0, tail = 0
  const short = Math.min(before.length, after.length)
  while (head < short && before[head]!.text === after[head]) head++
  while (tail < short - head && before.at(-1 - tail)!.text === after.at(-1 - tail)) tail++
  let next = head
  return after.map((x, i) => {
    if (i === after.length - 1) return x
    if (i >= after.length - tail) next = i - after.length + before.length
    else {
      const end = Math.min(before.length - tail, next + 2000)
      for (let k = next; k < end; k++) if (before[k]!.text === x) { next = k; break }
    }
    const from = Math.min(i < head ? i : next, before.length - 2)
    if (i >= head && before[next]?.text === x) next++
    return x + (before[from]!.windows ? '\r\n' : '\n')
  }).join('')
}

/** 文字コードの印と改行の種類は、元のまま保つ */
export async function writeFile(folder: string, relative: string, text: string, stamp: string): Promise<string> {
  if (typeof text !== 'string' || text.length > MAX_TEXT) throw new Error('大きすぎるため保存できません。')
  const file = await locate(folder, relative)
  const old = await fs.readFile(file)
  if (stampOf(old) !== stamp) throw new Error('開いたあとに、ほかで変更されています。')
  const locked = decode(old) === null ? '文字のファイルではないため、編集できません。' : lockOf(old)
  if (locked) throw new Error(locked)
  const body = Buffer.from(withEndings(decode(old)!, text.replaceAll('\r\n', '\n')))
  const data = old.subarray(0, 3).equals(BOM) ? Buffer.concat([BOM, body]) : body
  await fs.writeFile(file, data)
  return stampOf(data)
}

/** まだ無い名前の場所を決める。親のフォルダーは、リンクをたどった先も中にあることを確かめる */
async function fresh(folder: string, relative: string): Promise<string> {
  const name = path.basename(relative)
  if (!name || /[<>:"|?*\x00-\x1f]/.test(relative) || relative.split(/[\\/]/).some((x) => x === '.git' || /[. ]$/.test(x))) throw new Error(`この名前は使えません: ${relative}`)
  const full = path.resolve(folder, relative)
  if (!isInside(folder, full) || full === path.resolve(folder)) throw new Error('フォルダーの外には作れません。')
  let parent = path.dirname(full)
  while (!(await fs.stat(parent).catch(() => null))) parent = path.dirname(parent)
  await locate(folder, path.relative(folder, parent))
  return full
}
const exists = (file: string) => fs.lstat(file).then(() => true, () => false)

export async function createFile(folder: string, relative: string, dir: boolean) {
  const full = await fresh(folder, relative)
  if (await exists(full)) throw new Error(`同じ名前がすでにあります: ${relative}`)
  await fs.mkdir(dir ? full : path.dirname(full), { recursive: true })
  if (!dir) await fs.writeFile(full, '', { flag: 'wx' })
}

/** 新しいファイルとして保存する。同じ名前があれば番号を付け、保存した場所を返す */
export async function saveNew(folder: string, relative: string, data: Buffer): Promise<string> {
  const { dir, name, ext } = path.parse(relative)
  for (let i = 1; i < 1000; i++) {
    const place = path.join(dir, i === 1 ? name + ext : `${name}-${i}${ext}`).replaceAll('\\', '/')
    const full = await fresh(folder, place)
    await fs.mkdir(path.dirname(full), { recursive: true })
    try { await fs.writeFile(full, data, { flag: 'wx' }); return place } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
  }
  throw new Error('同じ名前のファイルが多すぎます。')
}

export async function renameFile(folder: string, from: string, to: string) {
  const source = path.resolve(folder, from)
  await locate(folder, from)
  if (source === path.resolve(folder) || from.split(/[\\/]/).includes('.git')) throw new Error('この名前は変えられません。')
  const full = await fresh(folder, to)
  // 大文字と小文字だけの違いは、同じファイルに当たるので通す
  if (full.toLowerCase() !== source.toLowerCase() && await exists(full)) throw new Error(`同じ名前がすでにあります: ${to}`)
  await fs.mkdir(path.dirname(full), { recursive: true })
  await fs.rename(source, full)
}

function git(folder: string, args: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // 見るだけなので、作業中のGitの邪魔をしない設定で動かす
    execFile('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', ...args], { cwd: folder, env: childEnv(), encoding: 'buffer', maxBuffer: 30_000_000, windowsHide: true, timeout: 20_000 },
      (error, stdout, stderr) => (error ? reject(new Error(stderr.toString().trim() || error.message)) : resolve(stdout)))
  })
}

export async function allFiles(folder: string): Promise<string[]> {
  try {
    const names = (await git(folder, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])).toString().split('\0').filter(Boolean)
    return [...new Set(names)].slice(0, MAX_FILES)
  } catch { /* Gitで管理していなければ、順にたどる */ }
  const found: string[] = [], waiting = ['']
  while (waiting.length && found.length < MAX_FILES) {
    const at = waiting.shift()!
    for (const x of await fs.readdir(path.join(folder, at), { withFileTypes: true }).catch(() => [])) {
      if (HIDDEN.has(x.name)) continue
      const name = at ? `${at}/${x.name}` : x.name
      if (x.isDirectory()) waiting.push(name)
      else if (x.isFile()) found.push(name)
    }
  }
  return found.slice(0, MAX_FILES)
}

/** 大文字と小文字は区別しない。1行につき1件だけ数える */
export async function search(folder: string, text: string): Promise<SearchResult> {
  const wanted = String(text).toLowerCase()
  if (!wanted.trim()) return { hits: [], note: '' }
  const files = await allFiles(folder), hits: SearchResult['hits'] = [], end = Date.now() + SEARCH_TIME
  for (let i = 0; i < files.length; i += 16) {
    if (Date.now() > end) return { hits, note: '時間がかかるため、途中で止めました。' }
    const found = await Promise.all(files.slice(i, i + 16).map(async (name): Promise<SearchResult['hits']> => {
      try {
        const file = await locate(folder, name)
        const stat = await fs.stat(file)
        if (!stat.isFile() || stat.size > MAX_TEXT || fileImageMime(file)) return []
        const body = decode(await fs.readFile(file))
        if (body === null || !body.toLowerCase().includes(wanted)) return []
        return body.split(/\r?\n/).flatMap((line, n) => {
          const at = line.toLowerCase().indexOf(wanted)
          if (at < 0) return []
          // 長い行は、見つかった所の近くだけを返す
          const from = at > 60 ? at - 30 : line.slice(0, at).search(/\S|$/)
          return [{ path: name, line: n + 1, text: line.slice(from, from + 200), at: at - from }]
        })
      } catch { return [] }
    }))
    for (const x of found) hits.push(...x)
    if (hits.length >= MAX_HITS) return { hits: hits.slice(0, MAX_HITS), note: `多いため、最初の${MAX_HITS}件だけを表示しています。` }
  }
  return { hits, note: files.length >= MAX_FILES ? `ファイルが多いため、${MAX_FILES}個だけを調べました。` : '' }
}

function gitProblem(error: unknown): string {
  const { message } = error as Error
  return /not a git repository/i.test(message) ? 'このフォルダーはGitで管理されていないため、表示できません。' : /ENOENT/.test(message) ? 'Gitが見つかりません。' : message
}

type Lines = { added: number | null; removed: number | null }
/** git の --numstat -z の結果を、ファイルごとの増減の行数にする */
function lineCounts(numbers: string[]): Map<string, Lines> {
  const lines = new Map<string, Lines>()
  for (let i = 0; i < numbers.length - 1; i++) {
    const [added = '', removed = '', ...name] = numbers[i]!.split('\t')
    const count = (text: string) => (text === '-' ? null : Number(text))
    // 改名のときは名前が空で、続けて前の名前と新しい名前が来る
    const file = name.join('\t') || numbers[(i += 2)]!
    lines.set(file, { added: count(added), removed: count(removed) })
  }
  return lines
}

/** まだGitが知らないファイルは、差分に出てこないので自分で数える */
async function countNew(folder: string, name: string): Promise<Lines> {
  const none = { added: null, removed: null }
  try {
    const file = path.join(folder, name), stat = await fs.lstat(file)
    if (!stat.isFile() || stat.size > MAX_COUNT_SIZE) return none
    const data = await fs.readFile(file)
    if (data.subarray(0, 8000).includes(0)) return none
    let added = data.length && data.at(-1) !== 10 ? 1 : 0
    for (const byte of data) if (byte === 10) added++
    return { added, removed: 0 }
  } catch { return none }
}

/** Gitの記録の置き場。Gitで管理していなければ空 */
export const gitDir = (folder: string) => git(folder, ['rev-parse', '--absolute-git-dir']).then((x) => path.resolve(x.toString().trim()), () => '')

export async function changes(folder: string): Promise<Changes> {
  let prefix: string
  try { prefix = (await git(folder, ['rev-parse', '--show-prefix'])).toString().trim() } catch (error) { return emptyChanges(gitProblem(error)) }
  const local = (name: string) => (name.startsWith(prefix) ? name.slice(prefix.length) : path.posix.relative(prefix, name))
  const [headLines, stagedLines, unstagedLines, statusOut, branch, head, upstream, remoteList, currentDoing] = await Promise.all([
    // 最初のコミットの前は比べる相手が無いので空マップにする
    git(folder, ['diff', '--numstat', '-z', '-M', '--no-ext-diff', '--relative', 'HEAD', '--', '.']).then((x) => lineCounts(x.toString().split('\0')), () => new Map<string, Lines>()),
    git(folder, ['diff', '--cached', '--numstat', '-z', '-M', '--no-ext-diff', '--relative', '--', '.']).then((x) => lineCounts(x.toString().split('\0')), () => new Map<string, Lines>()),
    git(folder, ['diff', '--numstat', '-z', '-M', '--no-ext-diff', '--relative', '--', '.']).then((x) => lineCounts(x.toString().split('\0')), () => new Map<string, Lines>()),
    git(folder, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.']).then((x) => x.toString()),
    git(folder, ['branch', '--show-current']).then((x) => x.toString().trim(), () => ''),
    git(folder, ['rev-parse', '--short', 'HEAD']).then((x) => x.toString().trim(), () => ''),
    git(folder, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']).then((x) => x.toString().trim(), () => ''),
    remotes(folder).catch(() => []),
    doing(folder).catch(() => '' as const),
  ])
  let ahead = 0, behind = 0
  if (upstream && head) {
    const counts = await git(folder, ['rev-list', '--left-right', '--count', 'HEAD...@{upstream}']).then((x) => x.toString().trim().split(/\s+/).map(Number), () => [0, 0])
    ahead = Number.isFinite(counts[0]) ? counts[0]! : 0
    behind = Number.isFinite(counts[1]) ? counts[1]! : 0
  }
  const parts = statusOut.split('\0')
  const files: CommitFile[] = [], staged: CommitFile[] = [], unstaged: CommitFile[] = [], conflict: CommitFile[] = []
  const stagedState = (x: string, hasFrom: boolean): CommitFile['state'] => (x === 'R' ? 'renamed' : x === 'A' || x === 'C' ? 'added' : x === 'D' ? 'deleted' : hasFrom ? 'renamed' : 'changed')
  const unstagedState = (y: string): CommitFile['state'] => (y === 'D' ? 'deleted' : y === 'A' ? 'added' : y === 'R' ? 'renamed' : 'changed')
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]!
    if (!entry) continue
    const code = entry.slice(0, 2)
    const x = code[0] ?? ' ', y = code[1] ?? ' '
    const from = /[RC]/.test(code) ? local(parts[++i]!) : undefined
    const filePath = local(entry.slice(3))
    const isConflict = /U|AA|DD/.test(code)
    const isUntracked = code === '??'
    files.push({
      path: filePath, from, added: null, removed: null,
      state: isConflict ? 'conflict' : isUntracked || code.includes('A') ? 'added' : code.includes('D') ? 'deleted' : from ? 'renamed' : 'changed',
      ...(isUntracked ? { untracked: true } : {}),
    })
    if (isConflict) {
      conflict.push({ path: filePath, from, added: null, removed: null, state: 'conflict' })
      continue
    }
    if (isUntracked) {
      unstaged.push({ path: filePath, added: null, removed: null, state: 'added', untracked: true })
      continue
    }
    if (x !== ' ' && x !== '?' && x !== '!') {
      staged.push({ path: filePath, ...(from && /[RC]/.test(x) ? { from } : {}), added: null, removed: null, state: stagedState(x, !!from && /[RC]/.test(x)) })
    }
    if (y !== ' ' && y !== '?' && y !== '!') {
      unstaged.push({ path: filePath, ...(from && /[RC]/.test(y) ? { from } : {}), added: null, removed: null, state: unstagedState(y) })
    }
  }
  const shown = files.slice(0, MAX_CHANGES)
  const shownStaged = staged.slice(0, MAX_CHANGES)
  const shownUnstaged = unstaged.slice(0, MAX_CHANGES)
  const shownConflict = conflict.slice(0, MAX_CHANGES)
  const counted = new Map<string, Promise<Lines>>()
  let left = MAX_COUNT_FILES
  const newLines = (name: string): Promise<Lines> => {
    const hit = counted.get(name)
    if (hit) return hit
    if (left <= 0) return Promise.resolve({ added: null, removed: null })
    left--
    const promise = countNew(folder, name)
    counted.set(name, promise)
    return promise
  }
  await Promise.all([
    ...shown.map(async (f) => Object.assign(f, headLines.get(f.path) ?? (f.state === 'added' ? await newLines(f.path) : {}))),
    ...shownStaged.map(async (f) => Object.assign(f, stagedLines.get(f.path) ?? {})),
    ...shownUnstaged.map(async (f) => Object.assign(f, unstagedLines.get(f.path) ?? (f.untracked ? await newLines(f.path) : {}))),
  ])
  const total = Math.max(files.length, staged.length, unstaged.length, conflict.length)
  return {
    files: shown, staged: shownStaged, unstaged: shownUnstaged, conflict: shownConflict,
    branch, head, upstream, ahead, behind, remotes: remoteList, doing: currentDoing,
    note: total > MAX_CHANGES ? `${total}個のうち、${MAX_CHANGES}個を表示しています。` : '',
  }
}

function parseRefs(text: string): CommitRef[] {
  return text.split(', ').flatMap((entry): CommitRef[] => {
    const current = entry.startsWith('HEAD -> ')
    const name = entry.replace(/^(HEAD -> |tag: )/, '')
    if (name === 'HEAD') return [{ name, kind: 'head', current: true }]
    if (name.startsWith('refs/heads/')) return [{ name: name.slice(11), kind: 'branch', current }]
    if (name.startsWith('refs/tags/')) return [{ name: name.slice(10), kind: 'tag', current }]
    if (name.startsWith('refs/remotes/')) return [{ name: name.slice(13), kind: 'remote', current }]
    return []
  })
}

/** すべてのブランチのコミットを、新しい順に並べる */
export async function history(folder: string, count: number): Promise<History> {
  const limit = Math.min(MAX_COMMITS, Math.max(1, Math.trunc(Number(count)) || 1))
  try { await git(folder, ['rev-parse', '--git-dir']) } catch (error) { return { commits: [], more: false, note: gitProblem(error), remotes: [], doing: '' } }
  // 最初のコミットの前は HEAD の指す先が無い
  const head = await git(folder, ['rev-parse', '--verify', '--quiet', 'HEAD']).then(() => ['HEAD'], () => [])
  const text = (await git(folder, ['-c', 'log.showSignature=false', 'log', '--date-order', '--decorate=full', '-z', `--max-count=${limit + 1}`,
    '--format=%H%x1f%P%x1f%an%x1f%ct%x1f%D%x1f%s', '--branches', '--remotes', '--tags', ...head, '--'])).toString()
  const commits = text.split('\0').filter(Boolean).map((entry): Commit => {
    const [hash = '', parents = '', author = '', at = '', refs = '', ...subject] = entry.split('\x1f')
    return { hash: hash.trim(), parents: parents.split(' ').filter(Boolean), author, at: Number(at) * 1000, refs: parseRefs(refs), subject: subject.join('\x1f') }
  })
  const more = commits.length > limit
  const shown = commits.slice(0, limit)
  await addStashes(folder, shown)
  return { remotes: await remotes(folder), doing: await doing(folder), commits: shown, more: more && limit < MAX_COMMITS, note: !commits.length ? 'コミットはまだありません。' : more && limit === MAX_COMMITS ? `新しい方から${MAX_COMMITS}件を表示しています。` : '' }
}

/** 退避した変更を、元になったコミットの上に差し込む */
async function addStashes(folder: string, commits: Commit[]) {
  const list = (await git(folder, ['-c', 'log.showSignature=false', 'stash', 'list', '-z', '--format=%H%x1f%P%x1f%an%x1f%ct%x1f%gs'])).toString().split('\0').filter(Boolean)
  list.forEach((entry, n) => {
    const [hash = '', parents = '', author = '', at = '', ...subject] = entry.split('\x1f')
    const parent = parents.split(' ')[0]!, time = Number(at) * 1000
    const below = commits.findIndex((x) => x.hash === parent)
    if (below < 0) return
    const place = commits.findIndex((x, i) => i >= below || x.at <= time)
    commits.splice(place, 0, { hash: hash.trim(), parents: [parent], author, at: time, refs: [{ name: `stash@{${n}}`, kind: 'stash', current: false }], subject: subject.join('\x1f') })
  })
}

/** コミットの説明と、開いているフォルダーの中で変わったファイル */
export async function commit(folder: string, hash: string): Promise<CommitDetail> {
  checkHash(hash)
  const [parents = '', authorEmail = '', committer = '', committerEmail = '', message = ''] = (await git(folder, ['-c', 'log.showSignature=false', 'log', '-1', '--format=%P%x00%ae%x00%cn%x00%ce%x00%B', hash, '--'])).toString().split('\0')
  const parent = parents.split(' ')[0]
  const compare = async (form: string) => (await git(folder, ['diff-tree', '-r', '-z', '-M', form, '--no-commit-id', '--relative', ...(parent ? [parent, hash] : ['--root', hash]), '--'])).toString().split('\0')
  const [parts, numbers] = await Promise.all([compare('--name-status'), compare('--numstat')])
  const lines = lineCounts(numbers)
  const files: CommitDetail['files'] = []
  for (let i = 0; i < parts.length - 1;) {
    const code = parts[i++]![0]!
    const from = code === 'R' || code === 'C' ? parts[i++]! : undefined
    const name = parts[i++]!
    files.push({ path: name, from, ...(lines.get(name) ?? { added: null, removed: null }), state: code === 'A' || code === 'C' ? 'added' : code === 'D' ? 'deleted' : code === 'R' ? 'renamed' : 'changed' })
  }
  return {
    message: message.trim(), authorEmail, committer, committerEmail, files: files.slice(0, MAX_CHANGES),
    note: files.length > MAX_CHANGES ? `${files.length}個のうち、${MAX_CHANGES}個を表示しています。` : files.length ? '' : 'このフォルダーの中で変わったファイルはありません。',
  }
}

/** 最後のコミットと今の内容、ステージ済み／未ステージの差分、またはあるコミットとその1つ前を比べる */
export async function diff(folder: string, relative: string, from?: string, hash?: string, scope: DiffScope = 'head'): Promise<FileDiff> {
  for (const name of [relative, from ?? '']) if (!isInside(folder, name)) throw new Error('フォルダーの外は表示できません。')
  if (hash) checkHash(hash)
  const stored = (revision: string, name: string) => git(folder, ['show', `${revision}:./${name.replaceAll('\\', '/')}`]).catch(() => Buffer.alloc(0))
  const indexed = async (name: string) => {
    const prefix = (await git(folder, ['rev-parse', '--show-prefix']).catch(() => Buffer.alloc(0))).toString().trim()
    return git(folder, ['show', `:0:${prefix}${name.replaceAll('\\', '/')}`]).catch(() => Buffer.alloc(0))
  }
  const working = async (): Promise<Buffer | { note: string }> => {
    try {
      const file = await locate(folder, relative)
      if ((await fs.stat(file)).size > MAX_TEXT) return { note: '大きいため差分を表示しません。' }
      return await fs.readFile(file)
    } catch (error) {
      if (!/見つかりません/.test((error as Error).message)) throw error
      return Buffer.alloc(0)
    }
  }
  let old: Buffer, now: Buffer
  if (hash) {
    old = await stored(`${hash}^1`, from ?? relative)
    now = await stored(hash, relative)
  } else if (scope === 'staged') {
    old = await stored('HEAD', from ?? relative)
    now = await indexed(relative)
  } else if (scope === 'unstaged') {
    old = await indexed(from ?? relative)
    const cur = await working()
    if (!Buffer.isBuffer(cur)) return { before: '', after: '', note: cur.note }
    now = cur
  } else {
    old = await stored('HEAD', from ?? relative)
    const cur = await working()
    if (!Buffer.isBuffer(cur)) return { before: '', after: '', note: cur.note }
    now = cur
  }
  const before = decode(old), after = decode(now)
  if (before === null || after === null || old.length > MAX_TEXT || now.length > MAX_TEXT) return { before: '', after: '', note: before !== null && after !== null ? '大きいため差分を表示しません。' : '文字のファイルではないため、差分を表示できません。' }
  // 改行の種類だけの違いで、全部の行が変わって見えないようにする
  const lines = (text: string) => text.replaceAll('\r\n', '\n')
  const sameNote = hash
    ? 'このコミットで、中身は変わっていません。'
    : scope === 'staged'
      ? 'ステージ済みの差分はありません。'
      : scope === 'unstaged'
        ? 'ステージ済みの内容から、中身は変わっていません。'
        : '最後のコミットから、中身は変わっていません。'
  return { before: lines(before), after: lines(after), note: lines(before) === lines(after) ? sameNote : '' }
}
