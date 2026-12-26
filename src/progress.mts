import type { ProgressStep } from './shared.ts'

export const MAX_PROGRESS_STEPS = 30
const MAX_STEP_LENGTH = 160

export function normalizeStep(text: unknown, status: unknown): ProgressStep | null {
  if (typeof text !== 'string') return null
  const line = text.replace(/\s+/gu, ' ').trim()
  if (!line) return null

  let state: ProgressStep['status']
  switch (status) {
    case 'pending': state = 'pending'; break
    case 'inProgress': case 'in_progress': case 'doing': state = 'doing'; break
    case 'completed': case 'done': state = 'done'; break
    default: return null
  }

  const chars = [...line.slice(0, 2 * MAX_STEP_LENGTH + 1)]
  const label = chars.length > MAX_STEP_LENGTH ? `${chars.slice(0, MAX_STEP_LENGTH - 1).join('')}…` : line
  return { text: label, status: state }
}

export function normalizeProgress(entries: unknown, textKey: 'step' | 'content' | 'text'): ProgressStep[] | null {
  if (!Array.isArray(entries)) return null
  const steps: ProgressStep[] = []
  for (const entry of entries) {
    const step = normalizeStep(entry?.[textKey], entry?.status)
    if (step) steps.push(step)
    if (steps.length === MAX_PROGRESS_STEPS) break
  }
  return steps
}

export function progressSummary(steps: readonly ProgressStep[] = []) {
  const total = steps.length
  const done = steps.filter((step) => step.status === 'done').length
  const current = steps.find((step) => step.status === 'doing')?.text
  return { done, total, percent: total ? Math.round(done * 100 / total) : 0, current }
}
