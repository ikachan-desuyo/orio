import { crc32 } from 'node:zlib'

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** PNGのtEXtはLatin-1なので、UnicodeはJSONのエスケープで保存する */
export function recordDraw(data: Buffer, conditions: object): Buffer {
  if (data.subarray(0, SIGNATURE.length).equals(SIGNATURE)) {
    for (let at = SIGNATURE.length; at + 12 <= data.length;) {
      const size = data.readUInt32BE(at), end = at + 12 + size
      if (end > data.length) break
      if (size === 0 && data.toString('ascii', at + 4, at + 8) === 'IEND') {
        const json = JSON.stringify(conditions).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
        const body = Buffer.from(`tEXtOrio\0${json}`, 'ascii')
        const chunk = Buffer.alloc(body.length + 8)
        chunk.writeUInt32BE(body.length - 4, 0)
        body.copy(chunk, 4)
        chunk.writeUInt32BE(crc32(body), chunk.length - 4)
        return Buffer.concat([data.subarray(0, at), chunk, data.subarray(at)])
      }
      at = end
    }
  }
  throw new Error('届いた画像を読み取れませんでした。')
}
