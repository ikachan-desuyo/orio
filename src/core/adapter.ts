import type { Limit, ModelInfo, ProgressStep, Question, Risk, ToolItem } from '../shared.ts'
import type { DeskAccess } from './desk.ts'
import type { Trust } from './trust.ts'

/** plan: 変更せずに調べて計画を出す / execute: 了承された計画を実行する / ask: 必要なところで許可を求めながら進める */
export type Stage = 'plan' | 'execute' | 'ask'

export interface ApprovalRequest { title: string; detail: string; reason: string; risk: Risk; canRemember: boolean }

/** サービスごとの違いを吸収して、中心部分に伝える相手 */
export interface Sink {
  ref(id: string): void
  text(key: string, text: string): void
  removeText(key: string): void
  tool(key: string, patch: Partial<Pick<ToolItem, 'title' | 'detail' | 'output' | 'status'>>): void
  /**
   * 考えている間の中身。text はその思考のここまでの全文で、中身が届かないときは空でよい（時間だけ測る）。
   * done で終わりを知らせる。知らせなくても、返答・道具・ターンの終わりで閉じる
   */
  thought(key: string, text: string, done?: boolean): void
  activity(text: string): void
  progress(steps: ProgressStep[]): void
  notice(text: string): void
  approve(request: ApprovalRequest): Promise<'once' | 'session' | 'no'>
  /** 任せた範囲なので確かめずに許可したことを、記録に残す */
  allowed(request: Omit<ApprovalRequest, 'canRemember'>): void
  question(questions: Question[]): Promise<Record<string, string[]> | null>
}

export function reportProgress(sink: Sink, steps: ProgressStep[] | null) {
  if (!steps) return
  const current = steps.find((step) => step.status === 'doing')
  if (current) sink.activity(current.text)
  sink.progress(steps)
}

export interface Run {
  folder: string
  ref: string
  stage: Stage
  text: string
  images: string[]
  signal: AbortSignal
  /** 空ならサービスの標準 */
  model: string
  effort: string
  /** 前に標準以外のモデルを使った会話か */
  picked: boolean
  /** 自分がどのタスクで、ほかのタスクとどうやり取りするか */
  brief: string
  /** 続きの会話で、依頼の前に付ける短いルールの念押し。最初の発言で brief を渡すサービスだけが使う */
  remind?: string
  desk: DeskAccess | null
  /** ユーザーが任せた範囲。無ければ今までどおり、すべて確かめる。計画の段階では使わない */
  trust?: Trust | null
  sink: Sink
}

export interface Adapter {
  /** 計画が出たときはその本文を返す。普通の返答なら null */
  run(run: Run): Promise<{ plan: string | null }>
  models(): Promise<ModelInfo[]>
  limits(): Promise<Limit[]>
  /** 使えない理由。空なら使える */
  missing?(): string
  /** 従量課金のサービスの、残高の説明 */
  balance?(): Promise<string>
  setKey?(key: string): Promise<string>
  /** 最後に会話を始められたか。公式に状態だけを確かめる方法がないサービスで、ログインの手がかりにする */
  seen?: { ok: boolean; at: number } | null
  /** 公式の決まりで、ログインの様子だけを読む。signedIn が null なら分からない */
  account?(): Promise<{ signedIn: boolean | null; who: string; note: string }>
  close(): void
}

export const GO_AHEAD = `ユーザーが計画を了承しました。直前の計画のとおりに、最後まで実行してください。
計画に無い削除・公開・送信・購入などが必要になった場合は、実行せずに結果に書いてください。
終わったら、行ったこと、確認した結果、できなかったことを日本語で簡潔に報告してください。`

/** 枠の長さから、見出しを作る */
export const span = (minutes: number | null | undefined) => (!minutes ? '利用枠' : minutes % 1440 === 0 ? (minutes === 10080 ? '1週間' : `${minutes / 1440}日`) : minutes % 60 === 0 ? `${minutes / 60}時間` : `${minutes}分`)

export const MAX_OUTPUT = 20_000
export const clip = (text: string) => (text.length > MAX_OUTPUT ? `…（前を省略）\n${text.slice(-MAX_OUTPUT)}` : text)

const PLAN_MARK = '[[PLAN]]'
const ANSWER_MARK = '[[ANSWER]]'
export const PLAN_PROMPT = `次の依頼に対応してください。

今は調査だけの段階です。ファイルの作成・変更・削除、設定変更、インストール、送信など、状態を変える操作は一切しないでください。
- 調べる・読む・説明するだけで答えられる依頼なら、調べて答えてください。最後の返答の1行目には ${ANSWER_MARK} とだけ書き、2行目から答えを書いてください。
- 状態を変える操作が必要な依頼なら、実行せずに計画を立ててください。最後の返答の1行目には ${PLAN_MARK} とだけ書き、2行目から、何をどう変えるか、影響範囲、元に戻せない操作の有無を簡潔に書いてください。
- Orioの道具でできるアプリの中の操作（タスクのピン留め、名前の変更、表示など）は例外です。頼まれたら計画を書かずにそのまま行い、${ANSWER_MARK} として結果を書いてください。確認が必要なものは、Orioがユーザーに確かめます。
- 情報が足りず計画を立てられない場合は、${ANSWER_MARK} として質問を書いてください。

依頼:
`

/** 途中まで届いた印も画面に出さないように取り除く */
export function stripMark(text: string): { kind: 'plan' | 'answer' | null; text: string } {
  // 本文が印の文字に触れていることもあるので、行の頭にある最初の印を優先する
  const found = /^[ \t]*\[\[(PLAN|ANSWER)\]\]/m.exec(text) ?? /\[\[(PLAN|ANSWER)\]\]/.exec(text)
  if (found) return { kind: found[1] === 'PLAN' ? 'plan' : 'answer', text: text.slice(found.index + found[0].length).trim() }
  const head = text.trimStart()
  return { kind: null, text: head && [PLAN_MARK, ANSWER_MARK].some((mark) => mark.startsWith(head)) ? '' : text }
}
