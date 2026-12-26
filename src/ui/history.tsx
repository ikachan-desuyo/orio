import { useEffect, useMemo, useState } from 'preact/hooks'
import { layout, type GraphRow } from '../core/graph.ts'
import type { ChangedFile, Commit, CommitDetail, History } from '../shared.ts'
import { hub, phone } from './api.ts'
import { Icon } from './parts.tsx'
import { STATES } from './viewer.tsx'

const PAGE = 300
const STEP = 14, HEIGHT = 34, MAX_LANES = 16
const COLORS = ['var(--ac)', '#6fb3d9', '#d98fb8', '#8fd3a3', '#d9a066', '#a99be0']
const color = (n: number) => COLORS[n % COLORS.length]!
const x = (lane: number) => lane * STEP + 10
const when = (time: number) => new Date(time).toLocaleString('ja', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

function Lines({ row, width, merge }: { row: GraphRow; width: number; merge: boolean }) {
  const half = HEIGHT / 2
  const curve = (x1: number, y1: number, x2: number, y2: number) => (x1 === x2 ? `M${x1} ${y1}V${y2}` : `M${x1} ${y1}C${x1} ${(y1 + y2) / 2} ${x2} ${(y1 + y2) / 2} ${x2} ${y2}`)
  return (
    <svg class="lines" width={width} height={HEIGHT} aria-hidden="true">
      {row.edges.map((e, i) => <path key={i} stroke={color(e.color)} d={curve(x(e.from), e.part === 'bottom' ? half : 0, x(e.to), e.part === 'top' ? half : HEIGHT)} />)}
      <circle cx={x(row.at)} cy={half} r="4.5" stroke={color(row.color)} fill={merge ? 'var(--bg)' : color(row.color)} />
    </svg>
  )
}

function Detail({ folder, commit, active, onOpen }: { folder: string; commit: Commit; active: string; onOpen(file: ChangedFile): void }) {
  const [data, setData] = useState<CommitDetail | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    hub.commit(folder, commit.hash).then((d) => { if (current) setData(d) }, (e: Error) => { if (current) setError(e.message) })
    return () => { current = false }
  }, [folder, commit.hash])
  if (error) return <p class="empty">{error}</p>
  if (!data) return <p class="empty">読み込んでいます</p>
  return (
    <div class="detail">
      <p class="msg">{data.message}</p>
      <p class="by">{commit.author}・{when(commit.at)}<br /><code>{commit.hash}</code></p>
      {commit.parents.length > 1 && <p class="by">合流のコミットです。1つ目の親との違いを表示しています。</p>}
      {data.files.map((f) => (
        <button class="task" key={f.path} title={f.path} aria-pressed={active === `${commit.hash}:${f.path}`} onClick={() => onOpen(f)}><small><span class={`st ${f.state}`}>{STATES[f.state]}</span><span class="name">{f.path}</span></small></button>
      ))}
      {data.note && <p class="by">{data.note}</p>}
    </div>
  )
}

/** コミットの履歴を、枝分かれの線と一緒に見せる（見るだけ） */
export function HistoryPane({ folder, version, active, onOpen, onClose }: { folder: string; version: number; active: string; onOpen(file: ChangedFile, commit: string): void; onClose(): void }) {
  const [data, setData] = useState<History | null>(null)
  const [count, setCount] = useState(PAGE)
  const [again, setAgain] = useState(0)
  const [open, setOpen] = useState('')
  useEffect(() => {
    let current = true
    hub.history(folder, count).catch((e: Error): History => ({ commits: [], more: false, note: e.message })).then((next) => {
      if (current) setData((before) => (JSON.stringify(before) === JSON.stringify(next) ? before : next))
    })
    return () => { current = false }
  }, [folder, version, count, again])
  const rows = useMemo(() => layout(data?.commits ?? []), [data])
  const lanes = rows.reduce((most, r) => Math.max(most, r.at + 1, ...r.after.map((a) => a.at + 1)), 1)
  const width = Math.min(lanes, MAX_LANES) * STEP + 8
  return (
    <section class="viewer" aria-label="コミットの履歴">
      <div class="head">
        {phone && <button class="icon" aria-label="戻る" onClick={onClose}><Icon name="back" /></button>}
        <h1>コミットの履歴</h1>
        <button class="icon" title="読み込み直す" aria-label="読み込み直す" onClick={() => setAgain((n) => n + 1)}><Icon name="reload" /></button>
        {!phone && <button class="icon" title="閉じる" aria-label="閉じる" onClick={onClose}><Icon name="x" /></button>}
      </div>
      <div class="graph">
        {data?.commits.map((c, i) => {
          const row = rows[i]!, on = open === c.hash
          return (
            <div key={c.hash}>
              <button class="commit" aria-expanded={on} onClick={() => setOpen(on ? '' : c.hash)}>
                <Lines row={row} width={width} merge={c.parents.length > 1} />
                <span class="subject">{c.refs.map((r) => <i key={`${r.kind}:${r.name}`} class={`ref ${r.kind} ${r.current ? 'current' : ''}`} title={r.current ? `${r.name}（今いる場所）` : r.name}>{r.name}</i>)}{c.subject || '（説明なし）'}</span>
                <span class="who">{c.author}</span><span class="date">{when(c.at)}</span><code>{c.hash.slice(0, 7)}</code>
              </button>
              {on && <div class="more">
                <svg class="lines" width={width} aria-hidden="true">{row.after.map((a) => <line key={a.at} x1={x(a.at)} x2={x(a.at)} y1="0" y2="100%" stroke={color(a.color)} />)}</svg>
                <Detail folder={folder} commit={c} active={active} onOpen={(f) => onOpen(f, c.hash)} />
              </div>}
            </div>
          )
        })}
        {data?.note && <p class="empty">{data.note}</p>}
        {data?.more && <button class="sub" onClick={() => setCount(count + PAGE)}>さらに古い履歴を表示</button>}
      </div>
    </section>
  )
}
