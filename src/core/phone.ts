import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import zlib from 'node:zlib'
import * as webpush from 'web-push'
import type { HubEvent, PhoneDevice, PushState } from '../shared.ts'
import type { Hub } from './hub.ts'

// Voice Bridge と同じPC名で動き、Cookieはポートが違っても共有されるので、名前を分ける
const COOKIE = 'orio_device'
const MAX_BODY = 60_000_000
const PAIR_MINUTES = 10
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' }

/** スマホから呼べるもの。ターミナル、ファイルの編集、Gitの操作は、PCの前だけに限る */
const ALLOWED = new Set([
  'state', 'restart', 'cancelRestart', 'openFolder', 'browse', 'makeFolder', 'listFiles', 'allFiles', 'search', 'readFile', 'changes', 'diff', 'history', 'commit', 'setSettings', 'createSession', 'getSession', 'setMode', 'rename', 'pin', 'renameWork', 'deleteWork',
  'deleteSession', 'closeTask', 'reopenTask', 'send', 'approvePlan', 'resolveApproval', 'pendingApprovals', 'answerQuestion', 'stop', 'image', 'models', 'limits', 'links', 'drawState', 'draw', 'cancelDraw', 'createTeam', 'setModel', 'pass', 'deliver', 'dropInbox', 'stopWork',
  // 任せる範囲は、広げるのはPCの前だけにし、スマホからは解除だけができる
  'clearTrust',
])

/** ブラウザーが用意した通知の届け先 */
export interface PushTarget { endpoint: string; keys: { p256dh: string; auth: string } }
export interface Vapid { subject: string; publicKey: string; privateKey: string }
/** 通知を1件送る。届け先が無くなっていれば、statusCode が 404 か 410 の失敗を投げる */
export type PushSend = (target: PushTarget, payload: string, vapid: Vapid) => Promise<unknown>

interface Saved extends PhoneDevice { hash: string; push?: PushTarget }
interface Config { enabled: boolean; devices: Saved[]; vapid?: { publicKey: string; privateKey: string } }
interface Client { response: http.ServerResponse; device: string; pending: Map<string, HubEvent> }
const digest = (text: string) => crypto.createHash('sha256').update(text).digest('hex')

/** 通知を送ってよい先。ブラウザーの正規の配信先だけにする */
const PUSH_HOSTS = [/(^|\.)push\.apple\.com$/, /^fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/]
/** 通知に出す言葉。タスク名や操作の内容は、画面を開いて認証を通ってから見せる */
export const PUSH_TEXT = 'Orioで許可待ちがあります'
// 配信先に渡る名乗り。このPCの名前を外に出さないよう、決まったものにする
const SUBJECT = 'mailto:orio@example.com'
const KEY = /^[A-Za-z0-9_-]{16,200}=*$/

export function pushTarget(value: unknown): PushTarget {
  const x = value as PushTarget | undefined
  let url: URL
  try { url = new URL(String(x?.endpoint ?? '')) } catch { throw new Error('通知の届け先が読み取れません。') }
  if (url.protocol !== 'https:' || (url.port && url.port !== '443') || url.username || url.password || !PUSH_HOSTS.some((h) => h.test(url.hostname))) throw new Error('この届け先には通知を送れません。')
  if (url.href.length > 1000 || !KEY.test(String(x?.keys?.p256dh)) || !KEY.test(String(x?.keys?.auth))) throw new Error('通知の届け先が読み取れません。')
  return { endpoint: url.href, keys: { p256dh: x!.keys.p256dh, auth: x!.keys.auth } }
}

const sendWebPush: PushSend = (target, payload, vapid) => webpush.sendNotification(target, payload, { vapidDetails: vapid, TTL: 3600, urgency: 'high', topic: 'orio-approval', timeout: 15_000 })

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
  get devices(): PhoneDevice[] { return this.#config.devices.map(({ hash: _, push: __, ...device }) => device) }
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
        if (!response.headersSent) this.#json(response, error instanceof Refused ? error.code : 500, { ok: false, error: String(error?.message ?? error) })
        else response.end()
      })
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', (error: NodeJS.ErrnoException) => reject(error.code === 'EADDRINUSE' ? new Error(`このPCの${this.port}番を別のソフトが使っているため、始められません。`) : error))
      server.listen(this.port, '127.0.0.1', resolve)
    })
    this.#server = server
    this.#timer = setInterval(() => { for (const x of this.#clients) x.response.write(': ok\n\n') }, 20_000)
  }

  async stop() {
    const server = this.#server
    this.#server = null
    this.#pairing = null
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
    for (const x of this.#clients) if (x.device === id) x.response.end()
  }

  // ---------------------------------------------------------------- 受け付け

  #json(response: http.ServerResponse, code: number, value: unknown, headers: http.OutgoingHttpHeaders = {}) {
    response.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers })
    response.end(JSON.stringify(value))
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
    const url = new URL(request.url ?? '/', 'http://x').pathname

    if (request.method === 'GET') {
      if (url === '/api/events') return this.#stream(request, response)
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
    if (url !== '/api/call' && url !== '/api/push') throw new Refused(404, 'ありません。')
    const device = this.#device(request)
    if (!device) throw new Refused(401, 'このスマホは登録されていません。')
    if (Date.now() - device.lastSeen > 60_000) { device.lastSeen = Date.now(); this.#save() }
    if (url === '/api/push') {
      const data = await this.#body(request, 4000)
      try {
        this.#json(response, 200, { ok: true, value: this.#pushCall(device, data) })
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

  // ---------------------------------------------------------------- スマホの通知

  #vapid(): Vapid {
    if (!this.#config.vapid) { const keys = webpush.generateVAPIDKeys(); this.#config.vapid = { publicKey: keys.publicKey, privateKey: keys.privateKey }; this.#save() }
    return { subject: SUBJECT, ...this.#config.vapid }
  }

  /** 通知を受け取るかどうかを、端末ごとに切り替える */
  #pushCall(device: Saved, data: { do?: unknown; subscription?: unknown }): PushState {
    if (data.do === 'subscribe') {
      const target = pushTarget(data.subscription)
      // 同じスマホを登録し直したときに、2つ届かないようにする
      for (const x of this.#config.devices) if (x !== device && x.push?.endpoint === target.endpoint) delete x.push
      device.push = target
      this.#save()
    } else if (data.do === 'unsubscribe') {
      if (device.push) { delete device.push; this.#save() }
    } else if (data.do !== 'status') throw new Error('対応していない呼び出しです。')
    return { on: !!device.push, key: this.#vapid().publicKey }
  }

  #notify(session: string, item: string) {
    // スマホ連携を止めている間は送らない
    if (!this.#server) return
    const targets = this.#config.devices.filter((x) => x.push)
    if (!targets.length) return
    const vapid = this.#vapid()
    const payload = JSON.stringify({ body: PUSH_TEXT, open: `${session}/${item}` })
    for (const device of targets) {
      const target = device.push!
      // 保存したあとに書き換えられていても、正規の配信先以外には送らない
      try { pushTarget(target) } catch { delete device.push; this.#save(); continue }
      this.sendPush(target, payload, vapid).catch((error: { statusCode?: number }) => {
        // 届け先が無くなった（スマホ側で通知をやめた、アプリを消した）
        if ((error?.statusCode === 404 || error?.statusCode === 410) && device.push === target) { delete device.push; this.#save() }
      })
    }
  }

  // ---------------------------------------------------------------- 知らせ

  #stream(request: http.IncomingMessage, response: http.ServerResponse) {
    const device = this.#device(request)
    if (!device) throw new Refused(401, 'このスマホは登録されていません。')
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' })
    response.write('retry: 1500\n\n')
    const client: Client = { response, device: device.id, pending: new Map() }
    this.#clients.add(client)
    response.on('close', () => this.#clients.delete(client))
  }

  #publish(event: HubEvent) {
    if (event.type === 'item' && event.item.type === 'approval') {
      const key = `${event.session}/${event.item.id}`
      if (event.item.status !== 'waiting') this.#notified.delete(key)
      // 画面がつながっていても、スマホが裏にいれば見えないので、いつも送る
      else if (!this.#notified.has(key)) { this.#notified.add(key); this.#notify(event.session, event.item.id) }
    }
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
