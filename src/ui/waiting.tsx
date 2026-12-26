import { useState } from 'preact/hooks'
import type { PendingApproval } from '../shared.ts'
import { Approval, Dialog, Icon } from './parts.tsx'

/** どの画面にいても出す、許可待ちの知らせ */
export function WaitingBar({ count, onOpen }: { count: number; onOpen(): void }) {
  return <button class="waitbar" aria-live="polite" onClick={onOpen}><i class="dot" />許可待ち {count}件<span>確認する</span></button>
}

/** すべてのタスクの許可待ち。会話を開かずに、ここで内容を見て答えられる */
export function WaitingList({ pending, focus, missed, onClose, onOpenTask, onReload, onError }: {
  pending: PendingApproval[]
  /** 通知から開いた許可 */
  focus: string
  /** 通知から開いた許可が、もう答え済みだった */
  missed: boolean
  onClose(): void; onOpenTask(id: string): void; onReload(): void; onError(error: unknown): void
}) {
  const [note, setNote] = useState('')
  return (
    <Dialog kind="waiting" label="許可待ち" onClose={onClose}>
      <div class="top"><h2>許可待ち</h2><button class="icon" aria-label="閉じる" title="閉じる" onClick={onClose}><Icon name="x" /></button></div>
      {missed && <p class="note info" role="status">この許可は、すでにPCやほかの画面で答え済みか、作業が終わっています。</p>}
      {note && <p class="note info" role="status">{note}</p>}
      {!pending.length && <p class="empty">今、答えを待っている許可はありません。</p>}
      {pending.map(({ session, item }) => (
        <Approval key={item.id} item={item} from={session} focus={item.id === focus} onOpen={() => onOpenTask(session.id)}
          act={(run) => {
            run(session.id).then(() => { setNote(''); onReload() }, (error: Error) => {
              // PCや別のスマホで先に答えていた
              if (/もう終わっています/.test(error?.message ?? '')) { setNote('この許可は、ほかの画面で答え済みでした。'); onReload() } else onError(error)
            })
          }} />
      ))}
    </Dialog>
  )
}
