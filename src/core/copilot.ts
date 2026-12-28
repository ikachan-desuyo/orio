import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import fs from 'node:fs/promises'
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
const CHANGES = new Set(['edit', 'delete', 'move'])
/** 計画の段階でも通してよい、状態を変えない種類 */
const LOOKS = new Set(['read', 'search', 'fetch', 'think'])
/** 計画の段階で、公式ツールの側でも禁じる道具。拒否の規則は、ほかのどの許可より優先される */
const PLAN_DENY = ['write', 'shell', 'memory']
const LOGIN = 'Copilotにログインしていません。設定の「サービス連携」からログインしてから、もう一度試してください。'

const plainPath = (file: string) => file.replace(/^\/(?=[a-z]:)/i, '')
const inputOf = (call: Json): Json => call.rawInput ?? {}
const fileOf = (call: Json): string => {
  const input = inputOf(call)
  return plainPath(String(input.path ?? input.file_path ?? input.filePath ?? call.locations?.[0]?.path ?? call.content?.find?.((x: Json) => x?.type === 'diff')?.path ?? ''))
}
/** Orioの道具を呼ぶもの。名前は「orio-道具」の形で届く。知っている道具の名前のときだけ認める */
const ownTool = (call: Json) => {
  const input = inputOf(call)
  const name = new RegExp(`^${DESK}[-/_:](\\w+)$`).exec(String(call.title ?? ''))?.[1] ?? (input.server === DESK || input.serverName === DESK ? String(input.tool ?? input.toolName ?? '') : '')
  return name ? deskCall(name, input.arguments ?? input) : null
}
const isOwn = (call: Json) => !!ownTool(call)

/** 公式の決まり（ACP）の道具の知らせを、確認の画面に出す形にする */
export function describeCall(folder: string, call: Json): { title: string; detail: string; risk: Risk } {
  const input = inputOf(call)
  const own = ownTool(call)
  if (own) return { ...own, risk: { outside: [], destructive: false } }
  const file = fileOf(call)
  const short = file ? path.relative(folder, path.resolve(folder, file)) || '.' : ''
  const risk = file ? fileRisk(folder, [file], call.kind === 'delete') : { outside: [], destructive: false }
  const command = String(input.command ?? input.commandLine ?? input.cmd ?? '')
  if (call.kind === 'execute' || command) {
    const text = command || String(call.title ?? '')
    return { title: 'コマンドを実行', detail: text, risk: commandRisk(folder, text, input.cwd ? path.resolve(folder, plainPath(String(input.cwd))) : folder) }
  }
  if (call.kind === 'read') return { title: `${short || call.title || 'ファイル'} を読む`, detail: '', risk }
  if (call.kind === 'delete') return { title: `${short || call.title} を削除`, detail: '', risk }
  if (CHANGES.has(call.kind)) {
    const diff = (call.content ?? []).find((x: Json) => x?.type === 'diff')
    const mark = (text: unknown, sign: string) => (text ? String(text).split('\n').map((x) => `${sign} ${x}`).join('\n') : '')
    return { title: `${short || call.title} を変更`, detail: diff ? [mark(diff.oldText, '-'), mark(diff.newText, '+')].filter(Boolean).join('\n') : String(input.content ?? input.new_str ?? ''), risk }
  }
  if (call.kind === 'search') return { title: '検索', detail: String(input.pattern ?? input.query ?? call.title ?? ''), risk }
  if (call.kind === 'fetch') return { title: 'ウェブを見る', detail: String(input.url ?? input.query ?? call.title ?? ''), risk }
  return { title: String(call.title ?? '道具を使う'), detail: Object.keys(input).length ? JSON.stringify(input, null, 1) : '', risk }
}

/** 公式の一覧から、モデルと深さを読み取る。モデルは models か、configOptions の model の選択肢から */
export function readModels(result: Json): { list: ModelInfo[]; current: string } {
  const options: Json[] = Array.isArray(result?.configOptions) ? result.configOptions : []
  const pick = (re: RegExp) => options.find((x) => x?.type === 'select' && (re.test(String(x.category ?? '')) || re.test(String(x.id ?? ''))))
  const level = pick(/thought|effort|reasoning/i)
  const efforts = (level?.options ?? []).map((x: Json) => String(x.value)).filter((x: string) => x && x !== 'default')
  const byConfig = pick(/^model$/i)
  const raw: Json[] = result?.models?.availableModels ?? (byConfig?.options ?? []).map((x: Json) => ({ modelId: x.value, name: x.name, description: x.description }))
  const current = String(result?.models?.currentModelId ?? byConfig?.currentValue ?? '')
  const list = raw.filter((x) => x?.modelId && x.modelId !== 'auto').map((x) => ({
    id: String(x.modelId), label: String(x.name ?? x.modelId), efforts, effort: level?.currentValue && level.currentValue !== 'default' ? String(level.currentValue) : '',
    standard: false, ...(x.description ? { detail: String(x.description) } : {}),
  }))
  return { list, current }
}

/** GitHub Copilot CLI を、外のアプリから動かすための公式の決まり（ACP、copilot --acp）で使う。1回の依頼ごとに1つ動かす */
export class CopilotAdapter implements Adapter {
  #children = new Set<ChildProcess>()
  #list: ModelInfo[] = []
  #standard = ''
  /** 最後に会話を始められたか。ログインの様子の手がかりにする。公式に状態だけを確かめる方法がないため */
  seen: { ok: boolean; at: number } | null = null

  constructor(private command = () => ({ file: findTool('copilot'), args: [] as string[] }), private patience = 4000) {}

  async run(run: Run): Promise<{ plan: string | null }> {
    const { sink, folder, signal, stage } = run
    const { file, args } = this.command()
    if (!file) throw new Error('GitHub Copilot CLI（copilot）が見つかりません。設定の「サービス連携」で入れ方を確かめてください。')
    const images = await Promise.all(run.images.map(async (x) => ({ type: 'image', mimeType: MIME[path.extname(x)], data: (await fs.readFile(x)).toString('base64') })))
    signal.throwIfAborted()

    const trust = stage === 'plan' ? null : run.trust
    const extra = trust && (trust.kinds.includes('read') || trust.kinds.includes('edit')) ? trust.extra.map((x) => `--add-dir=${x}`) : []
    // 計画の段階では、書き込み・コマンド・記憶を公式ツールの側でも禁じる。一括許可の指定は使わない
    const guard = stage === 'plan' ? PLAN_DENY.map((x) => `--deny-tool=${x}`) : []
    const pickModel = run.model ? [`--model=${run.model}`] : []
    const pickEffort = run.effort ? [`--reasoning-effort=${run.effort}`] : []
    const child = spawn(file, [...args, '--acp', '--stdio', ...guard, ...extra, ...pickModel, ...pickEffort], { cwd: folder, env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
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
    child.on('exit', (code) => ended(new Error(`Copilotが止まりました（終了コード ${code}）。${tail.trim()}`)))
    const request = (method: string, params: Json) => new Promise<any>((resolve, reject) => {
      if (gone) return reject(gone)
      waiting.set(++next, { resolve, reject })
      write({ id: next, method, params })
    })

    let session = '', talking = false, last = '', part = 0, broke = ''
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
      // 道具のあとの文章は、別のまとまりとして出す
      part++
      if (stage === 'plan' && (CHANGES.has(call.kind) || call.kind === 'execute') && call.status === 'completed' && !broke && !isOwn(call)) {
        broke = `計画の段階なのに、Copilotが状態を変える操作（${describeCall(folder, call).title}）を終えたため止めました。左の「変更」で、変わっていないか確かめてください。`
        cancel()
      }
      const { title, detail } = describeCall(folder, call)
      const output = typeof call.rawOutput === 'string' ? call.rawOutput : call.rawOutput ? JSON.stringify(call.rawOutput) : (call.content ?? []).filter((x: Json) => x?.type === 'content' && x.content?.type === 'text').map((x: Json) => x.content.text).join('\n')
      sink.tool(call.toolCallId, {
        title, detail, output: clip(String(output ?? '')),
        status: call.status === 'completed' ? 'done' : call.status === 'failed' ? (/denied|rejected|declined/i.test(String(output)) ? 'declined' : 'failed') : 'running',
      })
      sink.activity(title)
    }
    const update = (x: Json) => {
      if (x.sessionUpdate === 'current_mode_update' || x.sessionUpdate === 'config_option_update') return
      // 続きから始めるときに、前の会話が送り直される
      if (!talking) return
      if (x.sessionUpdate === 'agent_message_chunk' && x.content?.type === 'text') {
        thought = null
        const key = x.messageId ?? `p${part}`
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
      // 計画の段階では、読む・調べる以外は通さない（Orioの道具は、Orioの側で段階を見て断る）
      if (stage === 'plan' && !isOwn(call) && !LOOKS.has(call.kind)) return no()
      const once = choose('allow_once'), always = choose('allow_always')
      if (!once && !always) return no()
      if (isOwn(call)) return { outcome: { outcome: 'selected', optionId: (once ?? always)!.optionId } }
      const kind = call.kind === 'read' || call.kind === 'search' ? 'read' : call.kind === 'edit' ? 'edit' : null
      const places = [...new Set([...(call.locations ?? []).map((x: Json) => plainPath(String(x?.path ?? ''))), fileOf(call)].filter(Boolean))]
      if (kind && once && trusted(trust, kind, places, folder)) {
        sink.allowed({ ...describeCall(folder, call), reason: '任せた範囲の中なので、確かめずに許可しました。' })
        return { outcome: { outcome: 'selected', optionId: once.optionId } }
      }
      // コマンドは、道具が渡した文面と場所だけで、普段の開発コマンドとGit管理の形かを確かめる
      const input = inputOf(call)
      const command = input.command ?? input.commandLine ?? input.cmd
      if (call.kind === 'execute' && command !== undefined && once && !moved && devCommand(trust, command, input.cwd ? path.resolve(folder, plainPath(String(input.cwd))) : folder, folder)) {
        sink.allowed({ ...describeCall(folder, call), reason: DEV_REASON })
        return { outcome: { outcome: 'selected', optionId: once.optionId } }
      }
      const answer = await sink.approve({ ...describeCall(folder, call), reason: '', canRemember: !!always && !!once })
      if (answer === 'no' || signal.aborted) return no()
      // 続けて使うシェルの場所が動いたかもしれないので、この実行の間は、コマンドを自動では許可しない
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
        const text = String(message.error?.message ?? '')
        if (message.error) waiter?.reject(new Error(message.error.code === -32000 || /auth|log ?in|sign ?in/i.test(text) ? LOGIN : text || 'Copilotでエラーが起きました。'))
        else waiter?.resolve(message.result)
      }
    })

    let timer: NodeJS.Timeout | undefined
    const stop = () => { cancel(); timer = setTimeout(() => this.#kill(child), this.patience) }
    signal.addEventListener('abort', stop)
    try {
      // 人が操作する画面であることを伝える。確認の画面を出せない自動処理として扱われないようにする
      const hello = await request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, _meta: { 'github.com/copilot': { interactive: true } } }, clientInfo: { name: 'orio', version: '0.1.0' } })
      const mcpServers = run.desk && hello?.agentCapabilities?.mcpCapabilities?.http ? [{ type: 'http', name: DESK, url: run.desk.url, headers: [{ name: 'Authorization', value: run.desk.authorization }] }] : []
      let opened: Json
      if (run.ref) {
        if (!hello?.agentCapabilities?.loadSession) throw new Error('このCopilotは、前の会話の続きに対応していません。新しいタスクで始めてください。')
        opened = await request('session/load', { sessionId: run.ref, cwd: folder, mcpServers }) ?? {}
        session = run.ref
      } else {
        opened = await request('session/new', { cwd: folder, mcpServers })
        session = String(opened.sessionId)
        sink.ref(session)
      }
      this.seen = { ok: true, at: Date.now() }
      const found = readModels(opened)
      if (found.list.length) this.#list = found.list
      if (!run.model && !run.ref && found.current) this.#standard = found.current
      // 前の会話で別のモデルを選んでいたら、標準に戻す
      const want = run.model || (run.picked ? this.#standard : '')
      if (want && found.current && want !== found.current && this.#list.some((x) => x.id === want)) await request('session/set_model', { sessionId: session, modelId: want })
      await this.#mode(request, session, opened, stage === 'plan')
      signal.throwIfAborted()
      talking = true
      const body = stage === 'plan' ? PLAN_PROMPT + run.text : stage === 'execute' ? GO_AHEAD : run.text || '画像を見てください。'
      const { stopReason } = await request('session/prompt', { sessionId: session, prompt: [...images, { type: 'text', text: run.ref ? `${run.remind ? `${run.remind}\n\n` : ''}${body}` : `${INSTRUCTIONS}${run.brief && `${run.brief}\n\n`}${body}` }] })
      signal.throwIfAborted()
      if (broke) throw new Error(broke)
      if (stopReason === 'refusal') sink.notice('Copilotが、この依頼への対応を断りました。')
      else if (stopReason === 'max_tokens' || stopReason === 'max_turn_requests') sink.notice('長くなったため、Copilotが途中で止まりました。続けて話しかけると再開できます。')
    } catch (error) {
      if ((error as Error).message === LOGIN) this.seen = { ok: false, at: Date.now() }
      signal.throwIfAborted()
      throw broke ? new Error(broke) : error
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
      child.stdin.end()
      if (child.exitCode === null) { const late = setTimeout(() => this.#kill(child), 3000); child.on('exit', () => clearTimeout(late)) }
    }
    if (stage !== 'plan' || !last) return { plan: null }
    // 印が無い返答は、変更を伴うか分からないので計画として扱い、了承なしには進めない
    const reply = stripMark(texts.get(last)!.trimStart())
    if (reply.kind === 'answer') return { plan: null }
    sink.removeText(last)
    return { plan: reply.text }
  }

  /** 計画の段階は公式の plan に、それ以外は確認を出す普通の進め方にする。自動で進める autopilot は使わない */
  async #mode(request: (method: string, params: Json) => Promise<any>, session: string, opened: Json, plan: boolean) {
    const modes: Json[] = opened?.modes?.availableModes ?? []
    if (!modes.length) return
    const current = String(opened.modes.currentModeId ?? '')
    const text = (x: Json) => `${x.id} ${x.name ?? ''}`
    const wanted = plan
      ? modes.find((x) => /plan/i.test(text(x)))
      : modes.find((x) => x.id === current && !/plan|autopilot|allow.?all|yolo/i.test(text(x))) ?? modes.find((x) => !/plan|autopilot|allow.?all|yolo/i.test(text(x)))
    if (!wanted) {
      if (!plan) throw new Error('Copilotで、確認を出しながら進める進め方を選べませんでした。')
      return
    }
    if (wanted.id !== current) await request('session/set_mode', { sessionId: session, modeId: wanted.id })
  }

  /** 公式に一覧だけを取り出す方法がないので、会話を始めたときに届いたものを使う */
  async models(): Promise<ModelInfo[]> {
    return this.#list.map((x) => ({ ...x, standard: x.id === this.#standard }))
  }
  async limits(): Promise<Limit[]> {
    throw new Error('Copilotの利用枠は、公式ツールからOrioへ読み取る方法がないため表示できません。ターミナルの copilot で /usage を使って確かめてください。')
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
