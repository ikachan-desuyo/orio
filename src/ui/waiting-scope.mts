import type { PendingApproval } from '../shared.ts'

/**
 * 許可待ちのバーと一覧に出すもの。
 * スマホはすべて。PCは、今会話を開いているタスクの許可は目の前に出ているので外す。
 * open は今開いているタスクの番号（開いていなければ空）。
 */
export function waitingScope(pending: PendingApproval[], { phone, open }: { phone: boolean; open: string }): PendingApproval[] {
  if (phone || !open) return pending
  return pending.filter((x) => x.session.id !== open)
}

/** バーの言葉。PCでタスクを開いているときは、ほかのタスクの分だと分かるようにする */
export function waitingLabel(count: number, { phone, open }: { phone: boolean; open: string }): string {
  return `${!phone && open ? 'ほかのタスクで許可待ち' : '許可待ち'} ${count}件`
}
