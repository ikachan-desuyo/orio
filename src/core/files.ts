import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Changes, FileDiff, FileView } from '../shared.ts'
import { isInside } from './risk.ts'
import { childEnv } from './tools.ts'

const MAX_TEXT = 2_000_000
const MAX_IMAGE = 15_000_000
const MAX_CHANGES = 500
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

export async function changes(folder: string): Promise<Changes> {
  let prefix: string
  try { prefix = (await git(folder, ['rev-parse', '--show-prefix'])).toString().trim() } catch (error) {
    const message = (error as Error).message
    return { files: [], note: /not a git repository/i.test(message) ? 'このフォルダーはGitで管理されていないため、変更の一覧を出せません。' : /ENOENT/.test(message) ? 'Gitが見つかりません。' : message }
  }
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

/** 最後のコミットと、今の内容を比べる */
export async function diff(folder: string, relative: string, from?: string): Promise<FileDiff> {
  for (const name of [relative, from ?? '']) if (!isInside(folder, name)) throw new Error('フォルダーの外は表示できません。')
  const old = await git(folder, ['show', `HEAD:./${(from ?? relative).replaceAll('\\', '/')}`]).catch(() => Buffer.alloc(0))
  let now: Buffer = Buffer.alloc(0)
  try {
    const file = await locate(folder, relative)
    if ((await fs.stat(file)).size > MAX_TEXT) return { before: '', after: '', note: '大きいため差分を表示しません。' }
    now = await fs.readFile(file)
  } catch (error) { if (!/見つかりません/.test((error as Error).message)) throw error }
  const before = decode(old), after = decode(now)
  if (before === null || after === null || old.length > MAX_TEXT) return { before: '', after: '', note: '文字のファイルではないため、差分を表示できません。' }
  // 改行の種類だけの違いで、全部の行が変わって見えないようにする
  const lines = (text: string) => text.replaceAll('\r\n', '\n')
  return { before: lines(before), after: lines(after), note: lines(before) === lines(after) ? '最後のコミットから、中身は変わっていません。' : '' }
}
