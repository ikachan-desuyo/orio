const MIME = new Map([
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.gif', 'image/gif'],
  ['.webp', 'image/webp'], ['.bmp', 'image/bmp'], ['.ico', 'image/x-icon'],
])

export function fileImageMime(name: string): string | undefined {
  const base = name.split(/[\\/]/).at(-1)!
  const dot = base.lastIndexOf('.')
  return dot > 0 ? MIME.get(base.slice(dot).toLowerCase()) : undefined
}

/** Markdown の画像を、作業フォルダー内の読み込み候補に絞る。実パスは読み込み側で確かめる。 */
export function resolveMarkdownImage(folder: string, href: string): string | null {
  const source = href.trim()
  const filePrefix = /^file:\/\/(?:localhost)?(?=\/(?!\/))/i
  if (!folder || (/^file:/i.test(source) && (!filePrefix.test(source) || /[?#]/.test(source)))) return null

  // URL として正規化する前に、エンコードされた区切りや上位パスも検査する。
  let name: string
  try { name = decodeURIComponent(source.replace(filePrefix, '')).replaceAll('\\', '/').replace(/^\/(?=[a-z]:\/)/i, '') } catch { return null }

  if (/^(?:[a-z]:)?\//i.test(name)) {
    if (name.startsWith('//') && !source.startsWith('\\\\')) return null
    const root = folder.replaceAll('\\', '/').replace(/\/+$/, '')
    const prefix = `${root}/`
    const windows = /^(?:[a-z]:\/|\/\/)/i.test(prefix)
    if (!(windows ? name.toLowerCase().startsWith(prefix.toLowerCase()) : name.startsWith(prefix))) return null
    name = name.slice(prefix.length)
  }

  const parts = name.split('/').filter((part) => part && part !== '.')
  if (parts.some((part) => /[<>:"|?*\x00-\x1f]|[. ]$/.test(part))) return null
  return fileImageMime(parts.at(-1) ?? '') ? parts.join('/') : null
}
