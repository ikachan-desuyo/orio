/**
 * 会話や画像一覧のプレビュー画像を、見えている分だけ少しずつ読み込み、数に上限を設けて持つ。
 * DOM に依存しないので、単体で試せる。URL の解放（revoke）は呼び出し側から渡す。
 */

/** 画像を表示する場所。同じ画像を複数の場所が共有することもある */
export interface Holder {
  show(url: string): void
  /** 上限を超えて手放したとき。プレースホルダーへ戻す */
  hide(): void
  fail?(error: unknown): void
}

export type Load = (signal: AbortSignal) => Promise<string>

export interface PoolOptions {
  /** 読み込んだプレビューを持っておく数。見えているものは超えても手放さない */
  max: number
  /** 同時に読み込む数 */
  concurrency: number
  revoke(url: string): void
}

type Job = { load: Load; controller: AbortController; started: boolean; order: number }
type Entry = { url: string | null; holders: Set<Holder>; visible: Set<Holder>; shown: Set<Holder>; job: Job | null; used: number }

export class ImagePool {
  readonly #options: PoolOptions
  readonly #entries = new Map<string, Entry>()
  #running = 0
  #clock = 0

  constructor(options: PoolOptions) { this.#options = options }

  /** 見える範囲に入った。読み込み済みならすぐ表示し、まだなら順番待ちに入れる（後から頼まれたものほど先） */
  show(key: string, holder: Holder, load: Load): void {
    let entry = this.#entries.get(key)
    if (!entry) this.#entries.set(key, entry = { url: null, holders: new Set(), visible: new Set(), shown: new Set(), job: null, used: 0 })
    entry.holders.add(holder)
    entry.visible.add(holder)
    entry.used = ++this.#clock
    if (entry.url) {
      if (!entry.shown.has(holder)) { entry.shown.add(holder); holder.show(entry.url) }
    } else if (!entry.job) {
      entry.job = { load, controller: new AbortController(), started: false, order: this.#clock }
    } else if (!entry.job.started) {
      entry.job.order = this.#clock
    }
    this.#pump()
    this.#evict()
  }

  /** 見える範囲から出た。まだ始まっていない読み込みは取り消す。表示中の画像は、上限を超えるまで残す */
  hidden(key: string, holder: Holder): void {
    const entry = this.#entries.get(key)
    if (!entry) return
    entry.visible.delete(holder)
    this.#settle(key, entry)
    this.#evict()
  }

  /** 表示する場所が無くなった（会話の切り替えなど） */
  detach(key: string, holder: Holder): void {
    const entry = this.#entries.get(key)
    if (!entry) return
    entry.holders.delete(holder)
    entry.visible.delete(holder)
    entry.shown.delete(holder)
    this.#settle(key, entry)
    this.#evict()
  }

  /** 持っている画像をすべて手放す */
  clear(): void {
    for (const [key, entry] of this.#entries) {
      if (entry.job) { entry.job.controller.abort(); entry.job = null }
      this.#drop(key, entry)
    }
  }

  /** 試験と様子見のため */
  get stats() {
    let loaded = 0, waiting = 0
    for (const entry of this.#entries.values()) {
      if (entry.url) loaded++
      if (entry.job && !entry.job.started) waiting++
    }
    return { loaded, waiting, running: this.#running }
  }

  has(key: string): boolean { return !!this.#entries.get(key)?.url }

  #settle(key: string, entry: Entry) {
    if (entry.visible.size === 0 && entry.job && !entry.job.started) { entry.job.controller.abort(); entry.job = null }
    if (!entry.url && !entry.job && entry.holders.size === 0) this.#entries.delete(key)
  }

  #pump() {
    while (this.#running < this.#options.concurrency) {
      let next: [string, Entry, Job] | null = null
      for (const [key, entry] of this.#entries) {
        const job = entry.job
        if (job && !job.started && (!next || job.order > next[2].order)) next = [key, entry, job]
      }
      if (!next) return
      const [key, entry, job] = next
      job.started = true
      this.#running++
      let run: Promise<string>
      try { run = job.load(job.controller.signal) } catch (error) { run = Promise.reject(error) }
      run.then((url) => {
        this.#running--
        if (this.#entries.get(key) !== entry || entry.job !== job || job.controller.signal.aborted) {
          if (url) this.#options.revoke(url)
        } else {
          entry.job = null
          entry.url = url
          for (const holder of entry.visible) { entry.shown.add(holder); holder.show(url) }
          this.#evict()
        }
        this.#pump()
      }, (error) => {
        this.#running--
        if (this.#entries.get(key) === entry && entry.job === job) {
          entry.job = null
          const holders = [...entry.holders]
          this.#entries.delete(key)
          if (!job.controller.signal.aborted) for (const holder of holders) holder.fail?.(error)
        }
        this.#pump()
      })
    }
  }

  /** 上限を超えたら、見えていないものを古い順に手放す */
  #evict() {
    let loaded = 0
    for (const entry of this.#entries.values()) if (entry.url) loaded++
    while (loaded > this.#options.max) {
      let oldest: [string, Entry] | null = null
      for (const [key, entry] of this.#entries) {
        if (entry.url && entry.visible.size === 0 && (!oldest || entry.used < oldest[1].used)) oldest = [key, entry]
      }
      if (!oldest) return
      this.#drop(...oldest)
      loaded--
    }
  }

  #drop(key: string, entry: Entry) {
    const url = entry.url
    entry.url = null
    const shown = [...entry.shown]
    entry.shown.clear()
    for (const holder of shown) holder.hide()
    if (url) this.#options.revoke(url)
    if (!entry.job && entry.holders.size === 0) this.#entries.delete(key)
  }
}
