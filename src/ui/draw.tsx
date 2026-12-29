import { useEffect, useState } from 'preact/hooks'
import { ADETAILER_DENOISE, ADETAILER_MODELS, adetailerDenoiseError, DRAW_FALLBACKS, DRAW_NUMBERS, DRAW_PRESETS, drawNumberError, type DrawNumber, type DrawRequest, type DrawSettings, type DrawState, type DrawWorkflowField } from '../shared.ts'
import { hub, phone } from './api.ts'
import { createDrawGallery, drawGalleryView, showMoreDrawImages, switchDrawFolder, updateDrawImages } from './draw-gallery.mts'
import { THUMB_SIDE } from './lazy-image.ts'
import { Icon, useLazyImage } from './parts.tsx'

const FOLDER = 'generated_images'
export type DrawForm = { prompt: string; negative: string; count: number } & Partial<Record<DrawNumber | 'comfyModel' | 'webuiModel' | 'comfyVae' | 'webuiVae' | 'comfySampler' | 'webuiSampler' | 'comfyScheduler' | 'webuiScheduler'
  /** 空なら既定、on か off。SD WebUIだけ */ | 'adetailer' | 'adetailerModel' | 'adetailerDenoise', string>>
export const DRAW_FORM: DrawForm = { prompt: '', negative: '', count: 1 }
const DEFAULT_VAE = ':default'

export function drawOptions(names: string[], selected: string, label = (name: string) => name): [string, string][] {
  const options = names.map((name): [string, string] => [name, label(name)])
  if (selected && !names.includes(selected)) options.push([selected, `${label(selected)}（候補一覧にありません）`])
  return options
}

function Thumb({ folder, path, active, onOpen, onInsert }: { folder: string; path: string; active: boolean; onOpen(path: string): void; onInsert(path: string): void }) {
  // 一覧の画像は、見えているものだけ小さく縮めて読み込む
  const [ref, url] = useLazyImage(`thumb\n${folder}\n${path}`, THUMB_SIDE, () => hub.readFile(folder, path).then((x) => {
    if (x.kind !== 'image') throw new Error('この画像は表示できません。')
    return x.url
  }))
  return <div class={`thumb ${active ? 'on' : ''}`}>
    <button ref={ref} aria-label={`${path}を開く`} title={path} onClick={() => onOpen(path)}>{url && <img src={url} alt="" />}</button>
    <button class="put" title="入力欄に名前を入れて、AIに渡す" onClick={() => onInsert(path)}>入力へ</button>
  </div>
}

/** このPCの中のComfyUIかSD WebUIで画像を作る */
export function DrawPane({ folder, settings, form, busy, made, active, onForm, onOpen, onInsert, onSettings, onError }: {
  folder: string; settings: DrawSettings; form: DrawForm; busy: string; /** 画像が増えるたびに変わる */ made: number; active: string
  onForm(form: DrawForm): void; onOpen(path: string): void; onInsert(path: string): void; onSettings(state: DrawState | null): void; onError(error: unknown): void
}) {
  const [state, setState] = useState<DrawState | null>(null)
  const [gallery, setGallery] = useState(() => createDrawGallery(folder))
  const [waiting, setWaiting] = useState(0)
  useEffect(() => { let current = true; hub.drawState().then((x) => { if (current) setState(x) }, (error) => { if (current) onError(error) }); return () => { current = false } }, [busy, settings])
  useEffect(() => {
    setGallery((before) => switchDrawFolder(before, folder))
    let current = true
    hub.listFiles(folder, FOLDER).then(
      (all) => { if (current) setGallery((before) => updateDrawImages(before, folder, all)) },
      () => { if (current) setGallery((before) => updateDrawImages(before, folder, [])) },
    )
    return () => { current = false }
  }, [folder, made])
  const { visible: images, remaining } = drawGalleryView(gallery)
  const id = settings.engine
  const engine = state?.engines.find((x) => x.id === id)
  const custom = id === 'comfy' && !!settings.workflow
  const workflow = state?.workflow?.path === settings.workflow ? state.workflow : null
  const supports = (name: DrawWorkflowField) => !custom || !!workflow?.fields.includes(name)
  const sampling = state?.choices[id] ?? DRAW_FALLBACKS[id]
  const modelKey = id === 'comfy' ? 'comfyModel' : 'webuiModel'
  const vaeKey = id === 'comfy' ? 'comfyVae' : 'webuiVae'
  const samplerKey = id === 'comfy' ? 'comfySampler' : 'webuiSampler'
  const schedulerKey = id === 'comfy' ? 'comfyScheduler' : 'webuiScheduler'
  const showSizes = supports('width') || supports('height')
  const showLoras = !custom && !!state?.loras.length
  const numbers = (Object.keys(DRAW_NUMBERS) as DrawNumber[]).filter(supports)
  const value = (name: DrawNumber) => form[name] ?? String(settings[name] ?? '')
  const errors: Record<string, string> = Object.fromEntries(numbers.map((name) => [name, name === 'seed' && value(name) === '' ? '' : drawNumberError(name, value(name) === '' ? NaN : Number(value(name)))]))
  // 顔補正はSD WebUIだけ。既定のままなら、設定に従う
  const faces = id === 'webui'
  const facesOn = form.adetailer ? form.adetailer === 'on' : settings.adetailer
  const faceDenoise = form.adetailerDenoise ?? String(settings.adetailerDenoise)
  if (faces && facesOn) errors.adetailerDenoise = adetailerDenoiseError(faceDenoise === '' ? NaN : Number(faceDenoise))
  const canDraw = !!form.prompt.trim() && !!(engine?.folder || engine?.running) && (!custom || (!!workflow && !workflow.error)) && !Object.values(errors).some(Boolean)
  const numberInput = (name: DrawNumber) => {
    const { label, min, max, step } = DRAW_NUMBERS[name]
    return <label>{label}<input type="number" min={min} max={max} step={step} required={name !== 'seed'} value={value(name)} placeholder={name === 'seed' ? 'ランダム' : undefined}
      aria-invalid={!!errors[name]} onInput={(e) => onForm({ ...form, [name]: e.currentTarget.validity.badInput ? 'NaN' : e.currentTarget.value })} />
      {errors[name] && <small class="draw-error">{errors[name]}</small>}
    </label>
  }
  const override = (name: typeof modelKey | typeof vaeKey | typeof samplerKey | typeof schedulerKey, label: string, names: string[], defaultValue: string) => (
    <label>{label}<select value={form[name] ?? ''} onChange={(e) => onForm({ ...form, [name]: e.currentTarget.value || undefined })}>
      <option value="">既定（{defaultValue || '自動'}）</option>
      {name === vaeKey && <option value={DEFAULT_VAE}>{id === 'comfy' ? 'モデル内蔵' : 'SD WebUIの設定に従う'}</option>}
      {drawOptions(names, form[name] === DEFAULT_VAE ? '' : form[name] ?? '').map(([key, title]) => <option key={key} value={key}>{title}</option>)}
    </select></label>
  )
  const go = async () => {
    if (!canDraw || waiting || busy) return
    const request: DrawRequest = { prompt: form.prompt }
    if (supports('negative') && form.negative) request.negative = form.negative
    for (const name of numbers) {
      const input = form[name]
      if (input === undefined) continue
      if (name === 'seed') request.seed = input === '' ? null : Number(input)
      else request[name] = Number(input)
    }
    if (supports('model') && form[modelKey]) request.model = form[modelKey]
    if (!custom && form[vaeKey]) request.vae = form[vaeKey] === DEFAULT_VAE ? '' : form[vaeKey]
    if (supports('sampler_name') && form[samplerKey]) request.sampler_name = form[samplerKey]
    if (supports('scheduler') && form[schedulerKey]) request.scheduler = form[schedulerKey]
    if (faces) {
      if (form.adetailer) request.adetailer = form.adetailer === 'on'
      if (facesOn && form.adetailerModel) request.adetailer_model = form.adetailerModel
      if (facesOn && form.adetailerDenoise !== undefined) request.adetailer_denoise = Number(form.adetailerDenoise)
    }
    setWaiting(form.count)
    try {
      for (let left = form.count; left > 0; left--) {
        setWaiting(left)
        const { path } = await hub.draw(folder, request)
        onOpen(path)
      }
    } catch (error) { onError(error) } finally { setWaiting(0) }
  }
  return (
    <div class="scroll draw">
      <textarea aria-label="描きたいもの" rows={5} placeholder={'描きたいもの（英語のタグが得意です）\n例: no humans, scenery, lake, mountain, sunrise'} value={form.prompt} onInput={(e) => onForm({ ...form, prompt: e.currentTarget.value })}
        onKeyDown={(e) => { if (e.key === 'Enter' && e.ctrlKey && !e.isComposing) { e.preventDefault(); void go() } }} />
      {(supports('negative') || showLoras) && <details><summary>{supports('negative') ? showLoras ? '避けたいもの、LoRA' : '避けたいもの' : 'LoRA'}</summary>
        {supports('negative') && <textarea aria-label="避けたいもの" rows={2} placeholder="避けたいもの" value={form.negative} onInput={(e) => onForm({ ...form, negative: e.currentTarget.value })} />}
        {showLoras && state?.loras.map((x) => <button key={x} class="chip" title="描きたいものに足す" onClick={() => onForm({ ...form, prompt: `${form.prompt.trim().replace(/,$/, '')}${form.prompt.trim() ? ', ' : ''}<lora:${x}:0.8>` })}>＋ {x}</button>)}
      </details>}
      {custom && (workflow?.error ? <p class="warn" role="alert">{workflow.error}</p> : <small class="draw-hint">{workflow ? '表示されていない項目はワークフローで決まります。' : 'ワークフローを調べています'}</small>)}
      {supports('width') && supports('height') && <div class="seg">{Object.values(DRAW_PRESETS).map(({ label, width, height }) => <button key={label} title={`${width} × ${height}`} aria-pressed={Number(value('width')) === width && Number(value('height')) === height}
        onClick={() => onForm({ ...form, width: String(width), height: String(height) })}>{label}</button>)}</div>}
      {showSizes && <div class="draw-fields">{supports('width') && numberInput('width')}{supports('height') && numberInput('height')}</div>}
      {(['model', 'steps', 'cfg', 'sampler_name', 'scheduler', 'seed'] as const).some(supports) && <details>
        <summary>詳細設定{(errors.steps || errors.cfg || errors.seed || errors.adetailerDenoise) && '（入力を確認）'}</summary>
        <div class="draw-fields draw-advanced">
          {supports('model') && override(modelKey, 'モデル上書き', state?.choices[id].models ?? [], settings.model)}
          {!custom && override(vaeKey, 'VAE', state?.choices[id].vaes ?? [], settings.vae || (id === 'comfy' ? 'モデル内蔵' : 'SD WebUIの設定'))}
          {supports('sampler_name') && override(samplerKey, 'サンプラー', sampling.samplers, settings[samplerKey])}
          {supports('scheduler') && override(schedulerKey, 'スケジューラー', sampling.schedulers, settings[schedulerKey])}
          {supports('steps') && numberInput('steps')}
          {supports('cfg') && numberInput('cfg')}
          {supports('seed') && numberInput('seed')}
          {faces && <label>顔補正（ADetailer）<select value={form.adetailer ?? ''} onChange={(e) => onForm({ ...form, adetailer: e.currentTarget.value || undefined })}>
            <option value="">既定（{settings.adetailer ? 'オン' : 'オフ'}）</option><option value="on">オン</option><option value="off">オフ</option>
          </select></label>}
          {faces && facesOn && <label>ADetailerのモデル<select value={form.adetailerModel ?? ''} onChange={(e) => onForm({ ...form, adetailerModel: e.currentTarget.value || undefined })}>
            <option value="">既定（{settings.adetailerModel}）</option>
            {drawOptions(state?.adetailer.models ?? ADETAILER_MODELS, form.adetailerModel ?? '').map(([key, title]) => <option key={key} value={key}>{title}</option>)}
          </select></label>}
          {faces && facesOn && <label>{ADETAILER_DENOISE.label}<input type="number" min={ADETAILER_DENOISE.min} max={ADETAILER_DENOISE.max} step={ADETAILER_DENOISE.step} required value={faceDenoise} aria-invalid={!!errors.adetailerDenoise}
            onInput={(e) => onForm({ ...form, adetailerDenoise: e.currentTarget.validity.badInput ? 'NaN' : e.currentTarget.value })} />
            {errors.adetailerDenoise && <small class="draw-error">{errors.adetailerDenoise}</small>}
          </label>}
        </div>
        {faces && facesOn && state?.adetailer.note && <small class="draw-hint">{state.adetailer.note}</small>}
        <button class="chip" onClick={() => onForm({ prompt: form.prompt, negative: form.negative, count: form.count })}>既定値に戻す</button>
      </details>}
      <div class="drawrow">
        <select class="chip" aria-label="枚数" value={form.count} onChange={(e) => onForm({ ...form, count: Number(e.currentTarget.value) })}>{[1, 2, 4, 8].map((x) => <option key={x} value={x}>{x}枚</option>)}</select>
        {waiting || busy ? <button class="sub" onClick={() => hub.cancelDraw().catch(onError)}>中止</button>
          : <button class="go" disabled={!canDraw} title="Ctrl+Enter" onClick={go}>作る</button>}
      </div>
      {(busy || waiting > 0) && <p class="now" role="status"><i class="dot" />{busy || '順番を待っています'}{waiting > 1 && `（あと${waiting}枚）`}</p>}
      <div class="drawstate"><span>{!engine ? '調べています' : `${engine.label}${engine.running ? ' 起動中' : !engine.folder ? 'が見つかりません' : busy ? ' 準備中' : ' 停止中（作るときに起動します）'}`}</span>
        {!phone && state?.engines.some((x) => x.ours) && !busy && <button class="link" title="Orioが起動したものを止めて、GPUのメモリーを空けます" onClick={() => hub.quitDraw().then(() => hub.drawState()).then(setState).catch(onError)}>止める</button>}
        {!phone && <button class="icon" title="画像の設定" aria-label="画像の設定" onClick={() => onSettings(state)}><Icon name="settings" /></button>}</div>
      <div class="thumbs">{images.map((x) => <Thumb key={x} folder={folder} path={x} active={active === x} onOpen={onOpen} onInsert={onInsert} />)}</div>
      {remaining > 0 && <button type="button" class="sub draw-more" onClick={() => setGallery((before) => showMoreDrawImages(before))}>もっと見る（あと{remaining}枚）</button>}
      {!images.length && <p class="empty">作った画像は、このフォルダーの {FOLDER} に入ります。</p>}
    </div>
  )
}

