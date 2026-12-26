import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  SERVICES, type ApprovalItem, type FileEntry, type HubApi, type HubEvent, type ImageInput, type Item, type Mode, type PlanItem,
  type Question, type QuestionItem, type ServiceId, type Session, type SessionMeta, type Settings, type ToolItem,
} from '../shared.ts'
import type { Adapter, Sink, Stage } from './adapter.ts'
import { allFiles, changes, commit, diff, HIDDEN, history, locate, readFile, search } from './files.ts'
import { Store } from './store.ts'
import { findTool } from './tools.ts'

type NewItem<T> = T extends Item ? Omit<T, 'id' | 'at'> : never
interface Running { abort: AbortController; answers: Map<string, (value: any) => void>; finished: Promise<void> }

/** アプリの中心。会話の進行をまとめ、画面には出来事として知らせる。Electronには依存しない */
export class Hub implements HubApi {
  #store: Store
  #listeners = new Set<(event: HubEvent) => void>()
  #running = new Map<string, Running>()

  constructor(root: string, private adapters: Record<ServiceId, Adapter>, private find: (id: ServiceId) => string | null = findTool) {
    this.#store = new Store(root)
    // 前回の終了で途切れた作業を、動いているように見せない
    for (const meta of this.#store.sessions.values()) {
      if (meta.status === 'idle') continue
      let items: Item[]
      // 1つの履歴が開けなくても、アプリは起動できるようにする
      try { items = this.#store.items(meta.id) } catch { Object.assign(meta, { status: 'idle', activity: '' }); continue }
      const plan = items.findLast((x) => x.type === 'plan')
      const planWaits = plan?.type === 'plan' && plan.status === 'waiting'
      this.#closeOpenItems(meta.id, false)
      if (!planWaits) items.push({ id: crypto.randomUUID(), at: Date.now(), type: 'notice', level: 'info', text: 'アプリが閉じられたため、ここで止まりました。続けて話しかけると再開できます。' })
      Object.assign(meta, { status: planWaits ? 'waiting' : 'idle', activity: '' })
      this.#store.saveNow(meta.id)
    }
  }

  listen(listener: (event: HubEvent) => void) { this.#listeners.add(listener); return () => this.#listeners.delete(listener) }
  #emit(event: HubEvent) { for (const listener of this.#listeners) listener(event) }
  get busy() { return this.#running.size }

  // ---------------------------------------------------------------- フォルダーと設定

  state() {
    return {
      settings: this.#store.settings,
      services: (Object.keys(SERVICES) as ServiceId[]).map((id) => {
        const found = this.find(id) !== null
        return { id, label: SERVICES[id].label, found, hint: found ? '' : `${SERVICES[id].label}の公式ツールが見つかりません。` }
      }),
      sessions: [...this.#store.sessions.values()],
    }
  }

  #updateSettings(patch: Partial<Settings>) {
    this.#store.settings = { ...this.#store.settings, ...patch }
    this.#store.saveSettings()
    this.#emit({ type: 'settings', settings: this.#store.settings })
  }

  setSettings(patch: Partial<Pick<Settings, 'palette' | 'service' | 'mode'>>) {
    const { palette, service, mode } = patch
    this.#updateSettings({ ...(palette && { palette }), ...(service && { service }), ...(mode && { mode }) })
  }

  openFolder(folder: string) {
    // 大文字小文字や区切りの違いで、同じフォルダーの履歴が分かれないようにする
    let full: string
    try { full = fs.realpathSync.native(path.resolve(folder)) } catch { throw new Error(`フォルダーが見つかりません: ${folder}`) }
    if (!fs.statSync(full).isDirectory()) throw new Error(`フォルダーではありません: ${folder}`)
    this.#updateSettings({ recent: [full, ...this.#store.settings.recent.filter((x) => x !== full)].slice(0, 12) })
    return full
  }

  forgetFolder(folder: string) { this.#updateSettings({ recent: this.#store.settings.recent.filter((x) => x !== folder) }) }

  #known(folder: string) { if (!this.#store.settings.recent.includes(folder)) throw new Error('開いていないフォルダーです。') }
  async allFiles(folder: string) { this.#known(folder); return allFiles(folder) }
  async search(folder: string, text: string) { this.#known(folder); return search(folder, text) }
  async readFile(folder: string, relative: string) { this.#known(folder); return readFile(folder, relative) }
  async changes(folder: string) { this.#known(folder); return changes(folder) }
  async diff(folder: string, relative: string, from?: string, hash?: string) { this.#known(folder); return diff(folder, relative, from, hash) }
  async history(folder: string, count: number) { this.#known(folder); return history(folder, count) }
  async commit(folder: string, hash: string) { this.#known(folder); return commit(folder, hash) }

  async listFiles(folder: string, relative: string): Promise<FileEntry[]> {
    this.#known(folder)
    const entries = await fs.promises.readdir(await locate(folder, relative), { withFileTypes: true })
    return entries.filter((x) => !HIDDEN.has(x.name))
      .map((x) => ({ name: x.name, path: path.join(relative, x.name).replaceAll('\\', '/'), dir: x.isDirectory() }))
      .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, 'ja', { numeric: true }))
  }

  // ---------------------------------------------------------------- 会話

  createSession(folder: string, service: ServiceId, mode: Mode): SessionMeta {
    if (!SERVICES[service]) throw new Error('対応していないサービスです。')
    const now = Date.now()
    const meta: SessionMeta = {
      id: crypto.randomUUID(), folder: this.openFolder(folder), service, mode: mode === 'ask' ? 'ask' : 'plan', title: '新しい作業',
      ref: '', createdAt: now, updatedAt: now, status: 'idle', activity: '',
    }
    this.#store.add(meta)
    this.#updateSettings({ service, mode: meta.mode })
    this.#emit({ type: 'session', meta })
    return meta
  }

  getSession(id: string): Session { return this.#store.full(id) }

  #patch(id: string, patch: Partial<SessionMeta>) {
    const meta = this.#store.get(id)
    Object.assign(meta, patch)
    this.#store.save(id)
    this.#emit({ type: 'session', meta: { ...meta } })
  }

  setMode(id: string, mode: Mode) { this.#patch(id, { mode: mode === 'ask' ? 'ask' : 'plan' }) }
  rename(id: string, title: string) { if (title.trim()) this.#patch(id, { title: title.trim().slice(0, 80) }) }

  async deleteSession(id: string) {
    await this.stop(id)
    this.#store.delete(id)
    this.#emit({ type: 'deleted', session: id })
  }

  image(id: string, name: string) { return this.#store.image(id, name) }

  #put<T extends Item>(id: string, item: NewItem<T>, key: string = crypto.randomUUID()): T {
    const full = { ...item, id: key, at: Date.now() } as unknown as T
    this.#store.items(id).push(full)
    this.#changed(id, full)
    return full
  }

  #changed(id: string, item: Item) {
    this.#store.save(id)
    this.#emit({ type: 'item', session: id, item })
  }

  #closeOpenItems(id: string, plans: boolean) {
    for (const item of this.#store.items(id)) {
      if ((item.type === 'approval' || item.type === 'question' || (plans && item.type === 'plan')) && item.status === 'waiting') item.status = 'closed'
      else if (item.type === 'tool' && item.status === 'running') item.status = 'failed'
      else continue
      this.#changed(id, item)
    }
  }

  async send(id: string, text: string, images: ImageInput[] = []) {
    const meta = this.#store.get(id)
    if (this.#running.has(id)) throw new Error('まだ作業中です。終わるのを待つか、止めてから送ってください。')
    if (!text.trim() && !images.length) return
    const names = images.map((x) => this.#store.addImage(id, x.mime, x.data))
    this.#closeOpenItems(id, true)
    if (!this.#store.items(id).some((x) => x.type === 'user')) this.#patch(id, { title: text.trim().split('\n')[0]!.slice(0, 60) || '画像について' })
    this.#put(id, { type: 'user', text, images: names })
    this.#start(id, meta.mode === 'plan' ? 'plan' : 'ask', text, names)
  }

  approvePlan(id: string, itemId: string) {
    const item = this.#waiting<PlanItem>(id, itemId, 'plan')
    if (this.#running.has(id)) throw new Error('まだ作業中です。')
    item.status = 'approved'
    this.#changed(id, item)
    this.#start(id, 'execute', '', [])
  }

  #waiting<T extends ApprovalItem | QuestionItem | PlanItem>(id: string, itemId: string, type: T['type']): T {
    const item = this.#store.items(id).find((x) => x.id === itemId)
    if (item?.type !== type || item.status !== 'waiting') throw new Error('この確認は、もう終わっています。')
    return item as T
  }

  resolveApproval(id: string, itemId: string, decision: 'once' | 'session' | 'no') {
    const item = this.#waiting<ApprovalItem>(id, itemId, 'approval')
    if (!['once', 'session', 'no'].includes(decision)) throw new Error('返事が正しくありません。')
    item.status = decision === 'no' ? 'declined' : 'approved'
    this.#changed(id, item)
    this.#running.get(id)?.answers.get(itemId)?.(decision)
  }

  answerQuestion(id: string, itemId: string, answers: Record<string, string[]>) {
    const item = this.#waiting<QuestionItem>(id, itemId, 'question')
    item.answers = answers
    item.status = 'answered'
    this.#changed(id, item)
    this.#running.get(id)?.answers.get(itemId)?.(answers)
  }

  async stop(id: string) {
    const running = this.#running.get(id)
    if (!running) return
    running.abort.abort()
    for (const answer of running.answers.values()) answer(null)
    await running.finished
  }

  #start(id: string, stage: Stage, text: string, images: string[]) {
    const running: Running = { abort: new AbortController(), answers: new Map(), finished: Promise.resolve() }
    this.#running.set(id, running)
    this.#patch(id, { status: 'running', activity: '始めています', updatedAt: Date.now() })
    running.finished = this.#run(id, running, stage, text, images)
  }

  async #run(id: string, running: Running, stage: Stage, text: string, images: string[]) {
    const meta = this.#store.get(id)
    let plan: string | null = null
    let error = ''
    try {
      ({ plan } = await this.adapters[meta.service].run({
        folder: meta.folder, ref: meta.ref, stage, text, images: images.map((x) => this.#store.imagePath(id, x)),
        signal: running.abort.signal, sink: this.#sink(id, running),
      }))
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause)
    }
    this.#running.delete(id)
    this.#closeOpenItems(id, false)
    if (running.abort.signal.aborted) this.#put(id, { type: 'notice', level: 'info', text: '止めました。' })
    else if (error) this.#put(id, { type: 'notice', level: 'error', text: error })
    else if (plan !== null) this.#put(id, { type: 'plan', text: plan || '（計画の本文を受け取れませんでした。もう一度頼んでください）', status: 'waiting' })
    const waits = plan !== null && !error && !running.abort.signal.aborted
    this.#patch(id, { status: waits ? 'waiting' : 'idle', activity: waits ? '計画の確認待ち' : '', updatedAt: Date.now() })
    this.#store.saveNow(id)
  }

  #sink(id: string, running: Running): Sink {
    // サービスが付けた番号は、続きの実行で重なることがあるので、実行ごとに分ける
    const turn = crypto.randomUUID().slice(0, 8)
    const find = (key: string) => this.#store.items(id).findLast((x) => x.id === `${turn}:${key}`)
    const alive = () => this.#running.get(id) === running && !running.abort.signal.aborted
    const wait = async (item: ApprovalItem | QuestionItem, activity: string) => {
      this.#patch(id, { status: 'waiting', activity })
      const answer = await new Promise<any>((resolve) => running.answers.set(item.id, resolve))
      running.answers.delete(item.id)
      if (alive() && !running.answers.size) this.#patch(id, { status: 'running', activity: '続けています' })
      return answer
    }
    return {
      ref: (ref) => { if (this.#store.get(id).ref !== ref) this.#patch(id, { ref }) },
      text: (key, text) => {
        if (!alive()) return
        const item = find(key)
        if (item?.type === 'text') { item.text = text; this.#changed(id, item) }
        else if (text) this.#put(id, { type: 'text', text }, `${turn}:${key}`)
      },
      removeText: (key) => {
        const item = find(key)
        if (!item) return
        const items = this.#store.items(id)
        items.splice(items.indexOf(item), 1)
        this.#emit({ type: 'removeItem', session: id, id: item.id })
      },
      tool: (key, patch) => {
        const item = find(key) as ToolItem | undefined
        if (item) { Object.assign(item, patch); this.#changed(id, item) }
        else if (patch.title && alive()) this.#put(id, { type: 'tool', title: '', detail: '', output: '', status: 'running', ...patch }, `${turn}:${key}`)
      },
      activity: (activity) => { if (alive() && this.#store.get(id).status === 'running') this.#patch(id, { activity: activity.slice(0, 80) }) },
      notice: (text) => { if (text && alive()) this.#put(id, { type: 'notice', level: 'info', text }) },
      approve: async (request) => {
        if (!alive()) return 'no'
        const item = this.#put<ApprovalItem>(id, { type: 'approval', status: 'waiting', ...request })
        return (await wait(item, '許可を待っています')) ?? 'no'
      },
      question: async (questions: Question[]) => {
        if (!alive()) return null
        const item = this.#put<QuestionItem>(id, { type: 'question', status: 'waiting', questions, answers: {} })
        return wait(item, '質問への答えを待っています')
      },
    }
  }

  close() {
    for (const adapter of Object.values(this.adapters)) adapter.close()
    this.#store.flush()
  }
}

/** 画面から呼んでよいものの一覧。ここに無い名前は受け付けない */
export const HUB_METHODS = [
  'state', 'openFolder', 'forgetFolder', 'listFiles', 'allFiles', 'search', 'readFile', 'changes', 'diff', 'history', 'commit', 'setSettings', 'createSession', 'getSession', 'setMode', 'rename',
  'deleteSession', 'send', 'approvePlan', 'resolveApproval', 'answerQuestion', 'stop', 'image',
] as const satisfies readonly (keyof HubApi)[]
