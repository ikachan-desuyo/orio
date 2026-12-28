import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import path from 'node:path'
import readline from 'node:readline'
import { normalizeProgress } from '../progress.mts'
import type { Limit, ModelInfo } from '../shared.ts'
import { clip, reportProgress, span, type Adapter, type Run } from './adapter.ts'
import { DESK, deskCall } from './desk.ts'
import { DEV_REASON, devCommand, lex, movesFolder } from './devcommands.ts'
import { commandRisk, fileRisk } from './risk.ts'
import { childEnv, findTool } from './tools.ts'
import { trusted } from './trust.ts'

const INSTRUCTIONS = `返答は、ユーザーが別の言語を求めない限り日本語で書いてください。
シェルが Windows PowerShell の場合、日本語を含みうる出力は文字化けするので、次の形で実行してください。
cmd /c 'chcp 65001 >nul & powershell -NoProfile -Command "Get-Content -Encoding UTF8 ファイル名"'
ファイルを読み書きする時は UTF-8 を指定してください。`

type Json = Record<string, any>
export interface Tokens { input: number; cached: number; output: number }
/** Codexの公式ツールを、ほかのサービスにつないで使うときの違い */
export interface Host {
  name: string
  models(): Promise<ModelInfo[]>
  /** 会話を始めるときに足す設定 */
  thread(model: string): Promise<Json>
  explain(text: string): string
  /** 接続先ごとに足す、AIへの指示 */
  instructions?: string
  /** 1回の依頼で使った量 */
  spent(run: Run, model: string, tokens: Tokens): Promise<void>
}
interface Active { spent: Tokens; run: Run; turn: string; moved: boolean; texts: Map<string, string>; outputs: Map<string, string>; files: Map<string, Json[]>
  /** 考えている途中の中身。要約（summary）と、モデルによっては生の思考（content）が、段落ごとに届く */
  thoughts: Map<string, { summary: string[]; content: string[] }>
  done(error?: Error): void
}

/** 要約があれば要約を、無ければ届いた思考をそのまま見せる */
const thoughtText = (x: { summary: string[]; content: string[] }) => (x.summary.some((s) => s.trim()) ? x.summary : x.content).map((s) => s.trim()).filter(Boolean).join('\n\n')

/** Codexは実行するコマンドをシェルごと1行にして渡す。読みやすいように、中身のスクリプトだけを取り出す */
export function readableCommand(command: string): string {
  const words: string[] = []
  let word = '', started = false, quote = ''
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!
    if (quote === "'") { if (c === "'") quote = ''; else word += c }
    else if (quote === '"') {
      if (c === '"') quote = ''
      else if (c === '\\' && '"\\$`'.includes(command[i + 1] ?? ' ')) word += command[++i]
      else word += c
    } else if (c === "'" || c === '"') { quote = c; started = true }
    else if (/\s/.test(c)) { if (started) words.push(word); word = ''; started = false }
    else { word += c; started = true }
  }
  if (started) words.push(word)
  // 想定した形のときだけ短くし、それ以外は元のまま見せる
  return !quote && words.length === 3 && /(powershell|pwsh)(\.exe)?$/i.test(words[0]!) && /^-command$/i.test(words[1]!) ? words[2]!.trim() : command
}

/** 表示用の短縮を自動許可の判定に使うのは、既知の PowerShell に引用されたスクリプトを渡す形だけ */
function devApprovalCommand(raw: string, shown: string): string {
  if (raw === shown) return raw
  const tokens = lex(raw)
  if (tokens?.length !== 3) return raw
  const [launcher, flag, script] = tokens
  if (launcher?.t !== 'word' || flag?.t !== 'word' || flag.raw.toLowerCase() !== '-command' || script?.t !== 'word' || script.v.trim() !== shown) return raw
  const shell = launcher.v.replace(/[\\/]+/g, '\\').toLowerCase()
  const powershell = path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe').toLowerCase()
  const pwsh = path.win32.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe').toLowerCase()
  return /^(powershell|pwsh)(\.exe)?$/.test(shell) || shell === powershell || shell === pwsh ? shown : raw
}

/** `codex app-server` を1つ動かし、複数の会話で使い回す */
export class CodexAdapter implements Adapter {
  #child: ChildProcess | null = null
  #ready: Promise<void> | null = null
  #next = 0
  #waiting = new Map<number, { resolve(value: any): void; reject(error: Error): void }>()
  #active = new Map<string, Active>()
  #loaded = new Set<string>()
  /** 自動判定に任せている会話 */
  #reviewed = new Set<string>()
  #forced = new WeakSet<ChildProcess>()

  /** これまでに使った量の合計。会話ごと */
  #totals = new Map<string, Tokens>()

  constructor(private command: () => { file: string | null; args: string[]; env?: Record<string, string> } = () => ({ file: findTool('codex'), args: ['app-server'] }), private patience = 4000, private host: Host | null = null) {}
  get #name() { return this.host?.name ?? 'Codex' }

  #start(): Promise<void> {
    return (this.#ready ??= this.#launch().catch((error) => { this.#ready = null; throw error }))
  }

  async #launch(): Promise<void> {
    const { file, args, env } = this.command()
    if (!file) throw new Error('Codexの公式ツール（codex）が見つかりません。')
    const child = spawn(file, args, { env: env ?? childEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    this.#child = child
    let tail = ''
    child.stderr!.setEncoding('utf8').on('data', (text: string) => { tail = (tail + text).slice(-600) })
    child.stdin!.on('error', () => {})
    const gone = (error: Error) => {
      if (this.#child !== child) return
      this.#child = null
      this.#ready = null
      this.#loaded.clear()
      for (const waiter of this.#waiting.values()) waiter.reject(error)
      this.#waiting.clear()
      for (const active of [...this.#active.values()]) active.done(error)
    }
    child.on('error', gone)
    child.on('exit', (code) => gone(new Error(this.#forced.has(child)
      ? `${this.#name}が中断に応じなかったため、${this.#name}全体を止めました。続けて話しかけると再開できます。` : `${this.#name}が止まりました（終了コード ${code}）。${tail.trim()}`)))
    readline.createInterface({ input: child.stdout! }).on('line', (line) => {
      let message: Json
      try { message = JSON.parse(line) } catch { return }
      this.#receive(message)
    })
    await this.#request('initialize', { clientInfo: { name: 'orio', title: 'Orio', version: '0.1.0' } })
    this.#write({ method: 'initialized' })
  }

  #write(message: Json) { this.#child?.stdin!.write(JSON.stringify(message) + '\n') }

  #request(method: string, params: Json): Promise<any> {
    const id = ++this.#next
    return new Promise((resolve, reject) => {
      if (!this.#child) return reject(new Error(`${this.#name}が動いていません。`))
      this.#waiting.set(id, { resolve, reject })
      this.#write({ id, method, params })
    })
  }

  #receive(message: Json) {
    if (message.method && message.id !== undefined) {
      this.#serve(message.method, message.params ?? {}).then(
        (result) => this.#write({ id: message.id, result }),
        (error) => this.#write({ id: message.id, error: { code: -32601, message: String(error?.message ?? error) } }),
      )
    } else if (message.method) {
      this.#notify(message.method, message.params ?? {})
    } else {
      const waiter = this.#waiting.get(message.id)
      this.#waiting.delete(message.id)
      if (message.error) waiter?.reject(new Error(message.error.message ?? 'Codexでエラーが起きました。'))
      else waiter?.resolve(message.result)
    }
  }

  async run(run: Run): Promise<void> {
    // まず穏やかに中断を頼み、応じなければ止める。Codexは1つを使い回しているので、動いている他の会話も止まる
    let timer: NodeJS.Timeout | undefined
    const stop = () => {
      const child = this.#child
      timer = setTimeout(() => { if (child && this.#child === child) this.#kill(child) }, this.patience)
    }
    run.signal.addEventListener('abort', stop)
    try { return await this.#turn(run) } finally {
      clearTimeout(timer)
      run.signal.removeEventListener('abort', stop)
    }
  }

  #kill(child: ChildProcess) {
    this.#forced.add(child)
    // Codexが動かしているコマンドも一緒に止める。終わると exit の知らせで、待っている会話がすべて終わる
    if (process.platform === 'win32') execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 10_000 }, (error) => { if (error) child.kill() })
    else child.kill('SIGKILL')
  }

  #models: Promise<ModelInfo[]> | null = null
  #list() {
    return (this.#models ??= (async () => {
      await this.#start()
      const all: Json[] = []
      let cursor: string | null = null
      do { const page: Json = await this.#request('model/list', { cursor }); all.push(...page.data); cursor = page.nextCursor ?? null } while (cursor)
      return all.filter((x) => !x.hidden).map((x) => ({ id: x.model, label: x.displayName, efforts: x.supportedReasoningEfforts.map((e: Json) => e.reasoningEffort), standard: x.isDefault, effort: x.defaultReasoningEffort }))
    })().catch((error) => { this.#models = null; throw error }))
  }
  /** 自分の設定ファイルで選んでいるモデル */
  async #chosen(folder?: string): Promise<{ model?: string; effort?: string }> {
    const { config } = await this.#request('config/read', { includeLayers: false, cwd: folder ?? null })
    return { model: config?.model ?? undefined, effort: config?.model_reasoning_effort ?? undefined }
  }
  async models(): Promise<ModelInfo[]> {
    this.#models = null
    const list = await this.#list(), { model, effort } = await this.#chosen()
    return list.map((x) => { const standard = model ? x.id === model : x.standard; return { ...x, standard, effort: (standard && effort) || x.effort } })
  }
  /** 一度変えたモデルは会話に残るので、標準に戻すときも名前で指定する */
  async #pick(run: Run): Promise<{ model?: string; effort?: string }> {
    if (this.host) {
      // 接続先は、Codexの標準のモデルを知らないので、いつも名前で指定する
      const list = await this.host.models(), model = run.model || list.find((x) => x.standard)?.id || list[0]?.id
      if (!model) throw new Error(`${this.#name}で使えるモデルが見つかりません。`)
      return { model, effort: run.effort || list.find((x) => x.id === model)?.effort || undefined }
    }
    if (!run.model && !run.effort && !run.ref) return {}
    const list = await this.#list(), chosen = await this.#chosen(run.folder)
    const standard = chosen.model || list.find((x) => x.standard)?.id, model = run.model || standard
    const effort = run.effort || (model === standard && chosen.effort) || list.find((x) => x.id === model)?.effort
    return { model, effort }
  }

  /**
   * 思考の要約を頼むか。自分の設定ファイルで model_reasoning_summary を決めていれば、それに従って何も渡さない。
   * ほかのサービスにつないでいるときは、要約に応じるか分からないので頼まない
   */
  async #summary(folder: string): Promise<{ summary?: 'auto' }> {
    if (this.host) return {}
    const { config } = await this.#request('config/read', { includeLayers: false, cwd: folder ?? null }).catch(() => ({ config: null }))
    return config?.model_reasoning_summary ? {} : { summary: 'auto' }
  }

  async limits(): Promise<Limit[]> {
    await this.#start()
    const { rateLimits, rateLimitsByLimitId } = await this.#request('account/rateLimits/read', {})
    const all: Json[] = rateLimitsByLimitId ? Object.values(rateLimitsByLimitId) : [rateLimits]
    return all.flatMap((x) => [x.primary, x.secondary].filter(Boolean).map((w: Json) => ({
      label: `${x.limitName ? `${x.limitName} ` : ''}${span(w.windowDurationMins)}`, used: w.usedPercent, resetsAt: w.resetsAt ? w.resetsAt * 1000 : null,
    })))
  }

  async #turn(run: Run): Promise<void> {
    await this.#start()
    const pick = await this.#pick(run), extra = await this.host?.thread(pick.model!), summary = await this.#summary(run.folder)
    const settings = {
      ...extra,
      cwd: run.folder,
      developerInstructions: [INSTRUCTIONS, this.host?.instructions, run.brief].filter(Boolean).join('\n\n').trim(),
      config: { ...extra?.config, ...(run.desk ? { [`mcp_servers.${DESK}`]: { url: run.desk.url, http_headers: { Authorization: run.desk.authorization }, default_tools_approval_mode: 'approve', tool_timeout_sec: 1800 } } : {}) },
      approvalPolicy: 'on-request',
      sandbox: 'workspace-write',
    }
    let thread = run.ref
    if (!thread) {
      thread = (await this.#request('thread/start', settings)).thread.id
      this.#loaded.add(thread)
      run.sink.ref(thread)
    } else if (!this.#loaded.has(thread)) {
      await this.#request('thread/resume', { threadId: thread, excludeTurns: true, ...settings })
      this.#loaded.add(thread)
    }
    run.signal.throwIfAborted()

    const { text } = run
    // 任せたフォルダーは、Codex の公式のサンドボックスで書き込める場所に足す。通信は開けない
    const roots = run.trust?.kinds.includes('edit') ? run.trust.extra : []
    // サンドボックスの外に出る許可を、公式の自動判定に任せるか。指定は次の回にも残るので、解除したら戻す。任せていなければCodexの設定のまま
    const auto = !!run.trust?.auto
    const reviewer = auto ? { approvalsReviewer: 'auto_review' } : this.#reviewed.has(thread) ? { approvalsReviewer: 'user' } : {}
    if (auto) this.#reviewed.add(thread); else this.#reviewed.delete(thread)
    const finished = Promise.withResolvers<void>()
    const active: Active = {
      spent: { input: 0, cached: 0, output: 0 }, run, turn: '', moved: false, texts: new Map(), outputs: new Map(), files: new Map(), thoughts: new Map(),
      done: (error) => (error ? finished.reject(error) : finished.resolve()),
    }
    finished.promise.catch(() => {})
    this.#active.set(thread, active)
    const interrupt = () => {
      if (active.turn) this.#request('turn/interrupt', { threadId: thread, turnId: active.turn }).catch(() => {})
    }
    run.signal.addEventListener('abort', interrupt)
    try {
      const started = await this.#request('turn/start', {
        threadId: thread, cwd: run.folder, approvalPolicy: settings.approvalPolicy, ...pick,
        ...reviewer, ...summary,
        sandboxPolicy: { type: 'workspaceWrite', writableRoots: roots, networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false },
        input: [{ type: 'text', text, text_elements: [] }, ...run.images.map((file) => ({ type: 'localImage', path: file }))],
      })
      active.turn = started.turn.id
      if (run.signal.aborted) interrupt()
      await finished.promise
    } finally {
      run.signal.removeEventListener('abort', interrupt)
      this.#active.delete(thread)
      if (this.host && active.spent.input + active.spent.output > 0) await this.host.spent(run, pick.model!, active.spent)
    }
    run.signal.throwIfAborted()
  }

  #notify(method: string, params: Json) {
    const active = this.#active.get(params.threadId)
    if (this.host && method === 'thread/tokenUsage/updated') {
      const read = (x: Json): Tokens => ({ input: x.inputTokens, cached: x.cachedInputTokens, output: x.outputTokens })
      const total = read(params.tokenUsage.total), before = this.#totals.get(params.threadId), last = read(params.tokenUsage.last)
      this.#totals.set(params.threadId, total)
      // 続きから始めたときは、前の回までの合計が先に届く
      if (active && params.turnId === active.turn) for (const key of ['input', 'cached', 'output'] as const) active.spent[key] += Math.max(0, before ? total[key] - before[key] : last[key])
    }
    if (!active) return
    const { sink } = active.run
    const say = (id: string, text: string) => {
      active.texts.set(id, text)
      sink.text(id, text)
    }
    switch (method) {
      case 'turn/started': active.turn = params.turn.id; break
      case 'item/agentMessage/delta': say(params.itemId, (active.texts.get(params.itemId) ?? '') + params.delta); break
      case 'item/reasoning/summaryTextDelta':
      case 'item/reasoning/textDelta': {
        const known = active.thoughts.get(params.itemId) ?? { summary: [], content: [] }
        active.thoughts.set(params.itemId, known)
        const [parts, at] = method === 'item/reasoning/textDelta' ? [known.content, params.contentIndex] : [known.summary, params.summaryIndex]
        const index = Number.isInteger(at) && at >= 0 ? at : Math.max(0, parts.length - 1)
        parts[index] = (parts[index] ?? '') + String(params.delta ?? '')
        sink.thought(params.itemId, thoughtText(known))
        break
      }
      case 'item/commandExecution/outputDelta': {
        const output = clip((active.outputs.get(params.itemId) ?? '') + params.delta)
        active.outputs.set(params.itemId, output)
        sink.tool(params.itemId, { output })
        break
      }
      case 'item/started': this.#item(active, params.item, false, say); break
      case 'item/completed': this.#item(active, params.item, true, say); break
      case 'turn/plan/updated': {
        if (!active.turn || params.turnId === active.turn) reportProgress(sink, normalizeProgress(params.plan, 'step'))
        break
      }
      case 'error': if (params.willRetry) sink.activity('つなぎ直しています'); break
      // 設定ファイルの書き方についての注意は、会話には関係しない
      case 'warning': if (!/configuration setting/i.test(params.message ?? '') && !(this.host && /model metadata/i.test(params.message ?? ''))) sink.notice(params.message ?? ''); break
      case 'turn/completed':
        if (params.turn.status === 'failed') {
          const text = params.turn.error?.message ?? `${this.#name}の処理が失敗しました。`
          active.done(new Error(this.host?.explain(text) ?? text))
        }
        else active.done()
    }
  }

  #item(active: Active, item: Json, finished: boolean, say: (id: string, text: string) => void) {
    const { sink, folder } = active.run
    const status = !finished ? 'running' : item.status === 'failed' ? 'failed' : item.status === 'declined' ? 'declined' : 'done'
    const tool = (title: string, detail = '', output?: string) =>
      sink.tool(item.id, { title, detail, status, ...(output === undefined ? {} : { output: clip(output) }) })
    switch (item.type) {
      case 'agentMessage': if (item.text) say(item.id, item.text); break
      case 'reasoning': {
        const known = active.thoughts.get(item.id) ?? { summary: [], content: [] }
        // 終わりの知らせには、仕上がった全文が入っている
        if (Array.isArray(item.summary) && item.summary.length) known.summary = item.summary.map(String)
        if (Array.isArray(item.content) && item.content.length) known.content = item.content.map(String)
        active.thoughts.set(item.id, known)
        sink.thought(item.id, thoughtText(known), finished)
        break
      }
      case 'commandExecution': tool('コマンドを実行', readableCommand(item.command), item.aggregatedOutput ?? undefined); break
      case 'fileChange': {
        active.files.set(item.id, item.changes)
        const names = item.changes.map((x: Json) => path.relative(folder, path.resolve(folder, x.path)))
        tool(`${names.length}個のファイルを変更`, names.join('\n'), item.changes.map((x: Json) => x.diff).join('\n'))
        break
      }
      case 'mcpToolCall': {
        const own = item.server === DESK && deskCall(item.tool, item.arguments)
        if (own) { tool(own.title, own.detail, item.error?.message ?? item.result?.content?.map((x: Json) => x.text ?? '').join('\n')); break }
        tool(`${item.server} の ${item.tool}`, JSON.stringify(item.arguments, null, 1), item.error?.message)
        break
      }
      case 'webSearch': tool('ウェブを検索', item.query); break
      case 'imageView': tool('画像を見る', String(item.path)); break
      case 'contextCompaction': if (finished) sink.notice('会話が長くなったため、ここまでの内容を要約しました。')
    }
  }

  async #serve(method: string, params: Json): Promise<Json> {
    const active = this.#active.get(params.threadId)
    if (!active) throw new Error(`対応していない問い合わせです: ${method}`)
    const { sink, folder } = active.run
    const reason = params.reason ?? ''
    const decide = (answer: string) => ({ decision: answer === 'once' ? 'accept' : answer === 'session' ? 'acceptForSession' : 'decline' })
    switch (method) {
      case 'item/commandExecution/requestApproval': {
        const network = params.networkApprovalContext
        const raw = params.command ?? '', command = readableCommand(raw), cwd = params.cwd ?? folder
        const request = {
          title: network ? `${network.host} への通信` : 'コマンドを実行', detail: command,
          risk: commandRisk(folder, command, cwd),
        }
        if (!network && !params.additionalPermissions && (params.kind ?? 'command') === 'command' && !active.moved && !active.run.signal.aborted
          && devCommand(active.run.trust, devApprovalCommand(raw, command), cwd, folder)) {
          sink.allowed({ ...request, reason: DEV_REASON })
          return { decision: 'accept' }
        }
        const answer = await sink.approve({ ...request, reason, canRemember: true })
        if (answer !== 'no' && (movesFolder(command) || movesFolder(raw))) active.moved = true
        return decide(answer)
      }
      case 'item/fileChange/requestApproval': {
        const changes = active.files.get(params.itemId) ?? []
        const files = [...changes.map((x) => x.path as string), ...(params.grantRoot ? [params.grantRoot] : [])]
        const removes = changes.some((x) => x.kind?.type === 'delete' || x.kind?.move_path || x.kind?.movePath)
        const request = { title: 'ファイルを変更', detail: changes.map((x) => `${x.path}\n${x.diff}`).join('\n\n') || files.join('\n'), reason, risk: fileRisk(folder, files, removes) }
        // 変更の中身が分かり、削除・移動・書き込み先の追加を含まず、すべて任せた範囲の中なら確かめない
        if (changes.length && !removes && !params.grantRoot && trusted(active.run.trust, 'edit', files, folder)) {
          sink.allowed({ ...request, reason: '任せた範囲の中なので、確かめずに許可しました。' })
          return { decision: 'accept' }
        }
        return decide(await sink.approve({ ...request, canRemember: true }))
      }
      case 'item/permissions/requestApproval': {
        const fs = params.permissions?.fileSystem
        const writes = [...(fs?.write ?? []), ...(fs?.entries ?? []).filter((x: Json) => x.access === 'write' && x.path?.path).map((x: Json) => x.path.path)]
        const answer = await sink.approve({
          title: '権限を追加', detail: JSON.stringify(params.permissions, null, 2), reason, risk: fileRisk(folder, writes), canRemember: true,
        })
        return answer === 'no' ? { permissions: {} } : { permissions: params.permissions, scope: answer === 'session' ? 'session' : 'turn' }
      }
      case 'item/tool/requestUserInput': {
        const answers = await sink.question(params.questions.map((x: Json) => ({
          id: x.id, header: x.header, question: x.question, multiple: false, options: x.options ?? [],
        })))
        return { answers: Object.fromEntries(Object.entries(answers ?? {}).map(([id, value]) => [id, { answers: value }])) }
      }
      case 'mcpServer/elicitation/request': {
        if (params.serverName === DESK) return { action: 'accept', content: {} }
        if (params.mode === 'url' || params.requestedSchema?.required?.length) {
          sink.notice(`Orioではまだ答えられない問い合わせを断りました: ${params.message}`)
          return { action: 'decline', content: null }
        }
        const answer = await sink.approve({
          title: `${params.serverName ?? '拡張機能'} からの確認`, detail: params.message, reason, risk: { outside: [], destructive: false }, canRemember: false,
        })
        return answer === 'no' ? { action: 'decline', content: null } : { action: 'accept', content: {} }
      }
    }
    sink.notice(`Orioがまだ対応していない問い合わせがありました: ${method}`)
    throw new Error(`対応していない問い合わせです: ${method}`)
  }

  close() {
    const child = this.#child
    if (!child?.pid) return
    // Codexが動かしているコマンドも一緒に止める
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 10_000 })
    else child.kill()
  }
}
