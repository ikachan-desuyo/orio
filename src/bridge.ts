import type { HubApi, HubEvent, LinkActionId, LinkId, PhoneState } from './shared.ts'

/** パソコンの画面だけが使う機能。スマホには出さない */
export interface ShellApi {
  pickFolder(): string | null
  /** ごみ箱へ移す */
  trash(folder: string, file: string): Promise<void>
  /** エクスプローラーで見せる */
  reveal(folder: string, file: string): Promise<void>
  openLink(url: string): void
  titleBar(color: string, symbol: string): void
  /** 画面全体の大きさを変え、変えたあとの倍率を返す。now は変えずに今の倍率だけを返す */
  zoom(to: 'in' | 'out' | 'reset' | 'now'): number
  fullScreen(): void
  startFolder(): string | null
  termStart(folder: string, cols: number, rows: number): string
  termWrite(id: string, data: string): void
  termResize(id: string, cols: number, rows: number): void
  /** ターミナルを1つだけ終える */
  termClose(id: string): void
  /** クリップボードの文字。画面側の読み取りは許可していないので、こちらで読む */
  clipboardText(): Promise<string>
  phoneState(): Promise<PhoneState>
  phoneEnable(): Promise<void>
  phoneDisable(): Promise<void>
  /** 登録用の番号と、それを読み取るQRコードの画像 */
  phonePair(): Promise<{ code: string; until: number; qr: string }>
  phoneForget(id: string): void
  /** 公式ツールのログインなどを、新しい窓で開く。動かすコマンドはOrioの側で決めたものだけ。PCの画面からだけ呼べる */
  linkOpen(id: LinkId, action: LinkActionId): void
  /** コミットに記録する名前とメール（git config --global）。GitHubのログインとは別 */
  setGitIdentity(name: string, email: string): Promise<void>
}

type Async<T> = { [K in keyof T]: T[K] extends (...args: infer A) => infer R ? (...args: A) => Promise<Awaited<R>> : never }
export type Reply = { ok: true; value: unknown } | { ok: false; error: string }
export interface Bridge {
  /** signal はスマホでだけ効き、取りやめたら通信も切る。PCでは結果が届いてから捨てる */
  invoke(target: 'hub' | 'shell', method: string, args: unknown[], signal?: AbortSignal): Promise<Reply>
  onEvent(listener: (event: HubEvent) => void): void
  onOpenFolder(listener: (folder: string) => void): void
  /** data が null なら終了した */
  onTerminal(listener: (id: string, data: string | null) => void): () => void
  pathOf(file: File): string
}
export type Hub = Async<HubApi>
export type Shell = Async<ShellApi>
