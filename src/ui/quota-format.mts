import { leftOf, type Limit, type ServiceLimits } from '../shared.ts'

export function formatQuotaReset(resetsAt: number | null, now: number): string {
  if (resetsAt === null || !Number.isFinite(resetsAt)) return ''
  const minutes = (resetsAt - now) / 60_000
  if (minutes <= 0) return 'リセット時刻を経過'
  if (minutes < 1) return 'リセットまで 1分未満'
  if (minutes < 60) return `リセットまで 約${Math.round(minutes)}分`
  if (minutes < 1440) return `リセットまで 約${Math.round(minutes / 60)}時間`
  return `リセットまで 約${Math.round(minutes / 1440)}日`
}

/** 一番残りの少ない枠の割合と、その枠のリセット時刻を使う。 */
export function summarizeQuota(usage: ServiceLimits | undefined, now: number) {
  const left = leftOf(usage)
  if (left === null) return null
  const limiting = usage?.limits.reduce<Limit | undefined>((best, limit) =>
    Number.isFinite(limit.used) && (!best || limit.used > best.used) ? limit : best, undefined)
  return { left, reset: formatQuotaReset(limiting?.resetsAt ?? null, now) }
}
