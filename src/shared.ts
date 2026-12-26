// 画面と中心部分の両方で使う型。スマホの画面を足すときも、ここの形をそのまま使う。

export type ServiceId = 'codex' | 'claude'
/** plan: 変更の前に計画を見せて了承を待つ / ask: すぐ始めて、必要なところで許可を求める */
export type Mode = 'plan' | 'ask'
export type Palette = 'shinryoku' | 'budou' | 'miru'

export const SERVICES: Record<ServiceId, { label: string; color: string }> = {
  codex: { label: 'Codex', color: '#3f8f7a' },
  claude: { label: 'Claude Code', color: '#d9774b' },
}

export interface Risk {
  /** 開いているフォルダーの外に触れるもの */
  outside: string[]
  /** 消す・上書きするなど、元に戻しにくい操作 */
  destructive: boolean
}

export interface Question {
  id: string
  header: string
  question: string
  options: { label: string; description: string }[]
  multiple: boolean
}

interface Base { id: string; at: number }
export interface UserItem extends Base { type: 'user'; text: string; images: string[] }
export interface TextItem extends Base { type: 'text'; text: string }
export interface ToolItem extends Base {
  type: 'tool'; title: string; detail: string; output: string
  status: 'running' | 'done' | 'failed' | 'declined'
}
export interface PlanItem extends Base { type: 'plan'; text: string; status: 'waiting' | 'approved' | 'closed' }
export interface ApprovalItem extends Base {
  type: 'approval'; title: string; detail: string; reason: string; risk: Risk; canRemember: boolean
  status: 'waiting' | 'approved' | 'declined' | 'closed'
}
export interface QuestionItem extends Base {
  type: 'question'; questions: Question[]; answers: Record<string, string[]>
  status: 'waiting' | 'answered' | 'closed'
}
export interface NoticeItem extends Base { type: 'notice'; text: string; level: 'info' | 'error' }
export type Item = UserItem | TextItem | ToolItem | PlanItem | ApprovalItem | QuestionItem | NoticeItem

export type Status = 'idle' | 'running' | 'waiting'
export interface SessionMeta {
  id: string; folder: string; service: ServiceId; mode: Mode; title: string
  /** サービス側の会話の番号。続きから話すときに使う */
  ref: string
  createdAt: number; updatedAt: number
  status: Status
  activity: string
}
export interface Session extends SessionMeta { items: Item[] }

export interface Settings { palette: Palette; service: ServiceId; mode: Mode; recent: string[] }
export interface ServiceState { id: ServiceId; label: string; found: boolean; hint: string }
export interface AppState { settings: Settings; services: ServiceState[]; sessions: SessionMeta[] }
export interface FileEntry { name: string; path: string; dir: boolean }
export type FileView = { kind: 'text'; text: string } | { kind: 'image'; url: string } | { kind: 'none'; note: string }
export interface ChangedFile { path: string; from?: string; state: 'added' | 'changed' | 'deleted' | 'renamed' }
export interface Changes { files: ChangedFile[]; note: string }
export interface CommitRef { name: string; kind: 'branch' | 'remote' | 'tag' | 'head'; current: boolean }
export interface Commit { hash: string; parents: string[]; author: string; at: number; refs: CommitRef[]; subject: string }
export interface History { commits: Commit[]; more: boolean; note: string }
/** added と removed は行数。文字のファイルでなければ null */
export interface CommitFile extends ChangedFile { added: number | null; removed: number | null }
export interface CommitDetail { message: string; authorEmail: string; committer: string; committerEmail: string; files: CommitFile[]; note: string }
/** at は text の中で見つかった位置 */
export interface SearchHit { path: string; line: number; text: string; at: number }
export interface SearchResult { hits: SearchHit[]; note: string }
export interface FileDiff { before: string; after: string; note: string }
export interface PhoneDevice { id: string; name: string; createdAt: number; lastSeen: number }
export interface PhoneState { enabled: boolean; url: string; problem: string; devices: PhoneDevice[] }
export interface ImageInput { mime: string; data: string }

export type HubEvent =
  | { type: 'session'; meta: SessionMeta }
  | { type: 'item'; session: string; item: Item }
  | { type: 'removeItem'; session: string; id: string }
  | { type: 'deleted'; session: string }
  | { type: 'settings'; settings: Settings }

/** 画面から中心部分を呼ぶ窓口。PCではElectronの中で、スマホではTailscale越しのHTTPで呼ぶ */
export interface HubApi {
  state(): AppState
  openFolder(path: string): string
  forgetFolder(path: string): void
  listFiles(folder: string, relative: string): Promise<FileEntry[]>
  /** フォルダーの中のファイルの名前をすべて返す。Gitで無視しているものは除く */
  allFiles(folder: string): Promise<string[]>
  search(folder: string, text: string): Promise<SearchResult>
  readFile(folder: string, path: string): Promise<FileView>
  changes(folder: string): Promise<Changes>
  /** commit を渡すと、そのコミットで変わった内容。無ければ、最後のコミットと今の内容の違い */
  diff(folder: string, path: string, from?: string, commit?: string): Promise<FileDiff>
  history(folder: string, count: number): Promise<History>
  commit(folder: string, hash: string): Promise<CommitDetail>
  setSettings(patch: Partial<Pick<Settings, 'palette' | 'service' | 'mode'>>): void
  createSession(folder: string, service: ServiceId, mode: Mode): SessionMeta
  getSession(id: string): Session
  setMode(id: string, mode: Mode): void
  rename(id: string, title: string): void
  deleteSession(id: string): Promise<void>
  send(id: string, text: string, images: ImageInput[]): Promise<void>
  approvePlan(id: string, item: string): void
  resolveApproval(id: string, item: string, decision: 'once' | 'session' | 'no'): void
  answerQuestion(id: string, item: string, answers: Record<string, string[]>): void
  stop(id: string): Promise<void>
  image(id: string, name: string): Promise<string>
}
