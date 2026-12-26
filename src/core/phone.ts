import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import zlib from 'node:zlib'
import type { HubEvent, PhoneDevice } from '../shared.ts'
import type { Hub } from './hub.ts'

// Voice Bridge と同じPC名で動き、Cookieはポートが違っても共有されるので、名前を分ける
const COOKIE = 'orio_device'
const MAX_BODY = 60_000_000
const PAIR_MINUTES = 10
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' }

/** スマホから呼べるもの。ターミナル、ファイルの編集、Gitの操作、新しい場所を開くことは、PCの前だけに限る */
const ALLOWED = new Set([
  'state', 'openFolder', 'listFiles', 'allFiles', 'search', 'readFile', 'changes', 'diff', 'history', 'commit', 'setSettings', 'createSession', 'getSession', 'setMode', 'rename', 'pin', 'renameWork', 'deleteWork',
  'deleteSession', 'send', 'approvePlan', 'resolveApproval', 'answerQuestion', 'stop', 'image', 'models', 'limits', 'drawState', 'draw', 'cancelDraw', 'createTeam', 'setModel', 'pass', 'deliver', 'dropInbox', 'stopWork',
])

interface Saved extends PhoneDevice { hash: string }
interface Config { enabled: boolean; devices: Saved[] }
interface Client { response: http.ServerResponse; device: string; pending: Map<string, HubEvent> }
const digest = (text: string) => crypto.createHash('sha256').update(text).digest('hex')

/** スマホの画面を配り、呼び出しを受ける。このPCの中だけで待ち受け、外とはTailscaleが中継する */
export class PhoneServer {
  #server: http.Server | null = null
  #config: Config
  #file: string
  #pairing: { code: string; until: number; tries: number } | null = null
  #clients = new Set<Client>()
  #timer: NodeJS.Timeout | undefined
  #assets = new Map<string, { type: string; body: Buffer }>()
  /** Tailscaleでの名前。これ以外の名前で来た呼び出しは断る */
  publicOrigin = ''

  constructor(root: string, private hub: Hub, private ui: string, readonly port = 8770) {
    this.#file = path.join(root, 'phone.json')
    try { this.#config = JSON.parse(fs.readFileSync(this.#file, 'utf8')) } catch { this.#config = { enabled: false, devices: [] } }
    hub.listen((event) => this.#publish(event))
  }

  get enabled() { return this.#config.enabled }
  set enabled(value: boolean) { this.#config.enabled = value; this.#save() }
  get running() { return this.#server !== null }
  get devices(): PhoneDevice[] { return this.#config.devices.map(({ hash: _, ...device }) => device) }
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
    if (url !== '/api/call') throw new Refused(404, 'ありません。')
    const device = this.#device(request)
    if (!device) throw new Refused(401, 'このスマホは登録されていません。')
    if (Date.now() - device.lastSeen > 60_000) { device.lastSeen = Date.now(); this.#save() }
    const { method, args } = await this.#body(request, MAX_BODY)
    try {
      this.#json(response, 200, { ok: true, value: (await this.call(method, args)) ?? null })
    } catch (error) {
      this.#json(response, 200, { ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  }

  async call(method: unknown, args: unknown): Promise<unknown> {
    if (typeof method !== 'string' || !ALLOWED.has(method) || !Array.isArray(args)) throw new Error('スマホからはできない操作です。')
    if ((method === 'openFolder' || method === 'createSession' || method === 'createTeam') && !this.hub.state().settings.recent.includes(args[0])) {
      throw new Error('スマホからは、最近開いたフォルダーだけを開けます。')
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
