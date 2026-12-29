import { phone } from './api.ts'
import { ImagePool, type Holder, type Load } from './image-pool.mts'

/**
 * 会話や画像一覧の画像は、画面に近づいたものだけを少しずつ読み込み、縮めた blob: URL で持つ。
 * 大きい画像を data: URL のまま何十枚も持つと、特にiPhoneでメモリが足りなくなって落ちるため。
 */
export const pool = new ImagePool({
  max: phone ? 12 : 24,
  concurrency: phone ? 2 : 3,
  revoke: (url) => { if (url.startsWith('blob:')) URL.revokeObjectURL(url) },
})

/** 会話に出す画像の長い辺。拡大表示では元の大きさを読み直す */
export const PREVIEW_SIDE = 768
/** 小さな枠に出す画像の長い辺 */
export const THUMB_SIDE = 256
/** これより小さいファイルで、縮める必要もなければ、そのまま使う */
const SMALL = 400_000

/** 拡大表示する画像。文字列ならそのまま、関数なら開くときに読み込む */
export type Picture = string | (() => Promise<string>)

export function dataUrlBlob(url: string): Blob {
  const comma = url.indexOf(',')
  const head = url.slice(5, comma)
  const type = head.split(';')[0] || 'application/octet-stream'
  if (!head.endsWith(';base64')) return new Blob([decodeURIComponent(url.slice(comma + 1))], { type })
  const binary = atob(url.slice(comma + 1))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new Blob([bytes], { type })
}

/** data: URL を、表示用に縮めた blob: URL にする。元の文字列はここで手放す */
export async function previewUrl(source: string, side: number, signal?: AbortSignal): Promise<string> {
  const blob = dataUrlBlob(source)
  // GIF は動きが止まるので縮めない
  if (blob.type === 'image/gif') return URL.createObjectURL(blob)
  let bitmap: ImageBitmap
  try { bitmap = await createImageBitmap(blob) } catch { return URL.createObjectURL(blob) }
  try {
    const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height, 1))
    if (signal?.aborted || (scale === 1 && blob.size <= SMALL)) return URL.createObjectURL(blob)
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const paint = canvas.getContext('2d')
    if (!paint) return URL.createObjectURL(blob)
    paint.imageSmoothingQuality = 'high'
    paint.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    // WebP を作れないブラウザー（iPhoneなど）は PNG になる
    const small = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.86))
    canvas.width = canvas.height = 0
    return URL.createObjectURL(small && small.size < blob.size ? small : blob)
  } finally {
    bitmap.close()
  }
}

/** 拡大表示のために読み込んだ data: URL を、閉じたら解放できる blob: URL にする */
export const fullUrl = (source: string) => source.startsWith('data:') ? URL.createObjectURL(dataUrlBlob(source)) : source

// 開いた直後のスクロールが落ち着く前に通り過ぎた画像は、読み始めない
const SETTLE = 150
const MARGIN = '300px 0px'

type Watched = { key: string; holder: Holder; load: Load; timer: ReturnType<typeof setTimeout> | undefined }
const watched = new WeakMap<Element, Watched>()
const observers = new WeakMap<Element, IntersectionObserver>()
let viewport: IntersectionObserver | undefined

function observer(root: Element | null) {
  let found = root ? observers.get(root) : viewport
  if (!found) {
    found = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        const item = watched.get(target)
        if (!item) continue
        clearTimeout(item.timer)
        item.timer = undefined
        if (isIntersecting) item.timer = setTimeout(() => { item.timer = undefined; pool.show(item.key, item.holder, item.load) }, SETTLE)
        else pool.hidden(item.key, item.holder)
      }
    }, { root, rootMargin: MARGIN })
    if (root) observers.set(root, found)
    else viewport = found
  }
  return found
}

/** 要素が画面に近づいたら読み込む。戻り値で見張りをやめる */
export function watchImage(element: Element, key: string, holder: Holder, load: Load): () => void {
  // スクロールする枠が分かれば、その前後も先に読み込む。分からなければ画面を基準にする
  const root = element.closest('.feed, .draw')
  const seen = observer(root)
  const item: Watched = { key, holder, load, timer: undefined }
  watched.set(element, item)
  seen.observe(element)
  // 返答の追記で作り直された場所などは、手元にあればすぐ出す（画面外なら、最初の通知で外れる）
  if (pool.has(key)) pool.show(key, holder, load)
  return () => {
    clearTimeout(item.timer)
    seen.unobserve(element)
    watched.delete(element)
    pool.detach(key, holder)
  }
}
