import type { ImageInput } from '../shared.ts'

export interface Draft { id: string; url: string; image: ImageInput }

const KEEP = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
// これより大きい画像は、サービス側で断られたり縮められたりするので、先に縮める
const MAX_SIDE = 2000
const MAX_BYTES = 3_500_000
export const MAX_IMAGES = 10

const toUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = () => resolve(reader.result as string)
  reader.onerror = () => reject(reader.error)
  reader.readAsDataURL(blob)
})

export async function readImage(file: Blob): Promise<Draft> {
  let bitmap: ImageBitmap
  try { bitmap = await createImageBitmap(file) } catch { throw new Error('この画像は読み取れませんでした。') }
  const side = Math.max(bitmap.width, bitmap.height)
  let blob = file
  if (!KEEP.has(file.type) || side > MAX_SIDE || file.size > MAX_BYTES) {
    const scale = Math.min(1, MAX_SIDE / side)
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)))
    const paint = canvas.getContext('2d')!
    paint.imageSmoothingQuality = 'high'
    paint.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    blob = await canvas.convertToBlob({ type: 'image/png' })
    if (blob.size > MAX_BYTES) {
      // JPEGには透明が無いので、下に白を敷く
      paint.globalCompositeOperation = 'destination-over'
      paint.fillStyle = '#fff'
      paint.fillRect(0, 0, canvas.width, canvas.height)
      blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.88 })
    }
  }
  bitmap.close()
  const url = await toUrl(blob)
  return { id: crypto.randomUUID(), url, image: { mime: blob.type, data: url.slice(url.indexOf(',') + 1) } }
}
