import { resolveMarkdownLink } from '../file-links.mts'

export type TerminalTarget =
  | { kind: 'url'; url: string }
  | { kind: 'file'; path: string; line?: number; column?: number }
/** start と end は文字列の位置（end は含まない） */
export type TerminalLink = { start: number; end: number; text: string; target: TerminalTarget }

const URL_PATTERN = /\bhttps?:\/\/[^\s<>"'`]+/gi
// ファイル名に使える文字。区切りになる記号と全角の句読点・かっこは含めない
const NAME = String.raw`[^\s"'\x60<>|*?()\[\]{},;:\\/、。「」『』（）【】]`
const PATH_PATTERN = new RegExp(
  String.raw`(?<![^\s"'\x60(\[{<=,;:「『（【])` +
  String.raw`((?:[a-z]:[\\/]|\.{1,2}[\\/])?${NAME}+(?:[\\/]${NAME}+)*)` +
  String.raw`(?::(\d+)(?::(\d+))?|\((\d+)(?:,\s*(\d+))?\))?`,
  'giu',
)
const TRAIL = /[.,;:!?'"、。]+$/

/** URL の後ろに付いた句読点や、対になっていない閉じかっこを外す */
function trimUrl(text: string): string {
  let url = text.replace(TRAIL, '')
  for (const [open, close] of [['(', ')'], ['[', ']'], ['{', '}']] as const) {
    while (url.endsWith(close) && url.split(close).length > url.split(open).length) url = url.slice(0, -1).replace(TRAIL, '')
  }
  return url
}

function number(text: string | undefined): number | undefined {
  if (text === undefined) return undefined
  const value = Number(text)
  return Number.isSafeInteger(value) && value >= 1 ? value : undefined
}

/** ターミナルの1行から、開けるURLと作業フォルダー内のファイルを探す */
export function findTerminalLinks(text: string, folder: string): TerminalLink[] {
  const links: TerminalLink[] = []
  for (const match of text.matchAll(URL_PATTERN)) {
    const url = trimUrl(match[0])
    try { if (!/^https?:$/.test(new URL(url).protocol)) continue } catch { continue }
    links.push({ start: match.index, end: match.index + url.length, text: url, target: { kind: 'url', url } })
  }
  if (!folder) return links
  const taken = (start: number, end: number) => links.some((x) => start < x.end && x.start < end)
  for (const match of text.matchAll(PATH_PATTERN)) {
    const located = match[2] ?? match[4]
    let name = match[1]!
    let whole = match[0]
    if (located === undefined) whole = name = name.replace(TRAIL, '')
    const start = match.index, end = start + whole.length
    if (!name || taken(start, end)) continue
    // 区切りもなく拡張子もない言葉（ただの単語や数字）は、ファイルとみなさない
    const drive = /^[a-z]:[\\/]/i.test(name)
    const last = name.split(/[\\/]/).pop()!
    if (!drive && !/[\\/]/.test(name) && !/\.[^\d.]\w*$/.test(last)) continue
    if (/^\d+(\.\d+)*$/.test(last)) continue
    const resolved = resolveMarkdownLink(folder, name.replaceAll('\\', '/'))
    if (resolved?.kind !== 'file') continue
    const line = number(located)
    const column = line === undefined ? undefined : number(match[3] ?? match[5])
    links.push({ start, end, text: whole, target: { kind: 'file', path: resolved.path, ...(line === undefined ? {} : { line }), ...(column === undefined ? {} : { column }) } })
  }
  return links.sort((a, b) => a.start - b.start)
}
