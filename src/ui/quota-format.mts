import type { ServiceLimits } from '../shared.ts'

const periods = ['5時間', '1週間']
export const unknownQuotaReset = 'リセット不明'

export function formatQuotaReset(resetsAt: number | null, now: number): string {
  if (resetsAt === null || !Number.isFinite(resetsAt)) return ''
  const minutes = (resetsAt - now) / 60_000
  if (minutes <= 0) return 'リセット時刻経過'
  if (minutes < 1) return '1分未満で回復'
  if (minutes < 60) return `約${Math.round(minutes)}分で回復`
  if (minutes < 1440) return `約${Math.round(minutes / 60)}時間で回復`
  return `約${Math.round(minutes / 1440)}日で回復`
}

/** サービスの代表枠を期間順に並べ、内訳には受け取った枠をすべて載せる。 */
export function summarizeQuota(usage: ServiceLimits | undefined, now: number) {
  if (!usage) return null
  const all = usage.limits.filter((limit) => Number.isFinite(limit.used)).map((limit) => ({
    label: limit.label,
    left: Math.max(0, Math.min(100, 100 - limit.used)),
    reset: formatQuotaReset(limit.resetsAt, now),
  }))
  if (!all.length) return null

  const primary = periods.flatMap((label) => {
    const name = usage.service === 'gemini' ? `gemini ${label}` : label
    const limit = all.find((x) => x.label.toLowerCase() === name)
      ?? (usage.service === 'codex' ? all.find((x) => x.label.toLowerCase() === `codex ${label}`) : undefined)
    return limit ? [{ ...limit, label }] : []
  })
  // 代表枠が取得できなければ、残りが最も少ない枠を元の名前で載せる。
  const windows = primary.length ? primary : [all.reduce((best, limit) => limit.left < best.left ? limit : best)]
  const title = all.map((x) => `${x.label} 残り${Math.round(x.left)}%（${x.reset || unknownQuotaReset}）`).join('\n')
  return { windows, title }
}
