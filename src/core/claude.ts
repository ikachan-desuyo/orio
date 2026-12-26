import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { CanUseTool, Options, PermissionResult, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { MAX_PROGRESS_STEPS, normalizeProgress, normalizeStep } from '../progress.mts'
import type { Limit, ModelInfo, ProgressStep, Question, Risk } from '../shared.ts'
import { clip, GO_AHEAD, reportProgress, type Adapter, type Run } from './adapter.ts'
import { DESK, deskCall } from './desk.ts'
import { commandRisk, fileRisk } from './risk.ts'
import { childEnv, findTool } from './tools.ts'
import { searchPlaces, trusted } from './trust.ts'

type Json = Record<string, any>
type Query = typeof import('@anthropic-ai/claude-agent-sdk').query

const INSTRUCTIONS = `返答は、ユーザーが別の言語を求めない限り日本語で書いてください。
ファイルの変更は、sed や python などのコマンドではなく、Edit と Write で行ってください（コマンドは、そのたびにユーザーの許可を待つことがあります）。`
const PLAN_INSTRUCTIONS = `まず、依頼が「調べる・読む・説明する」だけで答えられるものか、状態を変える操作（ファイルの作成・変更・削除、インストール、送信など）が必要なものかを見分けてください。
- 調べて答えるだけの依頼なら、必要なものを読んで、そのまま返答で答えてください。計画ファイルは書かず、ExitPlanMode も呼ばないでください。
- 状態を変える操作が必要な依頼なら、先に必要なだけ調べ、計画ファイルに、何をどう変えるか、影響範囲、確認の方法、元に戻せない操作の有無を日本語で簡潔に書き、ExitPlanMode を呼んでください。計画の内容を返答で繰り返す必要はありません。
- 決められない点があるときは、AskUserQuestion で質問してください。`
/** Orioの道具の、Claudeから見た名前の頭 */
const OWN = `mcp__${DESK}__`
const EDITS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])
const READS = new Set(['Read', 'Glob', 'Grep'])
const TASK_TOOLS = new Set(['TaskCreate', 'TaskUpdate', 'TaskList'])
const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }

function describe(folder: string, name: string, input: Json): { title: string; detail: string; risk: Risk } {
  const none: Risk = { outside: [], destructive: false }
  const file = input.file_path ?? input.notebook_path ?? input.path
  const short = file ? path.relative(folder, path.resolve(folder, file)) || '.' : ''
  const risk = file ? fileRisk(folder, [file]) : none
  const own = name.startsWith(OWN) && deskCall(name.slice(OWN.length), input)
  if (own) return { ...own, risk: none }
  switch (name) {
    case 'Bash': case 'PowerShell': return { title: 'コマンドを実行', detail: input.command ?? '', risk: commandRisk(folder, input.command ?? '') }
    case 'Write': return { title: `${short} を書き込み`, detail: input.content ?? '', risk }
    case 'Edit': return { title: `${short} を変更`, detail: [...String(input.old_string ?? '').split('\n').map((x) => `- ${x}`), ...String(input.new_string ?? '').split('\n').map((x) => `+ ${x}`)].join('\n'), risk }
    case 'Read': return { title: `${short} を読む`, detail: '', risk }
    case 'Glob': case 'Grep': return { title: 'ファイルを検索', detail: input.pattern ?? '', risk }
    case 'WebSearch': return { title: 'ウェブを検索', detail: input.query ?? '', risk: none }
    case 'WebFetch': return { title: 'ウェブページを読む', detail: input.url ?? '', risk: none }
    case 'Agent': case 'Task': return { title: '別のAIに調べさせる', detail: input.description ?? '', risk: none }
  }
  return { title: file ? `${name}: ${short}` : name, detail: JSON.stringify(input, null, 1), risk }
}

/** 計画の段階でClaude Codeが自分用に書く下書き。計画のカードに同じ内容が出るので、作業としては見せない */
const isPlanDraft = (input: Json) => /[\\/]\.claude[\\/]plans[\\/][^\\/]+\.md$/.test(String(input.file_path ?? ''))

const plain = (content: unknown): string =>
  typeof content === 'string' ? content
    : Array.isArray(content) ? content.map((x: Json) => (x.type === 'text' ? x.text : x.type === 'image' ? '［画像］' : '')).join('\n') : ''

/** 作成に成功した道具の結果には、後から更新するときの番号が入る */
function updateTasks(tasks: Map<string, ProgressStep>, call: Json, output: Json): boolean {
  if (call.name === 'TaskList' && Array.isArray(output.tasks)) {
    tasks.clear()
    for (const task of output.tasks) {
      const step = normalizeStep(task?.subject, task?.status)
      if (step && typeof task.id === 'string') tasks.set(task.id, step)
      if (tasks.size === MAX_PROGRESS_STEPS) break
    }
    return true
  }
  if (call.name === 'TaskCreate' && tasks.size < MAX_PROGRESS_STEPS) {
    const { id, subject } = output.task ?? {}
    const step = normalizeStep(subject, 'pending')
    if (typeof id !== 'string' || !step) return false
    tasks.set(id, step)
    return true
  }
  if (call.name === 'TaskUpdate' && output.success === true) {
    const id = output.taskId
    const previous = tasks.get(id)
    if (!previous) return false
    const status = output.statusChange?.to ?? call.input?.status
    if (status === 'deleted') return tasks.delete(id)
    const step = normalizeStep(call.input?.subject ?? previous.text, status ?? previous.status)
    if (!step) return false
    tasks.set(id, step)
    return true
  }
  return false
}

/** Claude Agent SDK から、インストール済みの Claude Code を動かす */
export class ClaudeAdapter implements Adapter {
  #running = new Set<{ close(): void }>()

  /**
   * @param wait 返答の後も、バックグラウンドの処理の終わりを待つ長さの上限
   * @param grace バックグラウンドの処理が終わった後、続きの返答が始まるのを待つ長さ
   */
  constructor(private load: () => Promise<Query> = async () => (await import('@anthropic-ai/claude-agent-sdk')).query,
    private find = () => findTool('claude'), private wait = 30 * 60_000, private grace = 15_000) {}

  async run(run: Run): Promise<{ plan: string | null }> {
    const { sink, folder, signal } = run
    const executable = this.find()
    if (!executable) throw new Error('Claude Codeの公式ツール（claude）が見つかりません。')
    const query = await this.load()
    const images = await Promise.all(run.images.map(async (file) => ({
      type: 'image' as const,
      source: { type: 'base64' as const, media_type: MIME[path.extname(file)] as 'image/png', data: (await fs.readFile(file)).toString('base64') },
    })))
    signal.throwIfAborted()

    let plan: string | null = null
    const canUseTool: CanUseTool = async (name, input: Json, options): Promise<PermissionResult> => {
      if (name === 'ExitPlanMode') {
        // ここで区切り、了承されたら同じ会話の続きとして実行する。返事を待つ間にアプリを閉じても失われない
        plan = String(input.plan ?? '').trim()
        return { behavior: 'deny', message: 'ユーザーが計画を確認しています。', interrupt: true }
      }
      if (name === 'AskUserQuestion') {
        const questions: Question[] = (input.questions ?? []).map((x: Json) => ({
          id: x.question, header: x.header ?? '', question: x.question, multiple: !!x.multiSelect,
          options: (x.options ?? []).map((o: Json) => ({ label: o.label, description: o.description ?? '' })),
        }))
        const answers = await sink.question(questions)
        if (!answers) return { behavior: 'deny', message: 'ユーザーは答えませんでした。' }
        return { behavior: 'allow', updatedInput: { ...input, answers: Object.fromEntries(Object.entries(answers).map(([id, x]) => [id, x.join(', ')])) } }
      }
      if (name.startsWith(OWN)) return { behavior: 'allow' }
      if (run.stage === 'plan' && EDITS.has(name)) return { behavior: 'deny', message: '今は計画の段階なので、変更はできません。' }
      const shown = describe(folder, name, input)
      if (options.blockedPath && !shown.risk.outside.includes(options.blockedPath)) {
        shown.risk = { ...shown.risk, outside: [...shown.risk.outside, ...fileRisk(folder, [options.blockedPath]).outside] }
      }
      // 任せた範囲の読み書きは確かめない。場所は道具の入力の値だけで決め、安全のための確認（suppressAlwaysAllowRule）は省かない
      const kind = READS.has(name) ? 'read' : EDITS.has(name) ? 'edit' : null
      const places = name === 'Glob' || name === 'Grep' ? searchPlaces(name, input, folder) : [input.file_path ?? input.notebook_path]
      if (kind && run.stage !== 'plan' && !options.suppressAlwaysAllowRule && places
        && trusted(run.trust, kind, [...places, ...(options.blockedPath ? [options.blockedPath] : [])], folder)) {
        sink.allowed({ ...shown, reason: '任せた範囲の中なので、確かめずに許可しました。' })
        return { behavior: 'allow' }
      }
      // 「この会話の間は許可」は、設定ファイルには書かず、この実行の中だけで効かせる
      const remember = options.suppressAlwaysAllowRule ? [] : (options.suggestions ?? []).map((x) => ({ ...x, destination: 'session' as const }))
      const answer = await sink.approve({ ...shown, reason: options.decisionReason ?? options.description ?? '', canRemember: remember.length > 0 })
      if (answer === 'no') return { behavior: 'deny', message: 'ユーザーが許可しませんでした。別の方法が必要なら、理由を添えて相談してください。' }
      return answer === 'session' ? { behavior: 'allow', updatedPermissions: remember } : { behavior: 'allow' }
    }

    // 許可の返事を送れるように、結果が出るまで入力を開いておく
    const ended = Promise.withResolvers<void>()
    const text = run.stage === 'execute' ? GO_AHEAD : run.text
    async function* prompt(): AsyncGenerator<SDKUserMessage> {
      yield { type: 'user', parent_tool_use_id: null, message: { role: 'user', content: images.length ? [...images, { type: 'text', text: text || '画像を見てください。' }] : text } }
      await ended.promise
    }
    const abort = new AbortController()
    let errors = ''
    // 任せた範囲は、Claude Code の公式の設定で渡す。計画の段階では渡さない
    const trust = run.stage === 'plan' ? null : run.trust
    const extra = trust?.kinds.includes('edit') ? trust.extra : []
    // 自動判定に任せても、任せる範囲の設定などは書き換えさせない。.claude は公式ツールが自分で守る
    const guard = trust?.auto ? trust.protect.filter((x) => !/[\\/]\.claude(\.json)?$/.test(x)).map((x) => `Edit(//${x.replace(/^([a-z]):/i, (_, d: string) => d.toLowerCase()).replaceAll('\\', '/')}/**)`) : []
    const allowed = [...(trust?.rules ?? []), ...(trust?.auto ? [`mcp__${DESK}`] : [])]
    const options: Options = {
      cwd: folder, pathToClaudeCodeExecutable: executable, abortController: abort, canUseTool,
      // 返答とバックグラウンドの処理がすべて終わったこと（session_state_changed の idle）を知らせてもらう
      env: childEnv({ CLAUDE_AGENT_SDK_CLIENT_APP: 'orio/0.1.0', MCP_TOOL_TIMEOUT: '1800000', CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1' }),
      permissionMode: run.stage === 'plan' ? 'plan' : trust?.auto ? 'auto' : run.stage === 'execute' ? 'acceptEdits' : 'default',
      includePartialMessages: true,
      ...(run.stage === 'plan' ? { planModeInstructions: PLAN_INSTRUCTIONS } : {}),
      systemPrompt: { type: 'preset', preset: 'claude_code', append: `${INSTRUCTIONS}\n\n${run.brief}`.trim() },
      stderr: (data) => { errors = (errors + data).slice(-600) },
      ...(run.ref ? { resume: run.ref } : {}),
      ...(run.model ? { model: run.model } : {}),
      ...(run.effort ? { effort: run.effort as Options['effort'] } : {}),
      ...(extra.length ? { additionalDirectories: extra } : {}),
      ...(allowed.length ? { allowedTools: allowed } : {}),
      ...(trust?.auto ? { askWhenAutoModeCannotCheck: true, disallowedTools: guard } : {}),
      ...(run.desk ? { mcpServers: { [DESK]: { type: 'http', url: run.desk.url, headers: { Authorization: run.desk.authorization } } } } : {}),
    }
    const session = query({ prompt: prompt(), options })
    const handle = { close: () => session.close() }
    this.#running.add(handle)
    // まず穏やかに中断を頼み、応じなければ止める
    let timer: NodeJS.Timeout | undefined
    const stop = () => { session.interrupt().catch(() => {}); timer = setTimeout(() => abort.abort(), 4000) }
    signal.addEventListener('abort', stop)

    const live = new Map<number, { key: string; text: string }>()
    /** 考えている途中のまとまり。中身を見せない設定のモデルでは、届く文字が空のまま */
    const thinking = new Map<number, { key: string; text: string }>()
    const tasks = new Map<string, ProgressStep>()
    const taskCalls = new Map<string, Json>()
    let message = ''
    // 返答の後もバックグラウンドの処理が残っていれば、閉じずに待つ。
    // 閉じると Claude Code ごと止まり、処理の完了を受けて続きを返す機会がなくなるため
    const background = new Set<string>()
    let answered = false
    let closedByUs = false
    let ceiling: NodeJS.Timeout | undefined
    let quiet: NodeJS.Timeout | undefined
    const finish = (note?: string) => {
      if (closedByUs) return
      closedByUs = true
      if (note) sink.notice(note)
      ended.resolve()
      session.close()
    }
    const settle = () => {
      clearTimeout(quiet)
      // 処理が終わっても続きの返答が始まらなければ、そこで終える（idle が届かない版への備え）
      if (answered && !background.size) quiet = setTimeout(() => finish(), this.grace)
    }
    try {
      for await (const event of session as AsyncIterable<Json>) {
        if (closedByUs) break
        if (event.session_id && event.type === 'system' && event.subtype === 'init') sink.ref(event.session_id)
        if (event.type === 'system' && event.subtype === 'background_tasks_changed') {
          background.clear()
          for (const task of (event.tasks ?? []) as Json[]) if (!task.ambient) background.add(task.task_id)
          settle()
        } else if (event.type === 'system' && event.subtype === 'task_started' && event.is_backgrounded) {
          background.add(event.task_id)
        } else if (event.type === 'system' && event.subtype === 'task_updated' && event.patch?.is_backgrounded) {
          background.add(event.task_id)
        } else if (event.type === 'system' && event.subtype === 'task_notification') {
          background.delete(event.task_id)
          settle()
        } else if (event.type === 'system' && event.subtype === 'session_state_changed') {
          if (event.state === 'idle' && answered && !background.size) { ended.resolve(); break }
          if (event.state === 'running') clearTimeout(quiet)
        }
        if (event.type === 'stream_event' && !event.parent_tool_use_id) {
          clearTimeout(quiet)
          const e = event.event
          if (e.type === 'message_start') { message = e.message.id; live.clear(); thinking.clear() }
          else if (e.type === 'content_block_start' && e.content_block.type === 'text') live.set(e.index, { key: `${message}:${e.index}`, text: '' })
          else if (e.type === 'content_block_start' && (e.content_block.type === 'thinking' || e.content_block.type === 'redacted_thinking')) {
            const block = { key: `${message}:${e.index}`, text: typeof e.content_block.thinking === 'string' ? e.content_block.thinking : '' }
            thinking.set(e.index, block)
            sink.thought(block.key, block.text)
          } else if (e.type === 'content_block_delta' && e.delta.type === 'thinking_delta') {
            const block = thinking.get(e.index)
            if (block) sink.thought(block.key, (block.text += e.delta.thinking ?? ''))
          } else if (e.type === 'content_block_stop' && thinking.has(e.index)) {
            const block = thinking.get(e.index)!
            sink.thought(block.key, block.text, true)
          }
          else if (e.type === 'content_block_delta' && e.delta.type === 'text_delta') {
            const block = live.get(e.index)
            if (block) sink.text(block.key, (block.text += e.delta.text))
          }
        } else if (event.type === 'assistant' && !event.parent_tool_use_id) {
          for (const block of event.message.content as Json[]) {
            if (block.type === 'text') {
              // 逐次表示で出し終えた文章は二重に出さない
              if (![...live.values()].some((x) => x.text.trim() === block.text.trim())) sink.text(`${event.uuid}`, block.text)
            } else if (block.type === 'tool_use' && block.name === 'TodoWrite') {
              reportProgress(sink, normalizeProgress(block.input?.todos, 'content'))
            } else if (block.type === 'tool_use' && !['ExitPlanMode', 'AskUserQuestion', 'ToolSearch'].includes(block.name) && !isPlanDraft(block.input)) {
              if (TASK_TOOLS.has(block.name)) taskCalls.set(block.id, block)
              const { title, detail } = describe(folder, block.name, block.input)
              sink.tool(block.id, { title, detail, status: 'running' })
              sink.activity(title)
            }
          }
        } else if (event.type === 'user' && Array.isArray(event.message?.content) && !event.parent_tool_use_id) {
          for (const block of event.message.content as Json[]) {
            if (block.type !== 'tool_result') continue
            sink.tool(block.tool_use_id, { output: clip(plain(block.content)), status: block.is_error ? 'failed' : 'done' })
            const call = taskCalls.get(block.tool_use_id)
            taskCalls.delete(block.tool_use_id)
            if (call && !block.is_error && event.tool_use_result && updateTasks(tasks, call, event.tool_use_result)) {
              reportProgress(sink, [...tasks.values()])
            }
          }
        } else if (event.type === 'system' && event.subtype === 'compact_boundary') {
          sink.notice('会話が長くなったため、Claudeがここまでの内容を要約しました。')
        } else if (event.type === 'result') {
          if (event.is_error && plan === null && !signal.aborted) { ended.resolve(); throw new Error((event.errors?.join('\n') || event.result || 'Claude Codeの処理が失敗しました。') as string) }
          if (plan !== null || signal.aborted || !background.size) { ended.resolve(); break }
          // 処理が終わると Claude Code が自分で続きの返答を始めるので、入力を開いたまま待つ
          answered = true
          sink.activity(`バックグラウンドの処理（${background.size}件）の終わりを待っています`)
          ceiling ??= setTimeout(() => finish('バックグラウンドの処理が長く終わらないため、待つのをやめて止めました。'), this.wait)
        }
      }
    } catch (error) {
      if (plan === null && !signal.aborted && !closedByUs) throw errors.trim() && error instanceof Error ? new Error(`${error.message}\n${errors.trim()}`) : error
    } finally {
      clearTimeout(timer)
      clearTimeout(ceiling)
      clearTimeout(quiet)
      signal.removeEventListener('abort', stop)
      ended.resolve()
      session.close()
      this.#running.delete(handle)
    }
    signal.throwIfAborted()
    return { plan }
  }

  /** 会話を始めずに、Claude Codeに問い合わせる。利用枠は使わない */
  async #ask<T>(read: (session: ReturnType<Query>) => Promise<T>): Promise<T> {
    const executable = this.find()
    if (!executable) throw new Error('Claude Codeの公式ツール（claude）が見つかりません。')
    const query = await this.load()
    const ended = Promise.withResolvers<void>()
    async function* silent(): AsyncGenerator<SDKUserMessage> { await ended.promise }
    const session = query({ prompt: silent(), options: { cwd: os.tmpdir(), pathToClaudeCodeExecutable: executable, env: childEnv({ CLAUDE_AGENT_SDK_CLIENT_APP: 'orio/0.1.0' }), settingSources: [], persistSession: false } })
    const handle = { close: () => session.close() }
    this.#running.add(handle)
    try { return await read(session) } finally { ended.resolve(); session.close(); this.#running.delete(handle) }
  }

  async models(): Promise<ModelInfo[]> {
    const all = await this.#ask((x) => x.supportedModels())
    const standard = all.find((x) => x.value === 'default')?.resolvedModel
    return all.filter((x) => x.value !== 'default').map((x) => ({ id: x.value, label: x.displayName, efforts: x.supportedEffortLevels ?? [], effort: '', standard: !!standard && x.resolvedModel === standard }))
  }

  async limits(): Promise<Limit[]> {
    const { rate_limits: all } = await this.#ask((x) => x.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }))
    if (!all) throw new Error('契約の利用枠を確認できませんでした。Claude Codeのログインの状態を確かめてください。')
    const row = (label: string, x?: { utilization: number | null; resets_at: string | null } | null): Limit[] =>
      x && x.utilization !== null ? [{ label, used: x.utilization, resetsAt: x.resets_at ? Date.parse(x.resets_at) : null }] : []
    return [
      ...row('5時間', all.five_hour), ...row('1週間', all.seven_day), ...row('Opus 1週間', all.seven_day_opus), ...row('Sonnet 1週間', all.seven_day_sonnet),
      ...(all.model_scoped ?? []).flatMap((x) => row(`${x.display_name} 1週間`, x)),
    ]
  }

  close() { for (const x of [...this.#running]) x.close() }
}
