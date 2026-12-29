import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DRAW_DEFAULTS, ENGINES } from './draw.ts'
import { loadTrust, TRUST_DEFAULTS } from './trust.ts'
import { adetailerDenoiseError, DRAW_NUMBERS, drawNumberError, type DrawNumber, type DrawSettings, type Item, type Session, type SessionMeta, type Settings, type Work } from '../shared.ts'

const DEFAULTS: Settings = { palette: 'shinryoku', service: 'claude', recent: [], models: {}, draw: DRAW_DEFAULTS, trust: TRUST_DEFAULTS, autoService: false, autoModel: false, notifyPc: true }
const EXTENSIONS: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp' }

function writeJson(file: string, value: unknown) {
  // 書きかけで止まっても、前の内容が残るようにする
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value), 'utf8')
  fs.renameSync(`${file}.tmp`, file)
}
const readJson = (file: string): any => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }

/** 前の版では、Geminiの深さがモデルの名前に付いていた */
function splitLevel(x: { model: string; effort: string }) {
  const found = !x.effort && /^(.+)-(low|medium|high|xhigh)$/.exec(x.model ?? '')
  if (found) [, x.model, x.effort] = found as unknown as [string, string, string]
}

/** 履歴の置き場。1つの会話が1つのフォルダーで、貼った画像も同じ場所に入る */
export class Store {
  readonly sessions = new Map<string, SessionMeta>()
  readonly works = new Map<string, Work>()
  settings: Settings
  #items = new Map<string, Item[]>()
  #timers = new Map<string, NodeJS.Timeout>()

  constructor(private root: string) {
    fs.mkdirSync(path.join(root, 'sessions'), { recursive: true })
    this.settings = { ...DEFAULTS, ...readJson(path.join(root, 'settings.json')) }
    // 前の版の「計画を確認」「すぐ始める」の選択。今は使わないので、次に保存するときに消す
    delete (this.settings as Partial<Settings> & { mode?: unknown }).mode
    const draw: Partial<DrawSettings> & { webuiLauncher?: string } = { ...this.settings.draw }
    // 前の版は、ソフトの場所を決め打ちで保存していた
    if (draw.webuiLauncher !== undefined) {
      delete draw.webuiLauncher
      if (draw.comfyFolder === 'C:\\AI\\ComfyUI_windows_portable') draw.comfyFolder = ''
    }
    this.settings.draw = { ...DRAW_DEFAULTS, ...draw }
    const loaded = this.settings.draw
    for (const name of Object.keys(DRAW_NUMBERS) as DrawNumber[]) {
      if (name === 'seed') {
        if (loaded.seed !== null && drawNumberError(name, loaded.seed)) loaded.seed = DRAW_DEFAULTS.seed
      } else if (drawNumberError(name, loaded[name])) loaded[name] = DRAW_DEFAULTS[name]
    }
    if (!Object.hasOwn(ENGINES, loaded.engine)) loaded.engine = DRAW_DEFAULTS.engine
    loaded.vae = typeof loaded.vae === 'string' ? loaded.vae.trim() : DRAW_DEFAULTS.vae
    for (const name of ['comfySampler', 'comfyScheduler', 'webuiSampler', 'webuiScheduler'] as const) {
      loaded[name] = (typeof loaded[name] === 'string' && loaded[name].trim()) || DRAW_DEFAULTS[name]
    }
    // 前の版の設定には無い。顔補正は、使わない形で始める
    loaded.adetailer = loaded.adetailer === true
    loaded.adetailerModel = (typeof loaded.adetailerModel === 'string' && loaded.adetailerModel.trim().slice(0, 200)) || DRAW_DEFAULTS.adetailerModel
    if (adetailerDenoiseError(loaded.adetailerDenoise)) loaded.adetailerDenoise = DRAW_DEFAULTS.adetailerDenoise
    // 前の版の設定には無いので、任せない形で始める
    this.settings.trust = loadTrust(this.settings.trust)
    // 前の版の設定には無い。窓を見ていないときだけ出るので、知らせる形で始める
    this.settings.notifyPc = this.settings.notifyPc !== false
    if (this.settings.models.gemini) splitLevel(this.settings.models.gemini)
    for (const id of fs.readdirSync(path.join(root, 'sessions'))) {
      const meta: SessionMeta | null = readJson(path.join(root, 'sessions', id, 'meta.json'))
      if (meta?.id !== id) continue
      // 前の版の記録に無いものを補う
      if (meta.service === 'gemini') splitLevel(meta)
      // 前の版の進め方（mode）は使わないので外す。伝言に残る前の版の印（careful、go）は、読まれないだけで害はない
      const { mode: _mode, ...rest } = meta as SessionMeta & { mode?: unknown }
      this.sessions.set(id, { ...{ lead: false, model: '', effort: '', inbox: [], held: false, askers: [] }, ...rest })
    }
    const works: unknown = readJson(path.join(root, 'works.json'))
    for (const work of Array.isArray(works) ? works as Work[] : []) this.works.set(work.id, work)
    // 作業とタスクが分かれる前の会話や、作業の記録が読めないときは、1つのタスクを持つ作業にする
    let moved = false
    for (const meta of this.sessions.values()) {
      meta.pinned ??= false
      meta.work ||= meta.id
      if (this.works.has(meta.work)) continue
      this.works.set(meta.work, { id: meta.work, folder: meta.folder, title: meta.title, createdAt: meta.createdAt })
      writeJson(path.join(this.#dir(meta.id), 'meta.json'), meta)
      moved = true
    }
    if (moved) this.saveWorks()
  }

  #dir(id: string) {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('会話の番号が正しくありません。')
    return path.join(this.root, 'sessions', id)
  }

  saveWorks() { writeJson(path.join(this.root, 'works.json'), [...this.works.values()]) }
  work(id: string): Work {
    const work = this.works.get(id)
    if (!work) throw new Error('この作業は見つかりません。')
    return work
  }

  saveSettings(settings: Settings) { writeJson(path.join(this.root, 'settings.json'), settings) }

  /** 履歴ごとすぐに書く。引き継ぎメモなど、最初から中身のある会話も途中で欠けないようにする */
  add(meta: SessionMeta, items: Item[] = []) {
    fs.mkdirSync(this.#dir(meta.id), { recursive: true })
    this.sessions.set(meta.id, meta)
    this.#items.set(meta.id, items)
    this.saveNow(meta.id)
  }

  get(id: string): SessionMeta {
    const meta = this.sessions.get(id)
    if (!meta) throw new Error('この会話は見つかりません。')
    return meta
  }

  items(id: string): Item[] {
    this.get(id)
    let items = this.#items.get(id)
    if (!items) this.#items.set(id, (items = this.#load(id)))
    return items
  }

  #load(id: string): Item[] {
    const file = path.join(this.#dir(id), 'items.json')
    let text: string
    try { text = fs.readFileSync(file, 'utf8') } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      // 一時的に読めないだけかもしれないので、空の履歴で上書きしない
      throw new Error(`会話の履歴を開けませんでした。${(error as Error).message}`)
    }
    let saved: unknown
    try { saved = JSON.parse(text) } catch { /* 下で控えを残す */ }
    if (Array.isArray(saved)) {
      let interrupted = false
      for (const item of saved as Item[]) {
        // 保存された実行中の道具は前回のもので、いつ途切れたかは分からない
        if (item?.type === 'tool' && item.status === 'running') {
          item.status = 'failed'
          interrupted = true
        } else if (item?.type === 'thought' && item.status === 'running') {
          item.status = 'done'
          interrupted = true
        }
      }
      if (interrupted) this.save(id)
      return saved
    }
    const copy = `items.broken-${Date.now()}.json`
    fs.copyFileSync(file, path.join(this.#dir(id), copy))
    const items: Item[] = [{ id: crypto.randomUUID(), at: Date.now(), type: 'notice', level: 'error', text: `会話の履歴が壊れていて読み取れませんでした。元のファイルは ${path.join(this.#dir(id), copy)} に残してあります。` }]
    writeJson(file, items)
    return items
  }

  full(id: string): Session { return { ...this.get(id), items: this.items(id) } }

  /** 文字が届くたびに書かず、少しまとめて保存する */
  save(id: string) {
    if (!this.#timers.has(id)) this.#timers.set(id, setTimeout(() => this.saveNow(id), 800))
  }

  saveNow(id: string) {
    clearTimeout(this.#timers.get(id))
    this.#timers.delete(id)
    const meta = this.sessions.get(id)
    if (!meta) return
    if (this.#items.has(id)) writeJson(path.join(this.#dir(id), 'items.json'), this.#items.get(id))
    writeJson(path.join(this.#dir(id), 'meta.json'), meta)
  }

  flush() { for (const id of [...this.#timers.keys()]) this.saveNow(id) }

  delete(id: string) {
    this.get(id)
    clearTimeout(this.#timers.get(id))
    this.#timers.delete(id)
    fs.rmSync(this.#dir(id), { recursive: true, force: true })
    this.sessions.delete(id)
    this.#items.delete(id)
  }

  addImage(id: string, mime: string, data: string): string {
    const extension = EXTENSIONS[mime]
    if (!extension) throw new Error('この形式の画像は使えません。')
    const folder = path.join(this.#dir(id), 'images')
    fs.mkdirSync(folder, { recursive: true })
    const name = crypto.randomUUID() + extension
    fs.writeFileSync(path.join(folder, name), Buffer.from(data, 'base64'))
    return name
  }

  imagePath(id: string, name: string): string {
    if (!/^[0-9a-f-]{36}\.(png|jpg|gif|webp)$/.test(name)) throw new Error('画像の名前が正しくありません。')
    return path.join(this.#dir(id), 'images', name)
  }

  async image(id: string, name: string): Promise<string> {
    const mime = Object.entries(EXTENSIONS).find(([, extension]) => name.endsWith(extension))?.[0]
    return `data:${mime};base64,${(await fs.promises.readFile(this.imagePath(id, name))).toString('base64')}`
  }
}
