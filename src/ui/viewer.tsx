import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { ChangedFile, Changes, CommitFile, FileDiff, FileView } from '../shared.ts'
import { hub, phone } from './api.ts'
import type { Shower, ViewerCommand } from './editor.ts'
import { Icon } from './parts.tsx'

let showing: Shower | null = null
/** 今開いているファイルの中での操作 */
export const onViewer = (command: ViewerCommand) => showing?.run(command)

/** 差分を左右に並べるのに要る幅。これより狭いときは上下にまとめて見せる */
const SPLIT = phone ? 600 : 420

/** full: 広い表示を選んでいれば、会話を隠して見せる */
export interface Shown { path: string; from?: string; mode: 'text' | 'diff'; line?: number; commit?: string; full?: boolean }
type Loaded = { key: string; view?: FileView; diff?: FileDiff; error?: string }

export function Viewer({ folder, shown, version, wide, onWide, onMode, onClose, onEditor }: { wide: boolean | null; onWide(): void; folder: string; shown: Shown; version: number; onMode(mode: Shown['mode']): void; onClose(): void; onEditor(file: string): void }) {
  const [data, setData] = useState<Loaded | null>(null)
  const place = useRef<HTMLDivElement>(null)
  const frame = useRef<HTMLElement>(null)
  const [roomy, setRoomy] = useState(false)
  useLayoutEffect(() => {
    const measure = () => { const width = frame.current?.clientWidth; if (width) setRoomy(width >= SPLIT) }
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(frame.current!)
    return () => watch.disconnect()
  }, [])
  const scroll = useRef({ key: '', top: 0 })
  const key = `${folder}|${shown.path}|${shown.mode}|${shown.line ?? 0}|${shown.commit ?? ''}`

  useEffect(() => {
    let current = true
    const load = shown.mode === 'diff'
      ? hub.diff(folder, shown.path, shown.from, shown.commit).then((diff) => ({ key, diff })) : hub.readFile(folder, shown.path).then((view) => ({ key, view }))
    load.catch((error: Error): Loaded => ({ key, error: error.message })).then((next) => {
      // 中身が同じなら作り直さず、選択や位置を保つ
      if (current) setData((x) => (JSON.stringify(x) === JSON.stringify(next) ? x : next))
    })
    return () => { current = false }
  }, [key, version])

  const ready = data?.key === key ? data : null
  const diff = ready?.diff, view = ready?.view
  const text = diff && !diff.note ? diff.after : view?.kind === 'text' ? view.text : null
  const split = !!diff && text !== null && roomy
  useEffect(() => {
    if (text === null) return
    let editor: Shower | null = null, gone = false
    const again = scroll.current.key === key
    void import('./editor.ts').then(({ show }) => {
      if (gone) return
      editor = showing = show(place.current!, shown.path, text, diff ? diff.before : null, split, again ? 0 : shown.line ?? 0, again ? scroll.current.top : 0)
    })
    return () => {
      gone = true
      if (editor) { scroll.current = { key, top: editor.scroller.scrollTop }; if (showing === editor) showing = null; editor.destroy() }
    }
  }, [ready, split])

  const note = ready?.error ?? diff?.note ?? (view?.kind === 'none' ? view.note : '')
  return (
    <section class="viewer" ref={frame} aria-label={shown.path}>
      <div class="head">
        {phone && <button class="icon" aria-label="戻る" onClick={onClose}><Icon name="back" /></button>}
        <h1 title={shown.path}>{shown.path.split(/[\\/]/).at(-1)}</h1>
        {shown.commit ? <span>{shown.commit.slice(0, 7)} での変更</span> : <div class="seg"><button aria-pressed={shown.mode === 'text'} onClick={() => onMode('text')}>内容</button><button aria-pressed={shown.mode === 'diff'} onClick={() => onMode('diff')}>差分</button></div>}
        {wide !== null && <button class="icon" title={wide ? '会話と並べて表示' : '広く表示'} aria-label={wide ? '会話と並べて表示' : '広く表示'} onClick={onWide}><Icon name={wide ? 'split' : 'widen'} /></button>}
        {!phone && <><button class="icon" hidden={!!shown.commit} title="VS Codeで開く" aria-label="VS Codeで開く" onClick={() => onEditor(shown.path)}><Icon name="code" /></button>
          <button class="icon" title="閉じる" aria-label="閉じる" onClick={onClose}><Icon name="x" /></button></>}
      </div>
      {split && <div class="sides"><span>変更前{shown.from && `（${shown.from}）`}</span><span>変更後</span></div>}
      {note ? <p class="empty">{note}</p> : view?.kind === 'image' ? <div class="pic"><img src={view.url} alt={shown.path} /></div> : <div class="edit" ref={place} />}
    </section>
  )
}

export const STATES: Record<ChangedFile['state'], [letter: string, label: string]> = { added: ['A', '追加'], changed: ['M', '変更'], deleted: ['D', '削除'], renamed: ['R', '改名'] }
const KINDS: Record<string, [text: string, color: string]> = {
  ts: ['TS', '#519aba'], mts: ['TS', '#519aba'], cts: ['TS', '#519aba'], js: ['JS', '#e0a63a'], mjs: ['JS', '#e0a63a'], cjs: ['JS', '#e0a63a'], css: ['#', '#519aba'], scss: ['#', '#d96a9b'],
  html: ['<>', '#e37933'], json: ['{}', '#cbcb41'], md: ['M↓', '#519aba'], py: ['PY', '#5a9fd4'], rs: ['RS', '#d08a68'], go: ['GO', '#4fb3c8'], bat: ['>_', '#9aa5ab'], ps1: ['>_', '#519aba'], sh: ['>_', '#8dc149'], yml: ['!', '#b48ade'], yaml: ['!', '#b48ade'], toml: ['≡', '#9aa5ab'], txt: ['≡', '#9aa5ab'], gitignore: ['◆', '#e37933'], gitattributes: ['◆', '#e37933'],
}
export const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)
const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))

/** ファイルの種類の印 */
export function Kind({ path }: { path: string }) {
  const type = /\.([^.]+)$/.exec(nameOf(path))?.[1]?.toLowerCase() ?? ''
  if (type === 'tsx' || type === 'jsx') return <svg class="kind" viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="#519aba" stroke-width="1.5">{[0, 60, 120].map((r) => <ellipse key={r} cx="12" cy="12" rx="10" ry="4" transform={`rotate(${r} 12 12)`} />)}</g><circle cx="12" cy="12" r="2" fill="#519aba" /></svg>
  if (/^(png|jpe?g|gif|webp|svg|ico|bmp)$/.test(type)) return <span class="kind" style={{ '--mark': '#b48ade' }} aria-hidden="true"><Icon name="image" /></span>
  const kind = KINDS[type]
  return <span class="kind" style={{ color: kind?.[1] }} aria-hidden="true">{kind ? kind[0] : <Icon name="file" />}</span>
}

/** 変わったファイルの1行。place を付けると、置き場所も薄く添える */
export function ChangeRow({ file, place = false, active = false, depth = 0, onOpen }: { file: ChangedFile & Partial<CommitFile>; place?: boolean; active?: boolean; depth?: number; onOpen(file: ChangedFile): void }) {
  const [letter, label] = STATES[file.state]
  return (
    <button class={`change ${file.state}`} style={{ paddingLeft: `${8 + depth * 20}px` }} aria-pressed={active} aria-label={`${file.path}（${label}）`} title={`${label}: ${file.from ? `${file.from} → ` : ''}${file.path}`} onClick={() => onOpen(file)}>
      <Kind path={file.path} /><span class="name">{nameOf(file.path)}</span><span class="place">{place && folderOf(file.path)}</span>
      {typeof file.added === 'number' && <span class="count"><ins>+{file.added}</ins> <del>-{file.removed}</del></span>}
      <b class="letter">{letter}</b>
    </button>
  )
}
/** 場所ごとに固めて、名前の順に並べる */
export const byPlace = <T extends ChangedFile>(files: T[]): T[] =>
  files.toSorted((a, b) => folderOf(a.path).localeCompare(folderOf(b.path), 'ja', { numeric: true }) || nameOf(a.path).localeCompare(nameOf(b.path), 'ja', { numeric: true }))

export function ChangeList({ data, active, onOpen }: { data: Changes | null; active: string; onOpen(file: ChangedFile): void }) {
  if (!data) return null
  return (
    <>
      {data.files.length > 0 && <h2 class="changes">変更<span class="num">{data.files.length}</span></h2>}
      {byPlace(data.files).map((x) => <ChangeRow key={x.path} file={x} place active={active === x.path} onOpen={onOpen} />)}
      {data.note ? <p class="empty">{data.note}</p> : !data.files.length && <p class="empty">最後のコミットからの変更はありません。</p>}
    </>
  )
}
