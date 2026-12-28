import type { ApprovalItem, Item, ThoughtItem, ToolItem } from '../shared.ts'
import { finishedToolTime, toolStart } from './tool-time.mts'

/** 作業過程。続けて並ぶと、1つの折りたたみにまとめる */
export type WorkItem = ToolItem | ThoughtItem | (ApprovalItem & { auto: true })
export type ConversationRow = { kind: 'item'; item: Item } | { kind: 'work'; items: [WorkItem, ...WorkItem[]] }

export const COMMAND_TITLE = 'コマンドを実行'

/** 道具の実行・考えている時間・任せた範囲での自動許可の記録。許可を求めるカードなどは入れない */
export function isWorkItem(item: Item): item is WorkItem {
  return item.type === 'tool' || item.type === 'thought' || (item.type === 'approval' && item.auto === true)
}

/** 続けて並ぶ作業過程をまとめる。1件だけのときは、そのまま1行で出す */
export function groupConversation(items: Item[]): ConversationRow[] {
  const rows: ConversationRow[] = []
  let run: [WorkItem, ...WorkItem[]] | undefined
  const flush = () => {
    if (run) rows.push(run.length > 1 ? { kind: 'work', items: run } : { kind: 'item', item: run[0] })
    run = undefined
  }
  for (const item of items) {
    if (isWorkItem(item)) {
      if (run) run.push(item)
      else run = [item]
    }
    else { flush(); rows.push({ kind: 'item', item }) }
  }
  flush()
  return rows
}

export interface WorkSummary {
  commands: number
  /** コマンド以外の道具（ファイル操作・検索など） */
  operations: number
  thoughts: number
  autos: number
  failed: number
  declined: number
  /** 実行中の道具の数と、そのうち最も早く始まった時刻 */
  runningTools: number
  runningToolStart: number | null
  /** 考えている最中なら、その始まり */
  thinking: boolean
  thinkingStart: number | null
  /** 終わったコマンドのうち、最も長くかかった時間 */
  longest: number | null
}

export function summarizeWork(items: WorkItem[]): WorkSummary {
  const s: WorkSummary = { commands: 0, operations: 0, thoughts: 0, autos: 0, failed: 0, declined: 0, runningTools: 0, runningToolStart: null, thinking: false, thinkingStart: null, longest: null }
  for (const item of items) {
    if (item.type === 'approval') { s.autos++; continue }
    if (item.type === 'thought') {
      s.thoughts++
      if (item.status === 'running') {
        s.thinking = true
        const start = toolStart(item)
        if (start !== null) s.thinkingStart = Math.min(s.thinkingStart ?? start, start)
      }
      continue
    }
    const command = item.title === COMMAND_TITLE
    if (command) s.commands++
    else s.operations++
    if (item.status === 'running') {
      s.runningTools++
      const start = toolStart(item)
      if (start !== null) s.runningToolStart = Math.min(s.runningToolStart ?? start, start)
      continue
    }
    if (item.status === 'failed') s.failed++
    if (item.status === 'declined') s.declined++
    const elapsed = command ? finishedToolTime(item) : null
    if (elapsed !== null) s.longest = Math.max(s.longest ?? elapsed, elapsed)
  }
  return s
}

export function workRunning(s: WorkSummary): boolean {
  return s.runningTools > 0 || s.thinking
}

/** 折りたたみの見出し。0件のものは省く */
export function workLabel(s: WorkSummary): { title: string; breakdown: string } {
  const parts = [
    s.commands && `コマンド ${s.commands}件`,
    s.operations && `操作 ${s.operations}件`,
    s.thoughts && `思考 ${s.thoughts}回`,
    s.autos && `自動許可 ${s.autos}件`,
  ].filter(Boolean)
  return { title: workRunning(s) ? '作業中' : '作業の経過', breakdown: parts.join('・') }
}
