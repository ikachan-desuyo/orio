import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import path from 'node:path'
import readline from 'node:readline'
import { clip, GO_AHEAD, type Adapter, type Run } from './adapter.ts'
import { commandRisk, fileRisk } from './risk.ts'
import { childEnv, findTool } from './tools.ts'

const PLAN_MARK = '[[PLAN]]'
const ANSWER_MARK = '[[ANSWER]]'
const PLAN_PROMPT = `次の依頼に対応してください。

今は調査だけの段階です。ファイルの作成・変更・削除、設定変更、インストール、送信など、状態を変える操作は一切しないでください。
- 調べる・読む・説明するだけで答えられる依頼なら、調べて答えてください。最後の返答の1行目には ${ANSWER_MARK} とだけ書き、2行目から答えを書いてください。
- 状態を変える操作が必要な依頼なら、実行せずに計画を立ててください。最後の返答の1行目には ${PLAN_MARK} とだけ書き、2行目から、何をどう変えるか、影響範囲、元に戻せない操作の有無を簡潔に書いてください。
- 情報が足りず計画を立てられない場合は、${ANSWER_MARK} として質問を書いてください。

依頼:
`
const INSTRUCTIONS = `返答は、ユーザーが別の言語を求めない限り日本語で書いてください。
シェルが Windows PowerShell の場合、日本語を含みうる出力は文字化けするので、次の形で実行してください。
cmd /c 'chcp 65001 >nul & powershell -NoProfile -Command "Get-Content -Encoding UTF8 ファイル名"'
ファイルを読み書きする時は UTF-8 を指定してください。`

type Json = Record<string, any>
interface Active { run: Run; turn: string; texts: Map<string, string>; last: string; outputs: Map<string, string>; files: Map<string, Json[]>; done(error?: Error): void }

/** 途中まで届いた印も画面に出さないように取り除く */
export function stripMark(text: string): { kind: 'plan' | 'answer' | null; text: string } {
  // 本文が印の文字に触れていることもあるので、行の頭にある最初の印を優先する
  const found = /^[ \t]*\[\[(PLAN|ANSWER)\]\]/m.exec(text) ?? /\[\[(PLAN|ANSWER)\]\]/.exec(text)
  if (found) return { kind: found[1] === 'PLAN' ? 'plan' : 'answer', text: text.slice(found.index + found[0].length).trim() }
  const head = text.trimStart()
  return { kind: null, text: head && [PLAN_MARK, ANSWER_MARK].some((mark) => mark.startsWith(head)) ? '' : text }
}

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

/** `codex app-server` を1つ動かし、複数の会話で使い回す */
export class CodexAdapter implements Adapter {
  #child: ChildProcess | null = null
  #ready: Promise<void> | null = null
  #next = 0
  #waiting = new Map<number, { resolve(value: any): void; reject(error: Error): void }>()
  #active = new Map<string, Active>()
  #loaded = new Set<string>()
  #forced = new WeakSet<ChildProcess>()

  constructor(private command = () => ({ file: findTool('codex'), args: ['app-server'] }), private patience = 4000) {}

  #start(): Promise<void> {
    return (this.#ready ??= this.#launch().catch((error) => { this.#ready = null; throw error }))
  }

  async #launch(): Promise<void> {
    const { file, args } = this.command()
    if (!file) throw new Error('Codexの公式ツール（codex）が見つかりません。')
    const child = spawn(file, args, { env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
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
      ? 'Codexが中断に応じなかったため、Codex全体を止めました。続けて話しかけると再開できます。' : `Codexが止まりました（終了コード ${code}）。${tail.trim()}`)))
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
      if (!this.#child) return reject(new Error('Codexが動いていません。'))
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

  async run(run: Run): Promise<{ plan: string | null }> {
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

  async #turn(run: Run): Promise<{ plan: string | null }> {
    await this.#start()
    const settings = {
      cwd: run.folder,
      developerInstructions: INSTRUCTIONS,
      approvalPolicy: run.stage === 'plan' ? 'never' : 'on-request',
      sandbox: run.stage === 'plan' ? 'read-only' : 'workspace-write',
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

    const text = run.stage === 'plan' ? PLAN_PROMPT + run.text : run.stage === 'execute' ? GO_AHEAD : run.text
    const finished = Promise.withResolvers<void>()
    const active: Active = {
      run, turn: '', texts: new Map(), last: '', outputs: new Map(), files: new Map(),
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
        threadId: thread, cwd: run.folder, approvalPolicy: settings.approvalPolicy,
        sandboxPolicy: run.stage === 'plan'
          ? { type: 'readOnly', networkAccess: false }
          : { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false },
        input: [{ type: 'text', text, text_elements: [] }, ...run.images.map((file) => ({ type: 'localImage', path: file }))],
      })
      active.turn = started.turn.id
      if (run.signal.aborted) interrupt()
      await finished.promise
    } finally {
      run.signal.removeEventListener('abort', interrupt)
      this.#active.delete(thread)
    }
    run.signal.throwIfAborted()
    if (run.stage !== 'plan' || !active.last) return { plan: null }
    // 印が無い返答は、変更を伴うか分からないので計画として扱い、了承なしには進めない
    const reply = stripMark(active.texts.get(active.last)!)
    if (reply.kind === 'answer') return { plan: null }
    run.sink.removeText(active.last)
    return { plan: reply.text }
  }

  #notify(method: string, params: Json) {
    const active = this.#active.get(params.threadId)
    if (!active) return
    const { sink } = active.run
    const say = (id: string, text: string) => {
      active.texts.set(id, text)
      active.last = id
      sink.text(id, active.run.stage === 'plan' ? stripMark(text).text : text)
    }
    switch (method) {
      case 'turn/started': active.turn = params.turn.id; break
      case 'item/agentMessage/delta': say(params.itemId, (active.texts.get(params.itemId) ?? '') + params.delta); break
      case 'item/commandExecution/outputDelta': {
        const output = clip((active.outputs.get(params.itemId) ?? '') + params.delta)
        active.outputs.set(params.itemId, output)
        sink.tool(params.itemId, { output })
        break
      }
      case 'item/started': this.#item(active, params.item, false, say); break
      case 'item/completed': this.#item(active, params.item, true, say); break
      case 'turn/plan/updated': {
        const step = params.plan?.find((x: Json) => x.status === 'inProgress')
        if (step) sink.activity(step.step)
        break
      }
      case 'error': if (params.willRetry) sink.activity('つなぎ直しています'); break
      // 設定ファイルの書き方についての注意は、会話には関係しない
      case 'warning': if (!/configuration setting/i.test(params.message ?? '')) sink.notice(params.message ?? ''); break
      case 'turn/completed':
        if (params.turn.status === 'failed') active.done(new Error(params.turn.error?.message ?? 'Codexの処理が失敗しました。'))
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
      case 'reasoning': if (!finished) sink.activity('考えています'); break
      case 'commandExecution': tool('コマンドを実行', readableCommand(item.command), item.aggregatedOutput ?? undefined); break
      case 'fileChange': {
        active.files.set(item.id, item.changes)
        const names = item.changes.map((x: Json) => path.relative(folder, path.resolve(folder, x.path)))
        tool(`${names.length}個のファイルを変更`, names.join('\n'), item.changes.map((x: Json) => x.diff).join('\n'))
        break
      }
      case 'mcpToolCall': tool(`${item.server} の ${item.tool}`, JSON.stringify(item.arguments, null, 1), item.error?.message); break
      case 'webSearch': tool('ウェブを検索', item.query); break
      case 'imageView': tool('画像を見る', String(item.path)); break
      case 'contextCompaction': if (finished) sink.notice('会話が長くなったため、Codexがここまでの内容を要約しました。')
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
        const command = readableCommand(params.command ?? '')
        return decide(await sink.approve({
          title: network ? `${network.host} への通信` : 'コマンドを実行', detail: command, reason,
          risk: commandRisk(folder, command, params.cwd ?? folder), canRemember: true,
        }))
      }
      case 'item/fileChange/requestApproval': {
        const changes = active.files.get(params.itemId) ?? []
        const files = [...changes.map((x) => x.path as string), ...(params.grantRoot ? [params.grantRoot] : [])]
        return decide(await sink.approve({
          title: 'ファイルを変更', detail: changes.map((x) => `${x.path}\n${x.diff}`).join('\n\n') || files.join('\n'), reason,
          risk: fileRisk(folder, files, changes.some((x) => x.kind?.type === 'delete')), canRemember: true,
        }))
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
