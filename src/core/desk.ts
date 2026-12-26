import crypto from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'

type Json = Record<string, any>
/** AIのツールに渡す、Orioの道具の場所 */
export interface DeskAccess { url: string; authorization: string }

const text = (description: string) => ({ type: 'string', description })
const TOOLS = [
  { name: 'list_tasks', title: 'タスクの一覧を見る', description: '同じ作業の中にある、ほかのタスク（それぞれ別のAIとの会話）の一覧と、今の様子を返します。', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
  { name: 'read_task', title: 'タスクの会話を読む', description: 'ほかのタスクの、最近のやり取りを読みます。', inputSchema: { type: 'object', properties: { task: text('list_tasks で分かるタスクの番号') }, required: ['task'] }, annotations: { readOnlyHint: true } },
  { name: 'send_to_task', title: 'タスクに頼む', description: 'ほかのタスクに、依頼、質問、意見を送ります。すぐに戻り、相手の返事は、終わったあとで新しい発言としてこの会話に自動で届きます。待つために繰り返し確認せず、送り終えたら今の返答を終えてください。', inputSchema: { type: 'object', properties: { task: text('list_tasks で分かるタスクの番号'), message: text('送る文章。相手はこの会話を見ていないので、必要な前提も書く') }, required: ['task', 'message'] }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'create_task', title: '新しいタスクを立てる', description: '同じ作業の中に新しいタスクを作り、最初の依頼を送ります。返事の届き方は send_to_task と同じです。', inputSchema: { type: 'object', properties: { service: { type: 'string', enum: ['codex', 'claude', 'gemini'], description: '使うAI' }, title: text('短い名前'), message: text('最初の依頼。相手はこの会話を見ていないので、必要な前提も書く') }, required: ['service', 'title', 'message'] }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
]
const DRAW_TOOLS = [
  { name: 'image_models', title: '画像のモデルを見る', description: 'このPCの中で画像を作るときに使える、モデルとLoRAの一覧を返します。', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
  { name: 'generate_image', title: '画像を作る', description: 'このPCの中のStable Diffusionで画像を1枚作り、開いているフォルダーにPNGで保存して、場所を返します。料金はかかりません。初回は起動に1〜2分かかります。モデルはイラスト向けのSDXLで、文字を描くのは苦手です。', inputSchema: { type: 'object', properties: {
    prompt: text('描きたいもの。英語のDanbooruタグをコンマで区切って書く（例: no humans, scenery, mountain, lake, sunrise）。画質の言葉は自動で付く。LoRAは <lora:名前:強さ>'),
    negative: text('避けたいもの。省略できる'), size: { type: 'string', enum: ['portrait', 'square', 'landscape'], description: '縦長 832x1216、正方形 1024x1024、横長 1216x832' },
    path: text('保存する場所。フォルダーからの相対で、.png で終える。省略すると generated_images の中'), model: text('image_models で分かるモデルの名前。省略できる'), seed: { type: 'integer', description: '同じ絵を作り直すときの番号。省略できる' },
  }, required: ['prompt', 'size'] }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
]
export const DESK = 'orio'
/** 会話に出す、道具を使った記録 */
export function deskCall(name: string, input: Json = {}): { title: string; detail: string } | null {
  const tool = [...TOOLS, ...DRAW_TOOLS].find((x) => x.name === name)
  return tool ? { title: tool.title, detail: [input.title, input.message, input.prompt].filter(Boolean).join('\n') } : null
}

/** AIのツールからの呼び出しを受ける、小さなMCPサーバー。このPCの中だけで待ち受け、タスクごとの合言葉で相手を見分ける */
export class Desk {
  #tokens = new Map<string, string>()
  #server: http.Server | null = null
  #ready: Promise<string> | null = null

  constructor(private call: (session: string, tool: string, input: Json) => string | Promise<string>, private draws = () => false) {}

  async access(session: string): Promise<DeskAccess> {
    const url = await (this.#ready ??= this.#listen().catch((error) => { this.#ready = null; throw error }))
    let token = [...this.#tokens].find(([, id]) => id === session)?.[0]
    if (!token) this.#tokens.set((token = crypto.randomBytes(32).toString('base64url')), session)
    return { url, authorization: `Bearer ${token}` }
  }

  #listen(): Promise<string> {
    const server = (this.#server = http.createServer((request, response) => { void this.#serve(request, response) }))
    server.unref()
    return new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`))
    })
  }

  async #serve(request: http.IncomingMessage, response: http.ServerResponse) {
    const end = (status: number, body?: Json) => { response.writeHead(status, body ? { 'content-type': 'application/json' } : {}); response.end(body && JSON.stringify(body)) }
    const session = this.#tokens.get(String(request.headers.authorization ?? '').replace(/^Bearer /i, ''))
    if (!session || request.headers.origin) return end(403)
    if (request.method !== 'POST') return end(405)
    let id: unknown = null
    try {
      const parts: Buffer[] = []
      let size = 0
      for await (const part of request) { if ((size += part.length) > 1_000_000) return end(413); parts.push(part) }
      const message: Json = JSON.parse(Buffer.concat(parts).toString('utf8'))
      if (message.id === undefined) return end(202)
      id = message.id
      const done = (result: Json) => end(200, { jsonrpc: '2.0', id, result })
      switch (message.method) {
        case 'initialize': return done({ protocolVersion: message.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: DESK, title: 'Orio', version: '0.1.0' } })
        case 'ping': return done({})
        case 'tools/list': return done({ tools: this.draws() ? [...TOOLS, ...DRAW_TOOLS] : TOOLS })
        case 'tools/call': {
          // 許可を待つ間や画像を作る間に切れないよう、先に返事を始めて、ときどき印を送る
          response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
          const beat = setInterval(() => response.write(': \n\n'), 10_000)
          let value: string, isError = false
          try { value = await this.call(session, String(message.params?.name), message.params?.arguments ?? {}) } catch (error) { value = (error as Error).message; isError = true }
          clearInterval(beat)
          response.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: value }], isError } })}\n\n`)
          return
        }
      }
      end(200, { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } })
    } catch { if (!response.headersSent) end(400, { jsonrpc: '2.0', id, error: { code: -32700, message: 'Parse error' } }) }
  }

  close() { this.#server?.close(); this.#server?.closeAllConnections() }
}
