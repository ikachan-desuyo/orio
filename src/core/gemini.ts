import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { normalizeProgress } from '../progress.mts'
import type { Limit, ModelInfo, Risk } from '../shared.ts'
import { clip, GO_AHEAD, PLAN_PROMPT, reportProgress, stripMark, type Adapter, type Run } from './adapter.ts'
import { DESK, deskCall } from './desk.ts'
import { commandRisk, fileRisk } from './risk.ts'
import { childEnv, findTool } from './tools.ts'
import { DEV_REASON, devCommand, movesFolder } from './devcommands.ts'
import { trusted } from './trust.ts'

type Json = Record<string, any>
const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }
const INSTRUCTIONS = '返答は、ユーザーが別の言語を求めない限り日本語で書いてください。\n\n'
const PLAN_EXTRA = '計画は返答にだけ書き、implementation_plan.md などのファイルは作らないでください。\n'
const CHANGES = new Set(['edit', 'delete', 'move'])

/** 「/C:/…」の形で届くこともある */
const plainPath = (file: string) => file.replace(/^\/(?=[a-z]:)/i, '')
const fileOf = (call: Json): string => plainPath(String(call.rawInput?.Path ?? call.args?.Path ?? call.locations?.[0]?.path ?? ''))
/** 計画などの下書き。フォルダーの中ではなく、Gemini自身の置き場に書かれる */
const isDraft = (call: Json) => !!(call.rawInput ?? call.args)?.ArtifactMetadata || /[\\/]\.gemini[\\/]antigravity[^\\/]*[\\/]brain[\\/]/.test(fileOf(call))

/** Orioの道具の使い方を読んでいるだけのもの */
const isGuide = (call: Json) => /[\\/]\.gemini[\\/]antigravity[^\\/]*[\\/]mcp[\\/]orio[\\/]/.test(fileOf(call))
const isOwn = (call: Json) => call.name === 'call_mcp_tool' && (call.rawInput ?? call.args)?.ServerName === DESK

const LEVELS = ['low', 'medium', 'high', 'xhigh']
/** 公式ツールの一覧は、同じモデルが深さごとに分かれているので、1つにまとめる */
export function groupModels(text: string): ModelInfo[] {
  const all = new Map<string, ModelInfo>()
  for (const line of text.split(/\r?\n/)) {
    const [, id, label] = /^([\w.-]+)\t(.+)$/.exec(line) ?? []
    if (!id || !label) continue
    const [, base = id, level] = /^(.+)-(low|medium|high|xhigh)$/.exec(id) ?? []
    const known = all.get(base) ?? { id: base, label: level ? label.replace(/\s*\([^()]*\)\s*$/, '') : label.trim(), efforts: [], effort: '', standard: false }
    if (level) known.efforts.push(level)
    all.set(base, known)
  }
  for (const x of all.values()) {
    x.efforts.sort((a, b) => LEVELS.indexOf(a) - LEVELS.indexOf(b))
    x.effort = x.efforts.includes('medium') ? 'medium' : x.efforts[0] ?? ''
  }
  return [...all.values()]
}

function describe(folder: string, call: Json): { title: string; detail: string; risk: Risk } {
  const input: Json = call.rawInput ?? call.args ?? {}
  const own = isOwn(call) && deskCall(String(input.ToolName), input.Arguments)
  if (own) return { ...own, risk: { outside: [], destructive: false } }
  const file = fileOf(call)
  const short = file ? path.relative(folder, path.resolve(folder, file)) || '.' : ''
  const risk = file ? fileRisk(folder, [file], call.kind === 'delete') : { outside: [], destructive: false }
  if (call.kind === 'execute' || input.CommandLine) return { title: 'コマンドを実行', detail: String(input.CommandLine ?? call.title ?? ''), risk: commandRisk(folder, String(input.CommandLine ?? call.title ?? ''), input.Cwd ? path.resolve(folder, plainPath(String(input.Cwd))) : folder) }
  if (call.kind === 'read') return { title: `${short || call.title} を読む`, detail: '', risk }
  if (call.kind === 'delete') return { title: `${short || call.title} を削除`, detail: '', risk }
  if (CHANGES.has(call.kind)) {
    const diff = (call.content ?? []).find((x: Json) => x.type === 'diff')
    const mark = (text: unknown, sign: string) => (text ? String(text).split('\n').map((x) => `${sign} ${x}`).join('\n') : '')
    return { title: `${short || call.title} を変更`, detail: diff ? [mark(diff.oldText, '-'), mark(diff.newText, '+')].filter(Boolean).join('\n') : String(input.Content ?? ''), risk }
  }
  if (call.kind === 'search') return { title: '検索', detail: String(input.Query ?? input.Pattern ?? call.title ?? ''), risk }
  if (call.kind === 'fetch') return { title: 'ウェブを見る', detail: String(input.Url ?? input.Query ?? call.title ?? ''), risk }
  return { title: String(call.name ?? call.title ?? '道具を使う'), detail: JSON.stringify(input, null, 1), risk }
}

/** Googleの公式ツール（Antigravity CLI、agy）を、外のアプリから動かすための決まり（ACP）で使う。1回の依頼ごとに1つ動かす */
export class GeminiAdapter implements Adapter {
  #children = new Set<ChildProcess>()
  /** 公式ツールの側で選ばれている、標準のモデル */
  #standard = ''
  #list: ModelInfo[] | null = null

  constructor(private command = () => ({ file: findTool('gemini'), args: ['acp'] }), private patience = 4000) {}

  async run(run: Run): Promise<{ plan: string | null }> {
    const { sink, folder, signal, stage } = run
    const { file, args } = this.command()
    if (!file) throw new Error('Geminiの公式ツール（Antigravity CLI、agy）が見つかりません。')
    const images = await Promise.all(run.images.map(async (x) => ({ type: 'image', mimeType: MIME[path.extname(x)], data: (await fs.readFile(x)).toString('base64') })))
    signal.throwIfAborted()

    // 任せたフォルダーは、公式の --add-dir で作業場所に足す。計画の段階では足さない
    const trust = stage === 'plan' ? null : run.trust
    const extra = trust && (trust.kinds.includes('read') || trust.kinds.includes('edit')) ? trust.extra.flatMap((x) => ['--add-dir', x]) : []
    const child = spawn(file, [...args, ...extra], { cwd: folder, env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    this.#children.add(child)
    child.on('exit', () => this.#children.delete(child))
    child.stdin.on('error', () => {})
    let tail = ''
    child.stderr.setEncoding('utf8').on('data', (text: string) => { tail = (tail + text).slice(-600) })

    let next = 0
    const waiting = new Map<number, { resolve(value: any): void; reject(error: Error): void }>()
    const write = (message: Json) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
    let gone: Error | null = null
    const ended = (error: Error) => { gone ??= error; for (const x of waiting.values()) x.reject(gone); waiting.clear() }
    child.on('error', ended)
    child.on('exit', (code) => ended(new Error(`Geminiが止まりました（終了コード ${code}）。${tail.trim()}`)))
    const request = (method: string, params: Json) => new Promise<any>((resolve, reject) => {
      if (gone) return reject(gone)
      waiting.set(++next, { resolve, reject })
      write({ id: next, method, params })
    })

    let session = '', talking = false, last = '', asked = false, draft = '', broke = ''
    /** 作業場所を動かすコマンドを許可したあとは、コマンドを自動では許可しない */
    let moved = false
    const texts = new Map<string, string>(), calls = new Map<string, Json>()
    const cancel = () => { if (session) write({ method: 'session/cancel', params: { sessionId: session } }) }
    /** 考えている途中の中身。返答や道具に移ったら、次の思考は別のまとまりにする */
    let thought: { key: string; text: string } | null = null, thoughts = 0

    const tool = (update: Json) => {
      thought = null
      const call = { ...calls.get(update.toolCallId), ...update }
      calls.set(update.toolCallId, call)
      if (call.name === 'ask_question') { asked = true; return }
      if (isGuide(call)) return
      if (isDraft(call)) {
        if (stage === 'plan') draft = String((call.rawInput ?? call.args)?.Content ?? draft)
        return
      }
      if (stage === 'plan' && CHANGES.has(call.kind) && !broke) {
        // 指示だけでは確実に防げないので、見つけたらすぐに止めて知らせる
        broke = `計画の段階なのに、Geminiが ${path.relative(folder, path.resolve(folder, fileOf(call))) || 'ファイル'} を変更しようとしたため止めました。左の「変更」で、変わっていないか確かめてください。`
        cancel()
      }
      const { title, detail } = describe(folder, call)
      const output = typeof call.rawOutput === 'string' ? call.rawOutput : ''
      const denied = /user denied permission/i.test(output)
      sink.tool(call.toolCallId, {
        title, detail, output: denied ? '' : clip(output),
        status: call.status === 'completed' ? 'done' : call.status === 'failed' ? (denied ? 'declined' : 'failed') : 'running',
      })
      sink.activity(title)
    }
    const update = (x: Json) => {
      // 続きから始めるときに、前の会話が送り直されることがある
      if (!talking) return
      if (x.sessionUpdate === 'agent_message_chunk' && x.content?.type === 'text') {
        thought = null
        const key = x.messageId ?? 'other'
        texts.set(key, (texts.get(key) ?? '') + x.content.text)
        last = key
        const text = texts.get(key)!.trimStart()
        sink.text(key, stage === 'plan' ? stripMark(text).text : text)
      } else if (x.sessionUpdate === 'agent_thought_chunk') {
        thought ??= { key: `t${++thoughts}`, text: '' }
        if (x.content?.type === 'text' && typeof x.content.text === 'string') thought.text += x.content.text
        sink.thought(thought.key, thought.text.trimStart())
      }
      else if (x.sessionUpdate === 'tool_call' || x.sessionUpdate === 'tool_call_update') tool(x)
      else if (x.sessionUpdate === 'plan') reportProgress(sink, normalizeProgress(x.entries, 'content'))
    }
    const permit = async (params: Json): Promise<Json> => {
      const options: Json[] = params.options ?? []
      const choose = (...kinds: string[]) => kinds.map((k) => options.find((x) => x.kind === k)).find(Boolean)
      const no = () => { const x = choose('reject_once', 'reject_always'); return { outcome: x && !signal.aborted ? { outcome: 'selected', optionId: x.optionId } : { outcome: 'cancelled' } } }
      const call = { ...calls.get(params.toolCall?.toolCallId), ...params.toolCall }
      if (stage === 'plan' && CHANGES.has(call.kind) && !isDraft(call)) return no()
      const once = choose('allow_once'), always = choose('allow_always')
      if (!once && !always) return no()
      if (isOwn(call)) return { outcome: { outcome: 'selected', optionId: (once ?? always)!.optionId } }
      // 読む・検索する・書き換えるだけの道具で、届いた場所がすべて任せた範囲の中なら確かめない。場所が届かないもの、コマンド、削除、移動、ウェブは確かめる
      const kind = call.kind === 'read' || call.kind === 'search' ? 'read' : call.kind === 'edit' ? 'edit' : null
      const places = [...new Set([...(call.locations ?? []).map((x: Json) => plainPath(String(x?.path ?? ''))), fileOf(call)].filter(Boolean))]
      if (kind && once && trusted(trust, kind, places, folder)) {
        sink.allowed({ ...describe(folder, call), reason: '任せた範囲の中なので、確かめずに許可しました。' })
        return { outcome: { outcome: 'selected', optionId: once.optionId } }
      }
      // コマンドは、道具が渡した文面と場所だけで、普段の開発コマンドとGit管理の形かを確かめる
      const input: Json = call.rawInput ?? call.args ?? {}
      const command = call.kind === 'execute' || input.CommandLine ? input.CommandLine : undefined
      if (command !== undefined && once && !moved && devCommand(trust, command, input.Cwd ? path.resolve(folder, plainPath(String(input.Cwd))) : folder, folder)) {
        sink.allowed({ ...describe(folder, call), reason: DEV_REASON })
        return { outcome: { outcome: 'selected', optionId: once.optionId } }
      }
      const answer = await sink.approve({ ...describe(folder, call), reason: '', canRemember: !!always && !!once })
      if (answer === 'no' || signal.aborted) return no()
      if (movesFolder(command)) moved = true
      return { outcome: { outcome: 'selected', optionId: (answer === 'session' ? always ?? once : once ?? always)!.optionId } }
    }
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      let message: Json
      try { message = JSON.parse(line) } catch { return }
      if (message.method === 'session/update') update(message.params?.update ?? {})
      else if (message.method === 'session/request_permission') {
        permit(message.params ?? {}).then((result) => write({ id: message.id, result }), (error) => write({ id: message.id, error: { code: -32603, message: String(error) } }))
      } else if (message.method) { if (message.id !== undefined) write({ id: message.id, error: { code: -32601, message: `not supported: ${message.method}` } }) }
      else {
        const waiter = waiting.get(message.id)
        waiting.delete(message.id)
        if (message.error) waiter?.reject(new Error(message.error.code === -32000 ? 'Geminiにログインしていません。ターミナルで agy を起動してログインしてから、もう一度試してください。' : message.error.message ?? 'Geminiでエラーが起きました。'))
        else waiter?.resolve(message.result)
      }
    })

    // まず穏やかに中断を頼み、応じなければ止める
    let timer: NodeJS.Timeout | undefined
    const stop = () => { cancel(); timer = setTimeout(() => this.#kill(child), this.patience) }
    signal.addEventListener('abort', stop)
    try {
      await request('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'orio', version: '0.1.0' } })
      const mcpServers = run.desk ? [{ type: 'http', name: DESK, url: run.desk.url, headers: [{ name: 'Authorization', value: run.desk.authorization }] }] : []
      if (run.ref) { await request('session/resume', { sessionId: run.ref, cwd: folder, mcpServers }); session = run.ref }
      else {
        const made = await request('session/new', { cwd: folder, mcpServers })
        session = made.sessionId
        this.#standard = made.models?.currentModelId ?? this.#standard
        sink.ref(session)
      }
      if (!run.model && run.picked && !this.#standard) this.#standard = (await request('session/new', { cwd: folder, mcpServers: [] })).models?.currentModelId ?? ''
      const model = (run.model && await this.#variant(run.model, run.effort)) || (run.picked ? this.#standard : '')
      if (model) await request('session/set_model', { sessionId: session, modelId: model })
      await request('session/set_mode', { sessionId: session, modeId: stage === 'plan' ? 'plan' : 'default' })
      signal.throwIfAborted()
      talking = true
      const body = stage === 'plan' ? PLAN_EXTRA + PLAN_PROMPT + run.text : stage === 'execute' ? GO_AHEAD : run.text || '画像を見てください。'
      const { stopReason } = await request('session/prompt', { sessionId: session, prompt: [...images, { type: 'text', text: run.ref ? `${run.remind ? `${run.remind}\n\n` : ''}${body}` : `${INSTRUCTIONS}${run.brief && `${run.brief}\n\n`}${body}` }] })
      signal.throwIfAborted()
      if (broke) throw new Error(broke)
      if (stopReason === 'refusal') sink.notice('Geminiが、この依頼への対応を断りました。')
      else if (stopReason === 'max_tokens' || stopReason === 'max_turn_requests') sink.notice('長くなったため、Geminiが途中で止まりました。続けて話しかけると再開できます。')
    } catch (error) {
      signal.throwIfAborted()
      throw broke ? new Error(broke) : error
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
      // 記録を書き終えられるように、自分で終わるのを少し待つ
      child.stdin.end()
      if (child.exitCode === null) { const late = setTimeout(() => this.#kill(child), 3000); child.on('exit', () => clearTimeout(late)) }
    }
    if (stage !== 'plan' || asked) return { plan: null }
    if (draft) { if (last) sink.removeText(last); return { plan: stripMark(draft).text } }
    if (!last) return { plan: null }
    // 印が無い返答は、変更を伴うか分からないので計画として扱い、了承なしには進めない
    const reply = stripMark(texts.get(last)!.trimStart())
    if (reply.kind === 'answer') return { plan: null }
    sink.removeText(last)
    return { plan: reply.text }
  }

  /** 会話を始めずに、公式ツールに問い合わせる */
  #read(args: string[]): Promise<string> {
    const { file } = this.command()
    if (!file) throw new Error('Geminiの公式ツール（Antigravity CLI、agy）が見つかりません。')
    return new Promise((resolve, reject) => {
      const child = execFile(file, args, { cwd: os.tmpdir(), env: childEnv(), windowsHide: true, timeout: 25_000, encoding: 'utf8' }, (error, out, problem) => {
        if (error) reject(new Error(`Geminiから情報を受け取れませんでした。${problem.trim().slice(-300)}`))
        else resolve(out)
      })
      child.stdin?.end()
    })
  }
  async models(): Promise<ModelInfo[]> {
    return (this.#list = groupModels(await this.#read(['models'])))
  }
  /** 深さを付けた、公式ツールでの名前 */
  async #variant(model: string, effort: string): Promise<string> {
    if (effort) return `${model}-${effort}`
    const found = (this.#list ?? await this.models()).find((x) => x.id === model)
    return found?.effort ? `${model}-${found.effort}` : model
  }
  async limits(): Promise<Limit[]> {
    const groups: Json[] = JSON.parse(await this.#read(['usage', '--json'])).command?.data?.groups ?? []
    if (!groups.length) throw new Error('Geminiの利用枠を確認できませんでした。ログインの状態を確かめてください。')
    return groups.flatMap((g) => (g.buckets ?? []).filter((x: Json) => typeof x.remaining_fraction === 'number').map((x: Json) => ({
      label: `${String(g.name).replace(/ models$/i, '').replace(' and ', '・')} ${x.window === 'weekly' ? '1週間' : x.window === '5h' ? '5時間' : x.name}`,
      used: Math.round((1 - x.remaining_fraction) * 1000) / 10, resetsAt: x.reset_time ? Date.parse(x.reset_time) : null,
    })))
  }

  #kill(child: ChildProcess) {
    if (child.exitCode !== null || !child.pid) return
    if (process.platform === 'win32') execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 10_000 }, (error) => { if (error) child.kill() })
    else child.kill('SIGKILL')
  }

  close() {
    for (const child of this.#children) {
      if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 10_000 })
      else child.kill()
    }
  }
}
