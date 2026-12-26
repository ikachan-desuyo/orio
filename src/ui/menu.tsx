import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { Dialog } from './parts.tsx'

/** null は区切りの線 */
export type MenuItem = { label: string; danger?: boolean; off?: boolean; run(): void } | null
export interface MenuAt { x: number; y: number; items: MenuItem[] }
export type OpenMenu = (event: MouseEvent, items: MenuItem[]) => void

/** 右クリックなどで出す操作の一覧 */
export function Menu({ at, onClose }: { at: MenuAt; onClose(): void }) {
  const box = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState({ left: at.x, top: at.y })
  useLayoutEffect(() => {
    const before = document.activeElement as HTMLElement | null
    const { width, height } = box.current!.getBoundingClientRect()
    setPlace({ left: Math.max(4, Math.min(at.x, innerWidth - width - 4)), top: Math.max(4, Math.min(at.y, innerHeight - height - 4)) })
    box.current!.querySelector<HTMLElement>('button:not(:disabled)')?.focus()
    return () => before?.focus?.()
  }, [at])
  const press = (e: KeyboardEvent) => {
    const all = [...box.current!.querySelectorAll<HTMLElement>('button:not(:disabled)')]
    const now = all.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'Escape' || e.key === 'Tab') onClose()
    else if (e.key === 'ArrowDown') all[(now + 1) % all.length]?.focus()
    else if (e.key === 'ArrowUp') all[(now - 1 + all.length) % all.length]?.focus()
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  return (
    <div class="cover" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose() }} onContextMenu={(e) => { e.preventDefault(); if (e.target === e.currentTarget) onClose() }}>
      <div class="menu" role="menu" ref={box} style={{ left: `${place.left}px`, top: `${place.top}px` }} onKeyDown={press}>
        {at.items.map((x, i) => (x ? <button key={i} role="menuitem" class={x.danger ? 'danger' : ''} disabled={x.off} onClick={() => { onClose(); x.run() }}>{x.label}</button> : <hr key={i} />))}
      </div>
    </div>
  )
}

type Options = [value: string, label: string][]
export type Field = (
  | { id: string; type: 'text'; label: string; value?: string; optional?: boolean; /** 打った文字を隠す */ secret?: boolean }
  | { id: string; type: 'number'; label: string; value: string; optional?: boolean; min: number; max: number; step: number | 'any' }
  | { id: string; type: 'area'; label: string; value?: string }
  | { id: string; type: 'check'; label: string; value?: boolean }
  | { id: string; type: 'select'; label: string; value: string; options: Options }
  | { id: string; type: 'dropdown'; label: string; value: string; options: Options | ((values: Record<string, any>) => Options) }
) & { when?: (values: Record<string, any>) => boolean }
export interface FormSpec { title: string; lead?: string; warn?: string; fields?: Field[]; go: string; run(values: Record<string, any>): unknown }

/** 名前を入れる、確かめる、などの小さな窓。うまくいかなかったときは、閉じずに理由を出す */
export function Form({ spec, onClose }: { spec: FormSpec; onClose(): void }) {
  const [values, setValues] = useState<Record<string, any>>(() => Object.fromEntries((spec.fields ?? []).map((x) => [x.id, x.value ?? (x.type === 'check' ? false : '')])))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const form = useRef<HTMLFormElement>(null)
  useEffect(() => { const first = form.current!.querySelector<HTMLInputElement>('input[type=text],input[type=password]'); if (first) { first.focus(); first.select() } }, [])
  const fields = (spec.fields ?? []).filter((x) => !x.when || x.when(values))
  const ready = fields.every((x) => (x.type !== 'text' && x.type !== 'area') || (x.type === 'text' && x.optional) || String(values[x.id]).trim())
  const go = async (e: Event) => {
    e.preventDefault()
    if (!ready || busy) return
    setBusy(true)
    setError('')
    try { await spec.run(values); onClose() } catch (cause) { setError((cause as Error).message); setBusy(false) }
  }
  return (
    <Dialog label={spec.title} onClose={onClose}>
      <form ref={form} class="form" onSubmit={go}>
        <h2>{spec.title}</h2>
        {spec.lead && <p class="lead">{spec.lead}</p>}
        {spec.warn && <div class="warn">{spec.warn}</div>}
        {fields.map((x) => {
          const set = (value: unknown) => setValues((all) => ({ ...all, [x.id]: value }))
          if (x.type === 'check') return <label key={x.id} class="check"><input type="checkbox" checked={values[x.id]} onChange={(e) => set(e.currentTarget.checked)} />{x.label}</label>
          if (x.type === 'select') return <fieldset key={x.id}><legend>{x.label}</legend>{x.options.map(([value, label]) => <label key={value} class="check"><input type="radio" name={x.id} checked={values[x.id] === value} onChange={() => set(value)} />{label}</label>)}</fieldset>
          if (x.type === 'dropdown') return <label key={x.id}>{x.label}<select value={values[x.id]} onChange={(e) => set(e.currentTarget.value)}>{(typeof x.options === 'function' ? x.options(values) : x.options).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          if (x.type === 'number') return <label key={x.id}>{x.label}<input type="number" min={x.min} max={x.max} step={x.step} required={!x.optional} value={values[x.id]} onInput={(e) => set(e.currentTarget.value)} /></label>
          if (x.type === 'area') return <label key={x.id}>{x.label}<textarea rows={7} value={values[x.id]} onInput={(e) => set(e.currentTarget.value)} /></label>
          return <label key={x.id}>{x.label}{x.secret ? <input type="password" autocomplete="off" value={values[x.id]} onInput={(e) => set(e.currentTarget.value)} /> : <input type="text" value={values[x.id]} spellcheck={false} onInput={(e) => set(e.currentTarget.value)} />}</label>
        })}
        {error && <div class="warn" role="alert">{error}</div>}
        <div class="acts"><button class="go" type="submit" disabled={!ready || busy}>{busy ? '実行しています' : spec.go}</button><button class="sub" type="button" onClick={onClose}>やめる</button></div>
      </form>
    </Dialog>
  )
}
