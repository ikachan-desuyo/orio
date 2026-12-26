import type { ComponentChildren } from 'preact'
import { useEffect, useMemo, useState } from 'preact/hooks'
import { layout, tree, WORKING, type GraphRow, type TreeNode } from '../core/graph.ts'
import type { ChangedFile, Changes, Commit, CommitDetail, CommitRef, History } from '../shared.ts'
import { hub, phone } from './api.ts'
import { Icon } from './parts.tsx'
import { byPlace, ChangeRow } from './viewer.tsx'

const PAGE = 300
const STEP = 16, HEIGHT = 30, MAX_LANES = 16
const COLORS = ['#0085d9', '#d9008f', '#00b80a', '#d98500', '#a300d9', '#e5484d', '#00c2b8', '#e138e8', '#85c900', '#dc5b23', '#6f24d6', '#d9b800']
const color = (n: number) => (n < 0 ? '#808080' : COLORS[n % COLORS.length]!)
const x = (lane: number) => lane * STEP + 14
const when = (time: number) => new Date(time).toLocaleString('ja', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })

function Lines({ row, width, hollow }: { row: GraphRow; width: number; hollow: boolean }) {
  const half = HEIGHT / 2
  const curve = (x1: number, y1: number, x2: number, y2: number) => (x1 === x2 ? `M${x1} ${y1}V${y2}` : `M${x1} ${y1}C${x1} ${(y1 + y2) / 2} ${x2} ${(y1 + y2) / 2} ${x2} ${y2}`)
  return (
    <svg class="lines" width={width} height={HEIGHT} aria-hidden="true">
      {row.edges.map((e, i) => <path key={i} stroke={color(e.color)} stroke-dasharray={e.color < 0 ? '3 3' : undefined} d={curve(x(e.from), e.part === 'bottom' ? half : 0, x(e.to), e.part === 'top' ? half : HEIGHT)} />)}
      <circle cx={x(row.at)} cy={half} r="4" stroke={color(row.color)} fill={hollow ? 'var(--bg)' : color(row.color)} />
    </svg>
  )
}

/** 同じ名前のリモートのブランチは、手元のブランチの札にまとめる */
function Refs({ refs, tint }: { refs: CommitRef[]; tint: string }) {
  const locals = new Set(refs.filter((r) => r.kind === 'branch').map((r) => r.name))
  const split = (r: CommitRef) => { const at = r.name.indexOf('/'); return { remote: r.name.slice(0, at), name: r.name.slice(at + 1) } }
  const remotes = refs.filter((r) => r.kind === 'remote')
  return <>{refs.filter((r) => r.kind !== 'remote' || !locals.has(split(r).name)).map((r) => {
    const pairs = r.kind === 'branch' ? remotes.filter((o) => split(o).name === r.name).map((o) => split(o).remote) : []
    return (
      <span key={`${r.kind}:${r.name}`} class={`ref ${r.current ? 'current' : ''}`} style={{ '--tint': tint }} title={[r.name, ...pairs.map((p) => `${p}/${r.name}`)].join('、') + (r.current ? '（今いる場所）' : '')}>
        <Icon name={r.kind === 'tag' ? 'tag' : 'history'} /><b>{r.name}</b>{pairs.map((p) => <i key={p}>{p}</i>)}
      </span>
    )
  })}</>
}

type Open = (file: ChangedFile) => void
function Tree({ nodes, depth = 0, onOpen }: { nodes: TreeNode<ChangedFile>[]; depth?: number; onOpen: Open }) {
  const [closed, setClosed] = useState<Set<string>>(new Set())
  return <>{nodes.map((n) => (n.file ? <ChangeRow key={n.file.path} file={n.file} depth={depth} onOpen={onOpen} /> : (
    <div key={`${n.name}/`}>
      <button class="leaf dir" style={{ paddingLeft: `${8 + depth * 20}px` }} aria-expanded={!closed.has(n.name)} onClick={() => { const next = new Set(closed); if (!next.delete(n.name)) next.add(n.name); setClosed(next) }}><Icon name="files" /><span class="name">{n.name}</span></button>
      {!closed.has(n.name) && <Tree nodes={n.children} depth={depth + 1} onOpen={onOpen} />}
    </div>
  )))}</>
}

function Panel({ info, files, note, onOpen, onClose }: { info: ComponentChildren; files: ChangedFile[]; note: string; onOpen: Open; onClose(): void }) {
  const [flat, setFlat] = useState(() => localStorage.getItem('history-files') === 'list')
  const choose = (value: boolean) => { localStorage.setItem('history-files', value ? 'list' : 'tree'); setFlat(value) }
  const nodes = useMemo(() => tree(files), [files])
  return (
    <div class="detail">
      <div class="info">{info}</div>
      <div class="filelist">
        {flat ? byPlace(files).map((f) => <ChangeRow key={f.path} file={f} place onOpen={onOpen} />) : <Tree nodes={nodes} onOpen={onOpen} />}
        {note && <p class="empty">{note}</p>}
      </div>
      <div class="tools">
        <button class="icon" title="閉じる" aria-label="詳細を閉じる" onClick={onClose}><Icon name="x" /></button>
        <button class="icon" title="フォルダーごとに表示" aria-label="フォルダーごとに表示" aria-pressed={!flat} onClick={() => choose(false)}><Icon name="tree" /></button>
        <button class="icon" title="一覧で表示" aria-label="一覧で表示" aria-pressed={flat} onClick={() => choose(true)}><Icon name="rows" /></button>
      </div>
    </div>
  )
}

function Detail({ folder, commit, onOpen, onClose, jump }: { folder: string; commit: Commit; onOpen: Open; onClose(): void; jump(hash: string): (() => void) | undefined }) {
  const [data, setData] = useState<CommitDetail | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    hub.commit(folder, commit.hash).then((d) => { if (current) setData(d) }, (e: Error) => { if (current) setError(e.message) })
    return () => { current = false }
  }, [folder, commit.hash])
  if (!data) return <p class="empty">{error || '読み込んでいます'}</p>
  return <Panel files={data.files} note={data.note} onOpen={onOpen} onClose={onClose} info={<>
    <p><b>コミット:</b> {commit.hash}</p>
    {commit.parents.length > 0 && <p><b>親:</b> {commit.parents.map((p) => { const go = jump(p); return <button key={p} class="link" disabled={!go} title={go ? 'このコミットへ移る' : 'まだ表示していない古いコミットです'} onClick={go}>{p}</button> })}</p>}
    <p><b>作者:</b> {commit.author} &lt;{data.authorEmail}&gt;</p>
    <p><b>コミットした人:</b> {data.committer} &lt;{data.committerEmail}&gt;</p>
    <p><b>日時:</b> {new Date(commit.at).toLocaleString('ja', { dateStyle: 'full', timeStyle: 'medium' })}</p>
    <p class="msg">{data.message}</p>
    {commit.parents.length > 1 && <p class="by">合流のコミットです。ファイルは、1つ目の親との違いを表示しています。</p>}
  </>} />
}

/** コミットの履歴を、枝分かれの線と一緒に表で見せる（見るだけ） */
export function HistoryPane({ folder, version, wide, onWide, onOpen, onClose }: { folder: string; version: number; wide: boolean | null; onWide(): void; onOpen(file: ChangedFile, commit?: string): void; onClose(): void }) {
  const [data, setData] = useState<{ history: History; changes: Changes } | null>(null)
  const [count, setCount] = useState(PAGE)
  const [again, setAgain] = useState(0)
  const [open, setOpen] = useState('')
  useEffect(() => {
    let current = true
    void Promise.all([
      hub.history(folder, count).catch((e: Error): History => ({ commits: [], more: false, note: e.message })),
      hub.changes(folder).catch((): Changes => ({ files: [], note: '' })),
    ]).then(([history, changes]) => {
      if (current) setData((before) => (JSON.stringify(before) === JSON.stringify({ history, changes }) ? before : { history, changes }))
    })
    return () => { current = false }
  }, [folder, version, count, again])

  const { commits, rows, width } = useMemo(() => {
    const list = data?.history.commits ?? []
    const head = list.find((c) => c.refs.some((r) => r.current))
    const files = data?.changes.files.length ?? 0
    // まだコミットしていない変更は、今いる場所の上に置く
    const commits: Commit[] = head && files ? [{ hash: WORKING, parents: [head.hash], author: '', at: 0, refs: [], subject: `コミットしていない変更（${files}${data!.changes.note ? '以上' : ''}）` }, ...list] : list
    const rows = layout(commits)
    const lanes = rows.reduce((most, r) => Math.max(most, r.at + 1, ...r.after.map((a) => a.at + 1)), 1)
    return { commits, rows, width: Math.max(56, Math.min(lanes, MAX_LANES) * STEP + 12) }
  }, [data])
  const jump = (hash: string) => (commits.some((c) => c.hash === hash) ? () => {
    setOpen(hash)
    setTimeout(() => document.getElementById(`commit-${hash}`)?.scrollIntoView({ block: 'nearest' }), 50)
  } : undefined)

  return (
    <section class="viewer" aria-label="コミットの履歴">
      <div class="head">
        {phone && <button class="icon" aria-label="戻る" onClick={onClose}><Icon name="back" /></button>}
        <h1>コミットの履歴</h1>
        {wide !== null && <button class="icon" title={wide ? '会話と並べて表示' : '広く表示'} aria-label={wide ? '会話と並べて表示' : '広く表示'} onClick={onWide}><Icon name={wide ? 'split' : 'widen'} /></button>}
        <button class="icon" title="読み込み直す" aria-label="読み込み直す" onClick={() => setAgain((n) => n + 1)}><Icon name="reload" /></button>
        {!phone && <button class="icon" title="閉じる" aria-label="閉じる" onClick={onClose}><Icon name="x" /></button>}
      </div>
      <div class="graph" style={{ '--graph': `${width}px` }}>
        {commits.length > 0 && <div class="commit titles"><span>グラフ</span><span>説明</span><span class="date">日時</span><span class="who">作者</span><span class="hash">コミット</span></div>}
        {commits.map((c, i) => {
          const row = rows[i]!, on = open === c.hash, working = c.hash === WORKING, current = c.refs.some((r) => r.current)
          return (
            <div key={c.hash} id={`commit-${c.hash}`}>
              <button class={`commit ${current ? 'here' : ''} ${working || c.parents.length > 1 ? 'quiet' : ''}`} aria-expanded={on} onClick={() => setOpen(on ? '' : c.hash)}>
                <Lines row={row} width={width} hollow={current || working} />
                <span class="subject">{current && <i class="ring" style={{ borderColor: color(row.color) }} />}<Refs refs={c.refs} tint={color(row.color)} />{c.subject || '（説明なし）'}</span>
                <span class="date">{working ? '' : when(c.at)}</span><span class="who">{c.author}</span><span class="hash">{working ? '' : c.hash.slice(0, 8)}</span>
              </button>
              {on && <div class="more">
                <svg class="lines" width={width} aria-hidden="true">{row.after.map((a) => <line key={a.at} x1={x(a.at)} x2={x(a.at)} y1="0" y2="100%" stroke={color(a.color)} stroke-dasharray={a.color < 0 ? '3 3' : undefined} />)}</svg>
                {working
                  ? <Panel files={data!.changes.files} note={data!.changes.note} onOpen={(f) => onOpen(f)} onClose={() => setOpen('')} info={<p>最後のコミットのあとに変わったファイルです。</p>} />
                  : <Detail folder={folder} commit={c} jump={jump} onOpen={(f) => onOpen(f, c.hash)} onClose={() => setOpen('')} />}
              </div>}
            </div>
          )
        })}
        {data?.history.note && <p class="empty">{data.history.note}</p>}
        {data?.history.more && <button class="sub" onClick={() => setCount(count + PAGE)}>さらに古い履歴を表示</button>}
      </div>
    </section>
  )
}
