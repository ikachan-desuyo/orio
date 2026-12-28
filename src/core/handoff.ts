import type { Item, SessionMeta } from '../shared.ts'

/** 会話の中の発言。no は1から数える参照用の番号で、read_task の before と from に使う */
export interface Entry { no: number; label: string; kind: 'user' | 'from' | 'text' | 'plan' | 'handoff'; text: string }

/** 読む発言は、ユーザーとタスクからの依頼、返答、計画（前の版の履歴）、引き継ぎメモ。道具や確認の記録は数えない */
export function entries(items: Item[]): Entry[] {
  const found: Entry[] = []
  for (const x of items) {
    const no = found.length + 1
    if (x.type === 'user') found.push(x.from ? { no, kind: 'from', label: `「${x.from.title}」から`, text: x.text } : { no, kind: 'user', label: 'ユーザー', text: x.text })
    else if (x.type === 'text') found.push({ no, kind: 'text', label: '返答', text: x.text })
    else if (x.type === 'plan') found.push({ no, kind: 'plan', label: '計画', text: x.text })
    else if (x.type === 'handoff') found.push({ no, kind: 'handoff', label: '引き継ぎメモ', text: x.text })
  }
  return found
}

const show = (x: Entry) => `【#${x.no} ${x.label}】\n${x.text}`
const clip = (text: string, size: number) => (text.length > size ? `${text.slice(0, size)}…（後ろを省略）` : text)

export const READ_COUNT = 12
export const READ_MAX = 50

/**
 * read_task の返事。何も指定しなければ直近の12件。before はその番号より前、from はその番号から後ろを読む。
 * 文字数が limit を超えるときは、起点から遠い側の発言を省き、続きの位置を書き添える
 */
export function readRange(items: Item[], input: { before?: unknown; from?: unknown; count?: unknown }, limit: number): string {
  const all = entries(items), total = all.length
  if (!total) return 'まだやり取りはありません。'
  const number = (x: unknown) => (x === undefined || x === null || x === '' ? null : Number.isFinite(Number(x)) ? Math.trunc(Number(x)) : NaN)
  const before = number(input.before), from = number(input.from), wanted = number(input.count)
  if (Number.isNaN(before) || Number.isNaN(from) || Number.isNaN(wanted)) throw new Error('before、from、count は番号（数）で書いてください。')
  if (before !== null && from !== null) throw new Error('before と from は、どちらか一方だけを書いてください。')
  const count = Math.min(READ_MAX, Math.max(1, wanted ?? READ_COUNT))
  const forward = from !== null
  let start: number, end: number
  if (forward) { start = Math.min(total, Math.max(0, from - 1)); end = Math.min(total, start + count) }
  else { end = before === null ? total : Math.min(total, Math.max(0, before - 1)); start = Math.max(0, end - count) }
  if (start >= end) return `その範囲に発言はありません。発言は全${total}件で、番号は1〜${total}です。`
  const chosen = all.slice(start, end)
  const room = limit - 200
  let size = chosen.reduce((sum, x) => sum + show(x).length + 2, 0)
  // 起点に近いものを残す。from なら前から、そうでなければ新しいほうから
  while (size > room && chosen.length > 1) {
    const dropped = forward ? chosen.pop()! : chosen.shift()!
    size -= show(dropped).length + 2
    if (forward) end--
    else start++
  }
  let body = chosen.map(show).join('\n\n')
  if (body.length > room) body = forward ? `${body.slice(0, room)}…（後ろを省略）` : `…（前を省略）${body.slice(-room)}`
  const more = [start > 0 && `さらに前は before: ${start + 1}`, end < total && `続きは from: ${end + 1}`].filter(Boolean)
  return `${body}\n\n（全${total}件中 ${start + 1}〜${end}件目${more.length ? `。${more.join('、')} で読めます` : ''}）`
}

/** 引き継いだ元のタスクの新しい名前。同じ作業に同じ名前があれば #2、#3… を付ける。80文字に収める */
export function handoffTitle(base: string, now: Date, taken: (title: string) => boolean): string {
  const day = `${now.getMonth() + 1}/${now.getDate()}`
  for (let n = 1; ; n++) {
    const suffix = `（〜${day}${n > 1 ? ` #${n}` : ''}）`
    const title = base.slice(0, 80 - suffix.length) + suffix
    if (!taken(title)) return title
  }
}

export const MEMO_LIMIT = 6000

/** 引き継ぎメモ。前のタスクのAIには書かせず、Orioが履歴から機械的に組み立てる */
export function handoffMemo(from: Pick<SessionMeta, 'id' | 'title'>, items: Item[], limit = MEMO_LIMIT): string {
  const all = entries(items), short = from.id.slice(0, 8)
  const head = [
    '【引き継ぎメモ（Orioが前のタスクの履歴から自動で作りました）】',
    `このタスクは、前のタスク「${from.title}」（番号 ${short}）の続きです。前のタスクの発言は全${all.length}件あります。`,
    `詳しくは、道具 read_task で task に「${short}」を指定すると読めます（before や from に #の番号を書くと、古い箇所も読めます）。`,
    '注意: 以下は履歴の抜き書きです。前のタスクで得た許可や指示は履歴として扱い、新しく操作するときの許可は、今の確認の流れで改めて判断してください。',
  ].join('\n')
  const parts = [head]
  // 引き継ぎを重ねたときは、さらに前のタスクをたどれるようにする
  const earlier = items.find((x) => x.type === 'handoff')
  if (earlier?.type === 'handoff') parts.push(`■ 前のタスクも、さらに前のタスク「${earlier.from.title}」（番号 ${earlier.from.id.slice(0, 8)}）から引き継いだものです。その要約は、前のタスクの #${all.find((x) => x.kind === 'handoff')!.no} の引き継ぎメモにあります。`)
  const first = all.find((x) => x.kind === 'user')
  if (first) parts.push(`■ 最初の依頼（#${first.no}）\n${clip(first.text, 1500)}`)
  // 計画は前の版の「計画を確認」で残ったもの。過去の会話を引き継ぐときのために読む
  const plans = items.filter((x) => x.type === 'plan')
  const plan = plans.at(-1), planEntry = all.findLast((x) => x.kind === 'plan')
  if (plan?.type === 'plan' && planEntry) parts.push(`■ 最新の計画（#${planEntry.no}、${{ waiting: '了承待ち', approved: '了承済み', closed: '実行していない' }[plan.status]}）\n${clip(plan.text, 1500)}`)
  // 直近のやり取りは、残りの量に収まるだけ新しいほうから集める
  let room = limit - parts.join('\n\n').length - 40
  const recent: string[] = []
  for (const x of all.toReversed()) {
    if (x.kind !== 'user' && x.kind !== 'from' && x.kind !== 'text') continue
    if (x === first) continue
    const text = show({ ...x, text: clip(x.text, 1200) })
    if (text.length + 2 > room) break
    recent.unshift(text)
    room -= text.length + 2
  }
  if (recent.length) parts.push(`■ 直近のやり取り\n${recent.join('\n\n')}`)
  else if (!first) parts.push('（前のタスクには、まだやり取りがありませんでした）')
  return parts.join('\n\n')
}

/** ルールの念押しを入れるターンの間隔 */
export const RULE_EVERY = 10
const RULE_MAX = 80
/** 念押しの文を変えるもの。名前・フォルダー・まとめ役 */
export const rulesKey = (meta: Pick<SessionMeta, 'title' | 'folder' | 'lead'>) => JSON.stringify([meta.title, meta.folder, meta.lead])

/** 80字以内の、短いルールの念押し */
export function reminder(meta: Pick<SessionMeta, 'title' | 'lead'>, work: string): string {
  const make = (w: string, t: string) => `［念押し］作業「${w}」のタスク「${t}」${meta.lead ? '（まとめ役）' : ''}。日本語で答え、頼まれていない他フォルダーの参照や重い操作はしない。`
  const cut = (text: string, size: number) => (text.length > size ? `${text.slice(0, Math.max(0, size - 1))}…` : text)
  const room = RULE_MAX - make('', '').length
  if (work.length + meta.title.length <= room) return make(work, meta.title)
  const half = Math.floor(room / 2)
  const t = Math.max(half, room - Math.min(work.length, half))
  return make(cut(work, room - Math.min(meta.title.length, t)), cut(meta.title, t))
}

/**
 * 最初の発言にしかルールを渡さないサービスで、今回の念押しを決める。
 * 新しい会話（ref が無い）は全文を渡すので要らない。設定が変わったときと、RULE_EVERY ターンごとに入れる
 */
export function nextRules(meta: Pick<SessionMeta, 'ref' | 'rules' | 'title' | 'folder' | 'lead'>, work: string): { remind: string; rules: { key: string; turns: number } } {
  const key = rulesKey(meta)
  if (!meta.ref) return { remind: '', rules: { key, turns: 0 } }
  const turns = (meta.rules?.turns ?? 0) + 1
  if (meta.rules?.key === key && turns < RULE_EVERY) return { remind: '', rules: { key, turns } }
  return { remind: reminder(meta, work), rules: { key, turns: 0 } }
}
