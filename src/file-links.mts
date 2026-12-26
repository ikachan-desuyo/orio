type MarkdownLink =
  | { kind: 'external' | 'anchor'; href: string }
  | { kind: 'file'; href: string; path: string; line?: number }

const FILE_PREFIX = /^file:\/\/(?:localhost)?(?=\/(?![\\/]))/i
const DRIVE_PATH = /^[a-z]:\//i

/** Markdown のファイルリンクを作業フォルダー内に絞る。実パスはファイルを読むときに確かめる。 */
export function resolveMarkdownLink(folder: string, href: string): MarkdownLink | null {
  const source = href.trim()
  if (!source || /[\x00-\x1f\x7f]/.test(source)) return null
  if (/^https?:\/\//i.test(source)) return { kind: 'external', href: source }
  if (source.startsWith('#')) return { kind: 'anchor', href: source }

  const fileUrl = /^file:/i.test(source)
  if (!folder || (fileUrl && (!FILE_PREFIX.test(source) || source.includes('?')))) return null
  const reference = source.replace(FILE_PREFIX, '')
  const fragment = /#L(\d+)(?:-L?\d+)?$/i.exec(reference)
  const pathPart = fragment ? reference.slice(0, fragment.index) : reference
  if (fileUrl && pathPart.includes('#')) return null

  let name = pathPart
  try { name = decodeURIComponent(pathPart) } catch { if (fileUrl) return null }
  name = name.replaceAll('\\', '/').replace(/^\/(?=[a-z]:\/)/i, '')
  if (!name.isWellFormed()) return null

  const location = fragment ?? /:(\d+)(?::\d+)?$/.exec(name)
  const line = location ? Number(location[1]) : undefined
  if (line !== undefined && (!Number.isSafeInteger(line) || line < 1)) return null

  // ドライブ名と「名前.拡張子:行」以外のスキームはファイルとしても扱わない。
  const scheme = /^([a-z][a-z\d+.-]*):/i.exec(name)
  if (scheme && !DRIVE_PATH.test(name) && !(location && !fragment && scheme[1]!.includes('.'))) return null
  if (location && !fragment) name = name.slice(0, location.index)

  const absolute = name.startsWith('/') || DRIVE_PATH.test(name)
  if (name.startsWith('//') && !source.startsWith('\\\\')) return null
  if (absolute) {
    const prefix = `${folder.replaceAll('\\', '/').replace(/\/+$/, '')}/`
    const windows = DRIVE_PATH.test(prefix) || prefix.startsWith('//')
    if (!(windows ? name.toLowerCase().startsWith(prefix.toLowerCase()) : name.startsWith(prefix))) return null
    name = name.slice(prefix.length)
  }

  const parts: string[] = []
  for (const part of name.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (fileUrl || !parts.length) return null
      parts.pop()
    } else {
      if (/[<>:"|?*\x00-\x1f\x7f]|[. ]$/.test(part)) return null
      parts.push(part)
    }
  }
  if (!parts.length) return null

  // 相対URLとして渡し、file: を HTML の href に残さない。記号はファイル名の一部として保つ。
  const hash = fragment?.[0] ?? (line === undefined ? '' : `#L${line}`)
  const local = `./${parts.map((part) => encodeURIComponent(part)).join('/')}${hash}`
  return { kind: 'file', href: fileUrl || absolute || scheme ? local : source, path: parts.join('/'), line }
}
