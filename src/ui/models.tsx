import { useEffect, useState } from 'preact/hooks'
import { SERVICES, type ModelInfo, type ServiceId, type ServiceLimits } from '../shared.ts'
import { hub } from './api.ts'
import { Dialog, Icon } from './parts.tsx'

const EFFORTS: Record<string, string> = { none: 'なし', minimal: '最小', low: '低', medium: '中', high: '高', xhigh: 'より高い', max: '最大' }

/** 使うモデルと、考える深さを選ぶ */
export function ModelPicker({ service, model, effort, disabled, onChange }: { service: ServiceId; model: string; effort: string; disabled: boolean; onChange(model: string, effort: string): void }) {
  const [found, setFound] = useState<{ service: ServiceId; list: ModelInfo[]; error: string } | null>(null)
  const [turn, setTurn] = useState(0)
  useEffect(() => {
    let current = true
    const put = (list: ModelInfo[], error = '') => { if (current) setFound({ service, list, error }) }
    hub.models(service).then((x) => put(x), (e: Error) => put([], e.message))
    return () => { current = false }
  }, [service, turn])
  const list = found?.service === service ? found.list : []
  const error = found?.service === service ? found.error : ''
  const standard = list.find((x) => x.standard)
  const efforts = (model ? list.find((x) => x.id === model) : standard)?.efforts ?? []
  return <>
    <select class="chip" aria-label="モデル" title={error ? `モデルの一覧を受け取れませんでした。${error}` : '使うモデル'} disabled={disabled} value={model}
      onPointerDown={() => { if (error) setTurn(turn + 1) }}
      onChange={(e) => { const next = e.currentTarget.value; onChange(next, (next ? list.find((x) => x.id === next) : standard)?.efforts.includes(effort) ? effort : '') }}>
      <option value="">標準のモデル{standard && `（${standard.label}）`}</option>
      {model && !list.some((x) => x.id === model) && <option value={model}>{model}</option>}
      {list.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
    </select>
    {(efforts.length > 0 || effort) && <select class="chip" aria-label="考える深さ" title="考える深さ。深いほど時間と利用枠を使います" disabled={disabled} value={effort} onChange={(e) => onChange(model, e.currentTarget.value)}>
      <option value="">深さ: 標準</option>
      {(efforts.includes(effort) || !effort ? efforts : [effort, ...efforts]).map((x) => <option key={x} value={x}>深さ: {EFFORTS[x] ?? x}</option>)}
    </select>}
  </>
}

const until = (time: number) => {
  const minutes = Math.max(0, Math.round((time - Date.now()) / 60_000))
  const left = minutes < 60 ? `${minutes}分後` : minutes < 1440 ? `${Math.floor(minutes / 60)}時間${minutes % 60}分後` : `${Math.floor(minutes / 1440)}日${Math.floor((minutes % 1440) / 60)}時間後`
  return `${left}（${new Date(time).toLocaleString('ja', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}）に戻ります`
}
/** すべてのサービスの利用枠の残り */
export function LimitsDialog({ onClose }: { onClose(): void }) {
  const [all, setAll] = useState<ServiceLimits[] | null>(null)
  const [at, setAt] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const load = () => {
    setBusy(true)
    setError('')
    hub.limits().then((x) => { setAll(x); setAt(Date.now()) }, (e: Error) => setError(e.message)).finally(() => setBusy(false))
  }
  useEffect(load, [])
  return (
    <Dialog kind="limits" label="利用枠の残り" onClose={onClose}>
      <div class="top"><h2>利用枠の残り</h2><button class="icon" title="調べ直す" aria-label="調べ直す" disabled={busy} onClick={load}><Icon name="reload" /></button></div>
      {error && <div class="warn">{error}</div>}
      <div aria-busy={busy}>
        {(Object.keys(SERVICES) as ServiceId[]).map((id) => {
          const x = all?.find((s) => s.service === id)
          return <section key={id}>
            <h3><i class="th" style={{ background: SERVICES[id].color }} />{SERVICES[id].label}</h3>
            {!x && !error && <p class="lead">調べています…</p>}
            {x?.note && <p class="lead">{x.note}</p>}
            {x?.limits.map((l) => {
              const left = Math.max(0, Math.min(100, 100 - l.used))
              return <div class={`limit ${left <= 10 ? 'out' : left <= 30 ? 'low' : ''}`} key={l.label}>
                <span>{l.label}</span><b>残り{Math.round(left)}%</b>
                <div class="meter" role="meter" aria-label={`${SERVICES[id].label} ${l.label}の残り`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(left)}><i style={{ width: `${left}%` }} /></div>
                {l.resetsAt && l.used > 0 && <small>{until(l.resetsAt)}</small>}
              </div>
            })}
          </section>
        })}
      </div>
      {at > 0 && <p class="lead when">{new Date(at).toLocaleTimeString('ja', { hour: '2-digit', minute: '2-digit' })} 時点。確認しても利用枠は減りません。</p>}
    </Dialog>
  )
}
