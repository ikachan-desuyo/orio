import type { EditorView } from '@codemirror/view'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { ChangedFile, FileDiff, FileView } from '../shared.ts'
import { hub, phone } from './api.ts'
import { Icon } from './parts.tsx'

export interface Shown { path: string; from?: string; mode: 'text' | 'diff'; line?: number; commit?: string }
type Loaded = { key: string; view?: FileView; diff?: FileDiff; error?: string }

export function Viewer({ folder, shown, version, onMode, onClose, onEditor }: { folder: string; shown: Shown; version: number; onMode(mode: Shown['mode']): void; onClose(): void; onEditor(file: string): void }) {
  const [data, setData] = useState<Loaded | null>(null)
  const place = useRef<HTMLDivElement>(null)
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
  useEffect(() => {
    if (text === null) return
    let editor: EditorView | null = null, gone = false
    const again = scroll.current.key === key
    void import('./editor.ts').then(({ show }) => {
      if (gone) return
      editor = show(place.current!, shown.path, text, diff ? diff.before : null, again ? 0 : shown.line ?? 0, again ? scroll.current.top : 0)
    })
    return () => {
      gone = true
      if (editor) { scroll.current = { key, top: editor.scrollDOM.scrollTop }; editor.destroy() }
    }
  }, [ready])

  const note = ready?.error ?? diff?.note ?? (view?.kind === 'none' ? view.note : '')
  return (
    <section class="viewer" aria-label={shown.path}>
      <div class="head">
        {phone && <button class="icon" aria-label="戻る" onClick={onClose}><Icon name="back" /></button>}
        <h1 title={shown.path}>{shown.path.split(/[\\/]/).at(-1)}</h1>
        {shown.commit ? <span>{shown.commit.slice(0, 7)} での変更</span> : <div class="seg"><button aria-pressed={shown.mode === 'text'} onClick={() => onMode('text')}>内容</button><button aria-pressed={shown.mode === 'diff'} onClick={() => onMode('diff')}>差分</button></div>}
        {!phone && <><button class="icon" hidden={!!shown.commit} title="VS Codeで開く" aria-label="VS Codeで開く" onClick={() => onEditor(shown.path)}><Icon name="code" /></button>
          <button class="icon" title="閉じる" aria-label="閉じる" onClick={onClose}><Icon name="x" /></button></>}
      </div>
      {note ? <p class="empty">{note}</p> : view?.kind === 'image' ? <div class="pic"><img src={view.url} alt={shown.path} /></div> : <div class="edit" ref={place} />}
    </section>
  )
}

export const STATES: Record<ChangedFile['state'], string> = { added: '追加', changed: '変更', deleted: '削除', renamed: '改名' }
export function ChangeList({ folder, version, active, onOpen }: { folder: string; version: number; active: string; onOpen(file: ChangedFile): void }) {
  const [data, setData] = useState<{ files: ChangedFile[]; note: string } | null>(null)
  useEffect(() => {
    let current = true
    hub.changes(folder).catch((error: Error) => ({ files: [], note: error.message })).then((x) => { if (current) setData(x) })
    return () => { current = false }
  }, [folder, version])
  if (!data) return null
  return (
    <>
      {data.files.map((x) => {
        const parts = x.path.split('/')
        return <button class="task" key={x.path} title={x.path} aria-pressed={active === x.path} onClick={() => onOpen(x)}><b>{parts.at(-1)}</b><small><span class={`st ${x.state}`}>{STATES[x.state]}</span>{parts.slice(0, -1).join('/')}</small></button>
      })}
      {data.note ? <p class="empty">{data.note}</p> : !data.files.length && <p class="empty">最後のコミットからの変更はありません。</p>}
    </>
  )
}
