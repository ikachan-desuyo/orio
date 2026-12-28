import type { Item, Session } from './shared.ts'

/** これより短い本文は、そのまま送る（開くたびに取りに行くほうが遅い） */
export const CLIP_OVER = 600
/** 閉じた見出しに出す1行目の長さ */
const HEAD = 200

/** 見出しに出す1行目だけを残す。続きがあれば改行を1つ残し、「1行目だけか」の見た目を保つ */
function headOf(text: string): string {
  const newline = text.indexOf('\n')
  const line = newline < 0 ? text : text.slice(0, newline)
  return line.length > HEAD ? line.slice(0, HEAD) + '…' : line
}

/**
 * 画面に最初に送る形。閉じて表示する道具・思考の長い本文と、任せた範囲での自動許可の長い説明を省く。
 * 動いている道具・思考は、追記が続くのでそのまま送る。省いたものは clipped を付け、開いたときに読み直す。
 */
export function lightItem(item: Item): Item {
  if (item.type === 'tool' && item.status !== 'running') {
    if (item.detail.length + item.output.length <= CLIP_OVER) return item
    const head = headOf(item.detail)
    // 1行目が空でも、詳細があったことは見出しの出し方に効くので、改行を残す
    return { ...item, detail: head || (item.detail ? '\n' : ''), output: '', clipped: true }
  }
  if (item.type === 'thought' && item.status !== 'running') {
    if (item.text.length <= CLIP_OVER) return item
    return { ...item, text: headOf(item.text) || '…', clipped: true }
  }
  if (item.type === 'approval' && item.auto === true && item.status !== 'waiting') {
    // 確かめずに許可した記録は、見出しのヒントにしか使わない
    if (item.detail.length <= CLIP_OVER) return item
    return { ...item, detail: item.detail.slice(0, CLIP_OVER) + '…' }
  }
  return item
}

export function lightSession(session: Session): Session {
  return { ...session, items: session.items.map(lightItem) }
}
