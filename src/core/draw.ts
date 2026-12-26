import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { DrawEngine, DrawRequest, DrawSettings, DrawState } from '../shared.ts'

type Json = Record<string, any>
const SIZES = { portrait: [832, 1216], square: [1024, 1024], landscape: [1216, 832] } as const
const MAX_BYTES = 40 * 1024 * 1024
const START_TIME = 300_000
const DRAW_TIME = 600_000
export const ENGINES: Record<DrawEngine, string> = { comfy: 'ComfyUI', webui: 'SD WebUI' }
export const DRAW_DEFAULTS: DrawSettings = {
  engine: 'comfy', model: '', steps: 28, cfg: 6,
  quality: 'masterpiece, best quality, very aesthetic, absurdres',
  negative: 'nsfw, worst quality, low quality, lowres, bad anatomy, bad hands, extra fingers, missing fingers, text, watermark, signature',
  workflow: '', comfyFolder: 'C:\\AI\\ComfyUI_windows_portable', webuiLauncher: 'C:\\work\\voice_bridge_work\\launchers\\Start SD WebUI.ps1',
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const join = (...parts: string[]) => parts.map((x) => x.trim().replace(/^,+|,+$/g, '').trim()).filter(Boolean).join(', ')
function list(folder: string): string[] {
  try {
    return fs.readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter((x) => /\.(safetensors|ckpt)$/i.test(x)).sort()
  } catch { return [] }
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

  constructor(private root: string, private urls: Record<DrawEngine, string> = { comfy: 'http://127.0.0.1:8188', webui: 'http://127.0.0.1:7860' }) {}

  #models(settings: DrawSettings) { return path.join(settings.comfyFolder, 'ComfyUI', 'models') }
  #found(engine: DrawEngine, settings: DrawSettings) {
    return engine === 'comfy' ? fs.existsSync(path.join(settings.comfyFolder, 'python_embeded', 'python.exe')) && fs.existsSync(path.join(settings.comfyFolder, 'ComfyUI', 'main.py')) : fs.existsSync(settings.webuiLauncher)
  }
  /** どちらかを使えるか。AIに道具を見せるかどうかに使う */
  ready(settings: DrawSettings) { return this.#found(settings.engine, settings) }

  async state(settings: DrawSettings): Promise<DrawState> {
    const engines = await Promise.all((Object.keys(ENGINES) as DrawEngine[]).map(async (id) => ({
      id, label: ENGINES[id], found: this.#found(id, settings), running: await this.#running(id), ours: this.#alive(id),
    })))
    const models = this.#models(settings)
    return { engines, models: list(path.join(models, 'checkpoints')), loras: list(path.join(models, 'loras')).map((x) => x.replace(/\.[^.]+$/, '')), busy: this.#busy }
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

  async #start(id: DrawEngine, settings: DrawSettings) {
    if (await this.#running(id)) return
    if (!this.#alive(id)) {
      if (!this.#found(id, settings)) throw new Error(`${ENGINES[id]}が見つかりません。「画像」の設定で場所を確かめてください。`)
      this.#say(`${ENGINES[id]}を起動しています`)
      const env = { ...process.env }
      for (const x of ['PYTHONPATH', 'PYTHONHOME', 'VIRTUAL_ENV', 'ELECTRON_RUN_AS_NODE']) delete env[x]
      fs.mkdirSync(this.root, { recursive: true })
      const log = fs.openSync(this.#log(id), 'w')
      const python = path.join(settings.comfyFolder, 'python_embeded', 'python.exe')
      const [file, args, cwd] = id === 'comfy'
        ? [python, ['-s', path.join(settings.comfyFolder, 'ComfyUI', 'main.py'), '--windows-standalone-build', '--listen', '127.0.0.1', '--port', new URL(this.urls.comfy).port, '--disable-auto-launch'], settings.comfyFolder]
        : ['powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', settings.webuiLauncher], path.dirname(settings.webuiLauncher)]
      if (id === 'webui') env.COMMANDLINE_ARGS = `${env.COMMANDLINE_ARGS ?? ''} --medvram-sdxl`.trim()
      const child = spawn(file, args, { cwd, env, stdio: ['ignore', log, log], windowsHide: true })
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

  /** 1枚ずつ順番に作る。返すのはPNG */
  draw(request: DrawRequest, settings: DrawSettings, signal?: AbortSignal): Promise<{ data: Buffer; seed: number }> {
    const done = this.#queue.then(async () => {
      if (this.#closed) throw new Error('Orioを終了しています。')
      signal?.throwIfAborted()
      const id = (this.#engine = settings.engine)
      this.#cancelled = false
      this.#ticket = ''
      const stop = () => { void this.cancel() }
      signal?.addEventListener('abort', stop)
      try {
        await this.#start(id, settings)
        this.#say('画像を作っています')
        const seed = request.seed ?? crypto.randomInt(1, 2 ** 32 - 1)
        const data = await (id === 'comfy' ? this.#comfy(request, settings, seed) : this.#webui(request, settings, seed))
        if (this.#cancelled) throw new Error('画像の作成を中止しました。')
        if (data.length > MAX_BYTES || !data.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) throw new Error('届いた画像を読み取れませんでした。')
        return { data, seed }
      } catch (error) {
        throw this.#cancelled ? new Error('画像の作成を中止しました。') : error
      } finally { signal?.removeEventListener('abort', stop); this.#engine = null; this.#say('') }
    })
    this.#queue = done.catch(() => {})
    return done
  }

  async #comfy(request: DrawRequest, settings: DrawSettings, seed: number): Promise<Buffer> {
    const [width, height] = SIZES[request.size]
    const known = list(path.join(this.#models(settings), 'checkpoints')), folder = path.join(this.#models(settings), 'loras')
    const { text, loras } = takeLoras(request.prompt)
    const values: Json = { prompt: join(settings.quality, text), negative: join(settings.negative, request.negative ?? ''), seed, width, height }
    let flow: Json
    if (settings.workflow) {
      try { flow = JSON.parse(fs.readFileSync(settings.workflow, 'utf8')) } catch (error) { throw new Error(`ワークフローを読めません。${(error as Error).message}`) }
      if (!flow || !Object.values(flow).every((x) => x?.class_type)) throw new Error('ワークフローには、ComfyUIの「Export (API)」で書き出したファイルを指定してください。')
      if (!JSON.stringify(flow).includes('{prompt}')) throw new Error('ワークフローの指示の欄に {prompt} と書いておいてください。')
    } else {
      const model = request.model || settings.model || known[0]
      if (!model || !known.includes(model)) throw new Error(model ? `モデル「${model}」がありません。` : 'ComfyUIのモデル（checkpoints）がありません。')
      let from = ['4', 0], clip = ['4', 1]
      flow = {
        3: { class_type: 'KSampler', inputs: { seed: '{seed}', steps: settings.steps, cfg: settings.cfg, sampler_name: 'euler_ancestral', scheduler: 'normal', denoise: 1, positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0] } },
        4: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: model } },
        5: { class_type: 'EmptyLatentImage', inputs: { width: '{width}', height: '{height}', batch_size: 1 } },
        8: { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
        // ComfyUIの側には残さない
        9: { class_type: 'PreviewImage', inputs: { images: ['8', 0] } },
      }
      for (const [i, x] of loras.entries()) {
        const file = list(folder).find((f) => f.replace(/\.[^.]+$/, '') === x.name)
        if (!file) throw new Error(`LoRA「${x.name}」がありません。`)
        flow[100 + i] = { class_type: 'LoraLoader', inputs: { lora_name: file, strength_model: x.weight, strength_clip: x.weight, model: from, clip } }
        from = [String(100 + i), 0]
        clip = [String(100 + i), 1]
      }
      flow[3].inputs.model = from
      flow[6] = { class_type: 'CLIPTextEncode', inputs: { text: '{prompt}', clip } }
      flow[7] = { class_type: 'CLIPTextEncode', inputs: { text: '{negative}', clip } }
    }
    const fill = (x: any): any => (Array.isArray(x) ? x.map(fill) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, fill(v)]))
      : typeof x !== 'string' ? x : /^\{(seed|width|height)\}$/.test(x) ? values[x.slice(1, -1)] : x.replace(/\{(prompt|negative)\}/g, (_, name: string) => values[name]))
    const { prompt_id: ticket } = await (await this.#call('comfy', '/prompt', { prompt: fill(flow), client_id: crypto.randomUUID() })).json() as Json
    this.#ticket = ticket
    for (const until = Date.now() + DRAW_TIME; Date.now() < until; await wait(400)) {
      if (this.#cancelled) throw new Error('画像の作成を中止しました。')
      const record: Json | undefined = (await (await this.#call('comfy', `/history/${ticket}`)).json() as Json)[ticket]
      if (record?.status?.status_str === 'error') throw new Error(`ComfyUIでエラーが起きました。${record.status.messages?.find((x: any[]) => x[0] === 'execution_error')?.[1]?.exception_message ?? ''}`)
      if (!record?.status?.completed && !Object.keys(record?.outputs ?? {}).length) continue
      const image = Object.values(record!.outputs as Json).flatMap((x: Json) => x.images ?? [])[0]
      if (!image) throw new Error('ComfyUIから画像が届きませんでした。ワークフローに画像の出力があるか確かめてください。')
      const query = new URLSearchParams({ filename: image.filename, subfolder: image.subfolder ?? '', type: image.type ?? 'output' })
      return Buffer.from(await (await this.#call('comfy', `/view?${query}`)).arrayBuffer())
    }
    throw new Error('画像の作成が時間内に終わりませんでした。')
  }

  async #webui(request: DrawRequest, settings: DrawSettings, seed: number): Promise<Buffer> {
    const [width, height] = SIZES[request.size]
    const model = request.model || settings.model
    const { images } = await (await this.#call('webui', '/sdapi/v1/txt2img', {
      prompt: join(settings.quality, request.prompt), negative_prompt: join(settings.negative, request.negative ?? ''), width, height, seed,
      steps: settings.steps, cfg_scale: settings.cfg, sampler_name: 'Euler a', batch_size: 1, n_iter: 1, save_images: false,
      ...(model ? { override_settings: { sd_model_checkpoint: model }, override_settings_restore_afterwards: false } : {}),
    }, DRAW_TIME)).json() as Json
    if (!images?.[0]) throw new Error('SD WebUIから画像が届きませんでした。')
    return Buffer.from(String(images[0]).split(',').at(-1)!, 'base64')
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
