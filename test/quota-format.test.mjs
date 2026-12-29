import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatQuotaReset, summarizeQuota } from '../src/ui/quota-format.mts'

const now = Date.parse('2026-12-27T00:00:00Z')
const minute = 60_000

test('利用枠のリセットまでの目安を分・時間・日で表示する', () => {
  assert.equal(formatQuotaReset(now + 45 * minute, now), '約45分で回復')
  assert.equal(formatQuotaReset(now + 175 * minute, now), '約3時間で回復')
  assert.equal(formatQuotaReset(now + 2880 * minute, now), '約2日で回復')
  assert.equal(formatQuotaReset(now + 1000, now), '1分未満で回復')
  assert.equal(formatQuotaReset(now, now), 'リセット時刻経過')
  assert.equal(formatQuotaReset(now - minute, now), 'リセット時刻経過')
  assert.equal(formatQuotaReset(null, now), '')
  assert.equal(formatQuotaReset(NaN, now), '')
})

const quota = (service, ...limits) => ({ service, limits, note: '' })
const limit = (label, used, resetsAt = null) => ({ label, used, resetsAt })

test('Codexの5時間枠と1週間枠は期間順に並び、それぞれの残りとリセットを表示する', () => {
  const summary = summarizeQuota(quota('codex',
    limit('Codex Spark 5時間', 98),
    limit('1週間', 93.4, now + 2880 * minute),
    limit('5時間', 62, now + 45 * minute),
  ), now)
  assert.deepEqual(summary.windows, [
    { label: '5時間', left: 38, reset: '約45分で回復' },
    { label: '1週間', left: 100 - 93.4, reset: '約2日で回復' },
  ])
  assert.match(summary.title, /Codex Spark 5時間 残り2%（リセット不明）/)
  assert.match(summary.title, /1週間 残り7%（約2日で回復）/)
  assert.match(summary.title, /5時間 残り38%（約45分で回復）/)
})

test('Codexのサービス名付きの枠も5時間と1週間で表示する', () => {
  const summary = summarizeQuota(quota('codex', limit('codex 5時間', 0), limit('Codex 1週間', 110)), now)
  assert.deepEqual(summary.windows, [
    { label: '5時間', left: 100, reset: '' },
    { label: '1週間', left: 0, reset: '' },
  ])
})

test('Claude Codeは全体枠を表示し、ツールチップにモデル別枠も含める', () => {
  const summary = summarizeQuota(quota('claude',
    limit('Opus 1週間', 98),
    limit('5時間', 12),
    limit('1週間', 70),
    limit('Sonnet 1週間', 90),
  ), now)
  assert.deepEqual(summary.windows.map(({ label, left }) => [label, left]), [['5時間', 88], ['1週間', 30]])
  assert.match(summary.title, /Opus 1週間 残り2%/)
  assert.match(summary.title, /Sonnet 1週間 残り10%/)
})

test('GeminiはGeminiグループの2枠を表示し、ツールチップに他の期間やグループも含める', () => {
  const summary = summarizeQuota(quota('gemini',
    limit('Claude・GPT 5時間', 99),
    limit('Claude・GPT 1週間', 95),
    limit('Gemini 1週間', 25),
    limit('Gemini 5時間', 40),
    limit('Gemini 1日', 80),
  ), now)
  assert.deepEqual(summary.windows.map(({ label, left }) => [label, left]), [['5時間', 60], ['1週間', 75]])
  assert.deepEqual(summary.title.split('\n').map((line) => line.split(' 残り')[0]), [
    'Claude・GPT 5時間', 'Claude・GPT 1週間', 'Gemini 1週間', 'Gemini 5時間', 'Gemini 1日',
  ])
})

test('代表枠が片方だけなら取得できた枠を表示する', () => {
  const summary = summarizeQuota(quota('claude', limit('5時間', 12), limit('Opus 1週間', 99)), now)
  assert.deepEqual(summary.windows, [{ label: '5時間', left: 88, reset: '' }])
})

test('代表枠のないサービスは残りが最も少ない枠を元のラベルで表示する', () => {
  const summary = summarizeQuota(quota('gemini', limit('Claude・GPT 5時間', 12), limit('Claude・GPT 1週間', 99)), now)
  assert.deepEqual(summary.windows, [{ label: 'Claude・GPT 1週間', left: 1, reset: '' }])
  assert.match(summary.title, /Claude・GPT 5時間 残り88%/)
})

test('1枠のサービスは元のラベルで表示し、利用率が不明な枠は除く', () => {
  const summary = summarizeQuota(quota('copilot',
    limit('月間', 72, now + 1440 * minute),
    limit('不明', NaN, now),
  ), now)
  assert.deepEqual(summary, {
    windows: [{ label: '月間', left: 28, reset: '約1日で回復' }],
    title: '月間 残り28%（約1日で回復）',
  })
  assert.equal(summarizeQuota(quota('copilot', limit('不明', NaN)), now), null)
  assert.equal(summarizeQuota(quota('codex'), now), null)
  assert.equal(summarizeQuota(undefined, now), null)
})
