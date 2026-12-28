import type { ConversationRow } from './work-group.mts'

const PAGE_SIZE = 24
export type HistoryBoundary = { id: string; index: number } | null

export function rowId(row: ConversationRow): string {
  return row.kind === 'work' ? row.items[0].id : row.item.id
}

/** 直前の1ページの先頭。作業過程をまとめた行は途中で区切らない。 */
export function earlierBoundary(rows: ConversationRow[], end = rows.length): HistoryBoundary {
  const index = Math.max(0, end - PAGE_SIZE)
  return index ? { id: rowId(rows[index]!), index } : null
}

/** 追記で表示済みの行が隠れないよう、読み始めた行を覚える。 */
export function historyStart(rows: ConversationRow[], boundary: HistoryBoundary): number {
  if (!boundary) return 0
  const { id, index } = boundary
  if (rows[index] && rowId(rows[index]) === id) return index
  const found = rows.findIndex((row) => row.kind === 'work' ? row.items.some((item) => item.id === id) : row.item.id === id)
  // 暫定の返答が消えてその前後の作業がまとまったときも、境目の作業を表示する。
  return found >= 0 ? found : Math.min(Math.max(0, index - 1), Math.max(0, rows.length - 1))
}

/** 古い確認待ちも、そのタスクを開いている間は会話から答えられるようにする。 */
export function visibleConversation(rows: ConversationRow[], start: number): ConversationRow[] {
  const visible: ConversationRow[] = []
  for (let i = 0; i < start; i++) {
    const row = rows[i]!
    if (row.kind !== 'item') continue
    const { item } = row
    // 前の版の計画（plan）は、もう答えられないので、古いものは前に寄せたままにする
    if ((item.type === 'approval' || item.type === 'question') && item.status === 'waiting') visible.push(row)
  }
  return visible.concat(rows.slice(start))
}
