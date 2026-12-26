import { useEffect, useState } from 'preact/hooks'
import type { DrawSettings, DrawSize, DrawState } from '../shared.ts'
import { hub, phone } from './api.ts'
import { Icon } from './parts.tsx'

const SIZES: Record<DrawSize, string> = { portrait: '縦長', square: '正方形', landscape: '横長' }
const FOLDER = 'generated_images'
const MAX_THUMBS = 24
export interface DrawForm { prompt: string; negative: string; size: DrawSize; count: number }
export const DRAW_FORM: DrawForm = { prompt: '', negative: '', size: 'square', count: 1 }

function Thumb({ folder, path, active, onOpen, onInsert }: { folder: string; path: string; active: boolean; onOpen(path: string): void; onInsert(path: string): void }) {
  const [url, setUrl] = useState('')
  useEffect(() => { let current = true; hub.readFile(folder, path).then((x) => { if (current && x.kind === 'image') setUrl(x.url) }, () => {}); return () => { current = false } }, [folder, path])
  return <div class={`thumb ${active ? 'on' : ''}`}>
    <button aria-label={`${path}を開く`} title={path} onClick={() => onOpen(path)}>{url && <img src={url} alt="" />}</button>
    <button class="put" title="入力欄に名前を入れて、AIに渡す" onClick={() => onInsert(path)}>入力へ</button>
  </div>
}

/** このPCの中のComfyUIかSD WebUIで画像を作る */
export function DrawPane({ folder, settings, form, busy, made, active, onForm, onOpen, onInsert, onSettings, onError }: {
  folder: string; settings: DrawSettings; form: DrawForm; busy: string; /** 画像が増えるたびに変わる */ made: number; active: string
  onForm(form: DrawForm): void; onOpen(path: string): void; onInsert(path: string): void; onSettings(state: DrawState | null): void; onError(error: unknown): void
}) {
  const [state, setState] = useState<DrawState | null>(null)
  const [images, setImages] = useState<string[]>([])
  const [waiting, setWaiting] = useState(0)
  useEffect(() => { let current = true; hub.drawState().then((x) => { if (current) setState(x) }, onError); return () => { current = false } }, [busy, settings])
  useEffect(() => {
    let current = true
    hub.listFiles(folder, FOLDER).then((all) => { if (current) setImages(all.filter((x) => !x.dir && /\.png$/i.test(x.name)).map((x) => x.path).reverse().slice(0, MAX_THUMBS)) }, () => { if (current) setImages([]) })
    return () => { current = false }
  }, [folder, made])
  const engine = state?.engines.find((x) => x.id === settings.engine)
  const go = async () => {
    if (!form.prompt.trim() || waiting) return
    setWaiting(form.count)
    try {
      for (let left = form.count; left > 0; left--) {
        setWaiting(left)
        const { path } = await hub.draw(folder, { prompt: form.prompt, negative: form.negative || undefined, size: form.size })
        onOpen(path)
      }
    } catch (error) { onError(error) } finally { setWaiting(0) }
  }
  return (
    <div class="scroll draw">
      <textarea aria-label="描きたいもの" rows={5} placeholder={'描きたいもの（英語のタグが得意です）\n例: no humans, scenery, lake, mountain, sunrise'} value={form.prompt} onInput={(e) => onForm({ ...form, prompt: e.currentTarget.value })}
        onKeyDown={(e) => { if (e.key === 'Enter' && e.ctrlKey && !e.isComposing) { e.preventDefault(); void go() } }} />
      <details><summary>避けたいもの、LoRA</summary>
        <textarea aria-label="避けたいもの" rows={2} placeholder="避けたいもの" value={form.negative} onInput={(e) => onForm({ ...form, negative: e.currentTarget.value })} />
        {state?.loras.map((x) => <button key={x} class="chip" title="描きたいものに足す" onClick={() => onForm({ ...form, prompt: `${form.prompt.trim().replace(/,$/, '')}${form.prompt.trim() ? ', ' : ''}<lora:${x}:0.8>` })}>＋ {x}</button>)}
      </details>
      <div class="seg">{(Object.keys(SIZES) as DrawSize[]).map((x) => <button key={x} aria-pressed={x === form.size} onClick={() => onForm({ ...form, size: x })}>{SIZES[x]}</button>)}</div>
      <div class="drawrow">
        <select class="chip" aria-label="枚数" value={form.count} onChange={(e) => onForm({ ...form, count: Number(e.currentTarget.value) })}>{[1, 2, 4, 8].map((x) => <option key={x} value={x}>{x}枚</option>)}</select>
        {waiting || busy ? <button class="sub" onClick={() => hub.cancelDraw().catch(onError)}>中止</button>
          : <button class="go" disabled={!form.prompt.trim() || !engine?.folder} title="Ctrl+Enter" onClick={go}>作る</button>}
      </div>
      {(busy || waiting > 0) && <p class="now" role="status"><i class="dot" />{busy || '順番を待っています'}{waiting > 1 && `（あと${waiting}枚）`}</p>}
      <div class="drawstate"><span>{!engine ? '調べています' : !engine.folder ? `${engine.label}が見つかりません` : `${engine.label}: ${engine.running ? '起動中' : busy ? '準備中' : '停止中（作るときに起動します）'}`}</span>
        {!phone && state?.engines.some((x) => x.ours) && !busy && <button class="link" title="Orioが起動したものを止めて、GPUのメモリーを空けます" onClick={() => hub.quitDraw().then(() => hub.drawState()).then(setState).catch(onError)}>止める</button>}
        {!phone && <button class="icon" title="画像の設定" aria-label="画像の設定" onClick={() => onSettings(state)}><Icon name="settings" /></button>}</div>
      <div class="thumbs">{images.map((x) => <Thumb key={x} folder={folder} path={x} active={active === x} onOpen={onOpen} onInsert={onInsert} />)}</div>
      {!images.length && <p class="empty">作った画像は、このフォルダーの {FOLDER} に入ります。</p>}
    </div>
  )
}

