import type { ThoughtItem, ToolItem } from '../shared.ts'

/** 時間を測るもの。道具の実行と、考えている時間 */
type Timed = Pick<ToolItem | ThoughtItem, 'at' | 'status' | 'startedAt' | 'endedAt'>

export function toolStart(item: Timed): number | null {
  const start = item.startedAt ?? (item.status === 'running' ? item.at : undefined)
  return typeof start === 'number' && Number.isFinite(start) && start >= 0 ? start : null
}

export function finishedToolTime(item: Timed): number | null {
  const start = toolStart(item)
  const end = item.endedAt
  if (item.status === 'running' || start === null || end === undefined || !Number.isFinite(end) || end < start) return null
  return end - start
}

export function formatElapsed(ms: number): string {
  const total = Math.floor(ms / 1000)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor(total / 60) % 60
  const seconds = total % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  if (hours) return `${hours}h ${pad(minutes)}m ${pad(seconds)}s`
  if (minutes) return `${minutes}m ${pad(seconds)}s`
  return `${seconds}s`
}
