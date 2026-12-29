import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import zlib from 'node:zlib'
import * as webpush from 'web-push'
import type { HubEvent, PhoneDevice, PushResult, PushState } from '../shared.ts'
import { DownloadError, MAX_DOWNLOAD } from './files.ts'
import type { Hub } from './hub.ts'

// 同じPC名で動くほかのアプリとCookieが混ざらないように（Cookieはポートが違っても共有される）、Orio専用の名前にする
const COOKIE = 'orio_device'
const MAX_BODY = 60_000_000
const PAIR_MINUTES = 10
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
/** これより小さい応答は、縮めても速くならないのでそのまま送る */
const GZIP_OVER = 1024
/** SSEで、つながっていることを画面に知らせる間隔 */
const PING_MS = 20_000
/**
 * スマホで画面を前に出していると知らされてから、通知を止めておく時間。
 * 画面は前に出ている間 FRONT_BEAT_MS ごとに知らせ直す。「裏に回った」が届かなくても（電波が切れた、アプリを落とした）、
 * この時間が過ぎれば通知が戻る
 */
const FRONT_MS = 50_000
/** ダウンロード用の使い捨てトークンの有効時間 */
const DOWNLOAD_TTL_MS = 60_000
/** 同時に覚えておく使い捨てトークンの上限 */
const MAX_DOWNLOAD_TOKENS = 100
/** ダウンロード時のファイル名の見出し。日本語や記号も正しく渡し、改行などの混入を防ぐ */
export function contentDisposition(name: string): string {
  const raw = String(name ?? '').split(/[\\/]/).at(-1)!.replace(/[\x00-\x1f\x7f]+/g, '').trim()
  const clean = !raw || raw === '.' || raw === '..' ? 'download' : raw
  const safeAscii = clean.replace(/[^\x20-\x7e]|["\\;]/g, '_')
  const ext = path.extname(safeAscii)
  const stem = safeAscii.slice(0, safeAscii.length - ext.length)
  const fallback = /^[_\s.]*$/.test(stem)
    ? `download${ext && /^[.][A-Za-z0-9_-]+$/.test(ext) ? ext : ''}`
    : safeAscii
  const encoded = encodeURIComponent(clean).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`
}
/** Accept-Encoding に gzip があり、q=0 で断っていないか */
export function acceptsGzip(header: string | string[] | undefined): boolean {
  const value = Array.isArray(header) ? header.join(',') : header ?? ''
  return value.split(',').some((part) => {
    const [name, ...params] = part.trim().toLowerCase().split(';').map((x) => x.trim())
    if (name !== 'gzip' && name !== '*') return false
    const q = params.find((x) => x.startsWith('q='))
    return !q || Number(q.slice(2)) > 0
  })
}
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' }

/** スマホから呼べるもの。ターミナル、ファイルの編集、Gitの操作は、PCの前だけに限る */
const ALLOWED = new Set([
  'state', 'restart', 'cancelRestart', 'openFolder', 'browse', 'makeFolder', 'listFiles', 'allFiles', 'search', 'readFile', 'changes', 'diff', 'history', 'commit', 'setSettings', 'createSession', 'getSession', 'viewSession', 'getItem', 'rename', 'pin', 'renameWork', 'deleteWork',
  'deleteSession', 'closeTask', 'reopenTask', 'handoffBlocker', 'handoff', 'send', 'resolveApproval', 'pendingApprovals', 'answerQuestion', 'stop', 'image', 'models', 'limits', 'links', 'drawState', 'draw', 'cancelDraw', 'createTeam', 'setModel', 'pass', 'deliver', 'dropInbox', 'stopWork',
  // 任せる範囲は、PC・スマホのどちらの設定画面からも変えられる（AIの道具からは変えられない）
  'setTrust', 'clearTrust',
])

/** ブラウザーが用意した通知の届け先 */
export interface PushTarget { endpoint: string; keys: { p256dh: string; auth: string } }
export interface Vapid { subject: string; publicKey: string; privateKey: string }
/** 通知を1件送る。届け先が無くなっていれば、statusCode が 404 か 410 の失敗を投げる */
export type PushSend = (target: PushTarget, payload: string, vapid: Vapid, topic?: string) => Promise<unknown>

/** notifyApproval: 許可待ちを知らせる（無ければ知らせる）/ notifyDone: 完了と確認待ちを知らせる（無ければ知らせない）。前の版で登録した端末は、どちらも無い */
/** lastPush: 直近に送った結果 / lastPushOk: 最後に受け取ってもらえた時刻。どちらも届け先や鍵は含めない */
interface Saved extends PhoneDevice { hash: string; push?: PushTarget; notifyApproval?: boolean; notifyDone?: boolean; lastPush?: PushResult; lastPushOk?: number }
const wantsApproval = (x: Saved) => x.notifyApproval !== false
const wantsDone = (x: Saved) => x.notifyDone === true
interface Config { enabled: boolean; devices: Saved[]; vapid?: { publicKey: string; privateKey: string } }
interface Client { response: http.ServerResponse; device: string; pending: Map<string, HubEvent> }
interface DownloadToken { device: string; folder: string; path: string; until: number }
const digest = (text: string) => crypto.createHash('sha256').update(text).digest('hex')

/** 通知を送ってよい先。ブラウザーの正規の配信先だけにする */
const PUSH_HOSTS = [/(^|\.)push\.apple\.com$/, /^fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/]
/** 通知に出す言葉。タスク名や操作の内容は、画面を開いて認証を通ってから見せる */
export const PUSH_TEXT = 'Orioで許可待ちがあります'
/** 作業の完了と、質問の答え待ちに出す言葉。こちらも、タスク名や返答の中身は送らない */
export const DONE_TEXT = 'Orioで作業が終わりました'
export const CHECK_TEXT = 'Orioで確認待ちがあります'
/** 設定の「テスト通知を送る」で、押した端末にだけ出す言葉 */
export const TEST_TEXT = 'Orioのテスト通知です'
// 配信先に渡る名乗り。このPCの名前を外に出さないよう、Orioの公開ページにする
const SUBJECT = 'https://ikachan-desuyo.github.io/orio/'

/** 送れなかった理由を、画面に出せる短い言葉にする。届け先のURLや鍵、トークンらしいものは消す */
export function pushFailure(error: unknown): string {
  const x = error as { statusCode?: unknown; body?: unknown; message?: unknown } | null
  const scrub = (text: unknown) => String(text ?? '').replace(/https?:\/\/\S+/gi, '').replace(/[A-Za-z0-9_\-+/=]{24,}/g, '…').replace(/\s+/g, ' ').trim().slice(0, 80)
  const code = typeof x?.statusCode === 'number' ? x.statusCode : 0
  const body = scrub(x?.body)
  if (code) {
    const hint = code === 400 ? '届け先か鍵が正しくありません' : code === 403 ? '配信サービスに断られました（鍵が変わった可能性があります）' : code === 404 || code === 410 ? '届け先が無くなりました' : code === 413 ? '大きすぎます' : code === 429 ? '送りすぎで待たされています' : code >= 500 ? '配信サービスの不調です' : '配信サービスが受け取りませんでした'
    return `${code} ${hint}${body ? `（${body}）` : ''}`.slice(0, 160)
  }
  return scrub(x?.message) || '配信サービスにつながりませんでした'
}
const KEY = /^[A-Za-z0-9_-]{16,200}=*$/

export function pushTarget(value: unknown): PushTarget {
  const x = value as PushTarget | undefined
  let url: URL
  try { url = new URL(String(x?.endpoint ?? '')) } catch { throw new Error('通知の届け先が読み取れません。') }
  if (url.protocol !== 'https:' || (url.port && url.port !== '443') || url.username || url.password || !PUSH_HOSTS.some((h) => h.test(url.hostname))) throw new Error('この届け先には通知を送れません。')
  if (url.href.length > 1000 || !KEY.test(String(x?.keys?.p256dh)) || !KEY.test(String(x?.keys?.auth))) throw new Error('通知の届け先が読み取れません。')
  return { endpoint: url.href, keys: { p256dh: x!.keys.p256dh, auth: x!.keys.auth } }
}

// 同じ topic の届いていない通知は、配信サービスの側で新しいもの1つにまとまる
// Apple Web Push に合わせ、URL-safe Base64 の文字を4文字単位で32文字以内にする
const APPROVAL_TOPIC = 'orio-approve'
const sendWebPush: PushSend = (target, payload, vapid, topic = APPROVAL_TOPIC) => webpush.sendNotification(target, payload, { vapidDetails: vapid, TTL: 3600, urgency: 'high', topic, timeout: 15_000 })

/** スマホの画面を配り、呼び出しを受ける。このPCの中だけで待ち受け、外とはTailscaleが中継する */
export class PhoneServer {
  #server: http.Server | null = null
  #config: Config
  #file: string
  #pairing: { code: string; until: number; tries: number } | null = null
  #clients = new Set<Client>()
  #timer: NodeJS.Timeout | undefined
  #assets = new Map<string, { type: string; body: Buffer }>()
  /** 通知を送った許可。同じものは2度送らない */
  #notified = new Set<string>()
  /** スマホで画面を前に出している端末と、その期限。見ている端末には通知を送らない（覚えるのはメモリだけ） */
  #front = new Map<string, number>()
  /** 前に出ている扱いを続ける時間（テストで短くする） */
  frontMs = FRONT_MS
  /** ダウンロード用の使い捨てトークン（鍵はSHA-256）。メモリだけに持つ */
  #downloads = new Map<string, DownloadToken>()
  /** ダウンロード用トークンの有効時間（テストで短くする） */
  downloadTtlMs = DOWNLOAD_TTL_MS
  /** ダウンロードできるファイルの上限（テストで小さくする） */
  maxDownload = MAX_DOWNLOAD
  /** Tailscaleでの名前。これ以外の名前で来た呼び出しは断る */
  publicOrigin = ''

  constructor(root: string, private hub: Hub, private ui: string, readonly port = 8770, private sendPush: PushSend = sendWebPush) {
    this.#file = path.join(root, 'phone.json')
    try { this.#config = JSON.parse(fs.readFileSync(this.#file, 'utf8')) } catch { this.#config = { enabled: false, devices: [] } }
    hub.listen((event) => this.#publish(event))
  }

  get enabled() { return this.#config.enabled }
  set enabled(value: boolean) { this.#config.enabled = value; this.#save() }
  get running() { return this.#server !== null }
  get devices(): PhoneDevice[] { return this.#config.devices.map(({ hash: _, push: __, notifyApproval: ___, notifyDone: ____, lastPush: _____, lastPushOk: ______, ...device }) => device) }
  #save() {
    fs.writeFileSync(`${this.#file}.tmp`, JSON.stringify(this.#config))
    fs.renameSync(`${this.#file}.tmp`, this.#file)
  }

  async start() {
    if (this.#server) return
    for (const name of fs.readdirSync(this.ui)) {
      const type = TYPES[path.extname(name)]
      if (type) this.#assets.set(`/${name}`, { type, body: zlib.gzipSync(fs.readFileSync(path.join(this.ui, name))) })
    }
    const server = http.createServer((request, response) => {
      this.#handle(request, response).catch((error) => {
        const code = error instanceof Refused || error instanceof DownloadError ? error.code : 500
        if (!response.headersSent) this.#json(response, code, { ok: false, error: String(error?.message ?? error) })
        else response.destroy()
      })
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', (error: NodeJS.ErrnoException) => reject(error.code === 'EADDRINUSE' ? new Error(`このPCの${this.port}番を別のソフトが使っているため、始められません。`) : error))
      server.listen(this.port, '127.0.0.1', resolve)
    })
    this.#server = server
    // 画面が「まだつながっているか」を見分けられるように、名前付きの知らせにする（コメント行は画面から見えない）
    this.#timer = setInterval(() => { for (const x of this.#clients) x.response.write('event: ping\ndata: 1\n\n') }, PING_MS)
  }

  async stop() {
    const server = this.#server
    this.#server = null
    this.#pairing = null
    this.#front.clear()
    this.#downloads.clear()
    clearInterval(this.#timer)
    for (const x of this.#clients) x.response.end()
    if (server) await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections() })
  }

  startPairing() {
    const code = Array.from({ length: 8 }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join('')
    this.#pairing = { code, until: Date.now() + PAIR_MINUTES * 60_000, tries: 0 }
    return { code, until: this.#pairing.until }
  }

  forget(id: string) {
    this.#config.devices = this.#config.devices.filter((x) => x.id !== id)
    this.#save()
    this.#front.delete(id)
    for (const [key, entry] of this.#downloads) if (entry.device === id) this.#downloads.delete(key)
    for (const x of this.#clients) if (x.device === id) x.response.end()
  }

  // ---------------------------------------------------------------- 受け付け

  #json(response: http.ServerResponse, code: number, value: unknown, headers: http.OutgoingHttpHeaders = {}) {
    const head: http.OutgoingHttpHeaders = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', Vary: 'Accept-Encoding', ...headers }
    const body = Buffer.from(JSON.stringify(value))
    // 会話の履歴などは数百KBになり、外からつなぐと転送に時間がかかるので縮めて送る。
    // 縮める処理は別のスレッドで行い、PCの画面やAIとのやり取りを止めない
    if (body.length < GZIP_OVER || !acceptsGzip(response.req?.headers['accept-encoding'])) {
      response.writeHead(code, head)
      response.end(body)
      return
    }
    zlib.gzip(body, (error, zipped) => {
      if (response.destroyed) return
      if (error) { response.writeHead(code, head); response.end(body); return }
      response.writeHead(code, { ...head, 'Content-Encoding': 'gzip' })
      response.end(zipped)
    })
  }

  #device(request: http.IncomingMessage): Saved | undefined {
    const token = request.headers.cookie?.split(';').map((x) => x.trim()).find((x) => x.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1)
    if (!token) return undefined
    const hash = digest(token)
    return this.#config.devices.find((x) => x.hash === hash)
  }

  async #handle(request: http.IncomingMessage, response: http.ServerResponse) {
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('X-Frame-Options', 'DENY')
    response.setHeader('Referrer-Policy', 'no-referrer')
    const origins = [`http://127.0.0.1:${this.port}`, ...(this.publicOrigin ? [this.publicOrigin] : [])]
    const host = (request.headers.host ?? '').replace(/:\d+$/, '').toLowerCase()
    if (!origins.some((x) => new URL(x).hostname === host)) throw new Refused(403, 'この名前では開けません。')
    const parsed = new URL(request.url ?? '/', 'http://x')
    const url = parsed.pathname

    if (request.method === 'GET') {
      if (url === '/api/events') return this.#stream(request, response)
      if (url === '/api/download') return this.#download(request, response, parsed.searchParams.get('token') ?? '')
      const asset = this.#assets.get(url === '/' ? '/index.html' : url)
      if (!asset) throw new Refused(404, 'ありません。')
      response.writeHead(200, { 'Content-Type': asset.type, 'Content-Encoding': 'gzip', 'Cache-Control': 'no-cache' })
      response.end(asset.body)
      return
    }
    if (request.method !== 'POST') throw new Refused(405, '対応していない呼び出しです。')
    // 別のページから勝手に操作されないようにする
    if (request.headers['x-orio'] !== '1' || (request.headers.origin && !origins.includes(request.headers.origin))) throw new Refused(403, 'この画面からは呼べません。')
    if (url === '/api/pair') return this.#pair(await this.#body(request, 2000), response)
    if (url !== '/api/call' && url !== '/api/push' && url !== '/api/download') throw new Refused(404, 'ありません。')
    const device = this.#device(request)
    if (!device) throw new Refused(401, 'このスマホは登録されていません。')
    if (Date.now() - device.lastSeen > 60_000) { device.lastSeen = Date.now(); this.#save() }
    if (url === '/api/download') {
      const data = await this.#body(request, 16_000)
      return this.#prepareDownload(device, data, response)
    }
    if (url === '/api/push') {
      const data = await this.#body(request, 4000)
      try {
        this.#json(response, 200, { ok: true, value: await this.#pushCall(device, data) })
      } catch (error) {
        this.#json(response, 200, { ok: false, error: error instanceof Error ? error.message : String(error) })
      }
      return
    }
    const { method, args } = await this.#body(request, MAX_BODY)
    try {
      this.#json(response, 200, { ok: true, value: (await this.call(method, args)) ?? null })
    } catch (error) {
      this.#json(response, 200, { ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  }

  async call(method: unknown, args: unknown): Promise<unknown> {
    if (typeof method !== 'string' || !ALLOWED.has(method) || !Array.isArray(args)) throw new Error('スマホからはできない操作です。')
    // 初めてのフォルダーも開けるが、鍵や設定の置き場、Windowsの中、ドライブ全体は断る
    if (method === 'openFolder' && !this.hub.state().settings.recent.includes(args[0])) return this.hub.openFolder(this.hub.checkPlace(args[0]))
    if ((method === 'createSession' || method === 'createTeam') && !this.hub.state().settings.recent.includes(args[0])) {
      throw new Error('先にフォルダーを開いてください。')
    }
    if (method === 'setTrust') return this.hub.setTrust(args[0], true)
    return (this.hub as unknown as Record<string, (...args: unknown[]) => unknown>)[method]!(...args)
  }

  async #body(request: http.IncomingMessage, limit: number): Promise<any> {
    const parts: Buffer[] = []
    let size = 0
    for await (const part of request) {
      size += part.length
      if (size > limit) throw new Refused(413, '大きすぎて送れません。')
      parts.push(part)
    }
    try { return JSON.parse(Buffer.concat(parts).toString()) } catch { throw new Refused(400, '読み取れない内容です。') }
  }

  #pair(data: { code?: unknown; name?: unknown }, response: http.ServerResponse) {
    const pairing = this.#pairing
    if (!pairing || pairing.until < Date.now()) throw new Refused(403, '番号の期限が切れています。PCのOrioで新しい番号を出してください。')
    const code = String(data.code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
    if (!crypto.timingSafeEqual(Buffer.from(digest(code)), Buffer.from(digest(pairing.code)))) {
      if (++pairing.tries >= 5) this.#pairing = null
      throw new Refused(403, '番号が違います。')
    }
    this.#pairing = null
    const token = crypto.randomBytes(32).toString('base64url')
    const now = Date.now()
    this.#config.devices.push({ id: crypto.randomUUID(), name: String(data.name ?? '').slice(0, 40) || 'スマホ', createdAt: now, lastSeen: now, hash: digest(token) })
    this.#save()
    this.#json(response, 200, { ok: true }, { 'Set-Cookie': `${COOKIE}=${token}; Max-Age=31536000; Path=/; HttpOnly; Secure; SameSite=Strict` })
  }

  #pruneDownloads(now = Date.now()) {
    for (const [key, entry] of this.#downloads) if (entry.until <= now) this.#downloads.delete(key)
  }

  /** ファイルの妥当性を確かめてから、1回限りのダウンロード用トークンを返す */
  async #prepareDownload(device: Saved, data: { folder?: unknown; path?: unknown }, response: http.ServerResponse) {
    const info = await this.hub.resolveDownload(data.folder, data.path, this.maxDownload)
    const now = Date.now()
    this.#pruneDownloads(now)
    if (this.#downloads.size >= MAX_DOWNLOAD_TOKENS) {
      const oldest = this.#downloads.keys().next().value
      if (oldest !== undefined) this.#downloads.delete(oldest)
    }
    const token = crypto.randomBytes(32).toString('base64url')
    this.#downloads.set(digest(token), { device: device.id, folder: data.folder as string, path: data.path as string, until: now + this.downloadTtlMs })
    this.#json(response, 200, { ok: true, value: { token, name: info.name, size: info.size } })
  }

  /** 使い捨てトークンを検証して、ファイルをストリームで返す */
  async #download(request: http.IncomingMessage, response: http.ServerResponse, token: string) {
    const device = this.#device(request)
    if (!device) throw new Refused(401, 'このスマホは登録されていません。')
    if (Date.now() - device.lastSeen > 60_000) { device.lastSeen = Date.now(); this.#save() }
    const now = Date.now()
    this.#pruneDownloads(now)
    if (!token || token.length > 200) throw new Refused(403, 'ダウンロードの有効期限が切れているか、使えません。')
    const key = digest(token)
    const entry = this.#downloads.get(key)
    if (!entry || entry.until <= now || entry.device !== device.id) {
      if (entry && entry.until <= now) this.#downloads.delete(key)
      throw new Refused(403, 'ダウンロードの有効期限が切れているか、使えません。')
    }
    // 1回だけ使えるように、ファイルを開く前に消費する
    this.#downloads.delete(key)
    const info = await this.hub.resolveDownload(entry.folder, entry.path, this.maxDownload)
    let handle: fs.promises.FileHandle | null = null
    try {
      try {
        handle = await fs.promises.open(info.file, 'r')
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') throw new DownloadError(404, `ファイルが見つかりません: ${entry.path}`)
        throw error
      }
      const stat = await handle.stat()
      if (stat.isDirectory()) throw new DownloadError(400, 'フォルダーはダウンロードできません。')
      if (!stat.isFile()) throw new DownloadError(400, 'このファイルはダウンロードできません。')
      if (stat.size > this.maxDownload) throw new DownloadError(413, `大きすぎるためダウンロードできません（${(stat.size / 1e6).toFixed(1)}MB）。`)
      const stream = handle.createReadStream()
      handle = null
      response.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': contentDisposition(info.name),
        'Content-Length': String(stat.size),
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      })
      try {
        await pipeline(stream, response)
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'ERR_STREAM_PREMATURE_CLOSE') throw error
      }
    } finally {
      if (handle) await handle.close().catch(() => {})
    }
  }

  // ---------------------------------------------------------------- スマホの通知

  #vapid(): Vapid {
    if (!this.#config.vapid) { const keys = webpush.generateVAPIDKeys(); this.#config.vapid = { publicKey: keys.publicKey, privateKey: keys.privateKey }; this.#save() }
    return { subject: SUBJECT, ...this.#config.vapid }
  }

  /** 通知を受け取るかどうかを、端末ごとに切り替える */
  async #pushCall(device: Saved, data: { do?: unknown; subscription?: unknown; approval?: unknown; done?: unknown; visible?: unknown }): Promise<PushState> {
    if (data.do === 'front') {
      // スマホで画面を前に出した（知らせ直しも含む）・裏に回した。前に出ている間は、その端末への通知を止める
      if (typeof data.visible !== 'boolean') throw new Error('画面の状態が正しくありません。')
      if (data.visible) this.#front.set(device.id, Date.now() + this.frontMs)
      else this.#front.delete(device.id)
    } else if (data.do === 'test') {
      // 押した端末にだけ、決まった言葉を1つ送り、配信サービスが受け取ったかをその場で返す
      if (!device.push) throw new Error('このスマホの通知はまだ有効になっていません。「このスマホに通知する」を押してください。')
      await this.#send(device, JSON.stringify({ kind: 'test', body: TEST_TEXT }), 'orio-testing')
    } else if (data.do === 'subscribe') {
      const target = pushTarget(data.subscription)
      // 同じスマホを登録し直したときに、2つ届かないようにする
      for (const x of this.#config.devices) if (x !== device && x.push?.endpoint === target.endpoint) delete x.push
      device.push = target
      this.#save()
    } else if (data.do === 'unsubscribe') {
      if (device.push) { delete device.push; this.#save() }
    } else if (data.do === 'choose') {
      // 何を知らせるか。届け先とは別に、端末ごとに残す
      if ((data.approval !== undefined && typeof data.approval !== 'boolean') || (data.done !== undefined && typeof data.done !== 'boolean')) throw new Error('通知の設定が正しくありません。')
      if (data.approval !== undefined) device.notifyApproval = data.approval
      if (data.done !== undefined) device.notifyDone = data.done
      this.#save()
    } else if (data.do !== 'status') throw new Error('対応していない呼び出しです。')
    return { on: !!device.push, key: this.#vapid().publicKey, approval: wantsApproval(device), done: wantsDone(device), last: device.lastPush, lastOk: device.lastPushOk }
  }

  /** 1台に送り、結果を端末ごとに残す。失敗しても投げない */
  async #send(device: Saved, payload: string, topic: string): Promise<PushResult> {
    const target = device.push
    if (!target) return { at: Date.now(), ok: false, note: '通知が有効になっていません' }
    // 保存したあとに書き換えられていても、正規の配信先以外には送らない
    try { pushTarget(target) } catch { delete device.push; this.#save(); return { at: Date.now(), ok: false, note: '届け先が正しくないため、通知を解除しました' } }
    let result: PushResult
    try {
      await this.sendPush(target, payload, this.#vapid(), topic)
      result = { at: Date.now(), ok: true }
      device.lastPushOk = result.at
    } catch (error) {
      const code = (error as { statusCode?: number } | null)?.statusCode
      result = { at: Date.now(), ok: false, note: pushFailure(error) }
      // 届け先が無くなった（スマホ側で通知をやめた、アプリを消した）
      if ((code === 404 || code === 410) && device.push === target) delete device.push
      else console.warn(`Orio: スマホへの通知を送れませんでした: ${result.note}`)
    }
    // 登録が消されていたら、残さない
    if (this.#config.devices.includes(device)) { device.lastPush = result; this.#save() }
    return result
  }

  /** 通知を送る。中身は決まった言葉と、開く先の番号だけにする */
  #notify(wants: (device: Saved) => boolean, payload: string, topic: string) {
    // スマホ連携を止めている間は送らない
    if (!this.#server) return
    // スマホで画面を前に出して見ている端末には送らない（画面の中で分かる）。送らなかったことは失敗として残さない。
    // iPhoneは届いた通知を出さないと購読を切るので、スマホ側で捨てるのではなく、ここで送らない
    const targets = this.#config.devices.filter((x) => x.push && wants(x) && !this.#inFront(x))
    if (!targets.length) return
    // 失敗は端末ごとに残し、スマホの設定で見られるようにする
    for (const device of targets) void this.#send(device, payload, topic)
  }

  /** その端末で、画面を前に出して見ているか。期限が切れたとき、画面とのつながりが無いときは見ていない扱いにする */
  #inFront(device: Saved): boolean {
    const until = this.#front.get(device.id)
    if (until === undefined) return false
    if (until <= Date.now()) { this.#front.delete(device.id); return false }
    for (const x of this.#clients) if (x.device === device.id && !x.response.writableEnded) return true
    return false
  }

  // ---------------------------------------------------------------- 知らせ

  #stream(request: http.IncomingMessage, response: http.ServerResponse) {
    const device = this.#device(request)
    if (!device) throw new Refused(401, 'このスマホは登録されていません。')
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' })
    response.write('retry: 1500\n\n')
    const client: Client = { response, device: device.id, pending: new Map() }
    this.#clients.add(client)
    response.on('close', () => {
      this.#clients.delete(client)
      // 画面とのつながりが切れたら、前に出ている扱いをやめて通知を戻す
      if (![...this.#clients].some((x) => x.device === client.device)) this.#front.delete(client.device)
    })
  }

  #publish(event: HubEvent) {
    if (event.type === 'item' && event.item.type === 'approval') {
      const key = `${event.session}/${event.item.id}`
      if (event.item.status !== 'waiting') this.#notified.delete(key)
      // 画面がつながっていても、スマホが裏にいれば見えないので送る（前に出して見ている端末にだけは送らない）
      else if (!this.#notified.has(key)) { this.#notified.add(key); this.#notify(wantsApproval, JSON.stringify({ body: PUSH_TEXT, open: `${event.session}/${event.item.id}` }), APPROVAL_TOPIC) }
    }
    if (event.type === 'attention') {
      // 許可待ちは上で知らせている。完了と確認待ちは、選んだ端末にだけ送る
      if (event.kind !== 'approval') {
        const done = event.kind === 'done' || event.kind === 'failed'
        this.#notify(wantsDone, JSON.stringify({ kind: done ? 'done' : 'check', body: done ? DONE_TEXT : CHECK_TEXT, open: event.session }), 'orio-updated')
      }
      // 画面には要らない知らせなので、送らない
      return
    }
    if (event.type === 'openTask') return
    if (event.type === 'deleted') for (const key of this.#notified) if (key.startsWith(`${event.session}/`)) this.#notified.delete(key)
    for (const client of this.#clients) {
      if (event.type === 'item') {
        // 1文字ごとに送ると外では重いので、同じ項目は少しまとめる
        if (!client.pending.size) setTimeout(() => this.#flush(client), 150)
        client.pending.set(event.item.id, event)
      } else {
        this.#flush(client)
        this.#write(client, event)
      }
    }
  }
  #flush(client: Client) {
    const events = [...client.pending.values()]
    client.pending.clear()
    for (const event of events) this.#write(client, event)
  }
  #write(client: Client, event: HubEvent) { if (!client.response.writableEnded) client.response.write(`data: ${JSON.stringify(event)}\n\n`) }
}

class Refused extends Error { constructor(readonly code: number, message: string) { super(message) } }
