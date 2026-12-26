import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatQuotaReset, summarizeQuota } from '../src/ui/quota-format.mts'

const now = Date.parse('2026-12-27T00:00:00Z')
const minute = 60_000

test('利用枠のリセットまでの目安を分・時間・日で表示する', () => {
  assert.equal(formatQuotaReset(now + 45 * minute, now), 'リセットまで 約45分')
  assert.equal(formatQuotaReset(now + 175 * minute, now), 'リセットまで 約3時間')
  assert.equal(formatQuotaReset(now + 2880 * minute, now), 'リセットまで 約2日')
  assert.equal(formatQuotaReset(now + 1000, now), 'リセットまで 1分未満')
  assert.equal(formatQuotaReset(now, now), 'リセット時刻を経過')
  assert.equal(formatQuotaReset(now - minute, now), 'リセット時刻を経過')
  assert.equal(formatQuotaReset(null, now), '')
  assert.equal(formatQuotaReset(NaN, now), '')
})

test('一番残りの少ない枠と、その枠のリセットまでの目安を表示する', () => {
  const quota = (limits) => ({ service: 'codex', limits, note: '' })
  assert.deepEqual(summarizeQuota(quota([
    { label: '5時間', used: 62, resetsAt: now + 45 * minute },
    { label: '1週間', used: 93.4, resetsAt: now + 2880 * minute },
    { label: '不明', used: NaN, resetsAt: now },
  ]), now), { left: 100 - 93.4, reset: 'リセットまで 約2日' })
  assert.deepEqual(summarizeQuota(quota([{ label: '5時間', used: 110, resetsAt: null }]), now), { left: 0, reset: '' })
  assert.deepEqual(summarizeQuota(quota([{ label: '5時間', used: 0, resetsAt: null }]), now), { left: 100, reset: '' })
  assert.equal(summarizeQuota(quota([]), now), null)
  assert.equal(summarizeQuota(undefined, now), null)
})
