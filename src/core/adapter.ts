import type { Question, Risk, ToolItem } from '../shared.ts'

/** plan: 変更せずに調べて計画を出す / execute: 了承された計画を実行する / ask: 必要なところで許可を求めながら進める */
export type Stage = 'plan' | 'execute' | 'ask'

export interface ApprovalRequest { title: string; detail: string; reason: string; risk: Risk; canRemember: boolean }

/** サービスごとの違いを吸収して、中心部分に伝える相手 */
export interface Sink {
  ref(id: string): void
  text(key: string, text: string): void
  removeText(key: string): void
  tool(key: string, patch: Partial<Pick<ToolItem, 'title' | 'detail' | 'output' | 'status'>>): void
  activity(text: string): void
  notice(text: string): void
  approve(request: ApprovalRequest): Promise<'once' | 'session' | 'no'>
  question(questions: Question[]): Promise<Record<string, string[]> | null>
}

export interface Run {
  folder: string
  ref: string
  stage: Stage
  text: string
  images: string[]
  signal: AbortSignal
  sink: Sink
}

export interface Adapter {
  /** 計画が出たときはその本文を返す。普通の返答なら null */
  run(run: Run): Promise<{ plan: string | null }>
  close(): void
}

export const GO_AHEAD = `ユーザーが計画を了承しました。直前の計画のとおりに、最後まで実行してください。
計画に無い削除・公開・送信・購入などが必要になった場合は、実行せずに結果に書いてください。
終わったら、行ったこと、確認した結果、できなかったことを日本語で簡潔に報告してください。`

export const MAX_OUTPUT = 20_000
export const clip = (text: string) => (text.length > MAX_OUTPUT ? `…（前を省略）\n${text.slice(-MAX_OUTPUT)}` : text)
