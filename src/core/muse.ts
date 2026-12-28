import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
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
const INSTRUCTIONS = '返答は、ユーザーが別の言語を求めない限り日本語で書いてください。\n\n'
const LOGIN = 'Muse Codeにログインしていません。設定の「サービス連携」からログインしてから、もう一度試してください。'
const MISSING = 'Muse Code（muse）が見つかりません。設定の「サービス連携」で入れ方を確かめてください。'

/** 命令ごとの番号。公式の決まりで、時刻の入った UUIDv7 が求められる */
export function uuid7(): string {
  const bytes = crypto.randomBytes(16)
  const now = BigInt(Date.now())
  for (let i = 0; i < 6; i++) bytes[i] = Number((now >> BigInt(8 * (5 - i))) & 0xffn)
  bytes[6] = (bytes[6]! & 0x0f) | 0x70
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** 公式の一覧から、許可の種類を表す行を探す。決まった形が分からないので、名前と説明の両方を見る */
function profiles(result: unknown): { id: string; text: string }[] {
  const found: { id: string; text: string }[] = []
  const walk = (x: unknown) => {
    if (Array.isArray(x)) return x.forEach(walk)
    if (!x || typeof x !== 'object') return
    const row = x as Json
    const id = row.profileId ?? row.id
    if (typeof id === 'string') found.push({ id, text: `${id} ${row.label ?? ''} ${row.displayLabel ?? ''} ${row.name ?? ''} ${row.title ?? ''}` })
    for (const value of Object.values(row)) if (value && typeof value === 'object') walk(value)
  }
  walk(result)
  return found
}
/** 計画の段階は読み取り専用、それ以外は毎回たずねるもの。AIの自動判定（Auto-review）や無制限のものは選ばない */
export const pickProfile = (rows: { id: string; text: string }[], plan: boolean) =>
  plan ? rows.find((x) => /read[\s_-]?only/i.test(x.text)) : rows.find((x) => /\bask\b|ask[\s_-]?me/i.test(x.text) && !/auto|unrestricted|read[\s_-]?only/i.test(x.text))

const ownTool = (name: string, args: unknown) => {
  const tool = new RegExp(`^(?:mcp__)?${DESK}[-/_:.]+(\\w+)$`).exec(name)?.[1]
  return tool ? deskCall(tool, (args && typeof args === 'object' ? args : {}) as Json) : null
}
const parse = (text: unknown): Json => { try { const x = JSON.parse(String(text ?? '')); return x && typeof x === 'object' ? x : {} } catch { return {} } }

/** 許可を求められたものを、確認の画面に出す形にする */
export function describeApproval(folder: string, x: Json): { title: string; detail: string; risk: Risk; kind: 'read' | 'edit' | null; places: string[]; own: boolean } {
  const subject: Json = x.subject ?? {}
  const args = parse(x.rawArgs)
  const tool = String(subject.toolName ?? x.toolName ?? '')
  const own = ownTool(tool, args)
  if (own) return { ...own, risk: { outside: [], destructive: false }, kind: null, places: [], own: true }
  if (subject.kind === 'shell') {
    const command = String(subject.command ?? args.command ?? '')
    return { title: 'コマンドを実行', detail: command, risk: commandRisk(folder, command, subject.workspaceRoot ? String(subject.workspaceRoot) : folder), kind: null, places: [], own: false }
  }
  if (subject.kind === 'fileAccess') {
    const file = String(subject.path ?? '')
    const write = subject.access === 'write'
    const short = file ? path.relative(folder, path.resolve(folder, file)) || '.' : 'ファイル'
    const detail = write ? String(args.content ?? args.new_string ?? args.newText ?? '') : ''
    return { title: write ? `${short} を変更` : `${short} を読む`, detail: clip(detail), risk: fileRisk(folder, file ? [path.resolve(folder, file)] : [], /delete|remove/i.test(tool)), kind: write ? (/delete|remove|move|rename/i.test(tool) ? null : 'edit') : 'read', places: file ? [path.resolve(folder, file)] : [], own: false }
  }
  if (subject.kind === 'network') return { title: 'ネットワークにつなぐ', detail: [subject.protocol, subject.host, subject.port].filter(Boolean).join(' '), risk: { outside: [], destructive: false }, kind: null, places: [], own: false }
  // 知らない種類は、そのまま見せて、いつも確かめる
  return { title: tool ? `${tool} を使う` : `${String(subject.kind ?? '操作')}の許可`, detail: clip(String(x.rawArgs ?? JSON.stringify(subject))), risk: { outside: [], destructive: false }, kind: null, places: [], own: false }
}

/** 選択肢から、1回だけ許可・この会話の間は許可・断る を探す。いつまでも残る許可（localPersistent）は使わない */
export function sortChoices(choices: Json[]) {
  const allow = (c: Json) => /allow|approve|accept|grant/i.test(`${c.decision ?? ''} ${c.choiceId}`) && !/reject|deny|block|decline/i.test(`${c.decision ?? ''} ${c.choiceId}`)
  const deny = (c: Json) => /reject|deny|block|decline/i.test(`${c.decision ?? ''} ${c.choiceId}`)
  return {
    once: choices.find((c) => allow(c) && c.scope === 'once'),
    session: choices.find((c) => allow(c) && c.scope === 'session'),
    no: choices.find((c) => deny(c) && c.scope === 'once') ?? choices.find((c) => deny(c) && c.scope !== 'localPersistent'),
  }
}

/** Metaの Muse Code を、公式の決まり（Muse Session Protocol、muse serve）で使う。1回の依頼ごとに1つ動かす */
export class MuseAdapter implements Adapter {
  #children = new Set<ChildProcess>()
  seen: { ok: boolean; at: number } | null = null

  constructor(private command = () => ({ file: findTool('muse'), args: ['serve'] }), private patience = 4000) {}

  /** muse serve を動かし、初めのあいさつを済ませる */
  #open(cwd: string, onNote: (method: string, params: Json) => void) {
    const { file, args } = this.command()
    if (!file) throw new Error(MISSING)
    const child = spawn(file, args, { cwd, env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    this.#children.add(child)
    child.on('exit', () => this.#children.delete(child))
    child.stdin.on('error', () => {})
    let tail = ''
    child.stderr.setEncoding('utf8').on('data', (text: string) => { tail = (tail + text).slice(-600) })
    let next = 0
    const waiting = new Map<number, { resolve(value: any): void; reject(error: Error & { code?: number }): void }>()
    const write = (message: Json) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
    let gone: Error | null = null
    const ended = (error: Error) => { gone ??= error; for (const x of waiting.values()) x.reject(gone); waiting.clear() }
    child.on('error', ended)
    child.on('exit', (code) => ended(new Error(`Muse Codeが止まりました（終了コード ${code}）。${tail.trim()}`)))
    const request = (method: string, params: Json) => new Promise<any>((resolve, reject) => {
      if (gone) return reject(gone)
      waiting.set(++next, { resolve, reject })
      write({ id: next, method, params })
    })
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      let message: Json
      try { message = JSON.parse(line) } catch { return }
      if (message.method) {
        // こちらから受ける依頼は無い。届いたら断る
        if (message.id !== undefined && message.id !== null) write({ id: message.id, error: { code: -32601, message: `not supported: ${message.method}` } })
        else onNote(message.method, message.params ?? {})
        return
      }
      const waiter = waiting.get(message.id)
      waiting.delete(message.id)
      if (message.error) waiter?.reject(Object.assign(new Error(String(message.error.message ?? 'Muse Codeでエラーが起きました。')), { code: message.error.code }))
      else waiter?.resolve(message.result)
    })
    const hello = request('initialize', {
      clientInfo: { name: 'orio', title: 'Orio', version: '0.1.0' },
      // 質問の画面は出せないので、出さないように伝える
      capabilities: { experimentalApi: true, userInputDialogs: false },
    }).then((result) => { write({ method: 'initialized', params: {} }); return result })
    const done = () => {
      child.stdin.end()
      if (child.exitCode === null) { const late = setTimeout(() => this.#kill(child), 3000); child.on('exit', () => clearTimeout(late)) }
    }
    return { child, write, request, hello, done }
  }

  async run(run: Run): Promise<{ plan: string | null }> {
    const { sink, folder, signal, stage } = run
    const plan = stage === 'plan'
    const trust = plan ? null : run.trust
    let session = '', turn = '', talking = false, last = ''
    /** 作業場所を動かすコマンドを許可したあとは、コマンドを自動では許可しない */
    let moved = false
    const texts = new Map<string, string>(), kinds = new Map<string, string>(), tools = new Map<string, Json>(), thoughts = new Map<string, string>()
    let finish: ((x: Json) => void) | null = null
    const finished = new Map<string, Json>()

    const toolPatch = (item: Json) => {
      const title = ownTool(String(item.tool ?? ''), item.args)?.title ?? (item.kind === 'userShell' ? 'コマンドを実行' : String(item.tool ?? item.kind ?? '道具を使う'))
      const args = typeof item.args === 'string' ? item.args : item.args ? JSON.stringify(item.args) : ''
      const status = String(item.status ?? '')
      return { title, detail: clip(String(parse(args).command ?? args)), output: clip(String(item.visibleOutput ?? tools.get(item.itemId)?.output ?? '')), status: status === 'inProgress' ? 'running' as const : /declin|denied|reject|block/i.test(status) ? 'declined' as const : /fail|error|cancel/i.test(status) ? 'failed' as const : 'done' as const }
    }
    const item = (x: Json) => {
      if (!x?.itemId || (x.turnId && turn && x.turnId !== turn)) return
      kinds.set(x.itemId, x.kind)
      if (x.kind === 'agentMessage') {
        if (typeof x.text === 'string') texts.set(x.itemId, x.text)
        last = x.itemId
        const text = (texts.get(x.itemId) ?? '').trimStart()
        sink.text(x.itemId, plan ? stripMark(text).text : text)
      } else if (x.kind === 'reasoning') {
        // 中身の形が公開されていないので、文字の項目が届いたときだけ見せる
        const text = typeof x.text === 'string' ? x.text : typeof x.summary === 'string' ? x.summary : null
        if (text !== null) thoughts.set(x.itemId, text)
        sink.thought(x.itemId, (thoughts.get(x.itemId) ?? '').trimStart(), /complete|done|fail|cancel/i.test(String(x.status ?? '')))
      }
      else if (x.kind === 'toolCall' || x.kind === 'userShell') {
        const patch = toolPatch(x)
        tools.set(x.itemId, { output: patch.output })
        sink.tool(x.itemId, patch)
        sink.activity(patch.title)
      }
    }
    const delta = (x: Json) => {
      if (!talking || !x.itemId) return
      const kind = kinds.get(x.itemId)
      if (kind === 'agentMessage' && (!x.field || x.field === 'text')) {
        texts.set(x.itemId, (texts.get(x.itemId) ?? '') + String(x.delta ?? ''))
        last = x.itemId
        const text = texts.get(x.itemId)!.trimStart()
        sink.text(x.itemId, plan ? stripMark(text).text : text)
      } else if (kind === 'reasoning' && (!x.field || x.field === 'text' || x.field === 'summary')) {
        thoughts.set(x.itemId, (thoughts.get(x.itemId) ?? '') + String(x.delta ?? ''))
        sink.thought(x.itemId, thoughts.get(x.itemId)!.trimStart())
      } else if ((kind === 'toolCall' || kind === 'userShell') && x.field === 'output') {
        const known = tools.get(x.itemId) ?? {}
        known.output = clip(String(known.output ?? '') + String(x.delta ?? ''))
        tools.set(x.itemId, known)
        sink.tool(x.itemId, { output: known.output })
      }
    }

    const { child, write, request, hello, done } = this.#open(folder, (method, params) => {
      if (params.sessionId && session && params.sessionId !== session) return
      if (method === 'turn/completed') {
        if (finish && (!turn || params.turnId === turn)) finish(params)
        else finished.set(String(params.turnId), params)
      } else if (!talking) return
      else if (method === 'item/started' || method === 'item/updated' || method === 'item/completed') item(params.item)
      else if (method === 'item/delta') delta(params)
      else if (method === 'session/todoListChanged') reportProgress(sink, normalizeProgress(params.items, 'text'))
      else if (method === 'approval/requested') void decide(params)
    })
    const decide = async (x: Json) => {
      const choices = sortChoices(x.availableChoices ?? [])
      const send = (choice: Json) => request('approval/decide', { sessionId: x.sessionId ?? session, approvalId: x.approvalId, requirementId: x.currentRequirementId, choiceId: choice.choiceId, commandId: uuid7() }).catch((error: Error) => sink.notice(`Muse Codeに許可の答えを渡せませんでした。${error.message}`))
      const shown = describeApproval(folder, x)
      if (!choices.no) {
        // 断る選択肢が見つからないときは、許可せずに会話ごと止める
        sink.notice('Muse Codeから、断る選択肢のない確認が届いたため、許可せずに止めました。')
        cancel()
        return
      }
      if (plan && !shown.own && shown.kind !== 'read') return void send(choices.no)
      if (shown.own && choices.once) return void send(choices.once)
      if (shown.kind && choices.once && !x.protectedWrite && trusted(trust, shown.kind, shown.places, folder)) {
        sink.allowed({ title: shown.title, detail: shown.detail, risk: shown.risk, reason: '任せた範囲の中なので、確かめずに許可しました。' })
        return void send(choices.once)
      }
      // コマンドは、道具が渡した文面と場所だけで、普段の開発コマンドとGit管理の形かを確かめる
      const subject: Json = x.subject ?? {}
      const args = parse(x.rawArgs)
      const command = subject.kind === 'shell' ? subject.command ?? args.command : undefined
      const where = subject.cwd ?? args.cwd ?? args.workdir ?? subject.workspaceRoot
      if (command !== undefined && choices.once && !x.protectedWrite && !moved && devCommand(trust, command, where ? path.resolve(folder, String(where)) : folder, folder)) {
        sink.allowed({ title: shown.title, detail: shown.detail, risk: shown.risk, reason: DEV_REASON })
        return void send(choices.once)
      }
      if (!choices.once && !choices.session) return void send(choices.no)
      const answer = await sink.approve({ title: shown.title, detail: shown.detail, risk: shown.risk, reason: x.reviewerReason ? `Muse Codeの判定: ${String(x.reviewerReason).slice(0, 300)}` : '', canRemember: !!choices.session && !!choices.once && !x.protectedWrite })
      if (answer === 'no' || signal.aborted) return void send(choices.no)
      // 続けて使うシェルの場所が動いたかもしれないので、この実行の間は、コマンドを自動では許可しない
      if (movesFolder(command)) moved = true
      void send((answer === 'session' ? choices.session ?? choices.once : choices.once ?? choices.session)!)
    }
    const cancel = () => { if (session) void request('turn/cancel', { commandId: uuid7(), sessionId: session, ...(turn && { turnId: turn }) }).catch(() => {}) }
    let timer: NodeJS.Timeout | undefined
    const stop = () => { cancel(); timer = setTimeout(() => this.#kill(child), this.patience) }
    signal.addEventListener('abort', stop)
    try {
      await hello
      if (run.images.length) sink.notice('Muse Codeには、画像を渡せません（公式の決まりでの渡し方をOrioで確かめられていないため）。文章だけを送ります。')
      // 計画の段階は読み取り専用、それ以外は毎回たずねる許可の種類を、公式の一覧から選ぶ。見つからなければ始めない
      const profile = pickProfile(profiles(await request('permissionProfile/list', {})), plan)
      if (!profile) throw new Error(plan ? 'Muse Codeの読み取り専用の設定（Read-only）が見つからないため、計画の段階を始められません。' : 'Muse Codeの、毎回たずねる設定（Ask me）が見つからないため始められません。自動の判定に任せる設定は使いません。')
      const roots = [folder, ...(trust && (trust.kinds.includes('read') || trust.kinds.includes('edit')) ? trust.extra : [])]
      const mcp = run.desk ? { mcpServers: { [DESK]: { transport: 'streamableHttp', url: run.desk.url, headers: { Authorization: run.desk.authorization } } } } : null
      const base = { permissionProfile: profile.id, workspaceRoot: folder, ...(roots.length > 1 && { workspaceRoots: roots }) }
      let model = run.model
      if (!model && run.picked) model = (await this.#catalog(request)).find((x) => x.standard)?.id ?? ''
      const open = async (config: Json | null) => {
        const params = { ...base, ...(model && { modelId: model }), ...(config && { config }) }
        if (run.ref) {
          const made = await request('session/resume', { ...params, sessionId: run.ref, commandId: uuid7(), excludeItems: true })
          return String(made?.session?.sessionId ?? made?.sessionId ?? run.ref)
        }
        const made = await request('session/start', { ...params, commandId: uuid7(), approvalMode: plan ? 'denyUnmatched' : 'promptUnmatched' })
        return String(made?.session?.sessionId ?? made?.sessionId ?? '')
      }
      try { session = await open(mcp) } catch (error) {
        // Orioの道具の渡し方を受け付けないときは、道具なしで続ける
        if (!mcp || (error as { code?: number }).code !== -32602) throw error
        sink.notice('Muse Codeが、Orioの道具（ほかのタスクとのやり取り）の渡し方を受け付けなかったため、道具なしで進めます。')
        session = await open(null)
      }
      if (!session) throw new Error('Muse Codeの会話を始められませんでした。')
      if (!run.ref) sink.ref(session)
      // 続きの会話でも、段階に合う許可の進め方に戻す
      if (run.ref) await request('session/setApprovalMode', { sessionId: session, commandId: uuid7(), mode: plan ? 'denyUnmatched' : 'promptUnmatched' })
      signal.throwIfAborted()
      talking = true
      const body = plan ? PLAN_PROMPT + run.text : stage === 'execute' ? GO_AHEAD : run.text || '（画像は渡せませんでした）'
      const ended = new Promise<Json>((resolve) => { finish = resolve })
      const started = await request('turn/start', { sessionId: session, commandId: uuid7(), input: [{ type: 'text', text: run.ref ? `${run.remind ? `${run.remind}\n\n` : ''}${body}` : `${INSTRUCTIONS}${run.brief && `${run.brief}\n\n`}${body}` }], ...(run.effort && { reasoningEffort: run.effort }) })
      turn = String(started?.turnId ?? '')
      const early = finished.get(turn)
      const result = early ?? await ended
      this.seen = { ok: true, at: Date.now() }
      signal.throwIfAborted()
      if (result.terminal === 'failed') {
        const why = String(result.error?.message ?? result.reason ?? '')
        if (/credential|auth|log ?in|sign ?in|api key|401|unauthor/i.test(why)) { this.seen = { ok: false, at: Date.now() }; throw new Error(LOGIN) }
        throw new Error(`Muse Codeで問題が起きました。${why}`)
      }
      if (result.finishReason === 'content_filter') sink.notice('Muse Codeが、この依頼への対応を断りました。')
      else if (result.finishReason === 'length') sink.notice('長くなったため、Muse Codeが途中で止まりました。続けて話しかけると再開できます。')
    } catch (error) {
      signal.throwIfAborted()
      const code = (error as { code?: number }).code
      if (code === -32029) throw new Error('Muse Codeで、このフォルダーが信頼されていません。PCのターミナルでこのフォルダーを開いて muse を一度起動し、信頼してから試してください。')
      throw error
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
      done()
    }
    if (!plan || !last) return { plan: null }
    const reply = stripMark((texts.get(last) ?? '').trimStart())
    if (reply.kind === 'answer') return { plan: null }
    sink.removeText(last)
    return { plan: reply.text }
  }

  async #catalog(request: (method: string, params: Json) => Promise<any>): Promise<ModelInfo[]> {
    const result = await request('model/list', {})
    const rows: Json[] = Array.isArray(result) ? result : result?.models ?? result?.entries ?? result?.catalog ?? []
    const effortOf = (x: unknown) => String(typeof x === 'string' ? x : (x as Json)?.reasoningEffort ?? (x as Json)?.effort ?? (x as Json)?.id ?? '')
    return rows.filter((x) => typeof x?.modelId === 'string').map((x) => ({
      id: x.modelId, label: String(x.displayLabel ?? x.modelId), standard: !!x.isDefault,
      efforts: (x.reasoningEffortVariants ?? []).map(effortOf).filter(Boolean), effort: x.defaultReasoningEffort ? effortOf(x.defaultReasoningEffort) : '',
      ...(x.description ? { detail: String(x.description) } : {}),
    }))
  }

  /** 会話を始めずに、公式の決まりで問い合わせる */
  async #ask<T>(work: (request: (method: string, params: Json) => Promise<any>) => Promise<T>): Promise<T> {
    const { request, hello, done } = this.#open(os.tmpdir(), () => {})
    const late = setTimeout(done, 25_000)
    try { await hello; return await work(request) } finally { clearTimeout(late); done() }
  }
  models(): Promise<ModelInfo[]> { return this.#ask((request) => this.#catalog(request)) }
  /** 公式の account/read で、ログインの様子だけを読む。形が分からないものは「分からない」とする */
  account() {
    return this.#ask(async (request) => {
      const x: Json = await request('account/read', {}) ?? {}
      const state: Json = x.account ?? x.state ?? x
      const kind = String(state.kind ?? state.state ?? state.lane ?? '')
      const who = String(state.displayLabel ?? state.label ?? '')
      const how = 'muse serve の account/read で確かめました。'
      if (/none|signed.?out|logged.?out|missing|unauth|absent/i.test(kind)) return { signedIn: false, who: '', note: `${how}ログインしていません。` }
      if (/api.?key|browser|session|subscription|signed.?in|logged.?in|oauth|token|managed/i.test(kind)) return { signedIn: true, who, note: `${how}${/api.?key/i.test(kind) ? 'APIキーで使っています（従量課金になることがあります）。' : ''}` }
      return { signedIn: null, who, note: `状態未確認です。${kind ? `公式の答え（${kind}）を読み分けられませんでした。` : ''}` }
    })
  }
  async limits(): Promise<Limit[]> {
    throw new Error('Muse Codeの利用枠は、ターミナルの muse usage か、Metaの利用状況のページで確かめてください（Orioでは、答えの形を確かめられていないため表示しません）。')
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
