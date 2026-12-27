import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ADETAILER_MODELS, adetailerDenoiseError, DRAW_FALLBACKS, DRAW_NUMBERS, DRAW_PRESETS, drawNumberError, type DrawAdetailerField, type DrawChoices, type DrawEngine, type DrawNumber, type DrawRequest, type DrawSettings, type DrawState, type DrawWorkflowField } from '../shared.ts'
import { recordDraw } from './draw-png.ts'
import { samplerName, schedulerName } from './draw-sampling.ts'

type Json = Record<string, any>
type WorkflowValues = Required<Omit<DrawRequest, 'engine' | 'size' | 'seed' | DrawAdetailerField>> & { seed: number }
/** 顔補正の指定。使わないなら null */
type Adetailer = { model: string; denoise: number } | null
/** adetailer は、SD WebUIで作ったときだけ記録する */
type DrawConditions = { engine: DrawEngine } & { [K in keyof WorkflowValues]: WorkflowValues[K] | null } & { adetailer?: { enabled: boolean; model?: string; denoise?: number } }
type Generated = { data: Buffer; conditions: DrawConditions }
const MAX_BYTES = 40 * 1024 * 1024
const START_TIME = 300_000
const DRAW_TIME = 600_000
export const ENGINES: Record<DrawEngine, string> = { comfy: 'ComfyUI', webui: 'SD WebUI' }
export const DRAW_DEFAULTS: DrawSettings = {
  engine: 'comfy', model: '', vae: '', width: DRAW_PRESETS.square.width, height: DRAW_PRESETS.square.height, steps: 28, cfg: 6, seed: null,
  comfySampler: 'euler_ancestral', comfyScheduler: 'normal', webuiSampler: 'Euler a', webuiScheduler: 'Automatic',
  quality: 'masterpiece, best quality, very aesthetic, absurdres',
  negative: 'nsfw, worst quality, low quality, lowres, bad anatomy, bad hands, extra fingers, missing fingers, text, watermark, signature',
  workflow: '', comfyFolder: '', webuiFolder: '',
  adetailer: false, adetailerModel: 'face_yolov8n.pt', adetailerDenoise: 0.4,
}
const ADETAILER_ONLY_WEBUI = 'ADetailerはSD WebUIでのみ使えます。engine を webui にするか、adetailer を外してください。'
const ADETAILER_MISSING = 'SD WebUIにADetailerが入っていません。SD WebUIの Extensions から adetailer を入れて、起動し直してください。'
/** 設定が空のときに探す名前と、そろっているはずのファイル */
const NAMES: Record<DrawEngine, string[]> = { comfy: ['ComfyUI_windows_portable', 'ComfyUI_windows_portable_nvidia/ComfyUI_windows_portable'], webui: ['stable-diffusion-webui'] }
const PARTS: Record<DrawEngine, string[]> = { comfy: ['python_embeded/python.exe', 'ComfyUI/main.py'], webui: ['venv/Scripts/python.exe', 'launch.py'] }
/** よく置かれる場所 */
function usualPlaces(): string[] {
  const home = os.homedir()
  return [...['C', 'D', 'E', 'F'].flatMap((x) => [`${x}:\\AI`, `${x}:\\`]), home, ...['AI', 'Desktop', 'Documents', 'Downloads'].map((x) => path.join(home, x))]
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const join = (...parts: string[]) => parts.map((x) => x.trim().replace(/^,+|,+$/g, '').trim()).filter(Boolean).join(', ')
function list(folder: string, extensions = /\.(safetensors|ckpt)$/i): string[] {
  try {
    return fs.readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter((x) => extensions.test(x)).sort()
  } catch { return [] }
}

function choices(values: unknown, fallback: string[], allowEmpty = false): string[] {
  if (!Array.isArray(values)) return fallback
  const names = values.filter((x): x is string => typeof x === 'string' && !!x.trim())
  return names.length || (allowEmpty && !values.length) ? [...new Set(names)] : fallback
}

function checkRequest(request: DrawRequest) {
  const { prompt, size } = request
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 8000) throw new Error('描きたいものを書いてください。')
  if (size !== undefined && (typeof size !== 'string' || !Object.hasOwn(DRAW_PRESETS, size))) throw new Error('大きさは portrait、square、landscape のどれかにしてください。')
  if (request.engine !== undefined && (typeof request.engine !== 'string' || !Object.hasOwn(ENGINES, request.engine))) throw new Error('対応していない画像生成ソフトです。')
  for (const name of Object.keys(DRAW_NUMBERS) as DrawNumber[]) {
    const value = request[name]
    if (value === undefined || (name === 'seed' && value === null)) continue
    const error = drawNumberError(name, value)
    if (error) throw new Error(error)
  }
  for (const name of ['negative', 'model', 'vae', 'sampler_name', 'scheduler'] as const) {
    const value = request[name]
    if (value !== undefined && (typeof value !== 'string' || value.length > 8000)) throw new Error('画像の指定が正しくありません。')
  }
  if (request.adetailer !== undefined && typeof request.adetailer !== 'boolean') throw new Error('adetailer は true か false にしてください。')
  const model = request.adetailer_model
  if (model !== undefined && (typeof model !== 'string' || !model.trim() || model.length > 200)) throw new Error('ADetailerのモデルの名前が正しくありません。')
  if (request.adetailer_denoise !== undefined) {
    const error = adetailerDenoiseError(request.adetailer_denoise)
    if (error) throw new Error(error)
  }
}

/** 使う顔補正。ComfyUIで、はっきりオンと言われたときは断る */
function pickAdetailer(id: DrawEngine, request: DrawRequest, settings: DrawSettings): Adetailer {
  if (id !== 'webui') {
    if (request.adetailer === true) throw new Error(ADETAILER_ONLY_WEBUI)
    return null
  }
  if (!(request.adetailer ?? settings.adetailer)) return null
  return { model: request.adetailer_model?.trim() || settings.adetailerModel || DRAW_DEFAULTS.adetailerModel, denoise: request.adetailer_denoise ?? settings.adetailerDenoise }
}

function mapWorkflowInputs(flow: Json, replace: (name: DrawWorkflowField) => string | number): Json {
  const fill = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(fill)
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, input]) => [key, fill(input)]))
    if (typeof value !== 'string') return value
    const whole = /^\{(seed|width|height|steps|cfg|model|sampler_name|scheduler)\}$/.exec(value)
    return whole ? replace(whole[1] as DrawWorkflowField) : value.replace(/\{(prompt|negative)\}/g, (_, name: 'prompt' | 'negative') => String(replace(name)))
  }
  return Object.fromEntries(Object.entries(flow).map(([id, node]) => [id, { ...node, inputs: fill(node.inputs) }]))
}

function readWorkflow(file: string) {
  let flow: Json
  try { flow = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) } catch (error) { throw new Error(`ワークフローを読めません。${(error as Error).message}`) }
  if (!flow || Array.isArray(flow) || typeof flow !== 'object' || !Object.values(flow).every((x) => typeof x?.class_type === 'string' && x.class_type)) {
    throw new Error('ワークフローには、ComfyUIの「Export (API)」で書き出したファイルを指定してください。')
  }
  const fields = new Set<DrawWorkflowField>()
  mapWorkflowInputs(flow, (name) => { fields.add(name); return `{${name}}` })
  if (!fields.has('prompt')) throw new Error('ワークフローの指示の欄に {prompt} と書いておいてください。')
  return { flow, fields }
}

/** 「<lora:名前:強さ>」を取り出す。WebUIと同じ書き方を、ComfyUIでも使えるようにする */
export function takeLoras(text: string): { text: string; loras: { name: string; weight: number }[] } {
  const loras: { name: string; weight: number }[] = []
  const rest = text.replace(/<lora:([^:<>]+)(?::(-?[\d.]+))?>/gi, (_, name: string, weight?: string) => { loras.push({ name: name.trim(), weight: Number(weight ?? 1) || 0 }); return '' })
  return { text: join(...rest.split(',')), loras }
}

/** このPCの中のComfyUIかSD WebUIで、画像を作る。止まっていれば起動し、自分で起動したものだけを終了時に止める */
export class Painter {
  #children = new Map<DrawEngine, ChildProcess>()
  #busy = ''
  #engine: DrawEngine | null = null
  #cancelled = false
  /** ComfyUIでの受付番号 */
  #ticket = ''
  #queue: Promise<unknown> = Promise.resolve()
  #closed = false
  changed: (busy: string) => void = () => {}

  constructor(private root: string, private urls: Record<DrawEngine, string> = { comfy: 'http://127.0.0.1:8188', webui: 'http://127.0.0.1:7860' }, private places: string[] = usualPlaces()) {}

  /** ソフトのフォルダー。使える状態のものがなければ空 */
  #folder(engine: DrawEngine, settings: DrawSettings): string {
    const chosen = engine === 'comfy' ? settings.comfyFolder : settings.webuiFolder
    const all = chosen ? [chosen] : this.places.flatMap((x) => NAMES[engine].map((name) => path.join(x, name)))
    return all.find((x) => path.isAbsolute(x) && PARTS[engine].every((part) => fs.existsSync(path.join(x, part)))) ?? ''
  }
  /** モデルの置き場。WebUIでは、ComfyUIの置き場も一緒に使う */
  #models(engine: DrawEngine, settings: DrawSettings, kind: 'checkpoints' | 'loras'): string[] {
    const comfy = this.#folder('comfy', settings), webui = engine === 'webui' ? this.#folder('webui', settings) : ''
    const shared = comfy && path.join(comfy, 'ComfyUI', 'models', kind)
    // WebUIのLoRAの置き場は1つしか選べない
    if (kind === 'loras') return [shared || (webui && path.join(webui, 'models', 'Lora'))].filter(Boolean)
    return [shared, webui && path.join(webui, 'models', 'Stable-diffusion')].filter(Boolean)
  }
  /** どちらかを使えるか。AIに道具を見せるかどうかに使う */
  ready(settings: DrawSettings) { return !!(this.#folder('comfy', settings) || this.#folder('webui', settings)) }

  async state(settings: DrawSettings, selected = settings.engine): Promise<DrawState> {
    let workflow: DrawState['workflow'] = null
    if (selected === 'comfy' && settings.workflow) {
      try { workflow = { path: settings.workflow, fields: [...readWorkflow(settings.workflow).fields] } }
      catch (error) { workflow = { path: settings.workflow, fields: [], error: (error as Error).message } }
    }
    const describe = async (id: DrawEngine) => {
      const running = await this.#running(id)
      const [options, vaes] = await Promise.all([running ? this.#sampling(id) : DRAW_FALLBACKS[id], this.#vaes(id, settings, running)])
      const models = [...new Set(this.#models(id, settings, 'checkpoints').flatMap((folder) => list(folder)))]
      return { engine: { id, label: ENGINES[id], folder: this.#folder(id, settings), running, ours: this.#alive(id) }, options: { ...options, models, vaes } }
    }
    const [comfy, webui] = await Promise.all([describe('comfy'), describe('webui')])
    const options = { comfy: comfy.options, webui: webui.options }
    const loras = [...new Set(this.#models(selected, settings, 'loras').flatMap((folder) => list(folder)))].map((x) => x.replace(/\.[^.]+$/, ''))
    const adetailer = await this.#adetailer(settings, webui.engine.running)
    return { engines: [comfy.engine, webui.engine], choices: options, models: options[selected].models, vaes: options[selected].vaes, loras, workflow, adetailer, busy: this.#busy }
  }

  /** SD WebUIにADetailerが入っているかと、使えるモデル。起動中はAPIで、止まっていればフォルダーで確かめる */
  async #adetailer(settings: DrawSettings, running: boolean): Promise<DrawState['adetailer']> {
    const folder = this.#folder('webui', settings)
    const files = folder ? list(path.join(folder, 'models', 'adetailer'), /\.(pt|pth|safetensors)$/i).map((x) => path.basename(x)) : []
    const fallback = [...new Set([...files, ...ADETAILER_MODELS])]
    let installed: boolean | null = null
    if (running) installed = await this.#hasAdetailer()
    else if (folder) {
      try { installed = fs.readdirSync(path.join(folder, 'extensions'), { withFileTypes: true }).some((x) => x.isDirectory() && /adetailer/i.test(x.name)) } catch { installed = false }
    }
    const models = running && installed !== false ? await this.#apiChoices('webui', '/adetailer/v1/ad_model', (x) => x?.ad_model?.filter?.((m: unknown) => m !== 'None'), fallback) : fallback
    const note = installed === false ? ADETAILER_MISSING : installed === null && !folder && !running ? 'SD WebUIが見つからないので、ADetailerが入っているか確かめられません。' : ''
    return { installed, models, note }
  }
  /** 起動中のSD WebUIの txt2img に ADetailer があるか。分からなければ null */
  async #hasAdetailer(): Promise<boolean | null> {
    try {
      const scripts = await (await this.#call('webui', '/sdapi/v1/scripts', undefined, 3000)).json() as Json
      return Array.isArray(scripts?.txt2img) ? scripts.txt2img.some((x: unknown) => typeof x === 'string' && x.toLowerCase() === 'adetailer') : null
    } catch { return null }
  }

  #say(text: string) { this.#busy = text; this.changed(this.#busy) }
  #alive(id: DrawEngine) { const child = this.#children.get(id); return !!child && child.exitCode === null && child.signalCode === null }
  #log(id: DrawEngine) { return path.join(this.root, `${id}.log`) }
  /** WebUIは、準備が終わる前に通信すると落ちることがあるので、記録で確かめる */
  #preparing(id: DrawEngine) {
    if (id !== 'webui' || !this.#alive(id)) return false
    try { return !fs.readFileSync(this.#log(id)).includes('Startup time:') } catch { return true }
  }

  async #call(id: DrawEngine, where: string, body?: Json, time = 30_000): Promise<Response> {
    const response = await fetch(this.urls[id] + where, {
      signal: AbortSignal.timeout(time), redirect: 'error', ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
    })
    if (!response.ok) throw new Error(`${ENGINES[id]}が受け付けませんでした。${(await response.text()).slice(0, 500)}`)
    return response
  }
  async #running(id: DrawEngine): Promise<boolean> {
    if (this.#preparing(id)) return false
    try { await (await this.#call(id, id === 'comfy' ? '/system_stats' : '/sdapi/v1/options', undefined, 3000)).arrayBuffer(); return true } catch { return false }
  }

  async #apiChoices(id: DrawEngine, where: string, parse: (info: Json) => unknown, fallback: string[], allowEmpty = false): Promise<string[]> {
    try {
      const info = await (await this.#call(id, where, undefined, 3000)).json() as Json
      return choices(parse(info), fallback, allowEmpty)
    } catch { return fallback }
  }

  async #vaes(id: DrawEngine, settings: DrawSettings, running: boolean): Promise<string[]> {
    const comfy = this.#folder('comfy', settings)
    const webui = id === 'webui' && this.#folder('webui', settings)
    const shared = comfy && path.join(comfy, 'ComfyUI', 'models', 'vae')
    if (id === 'comfy') {
      const files = shared ? list(shared, /\.(ckpt|pt|pt2|bin|pth|safetensors|pkl|sft)$/i) : []
      return running ? this.#apiChoices(id, '/object_info/VAELoader', (x) => x?.VAELoader?.input?.required?.vae_name?.[0], files, true) : files
    }
    const folders = [shared, webui && path.join(webui, 'models', 'VAE')].filter((x): x is string => !!x)
    const files = [...new Set(folders.flatMap((folder) => list(folder, /\.(ckpt|pt|safetensors)$/i)).map((x) => path.basename(x)))].sort()
    return running ? this.#apiChoices(id, '/sdapi/v1/sd-vae', (x) => Array.isArray(x) ? x.map((vae) => vae?.model_name) : null, files, true) : files
  }

  async #sampling(id: DrawEngine): Promise<Pick<DrawChoices, 'samplers' | 'schedulers'>> {
    const { samplers, schedulers } = DRAW_FALLBACKS[id]
    if (id === 'webui') {
      const labels = (info: Json, field: 'name' | 'label') => Array.isArray(info) ? info.map((x) => x?.[field]) : null
      const [foundSamplers, foundSchedulers] = await Promise.all([
        this.#apiChoices(id, '/sdapi/v1/samplers', (info) => labels(info, 'name'), samplers),
        this.#apiChoices(id, '/sdapi/v1/schedulers', (info) => labels(info, 'label'), schedulers),
      ])
      return { samplers: foundSamplers, schedulers: foundSchedulers }
    }
    try {
      const info = await (await this.#call(id, '/object_info/KSampler', undefined, 3000)).json() as Json
      const required = info?.KSampler?.input?.required
      return { samplers: choices(required?.sampler_name?.[0], samplers), schedulers: choices(required?.scheduler?.[0], schedulers) }
    } catch { return DRAW_FALLBACKS[id] }
  }

  async #start(id: DrawEngine, settings: DrawSettings) {
    if (await this.#running(id)) return
    if (!this.#alive(id)) {
      const folder = this.#folder(id, settings)
      if (!folder) throw new Error(`${ENGINES[id]}が見つかりません。「画像」の設定で、フォルダーを確かめてください。${id === 'webui' ? '入れたばかりなら、先に webui-user.bat で一度起動して、準備を済ませてください。' : ''}`)
      this.#say(`${ENGINES[id]}を起動しています`)
      const env = { ...process.env }
      for (const x of ['PYTHONPATH', 'PYTHONHOME', 'VIRTUAL_ENV', 'ELECTRON_RUN_AS_NODE']) delete env[x]
      fs.mkdirSync(this.root, { recursive: true })
      const log = fs.openSync(this.#log(id), 'w')
      const port = new URL(this.urls[id]).port
      const args = id === 'comfy'
        ? ['-s', path.join(folder, 'ComfyUI', 'main.py'), '--windows-standalone-build', '--listen', '127.0.0.1', '--port', port, '--disable-auto-launch']
        : ['-u', 'launch.py', '--api', '--server-name', '127.0.0.1', '--port', port, '--opt-sdp-attention', '--medvram-sdxl', '--no-download-sd-model', ...this.#webuiModels(settings)]
      const child = spawn(path.join(folder, PARTS[id][0]!), args, { cwd: folder, env, stdio: ['ignore', log, log], windowsHide: true })
      fs.closeSync(log)
      child.on('error', () => {})
      child.on('exit', () => { if (this.#children.get(id) === child) this.#children.delete(id); this.changed(this.#busy) })
      this.#children.set(id, child)
    }
    for (const until = Date.now() + START_TIME; Date.now() < until;) {
      await wait(1000)
      if (this.#cancelled) throw new Error('画像の作成を中止しました。')
      if (await this.#running(id)) return
      if (!this.#alive(id)) throw new Error(`${ENGINES[id]}を起動できませんでした。記録: ${this.#log(id)}`)
    }
    throw new Error(`${ENGINES[id]}の起動が終わりませんでした。記録: ${this.#log(id)}`)
  }

  /** WebUIに、ComfyUIのモデルの置き場と、最初に読み込むモデルを伝える */
  #webuiModels(settings: DrawSettings): string[] {
    const comfy = this.#folder('comfy', settings), args: string[] = []
    for (const [option, kind] of [['--ckpt-dir', 'checkpoints'], ['--vae-dir', 'vae'], ['--lora-dir', 'loras']] as const) {
      const folder = path.join(comfy, 'ComfyUI', 'models', kind)
      if (comfy && fs.existsSync(folder)) args.push(option, folder)
    }
    const files = this.#models('webui', settings, 'checkpoints').flatMap((x) => list(x).map((name) => ({ name, file: path.join(x, name) })))
    const first = files.find((x) => x.name === settings.model) ?? files[0]
    return first ? [...args, '--ckpt', first.file] : args
  }

  /** 1枚ずつ順番に作り、PNGと生成条件を返す */
  draw(request: DrawRequest, settings: DrawSettings, signal?: AbortSignal): Promise<Generated & { seed: number | null }> {
    const done = this.#queue.then(async () => {
      if (this.#closed) throw new Error('Orioを終了しています。')
      signal?.throwIfAborted()
      checkRequest(request)
      const id = request.engine ?? settings.engine
      const adetailer = pickAdetailer(id, request, settings)
      const custom = id === 'comfy' && settings.workflow ? readWorkflow(settings.workflow) : null
      const preset = request.size === undefined ? undefined : DRAW_PRESETS[request.size]
      const seed = (request.seed === undefined ? settings.seed : request.seed) ?? crypto.randomInt(1, 2 ** 32 - 1)
      const values: WorkflowValues = {
        prompt: request.prompt, negative: join(settings.negative, request.negative ?? ''), seed,
        width: request.width ?? preset?.width ?? settings.width, height: request.height ?? preset?.height ?? settings.height,
        model: request.model?.trim() || settings.model, vae: (request.vae ?? settings.vae ?? '').trim(),
        steps: request.steps ?? settings.steps, cfg: request.cfg ?? settings.cfg,
        sampler_name: samplerName(id, request.sampler_name?.trim() || (id === 'comfy' ? settings.comfySampler : settings.webuiSampler)),
        scheduler: schedulerName(id, request.scheduler?.trim() || (id === 'comfy' ? settings.comfyScheduler : settings.webuiScheduler || DRAW_DEFAULTS.webuiScheduler)),
      }
      this.#engine = id
      this.#cancelled = false
      this.#ticket = ''
      const stop = () => { void this.cancel() }
      signal?.addEventListener('abort', stop)
      try {
        await this.#start(id, settings)
        if (adetailer && await this.#hasAdetailer() === false) throw new Error(ADETAILER_MISSING)
        this.#say('画像を作っています')
        const made = await (id === 'comfy' ? this.#comfy(values, settings, custom) : this.#webui(values, settings, !!request.model?.trim(), adetailer))
        if (this.#cancelled) throw new Error('画像の作成を中止しました。')
        if (made.data.length > MAX_BYTES) throw new Error('届いた画像を読み取れませんでした。')
        return { ...made, data: recordDraw(made.data, made.conditions), seed: made.conditions.seed }
      } catch (error) {
        throw this.#cancelled ? new Error('画像の作成を中止しました。') : error
      } finally { signal?.removeEventListener('abort', stop); this.#engine = null; this.#say('') }
    })
    this.#queue = done.catch(() => {})
    return done
  }

  async #comfy(values: WorkflowValues, settings: DrawSettings, custom: ReturnType<typeof readWorkflow> | null): Promise<Generated> {
    const { text, loras } = takeLoras(values.prompt)
    const prompt = join(settings.quality, text)
    let flow: Json
    let model = values.model
    const vae = values.vae.replace(/[\\/]/g, path.sep)
    if (custom) {
      if (custom.fields.has('model') && !model) {
        model = this.#models('comfy', settings, 'checkpoints').flatMap((folder) => list(folder))[0] ?? ''
        if (!model) throw new Error('ワークフローの {model} に使うモデルを指定してください。')
      }
      const inputs = { ...values, prompt, model }
      flow = mapWorkflowInputs(custom.flow, (name) => inputs[name])
    } else {
      const known = this.#models('comfy', settings, 'checkpoints').flatMap((folder) => list(folder))
      model ||= known[0] ?? ''
      if (!model || !known.includes(model)) throw new Error(model ? `モデル「${model}」がありません。` : 'ComfyUIのモデル（checkpoints）がありません。')
      const added = loras.length ? this.#models('comfy', settings, 'loras').flatMap((folder) => list(folder)) : []
      let from = ['4', 0], clip = ['4', 1]
      flow = {
        3: { class_type: 'KSampler', inputs: { seed: values.seed, steps: values.steps, cfg: values.cfg, sampler_name: values.sampler_name, scheduler: values.scheduler, denoise: 1, positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0] } },
        4: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: model } },
        5: { class_type: 'EmptyLatentImage', inputs: { width: values.width, height: values.height, batch_size: 1 } },
        8: { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: vae ? ['10', 0] : ['4', 2] } },
        // ComfyUIの側には残さない
        9: { class_type: 'PreviewImage', inputs: { images: ['8', 0] } },
      }
      if (vae) flow[10] = { class_type: 'VAELoader', inputs: { vae_name: vae } }
      for (const [i, x] of loras.entries()) {
        const file = added.find((f) => f.replace(/\.[^.]+$/, '') === x.name)
        if (!file) throw new Error(`LoRA「${x.name}」がありません。`)
        flow[100 + i] = { class_type: 'LoraLoader', inputs: { lora_name: file, strength_model: x.weight, strength_clip: x.weight, model: from, clip } }
        from = [String(100 + i), 0]
        clip = [String(100 + i), 1]
      }
      flow[3].inputs.model = from
      flow[6] = { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip } }
      flow[7] = { class_type: 'CLIPTextEncode', inputs: { text: values.negative, clip } }
    }
    const conditions: DrawConditions = { ...values, engine: 'comfy', prompt, model, vae: vae || 'embedded' }
    if (custom) {
      for (const field of Object.keys(values) as (keyof WorkflowValues)[]) {
        if (field === 'vae' || !custom.fields.has(field)) conditions[field] = null
      }
    }
    const { prompt_id: ticket } = await (await this.#call('comfy', '/prompt', { prompt: flow, client_id: crypto.randomUUID() })).json() as Json
    this.#ticket = ticket
    for (const until = Date.now() + DRAW_TIME; Date.now() < until; await wait(400)) {
      if (this.#cancelled) throw new Error('画像の作成を中止しました。')
      const record: Json | undefined = (await (await this.#call('comfy', `/history/${ticket}`)).json() as Json)[ticket]
      if (record?.status?.status_str === 'error') throw new Error(`ComfyUIでエラーが起きました。${record.status.messages?.find((x: any[]) => x[0] === 'execution_error')?.[1]?.exception_message ?? ''}`)
      if (!record?.status?.completed && !Object.keys(record?.outputs ?? {}).length) continue
      const image = Object.values(record!.outputs as Json).flatMap((x: Json) => x.images ?? [])[0]
      if (!image) throw new Error('ComfyUIから画像が届きませんでした。ワークフローに画像の出力があるか確かめてください。')
      const query = new URLSearchParams({ filename: image.filename, subfolder: image.subfolder ?? '', type: image.type ?? 'output' })
      const data = Buffer.from(await (await this.#call('comfy', `/view?${query}`)).arrayBuffer())
      return { data, conditions }
    }
    throw new Error('画像の作成が時間内に終わりませんでした。')
  }

  async #webui(values: WorkflowValues, settings: DrawSettings, temporaryModel: boolean, adetailer: Adetailer): Promise<Generated> {
    const { negative, width, height, seed, model, steps, cfg, sampler_name, scheduler } = values
    const prompt = join(settings.quality, values.prompt)
    const vae = path.win32.basename(values.vae)
    const { images, info } = await (await this.#call('webui', '/sdapi/v1/txt2img', {
      prompt, negative_prompt: negative, width, height, seed,
      steps, cfg_scale: cfg, sampler_name, scheduler, batch_size: 1, n_iter: 1, save_images: false,
      ...(model || vae ? {
        override_settings: {
          ...(model && { sd_model_checkpoint: model }),
          ...(vae && { sd_vae_overrides_per_model_preferences: true, sd_vae: vae }),
        },
        override_settings_restore_afterwards: temporaryModel || !!vae,
      } : {}),
      // ADetailerのAPIの形: [有効か, img2imgで飛ばすか, 1つ目の補正の指定]。使わないときは送らない
      ...(adetailer && {
        alwayson_scripts: { ADetailer: { args: [true, false, { ad_model: adetailer.model, ad_denoising_strength: adetailer.denoise }] } },
      }),
    }, DRAW_TIME)).json() as Json
    if (!images?.[0]) throw new Error('SD WebUIから画像が届きませんでした。')
    const data = Buffer.from(String(images[0]).split(',').at(-1)!, 'base64')
    let actual: Json | null = null
    try { actual = typeof info === 'string' ? JSON.parse(info) : info } catch { /* infoが無ければ送った値を使う */ }
    // v1.10.1はスケジューラーを独立したinfoフィールドには入れない
    const infotext = actual?.infotexts?.[actual.index_of_first_image ?? 0]
    const scheduleText = typeof infotext === 'string' ? /(?:^|,\s*)Schedule type:\s*([^,]+)/.exec(infotext.trimEnd().split('\n').at(-1)!)?.[1] : undefined
    const conditions: DrawConditions = {
      engine: 'webui', model: actual?.sd_model_name ?? (model || null),
      vae: actual?.sd_vae_name === null ? 'embedded' : actual?.sd_vae_name ?? (vae || null),
      width: actual?.width ?? width, height: actual?.height ?? height,
      prompt: actual?.prompt ?? prompt, negative: actual?.negative_prompt ?? negative,
      sampler_name: actual?.sampler_name ?? sampler_name,
      scheduler: actual?.extra_generation_params?.['Schedule type'] ?? actual?.scheduler ?? scheduleText?.trim() ?? scheduler,
      steps: actual?.steps ?? steps, cfg: actual?.cfg_scale ?? cfg, seed: actual?.seed ?? seed,
      adetailer: { enabled: false },
    }
    if (adetailer) {
      // ADetailerは、実際に使った値を「ADetailer model」などとして info に残す
      const extra = actual?.extra_generation_params ?? {}
      const given = extra['ADetailer denoising strength'], denoise = given === null || given === '' ? NaN : Number(given)
      conditions.adetailer = { enabled: true, model: typeof extra['ADetailer model'] === 'string' ? extra['ADetailer model'] : adetailer.model, denoise: Number.isFinite(denoise) ? denoise : adetailer.denoise }
    }
    return { data, conditions }
  }

  /** 今作っている1枚をやめる。ほかのアプリが頼んだ分には触らない */
  async cancel() {
    if (!this.#engine) return
    const id = this.#engine, drawing = this.#busy === '画像を作っています'
    this.#cancelled = true
    if (!drawing) return
    if (id === 'webui') { await this.#call(id, '/sdapi/v1/interrupt', {}, 5000).catch(() => {}); return }
    if (!this.#ticket) return
    await this.#call(id, '/queue', { delete: [this.#ticket] }, 5000).catch(() => {})
    await this.#call(id, '/interrupt', { prompt_id: this.#ticket }, 5000).catch(() => {})
  }

  /** Orioが起動したものを止めて、GPUのメモリーを空ける */
  quit() {
    this.#cancelled = true
    for (const child of this.#children.values()) {
      if (!child.pid || child.exitCode !== null) continue
      if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 10_000 })
      else child.kill()
    }
  }
  close() { this.#closed = true; this.quit() }
}
