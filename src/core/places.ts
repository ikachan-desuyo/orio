import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Places } from '../shared.ts'
import { isInside } from './risk.ts'
import { guardedPaths, real } from './trust.ts'

const MAX_PLACES = 500
/** Windowsが特別な意味で使う名前 */
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i

/** スマホからは中も見せない場所。鍵や設定の置き場と、Windowsやアプリの本体 */
function closed(full: string, dataRoot: string): boolean {
  const { SystemRoot, ProgramFiles, ProgramData, 'ProgramFiles(x86)': old } = process.env
  const places = [...guardedPaths(dataRoot), path.join(os.homedir(), 'AppData'), ...[SystemRoot, ProgramFiles, old, ProgramData].filter((x) => x !== undefined)].map(real)
  return places.some((x) => isInside(x, full)) || full.split('\\').some((x) => /^[.$]/.test(x) || /^(system volume information|node_modules)$/i.test(x))
}

/** 実体の場所にそろえ、見せてよいか確かめる。ネットワークの場所は、触れるだけでログイン情報が送られうるので先に断る */
function resolve(folder: unknown, dataRoot: string): string {
  if (typeof folder !== 'string' || !/^[a-z]:[\\/]/i.test(folder)) throw new Error('フォルダーは、ドライブから始まる場所で指定してください。')
  let full: string
  try { full = fs.realpathSync.native(path.resolve(folder)) } catch { throw new Error(`フォルダーが見つかりません: ${folder}`) }
  if (!/^[a-z]:\\/i.test(full) || closed(full, dataRoot)) throw new Error('このフォルダーは、スマホからは開けません。')
  if (!fs.statSync(full).isDirectory()) throw new Error(`フォルダーではありません: ${folder}`)
  return full
}

/** 作業フォルダーとして開けない理由。空なら開ける */
const problemOf = (full: string) => path.parse(full).root === full ? 'ドライブ全体は開けません。中のフォルダーを選ぶか、新しく作ってください。'
  : isInside(full, real(os.homedir())) ? 'ユーザーのフォルダー全体は開けません。中のフォルダーを選ぶか、新しく作ってください。' : ''

export function checkPlace(folder: unknown, dataRoot: string): string {
  const full = resolve(folder, dataRoot), problem = problemOf(full)
  if (problem) throw new Error(problem)
  return full
}

/** フォルダーの中のフォルダー。folder が空なら、選び始める場所の一覧 */
export async function browse(folder: string, recent: string[], dataRoot: string): Promise<Places> {
  if (!folder) {
    const drives = await Promise.all([...'CDEFGHIJKLMNOPQRSTUVWXYZ'].map((x) => fs.promises.access(`${x}:\\`).then(() => `${x}:\\`, () => '')))
    const starts = [...recent.map((x) => path.dirname(x)), os.homedir(), ...drives.filter(Boolean)]
    const folders: Places['folders'] = []
    for (const x of starts) {
      try { const full = resolve(x, dataRoot); if (!folders.some((y) => y.path === full)) folders.push({ name: path.basename(full) || full, path: full }) } catch {}
    }
    return { path: '', parent: '', problem: '場所を選んでください。', folders, more: false }
  }
  const full = resolve(folder, dataRoot)
  let entries: fs.Dirent[]
  try { entries = await fs.promises.readdir(full, { withFileTypes: true }) } catch { throw new Error('このフォルダーの中は見られません。') }
  const folders = entries.filter((x) => x.isDirectory() && !closed(path.join(full, x.name), dataRoot)).map((x) => ({ name: x.name, path: path.join(full, x.name) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ja', { numeric: true }))
  const root = path.parse(full).root === full
  return { path: full, parent: root ? '' : path.dirname(full), problem: problemOf(full), folders: folders.slice(0, MAX_PLACES), more: folders.length > MAX_PLACES }
}

/** 新しいフォルダーを1つ作り、その場所を返す */
export async function makeFolder(parent: string, name: string, dataRoot: string): Promise<string> {
  const at = resolve(parent, dataRoot), clean = typeof name === 'string' ? name.trim() : ''
  if (!clean || clean.length > 100 || /[<>:"/\\|?*\x00-\x1f]/.test(clean) || /^[.$]|\.$/.test(clean) || RESERVED.test(clean)) throw new Error('この名前は使えません。記号の < > : " / \\ | ? * と、先頭や末尾の「.」は避けてください。')
  const full = path.join(at, clean)
  if (closed(full, dataRoot)) throw new Error('この名前は使えません。')
  try { await fs.promises.mkdir(full) } catch (error) {
    throw new Error((error as NodeJS.ErrnoException).code === 'EEXIST' ? `同じ名前がすでにあります: ${clean}` : 'ここにはフォルダーを作れません。別の場所を選んでください。')
  }
  return full
}
