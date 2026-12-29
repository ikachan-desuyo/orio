import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { SERVICES, type ModelInfo, type ServiceId, type ServiceLimits, type ServiceState } from '../shared.ts'
import { hub } from './api.ts'
import { Dialog, Icon } from './parts.tsx'
import { formatQuotaReset, summarizeQuota, unknownQuotaReset } from './quota-format.mts'

const EFFORTS: Record<string, string> = { none: 'なし', minimal: '最小', low: '低', medium: '中', high: '高', xhigh: 'より高い', max: '最大' }

const nameOf = (effort: string) => EFFORTS[effort] ?? effort
/** 名前から、どこのモデルかを色で示す。Geminiのツールからは、Claudeなども使える */
const colorOf = (service: ServiceId, id: string) => SERVICES[/claude/i.test(id) ? 'claude' : /gpt/i.test(id) ? 'codex' : /^gemini/i.test(id) ? 'gemini' : service].color
/** これより多ければ、名前で絞り込む欄を出す */
const MANY = 15

/** 使うモデルと、考える深さを選ぶ。モデルを押すとそのまま決まり、横の一覧で深さも選べる */
export function ModelPicker({ service, model, effort, disabled, narrow, onChange, onLimits }: {
  service: ServiceId; model: string; effort: string; disabled: boolean; narrow: boolean; onChange(model: string, effort: string): void; onLimits(): void
}) {
  const [found, setFound] = useState<{ service: ServiceId; list: ModelInfo[]; error: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  /** 深さの一覧を出しているモデル。標準の行は空文字 */
  const [query, setQuery] = useState('')
  const [side, setSide] = useState<string | null>(null)
  const [at, setAt] = useState({ left: 0, bottom: 0, height: 0 })
  const [sideAt, setSideAt] = useState({ left: 0, top: 0 })
  const chip = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null), levels = useRef<HTMLDivElement>(null)
  const wanted = useRef(service)
  wanted.current = service
  const load = (fresh = false) => {
    const put = (list: ModelInfo[], error = '') => { if (wanted.current === service) { setFound({ service, list, error }); setBusy(false) } }
    setBusy(true)
    hub.models(service, fresh).then((x) => put(x), (e: Error) => put([], e.message))
  }
  useEffect(() => { setOpen(false); load() }, [service])
  const list = found?.service === service ? found.list : [], error = found?.service === service ? found.error : ''
  const standard = list.find((x) => x.standard)
  const now = model ? list.find((x) => x.id === model) : standard
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const rows: ModelInfo[] = [{ id: '', label: '標準のモデル', standard: false, note: standard?.label ?? (service === 'gemini' ? 'Antigravityで選んだもの' : ''), efforts: standard?.efforts ?? [], effort: standard?.effort ?? '' },
    ...(model && !now && !busy ? [{ id: model, label: model, efforts: [], effort: '', standard: false }] : []), ...list]
    .filter((x) => words.every((w) => `${x.label} ${x.id}`.toLowerCase().includes(w)))
  const choose = (id: string, level: string) => { onChange(id, level); close() }
  const close = () => { setOpen(false); setSide(null); chip.current?.focus() }
  const show = () => {
    const box = chip.current!.getBoundingClientRect()
    // 一覧の幅は340pxか、画面幅から12px引いた分。狭い画面でも右へはみ出さない位置に置く
    setAt({ left: Math.max(6, Math.min(box.left, innerWidth - Math.min(340, innerWidth - 12) - 6)), bottom: innerHeight - box.top + 6, height: box.top - 14 })
    setSide(null)
    setQuery('')
    setOpen(true)
    if (error) load(true)
  }
  useEffect(() => { if (open) (panel.current!.querySelector<HTMLElement>('input') ?? panel.current!.querySelector<HTMLElement>('[aria-checked=true]') ?? panel.current!.querySelector<HTMLElement>('[role=menuitemradio]'))?.focus() }, [open])
  useLayoutEffect(() => {
    if (side === null || narrow || !levels.current) return
    const row = panel.current!.querySelector(`[data-id="${CSS.escape(side)}"]`)!.getBoundingClientRect(), box = panel.current!.getBoundingClientRect(), own = levels.current.getBoundingClientRect()
    setSideAt({ left: box.right + own.width + 8 < innerWidth ? box.right + 2 : Math.max(4, box.left - own.width - 2), top: Math.max(6, Math.min(row.top - 5, innerHeight - own.height - 6)) })
  }, [side, narrow])
  const press = (e: KeyboardEvent) => {
    const here = document.activeElement as HTMLElement, inside = levels.current?.contains(here)
    const all = [...(inside ? levels.current! : panel.current!).querySelectorAll<HTMLElement>('[role=menuitemradio],[role=menuitem]')]
    const n = all.indexOf(here)
    const back = () => { const id = side; setSide(null); panel.current!.querySelector<HTMLElement>(`[data-id="${CSS.escape(id ?? '')}"]`)?.focus() }
    if (e.key === 'ArrowDown') all[(n + 1) % all.length]?.focus()
    else if (e.key === 'ArrowUp') all[(n - 1 + all.length) % all.length]?.focus()
    else if (e.key === 'ArrowRight' && !inside && here.dataset.more) { setSide(here.dataset.id!); setTimeout(() => (levels.current?.querySelector<HTMLElement>('[aria-checked=true]') ?? levels.current?.querySelector<HTMLElement>('button'))?.focus()) }
    else if (e.key === 'ArrowLeft' && inside) back()
    else if (e.key === 'Escape') { if (inside) back(); else close() }
    else if (e.key === 'Tab') close()
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  const sideRow = rows.find((x) => x.id === side)
  const Levels = sideRow && <div class={`levels ${narrow ? '' : 'menu'}`} role="menu" aria-label="考える深さ" ref={levels} style={narrow ? undefined : { left: `${sideAt.left}px`, top: `${sideAt.top}px` }}>
    <p>考える深さ</p>
    {['', ...sideRow.efforts].map((x) => {
      const on = model === sideRow.id && effort === x
      return <button key={x} role="menuitemradio" aria-checked={on} onClick={() => choose(sideRow.id, x)}><span>{x ? nameOf(x) : '標準'}{!x && sideRow.effort && <small>{nameOf(sideRow.effort)}</small>}</span>{on && <Icon name="check" />}</button>
    })}
  </div>
  const shown = effort || now?.effort || ''
  return <>
    <button ref={chip} class="chip model" disabled={disabled} aria-haspopup="menu" aria-expanded={open} title="使うモデルと、考える深さを選ぶ" onClick={() => (open ? close() : show())}>
      <i class="th" style={{ background: colorOf(service, model) }} /><span>{now?.label ?? (model || '標準のモデル')}</span>{shown && <small>{nameOf(shown)}</small>}<Icon name="down" />
    </button>
    {open && <div class="cover" onPointerDown={(e) => { if (e.target === e.currentTarget) close() }} onKeyDown={press}>
      <div class="menu models" role="menu" aria-label="モデル" ref={panel} style={{ left: `${at.left}px`, bottom: `${at.bottom}px`, maxHeight: `${at.height}px` }}>
        <div class="modelhead"><span>モデル</span><button class="icon" title="一覧を調べ直す" aria-label="一覧を調べ直す" disabled={busy} onClick={() => load(true)}><Icon name="reload" /></button></div>
        {list.length > MANY && <input type="text" class="find" aria-label="モデルを名前で絞り込む" placeholder="名前で絞り込む" spellcheck={false} value={query} onInput={(e) => { setSide(null); setQuery(e.currentTarget.value) }} onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); if (e.isComposing) return; e.preventDefault(); const x = rows.find((r) => r.id); if (words.length && x) choose(x.id, '') } }} />}
        {list.some((x) => x.note) && <p>$は100万トークンあたりの料金（入力 / 出力）です。</p>}
        {rows.map((x) => {
          const on = x.id === model, level = (on && effort) || x.effort, more = x.efforts.length > 0
          return <div key={x.id}>
            <div class={`modelrow ${side === x.id ? 'on' : ''}`} onPointerEnter={(e) => { if (e.pointerType === 'mouse' && !narrow) setSide(more ? x.id : null) }}>
              <button role="menuitemradio" aria-checked={on} data-id={x.id} data-more={more || undefined} title={x.detail} onClick={() => choose(x.id, on ? effort : '')}>
                <i class="th" style={{ background: colorOf(service, x.id) }} /><b>{x.label}</b><small>{[x.note, level && nameOf(level)].filter(Boolean).join('・')}</small>{on && <Icon name="check" />}
              </button>
              {more && <button class="icon" tabIndex={-1} title="考える深さを選ぶ" aria-label={`${x.label}の考える深さを選ぶ`} aria-expanded={side === x.id} onClick={() => setSide(side === x.id && narrow ? null : x.id)}><Icon name="next" /></button>}
            </div>
            {narrow && side === x.id && Levels}
          </div>
        })}
        {busy && !list.length && <p>調べています…</p>}
        {error && <p>一覧を受け取れませんでした。{error}</p>}
        <hr />
        <button class="usage" role="menuitem" onPointerEnter={() => { if (!narrow) setSide(null) }} onClick={() => { close(); onLimits() }}><Icon name="gauge" />{SERVICES[service].metered ? '残高を見る' : '利用枠の残りを見る'}</button>
      </div>
      {!narrow && Levels}
    </div>}
  </>
}

export type QuotaReading = { at: number; list: ServiceLimits[] | null; busy: boolean; error: string }
const quotaTone = (left: number) => left <= 10 ? 'out' : left <= 30 ? 'low' : ''
const sidebarServices: ServiceId[] = ['codex', 'claude', 'gemini']

export function LimitsCard({ quota, services, onRefresh, onDetails }: {
  quota: QuotaReading; services: ServiceState[]; onRefresh(): void; onDetails(): void
}) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])
  const ids = [...sidebarServices, ...(quota.list ?? []).filter((x) =>
    !SERVICES[x.service].metered && !sidebarServices.includes(x.service) && x.limits.length > 0).map((x) => x.service)]
  return <section class="quota-card" aria-labelledby="quota-title">
    <div class="quota-head">
      <h2 id="quota-title">利用枠の残り</h2>
      <button type="button" disabled={quota.busy} onClick={onRefresh}>{quota.busy ? '更新中' : '更新'}</button>
      <button type="button" aria-haspopup="dialog" onClick={onDetails}>詳細</button>
    </div>
    <div aria-busy={quota.busy}>
      {ids.map((id) => {
        const { label, color } = SERVICES[id]
        const service = services.find((x) => x.id === id)
        const usage = quota.list?.find((x) => x.service === id)
        const summary = summarizeQuota(usage, Math.max(now, quota.at))
        return <div key={id} class="quota-row" title={summary?.title || usage?.note || (service?.found === false ? service.hint : quota.error)}>
          <button type="button" class="quota-open" aria-haspopup="dialog" aria-label={`${label}の利用枠の詳細を開く`} onClick={onDetails}>
            <i class="th" style={{ background: color }} />{label}<Icon name="next" />
          </button>
          {summary ? <div class="quota-windows">
            {summary.windows.map(({ label: period, left, reset }) => (
              <div key={period} class={`quota-window ${quotaTone(left)}`}>
                <span>{period}</span><b>{Math.round(left)}%</b>
                <div class="meter" role="meter" aria-label={`${label} ${period}の利用枠の残り`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(left)}>
                  <i style={{ width: `${left}%` }} />
                </div>
                <small>{reset || unknownQuotaReset}</small>
              </div>
            ))}
          </div> : <span class="quota-status">
            {service?.found === false ? '未導入' : quota.list ? '取得できません' : '確認中…'}
          </span>}
        </div>
      })}
    </div>
    {quota.error && <p class="quota-status" role="status" title={quota.error}>利用枠を取得できませんでした</p>}
  </section>
}

/** すべてのサービスの利用枠の残り */
export function LimitsDialog({ quota, onRefresh, onClose }: { quota: QuotaReading; onRefresh(): void; onClose(): void }) {
  const { list, at, busy, error } = quota
  const now = Math.max(Date.now(), at)
  return (
    <Dialog kind="limits" label="利用枠の残り" onClose={onClose}>
      <div class="top">
        <h2>利用枠の残り</h2>
        <div class="limits-actions">
          <button class="icon" title="調べ直す" aria-label="調べ直す" disabled={busy} onClick={onRefresh}><Icon name="reload" /></button>
          <button class="icon" title="閉じる" aria-label="閉じる" onClick={(e) => e.currentTarget.closest('dialog')?.close()}><Icon name="x" /></button>
        </div>
      </div>
      {error && <div class="warn">{error}</div>}
      <div aria-busy={busy}>
        {(Object.keys(SERVICES) as ServiceId[]).map((id) => {
          const x = list?.find((s) => s.service === id)
          return <section key={id}>
            <h3><i class="th" style={{ background: SERVICES[id].color }} />{SERVICES[id].label}</h3>
            {!x && !error && <p class="lead">調べています…</p>}
            {x?.note && <p class="lead">{x.note}</p>}
            {x?.limits.map((l) => {
              const left = Math.max(0, Math.min(100, 100 - l.used))
              const reset = formatQuotaReset(l.resetsAt, now)
              return <div class={`limit ${quotaTone(left)}`} key={l.label}>
                <span>{l.label}</span><b>残り{Math.round(left)}%</b>
                <div class="meter" role="meter" aria-label={`${SERVICES[id].label} ${l.label}の残り`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(left)}><i style={{ width: `${left}%` }} /></div>
                {reset && l.resetsAt !== null && <small>{reset}（{new Date(l.resetsAt).toLocaleString('ja', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}）</small>}
              </div>
            })}
          </section>
        })}
      </div>
      {at > 0 && <p class="lead when">{new Date(at).toLocaleTimeString('ja', { hour: '2-digit', minute: '2-digit' })} 時点。確認しても利用枠は減りません。</p>}
    </Dialog>
  )
}
