import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Changes, Commit, CommitDetail, CommitRef, FileDiff, FileView, History, SearchResult } from '../shared.ts'
import { isInside } from './risk.ts'
import { childEnv } from './tools.ts'

const MAX_TEXT = 2_000_000
const MAX_IMAGE = 15_000_000
const MAX_CHANGES = 500
/** 一覧と検索で見せない場所 */
export const HIDDEN = new Set(['.git', 'node_modules', '__pycache__', '.venv'])
const MAX_FILES = 20_000
const MAX_HITS = 500
const SEARCH_TIME = 10_000
const MAX_COMMITS = 10_000
const IMAGES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp', '.ico': 'image/x-icon' }

/** 名前の見た目だけでなく、リンクをたどった先もフォルダーの中かを確かめる */
export async function locate(folder: string, relative: string): Promise<string> {
  const full = path.resolve(folder, relative)
  if (!isInside(folder, full)) throw new Error('フォルダーの外は表示できません。')
  let real: string
  try { real = await fs.realpath(full) } catch { throw new Error(`ファイルが見つかりません: ${relative}`) }
  if (!isInside(await fs.realpath(folder), real)) throw new Error('フォルダーの外は表示できません。')
  return real
}

function decode(data: Buffer): string | null {
  if (data.subarray(0, 8000).includes(0)) return null
  try { return new TextDecoder('utf-8', { fatal: true }).decode(data) } catch { return new TextDecoder('shift_jis').decode(data) }
}

export async function readFile(folder: string, relative: string): Promise<FileView> {
  const file = await locate(folder, relative)
  const { size } = await fs.stat(file)
  const mime = IMAGES[path.extname(file).toLowerCase()]
  if (mime && size <= MAX_IMAGE) return { kind: 'image', url: `data:${mime};base64,${(await fs.readFile(file)).toString('base64')}` }
  if (mime || size > MAX_TEXT) return { kind: 'none', note: `大きいため表示しません（${(size / 1e6).toFixed(1)}MB）。` }
  const text = decode(await fs.readFile(file))
  return text === null ? { kind: 'none', note: '文字のファイルではないため表示できません。' } : { kind: 'text', text }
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
        if (!stat.isFile() || stat.size > MAX_TEXT || IMAGES[path.extname(file).toLowerCase()]) return []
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

export async function changes(folder: string): Promise<Changes> {
  let prefix: string
  try { prefix = (await git(folder, ['rev-parse', '--show-prefix'])).toString().trim() } catch (error) { return { files: [], note: gitProblem(error) } }
  const parts = (await git(folder, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.'])).toString().split('\0')
  const local = (name: string) => (name.startsWith(prefix) ? name.slice(prefix.length) : path.posix.relative(prefix, name))
  const files: Changes['files'] = []
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]!
    if (!entry) continue
    const code = entry.slice(0, 2)
    const from = /[RC]/.test(code) ? local(parts[++i]!) : undefined
    files.push({ path: local(entry.slice(3)), from, state: code === '??' || code.includes('A') ? 'added' : code.includes('D') ? 'deleted' : from ? 'renamed' : 'changed' })
  }
  return { files: files.slice(0, MAX_CHANGES), note: files.length > MAX_CHANGES ? `${files.length}個のうち、${MAX_CHANGES}個を表示しています。` : '' }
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
  try { await git(folder, ['rev-parse', '--git-dir']) } catch (error) { return { commits: [], more: false, note: gitProblem(error) } }
  // 最初のコミットの前は HEAD の指す先が無い
  const head = await git(folder, ['rev-parse', '--verify', '--quiet', 'HEAD']).then(() => ['HEAD'], () => [])
  const text = (await git(folder, ['-c', 'log.showSignature=false', 'log', '--date-order', '--decorate=full', '-z', `--max-count=${limit + 1}`,
    '--format=%H%x1f%P%x1f%an%x1f%ct%x1f%D%x1f%s', '--branches', '--remotes', '--tags', ...head, '--'])).toString()
  const commits = text.split('\0').filter(Boolean).map((entry): Commit => {
    const [hash = '', parents = '', author = '', at = '', refs = '', ...subject] = entry.split('\x1f')
    return { hash: hash.trim(), parents: parents.split(' ').filter(Boolean), author, at: Number(at) * 1000, refs: parseRefs(refs), subject: subject.join('\x1f') }
  })
  const more = commits.length > limit
  return { commits: commits.slice(0, limit), more: more && limit < MAX_COMMITS, note: !commits.length ? 'コミットはまだありません。' : more && limit === MAX_COMMITS ? `新しい方から${MAX_COMMITS}件を表示しています。` : '' }
}

function checkHash(hash: string) { if (typeof hash !== 'string' || !/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(hash)) throw new Error('コミットの番号が正しくありません。') }

/** コミットの説明と、開いているフォルダーの中で変わったファイル */
export async function commit(folder: string, hash: string): Promise<CommitDetail> {
  checkHash(hash)
  const [parents = '', authorEmail = '', committer = '', committerEmail = '', message = ''] = (await git(folder, ['-c', 'log.showSignature=false', 'log', '-1', '--format=%P%x00%ae%x00%cn%x00%ce%x00%B', hash, '--'])).toString().split('\0')
  const parent = parents.split(' ')[0]
  const compare = async (form: string) => (await git(folder, ['diff-tree', '-r', '-z', '-M', form, '--no-commit-id', '--relative', ...(parent ? [parent, hash] : ['--root', hash]), '--'])).toString().split('\0')
  const [parts, numbers] = await Promise.all([compare('--name-status'), compare('--numstat')])
  const lines = new Map<string, { added: number | null; removed: number | null }>()
  for (let i = 0; i < numbers.length - 1; i++) {
    const [added = '', removed = '', ...name] = numbers[i]!.split('\t')
    const count = (text: string) => (text === '-' ? null : Number(text))
    // 改名のときは名前が空で、続けて前の名前と新しい名前が来る
    const file = name.join('\t') || numbers[(i += 2)]!
    lines.set(file, { added: count(added), removed: count(removed) })
  }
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

/** 最後のコミットと今の内容、または、あるコミットとその1つ前を比べる */
export async function diff(folder: string, relative: string, from?: string, hash?: string): Promise<FileDiff> {
  for (const name of [relative, from ?? '']) if (!isInside(folder, name)) throw new Error('フォルダーの外は表示できません。')
  if (hash) checkHash(hash)
  const stored = (revision: string, name: string) => git(folder, ['show', `${revision}:./${name.replaceAll('\\', '/')}`]).catch(() => Buffer.alloc(0))
  const old = await stored(hash ? `${hash}^1` : 'HEAD', from ?? relative)
  let now: Buffer = Buffer.alloc(0)
  if (hash) now = await stored(hash, relative)
  else try {
    const file = await locate(folder, relative)
    if ((await fs.stat(file)).size > MAX_TEXT) return { before: '', after: '', note: '大きいため差分を表示しません。' }
    now = await fs.readFile(file)
  } catch (error) { if (!/見つかりません/.test((error as Error).message)) throw error }
  const before = decode(old), after = decode(now)
  if (before === null || after === null || old.length > MAX_TEXT || now.length > MAX_TEXT) return { before: '', after: '', note: before !== null && after !== null ? '大きいため差分を表示しません。' : '文字のファイルではないため、差分を表示できません。' }
  // 改行の種類だけの違いで、全部の行が変わって見えないようにする
  const lines = (text: string) => text.replaceAll('\r\n', '\n')
  return { before: lines(before), after: lines(after), note: lines(before) === lines(after) ? hash ? 'このコミットで、中身は変わっていません。' : '最後のコミットから、中身は変わっていません。' : '' }
}
