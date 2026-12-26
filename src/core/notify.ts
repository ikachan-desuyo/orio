import type { AttentionKind } from '../shared.ts'

/** PCの通知に出すタスク名の長さ。通知が読みにくくならないようにする */
const MAX_TITLE = 40

const WHAT: Record<AttentionKind, string> = {
  done: '作業が終わりました',
  failed: '問題が起きて止まりました',
  plan: '計画の確認を待っています',
  question: '質問への答えを待っています',
  approval: '許可を待っています',
}

/** PCの通知の文面。PCの中だけで出すので、どのタスクかを名前で示す（返答の本文は出さない） */
export function pcNotice(kind: AttentionKind, task: string, work = ''): { title: string; body: string } {
  const cut = (x: string) => { const one = x.replace(/\s+/g, ' ').trim(); return one.length > MAX_TITLE ? `${one.slice(0, MAX_TITLE - 1)}…` : one }
  const name = cut(task) || 'タスク'
  const place = cut(work)
  return { title: place && place !== name ? `Orio・${place}` : 'Orio', body: `「${name}」の${WHAT[kind]}` }
}

/** PCに通知するか。窓を前に出して見ているときは、うるさくしない */
export function shouldNotifyPc(on: boolean, view: { visible: boolean; focused: boolean; minimized: boolean } | null): boolean {
  if (!on) return false
  return !view || !view.visible || view.minimized || !view.focused
}
