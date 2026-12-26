import { useState } from 'preact/hooks'
import { progressSummary } from '../progress.mts'
import { SERVICES, type ServiceId, type SessionMeta, type Work } from '../shared.ts'
import type { MenuItem, OpenMenu } from './menu.tsx'
import { Icon, ProgressMeter } from './parts.tsx'

/** done は完了して閉じたタスク。通常の一覧には出さない */
export interface WorkGroup { work: Work; tasks: SessionMeta[]; done: SessionMeta[] }
/** 作業は最近動いた順、中のタスクはピン止めを先にして新しい順。閉じたものは閉じた順 */
export function groupWorks(works: Work[], sessions: SessionMeta[]): WorkGroup[] {
  const at = (g: WorkGroup) => Math.max(g.work.createdAt, ...g.tasks.map((x) => x.updatedAt), ...g.done.map((x) => x.closed!))
  return works.map((work) => {
    const all = sessions.filter((x) => x.work === work.id)
    return { work, tasks: all.filter((x) => !x.closed).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt), done: all.filter((x) => x.closed).sort((a, b) => b.closed! - a.closed!) }
  }).sort((a, b) => at(b) - at(a))
}
const when = (time: number) => {
  const date = new Date(time)
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString('ja', { hour: '2-digit', minute: '2-digit' }) : date.toLocaleDateString('ja', { month: 'numeric', day: 'numeric' })
}
export const Thread = ({ id }: { id: ServiceId }) => <i class="th" style={{ background: SERVICES[id].color }} />

export function WorkList({ groups, current, target, onOpen, onNew, onPin, onMenu, workMenu, taskMenu }: {
  groups: WorkGroup[]; current: string; /** 新しいタスクを書いている作業 */ target: string
  onOpen(task: SessionMeta): void; onNew(work: string): void; onPin(task: SessionMeta): void
  onMenu: OpenMenu; workMenu(work: Work): MenuItem[]; taskMenu(task: SessionMeta): MenuItem[]
}) {
  // 自分で開け閉めしたもの以外は、今のタスクか、動いているタスクがある作業だけを開いておく
  const [chosen, setChosen] = useState<Record<string, boolean>>({})
  /** 「完了済み」を開いている作業 */
  const [shown, setShown] = useState<Record<string, boolean>>({})
  return <>{groups.map(({ work, tasks, done }) => {
    const busy = tasks.filter((x) => x.status !== 'idle')
    const open = chosen[work.id] ?? (work.id === target || busy.length > 0 || [...tasks, ...done].some((x) => x.id === current))
    const showDone = shown[work.id] ?? done.some((x) => x.id === current)
    const turn = () => setChosen({ ...chosen, [work.id]: !open })
    return (
      <section class="group" key={work.id}>
        <div class="grouphead" onContextMenu={(e) => onMenu(e, workMenu(work))}>
          <button class="title" aria-expanded={open} title={work.title} onClick={() => { turn(); if (!open && tasks[0] && !tasks.some((x) => x.id === current)) onOpen(tasks[0]) }}>
            <Icon name="next" /><b>{work.title}</b>{!open && <small class={busy.some((x) => x.status === 'waiting') ? 'wait' : ''}>{busy.length ? (busy.some((x) => x.status === 'waiting') ? '確認待ち' : '作業中') : tasks.length}</small>}
          </button>
          <button class="icon" title="この作業にタスクを足す" aria-label={`${work.title}にタスクを足す`} onClick={() => { setChosen({ ...chosen, [work.id]: true }); onNew(work.id) }}><Icon name="plus" /></button>
          <button class="icon" title="作業の操作" aria-label={`${work.title}の操作`} onClick={(e) => onMenu(e, workMenu(work))}><Icon name="more" /></button>
        </div>
        {open && tasks.map((x) => (
          <div class={`taskrow ${x.pinned ? 'pinned' : ''}`} key={x.id} onContextMenu={(e) => onMenu(e, taskMenu(x))}>
            <button class="task" aria-pressed={x.id === current} onClick={() => onOpen(x)}><b>{x.lead && <i class="lead-mark">まとめ</i>}{x.title}</b>
              <small><Thread id={x.service} />{x.status === 'idle' ? `${SERVICES[x.service].label}・${when(x.updatedAt)}` : <span class={x.status === 'waiting' ? 'wait' : ''}>{x.status === 'waiting' ? '確認待ち' : x.activity}</span>}{x.inbox.length > 0 && <span class="wait">伝言{x.inbox.length}件</span>}{x.status === 'idle' && x.askers.length > 0 && <span>返事を待っています</span>}</small>
              {x.status === 'running' && !!x.progress?.length && <ProgressMeter {...progressSummary(x.progress)} />}
            </button>
            <button class="icon pin" title={x.pinned ? 'ピン止めを外す' : '一番上にピン止め'} aria-label={x.pinned ? 'ピン止めを外す' : '一番上にピン止め'} aria-pressed={x.pinned} onClick={() => onPin(x)}><Icon name="pin" /></button>
          </div>
        ))}
        {open && (target === work.id && !current ? <p class="writing">新しいタスクを書いています</p> : !tasks.length && <p class="empty">{done.length ? '動いているタスクはありません。' : 'タスクはまだありません。'}</p>)}
        {open && done.length > 0 && <>
          <button class="donehead" aria-expanded={showDone} onClick={() => setShown({ ...shown, [work.id]: !showDone })}><Icon name="check" />完了済み {done.length}件</button>
          {showDone && done.map((x) => (
            <div class="taskrow closed" key={x.id} onContextMenu={(e) => onMenu(e, taskMenu(x))}>
              <button class="task" aria-pressed={x.id === current} onClick={() => onOpen(x)}><b>{x.title}</b>
                <small><Thread id={x.service} />{`${SERVICES[x.service].label}・${when(x.closed!)}に完了`}</small>
              </button>
            </div>
          ))}
        </>}
      </section>
    )
  })}</>
}
