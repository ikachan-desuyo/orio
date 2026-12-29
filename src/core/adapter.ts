import type { Limit, ModelInfo, ProgressStep, Question, Risk, ToolItem } from '../shared.ts'
import type { DeskAccess } from './desk.ts'
import type { Trust } from './trust.ts'

export interface ApprovalRequest {
  title: string; detail: string; reason: string; risk: Risk; canRemember: boolean
  /** 「今回だけ許可」が選べず、許可すると続けて残る許可になる。操作確認をすべて省略する設定でも、自動では許可せずに確かめる */
  noOnce?: boolean
}

/** サービスごとの違いを吸収して、中心部分に伝える相手 */
export interface Sink {
  ref(id: string): void
  text(key: string, text: string): void
  tool(key: string, patch: Partial<Pick<ToolItem, 'title' | 'detail' | 'output' | 'status'>>): void
  /**
   * 考えている間の中身。text はその思考のここまでの全文で、中身が届かないときは空でよい（時間だけ測る）。
   * done で終わりを知らせる。知らせなくても、返答・道具・ターンの終わりで閉じる
   */
  thought(key: string, text: string, done?: boolean): void
  activity(text: string): void
  progress(steps: ProgressStep[]): void
  notice(text: string): void
  /** 操作確認をすべて省略する設定のときは、確かめずに「共通設定で許可」と記録して 'once' を返す（noOnce のときを除く） */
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
  /** ユーザーが任せた範囲。無ければ今までどおり、すべて確かめる */
  trust?: Trust | null
  sink: Sink
}

export interface Adapter {
  run(run: Run): Promise<void>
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

/** 枠の長さから、見出しを作る */
export const span = (minutes: number | null | undefined) => (!minutes ? '利用枠' : minutes % 1440 === 0 ? (minutes === 10080 ? '1週間' : `${minutes / 1440}日`) : minutes % 60 === 0 ? `${minutes / 60}時間` : `${minutes}分`)

export const MAX_OUTPUT = 20_000
export const clip = (text: string) => (text.length > MAX_OUTPUT ? `…（前を省略）\n${text.slice(-MAX_OUTPUT)}` : text)
