import crypto from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { ADETAILER_DENOISE, DRAW_NUMBERS, SERVICES, VIEWS, type DrawNumber } from '../shared.ts'

type Json = Record<string, any>
/** AIのツールに渡す、Orioの道具の場所 */
export interface DeskAccess { url: string; authorization: string }

const text = (description: string) => ({ type: 'string', description })
const drawNumber = (name: DrawNumber, description: string) => {
  const { min, max, step } = DRAW_NUMBERS[name]
  return { type: step === 'any' ? 'number' : 'integer', minimum: min, maximum: max, ...(step === 8 && { multipleOf: step }), description }
}
const drawEngine = { type: 'string', enum: ['comfy', 'webui'], description: '使うソフト。省略すると画像の設定に従う' }
const drawSize = { type: 'string', enum: ['portrait', 'square', 'landscape'], description: '縦長 832x1216、正方形 1024x1024、横長 1216x832' }
const drawSeed = { ...drawNumber('seed', '同じ絵を作り直すときの番号。null でランダム、省略すると既定値'), type: ['integer', 'null'] }
const sampling = {
  sampler_name: text('サンプラー名。ComfyUIとSD WebUIで共通する候補は、どちらの表記でも指定できる'),
  scheduler: text('スケジューラー名。ComfyUIとSD WebUIで共通する候補は、どちらの表記でも指定できる'),
}
const { min: adMin, max: adMax } = ADETAILER_DENOISE
const adetailer = {
  adetailer: { type: 'boolean', description: 'SD WebUIの顔補正（ADetailer）を使うか。ComfyUIでは使えない' },
  adetailer_model: text('ADetailerのモデル。image_models で分かる名前（例: face_yolov8n.pt）'),
  adetailer_denoise: { type: 'number', minimum: adMin, maximum: adMax, description: `ADetailerで描き直す強さ（${adMin}〜${adMax}）` },
}
export const IMAGE_SETTINGS = {
  engine: drawEngine, model: text('image_models で分かる名前。空なら自動'), vae: text('image_models で分かるVAE名。空ならソフトの既定VAE'),
  size: drawSize, width: drawNumber('width', '既定の幅'), height: drawNumber('height', '既定の高さ'), seed: drawSeed,
  steps: drawNumber('steps', 'ステップ数'), cfg: drawNumber('cfg', '指示への忠実さ'), ...sampling,
  quality: text('いつも付ける言葉'), negative: text('いつも避ける言葉'), ...adetailer,
}
const SERVICE_IDS = Object.keys(SERVICES)
const TASK = text('list_tasks で分かるタスクの番号')
const LIGHT = { readOnlyHint: false, destructiveHint: false, openWorldHint: false }, HEAVY = { ...LIGHT, destructiveHint: true }
const TOOLS = [
  { name: 'list_tasks', title: 'タスクの一覧を見る', description: '自分と、同じ作業の中にあるほかのタスク（それぞれ別のAIとの会話）の一覧と、今の様子を返します。all を true にすると、すべてのフォルダーの、すべての作業とタスクを返します。完了して閉じたタスクは省き、closed を true にするとそれだけを返します。', inputSchema: { type: 'object', properties: { all: { type: 'boolean' }, closed: { type: 'boolean', description: '完了して閉じたタスクを見る' } } }, annotations: { readOnlyHint: true } },
  { name: 'read_task', title: 'タスクの会話を読む', description: 'ほかのタスクの、やり取りを読みます。task だけなら直近の12件です。各発言には #番号 が付き、最後に「全N件中 A〜B件目」と続きの読み方が出ます。古い箇所は before（その番号より前）か from（その番号から後ろ）で読めます。引き継ぎ済みのタスクも、元の番号のまま読めます。', inputSchema: { type: 'object', properties: {
    task: text('list_tasks で分かるタスクの番号'),
    before: { type: 'integer', minimum: 1, description: 'この #番号 より前の発言を、新しいほうから count 件読む' },
    from: { type: 'integer', minimum: 1, description: 'この #番号 から後ろの発言を count 件読む。before と一緒には使わない' },
    count: { type: 'integer', minimum: 1, maximum: 50, description: '読む件数。省くと12件。長い発言が多いと、文字数の上限で減ることがある' },
  }, required: ['task'] }, annotations: { readOnlyHint: true } },
  { name: 'send_to_task', title: 'タスクに頼む', description: 'ほかのタスクに、依頼、質問、意見を送ります。すぐに戻り、相手の返事は、終わったあとで新しい発言としてこの会話に自動で届きます。待つために繰り返し確認せず、送り終えたら今の返答を終えてください。', inputSchema: { type: 'object', properties: { task: text('list_tasks で分かるタスクの番号'), message: text('送る文章。相手はこの会話を見ていないので、必要な前提も書く') }, required: ['task', 'message'] }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'create_task', title: '新しいタスクを立てる', description: '新しいタスクを作り、message があれば最初の依頼として送ります。返事の届き方は send_to_task と同じです。work を省くと、今の作業の中に作ります。VeniceとMuse Codeは料金がかかることがあるので、ユーザーに確認が出ます。service に auto と書くと、利用枠の残りを確かめられた従量課金でないAIから、残りの多いものを選びます（比べられなければ断るので、service を書き直します）。service を省くのは、ユーザーが設定で自動選択をオンにしているときだけです。model を省くと、設定に従います（自動選択がオンならそのAIの標準、オフならユーザーが選んであるもの）。', inputSchema: { type: 'object', properties: { service: { type: 'string', enum: [...SERVICE_IDS, 'auto'], description: '使うAI。auto なら利用枠の残りで選ぶ' }, model: text('list_models で分かるモデルの番号。空なら標準のモデル。省くと設定に従う'), effort: text('考える深さ。list_models で分かるもの'), title: text('短い名前'), message: text('最初の依頼。相手はこの会話を見ていないので、必要な前提も書く。作るだけなら省く'), work: text('入れる作業の番号か名前。new なら新しい作業を作る'), work_title: text('new のときの、作業の名前'), folder: text('new のときの、最近開いたフォルダーの場所。省くと今のフォルダー') }, required: ['title'] }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: 'update_task', title: 'タスクの設定を変える', description: 'タスクの名前、ピン留め、使うモデル、考える深さ、進め方を変えます。task に self と書くと、このタスク自身です。モデルは、次の依頼から変わります。', inputSchema: { type: 'object', properties: { task: TASK, title: text('新しい名前'), pinned: { type: 'boolean', description: '作業の一番上に置くか' }, model: text('list_models で分かるモデルの番号。空文字なら標準'), effort: text('list_models で分かる考える深さ。空文字なら標準'), mode: { type: 'string', enum: ['plan', 'ask'], description: 'plan は計画を確認、ask はすぐ始める' } }, required: ['task'] }, annotations: LIGHT },
  { name: 'control_task', title: 'タスクを止める・再開する・閉じる・消す', description: 'stop は動いているタスクを止め、resume は止めたタスクに届いている伝言を渡して再開し、delete はタスクと会話を消します（ユーザーに確認が出ます）。close は終わったタスクを、会話を残したまま「完了済み」に移して一覧から外し、reopen は一覧に戻します。動いている、確認を待っている、やり取りが残っている、ピン留めしているタスクは閉じられません。閉じるためにピン留めを外すのは、ユーザーに頼まれたときだけにしてください。返答を終えただけで完了とは限らないので、ユーザーに頼まれたものだけを閉じてください。', inputSchema: { type: 'object', properties: { task: TASK, action: { type: 'string', enum: ['stop', 'resume', 'close', 'reopen', 'delete'] } }, required: ['task', 'action'] }, annotations: HEAVY },
  { name: 'manage_work', title: '作業を操作する', description: '作業（タスクのまとまり）の名前を変える（rename）、中のタスクをすべて止める（stop）、中のタスクごと消す（delete）。stop と delete は、ユーザーに確認が出ます。', inputSchema: { type: 'object', properties: { work: text('list_tasks で分かる作業の番号か名前。省くと今の作業'), action: { type: 'string', enum: ['rename', 'stop', 'delete'] }, title: text('rename のときの、新しい名前') }, required: ['action'] }, annotations: HEAVY },
  { name: 'show', title: '画面に出す', description: 'ユーザーのOrioの画面で、ファイル、差分、一覧などを開きます。ユーザーがこのタスクを見ているときだけ動きます。', inputSchema: { type: 'object', properties: { view: { type: 'string', enum: [...VIEWS], description: 'file: ファイルの中身、diff: 最後のコミットからの差分、history: コミットの履歴、work/files/changes/search/images: 左の一覧、task: ほかのタスクの会話、limits: 利用枠の残り、settings: 設定、keys: キー操作の一覧、terminal: ターミナル' }, path: text('file と diff のときの、フォルダーからの場所'), line: { type: 'integer', description: 'file のときの行' }, text: text('search のときの、探す文字'), task: text('task のときの番号') }, required: ['view'] }, annotations: LIGHT },
  { name: 'change_settings', title: 'Orioの設定を変える', description: '配色、表示の大きさ、画像の設定を変えます。変えるものだけを書きます。', inputSchema: { type: 'object', properties: { palette: { type: 'string', enum: ['shinryoku', 'budou', 'miru'], description: '深緑と鳥の子、葡萄と若草、海松と桃' }, zoom: { type: 'string', enum: ['in', 'out', 'reset'], description: '表示を大きく、小さく、元に戻す。ユーザーがPCでこのタスクを見ているときだけ動く' },
    image: { type: 'object', description: '画像を作るときの設定', properties: IMAGE_SETTINGS } } }, annotations: LIGHT },
  { name: 'list_models', title: 'モデルの一覧を見る', description: 'AIごとの、使えるモデルの番号と、選べる考える深さを返します。', inputSchema: { type: 'object', properties: { service: { type: 'string', enum: SERVICE_IDS } }, required: ['service'] }, annotations: { readOnlyHint: true } },
  { name: 'restart_orio', title: 'Orioを再起動する', description: 'Orioのアプリを再起動します。ユーザーに確認が出ます。すぐには止めず、この返答と、動いているほかのタスクがすべて終わってから再起動するので、呼んだら待たずに返答を終えてください。会話は残ります。Orio自身のソースを変えたあとなら、先にビルドを済ませてください。ユーザーに頼まれたときだけ使ってください。', inputSchema: { type: 'object', properties: {} }, annotations: HEAVY },
  { name: 'usage_limits', title: '利用枠の残りを見る', description: 'すべてのAIの、利用枠の残りと残高を返します。', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
]
const DRAW_TOOLS = [
  { name: 'image_models', title: '画像のモデルを見る', description: 'このPCの中で画像を作るときに使える、モデル・VAE・LoRAの一覧を返します。SD WebUIでは、ADetailer（顔補正）のモデルも返します。', inputSchema: { type: 'object', properties: { engine: drawEngine } }, annotations: { readOnlyHint: true } },
  { name: 'generate_image', title: '画像を作る', description: 'このPCの中のStable Diffusionで画像を1枚作り、開いているフォルダーにPNGで保存して、場所と生成条件を返します。省略した条件には画像の設定の既定値を使います。画像をチャットに表示するには、返された相対パスを使って ![画像の説明](generated_images/foo.png) の形で返してください。パスの空白や丸括弧などはURLエンコードしてください。表示するために画像を読み込み直す必要はありません。画像の中身を確かめるよう頼まれない限り、作った画像を view_image やファイルの読み取りで読み込まないでください（送るデータが大きくなり、接続先によっては会話が続けられなくなります）。料金はかかりません。初回は起動に1〜2分かかります。モデルはイラスト向けのSDXLで、文字を描くのは苦手です。', inputSchema: { type: 'object', properties: {
    prompt: text('描きたいもの。英語のDanbooruタグをコンマで区切って書く（例: no humans, scenery, mountain, lake, sunrise）。画質の言葉は自動で付く。LoRAは <lora:名前:強さ>'),
    engine: drawEngine, negative: text('いつも避ける言葉に追加するもの'), size: drawSize,
    width: drawNumber('width', '幅。size や既定の幅を上書きする'), height: drawNumber('height', '高さ。size や既定の高さを上書きする'),
    path: text('保存する場所。フォルダーからの相対で、.png で終える。省略すると generated_images の中'), model: text('image_models で分かるモデルの名前。省略できる'),
    vae: text('image_models で分かるVAE名。省略すると画像の設定、空ならソフトの既定VAE'), seed: drawSeed,
    steps: IMAGE_SETTINGS.steps, cfg: IMAGE_SETTINGS.cfg, ...sampling,
    adetailer: { ...adetailer.adetailer, description: 'SD WebUIの顔補正（ADetailer）を使うか。省略すると画像の設定に従う。ComfyUIでは true にできない' },
    adetailer_model: adetailer.adetailer_model, adetailer_denoise: adetailer.adetailer_denoise,
  }, required: ['prompt'] }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
]
export const DESK = 'orio'
/** 会話に出す、道具を使った記録 */
export function deskCall(name: string, input: Json = {}): { title: string; detail: string } | null {
  const tool = [...TOOLS, ...DRAW_TOOLS].find((x) => x.name === name)
  return tool ? { title: tool.title, detail: [input.task, input.action, input.view, input.path, input.title, input.message, input.prompt, input.pinned === undefined ? '' : input.pinned ? 'ピン留めする' : 'ピン留めを外す', input.model].filter(Boolean).join('\n') } : null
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
