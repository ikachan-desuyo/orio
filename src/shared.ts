// 画面と中心部分の両方で使う型。スマホの画面を足すときも、ここの形をそのまま使う。

export type ServiceId = 'codex' | 'claude' | 'gemini' | 'venice' | 'copilot' | 'muse'
export type Palette = 'shinryoku' | 'budou' | 'miru'

export const SERVICES: Record<ServiceId, { label: string; color: string; /** 使った分だけ料金がかかる。AIが勝手に始めないようにする */ metered?: boolean }> = {
  codex: { label: 'Codex', color: '#3f8f7a' },
  claude: { label: 'Claude Code', color: '#d9774b' },
  gemini: { label: 'Gemini', color: '#5b8def' },
  copilot: { label: 'Copilot', color: '#8a8f98' },
  // APIキーでのログインは従量課金になるので、勝手に始めないように扱う
  muse: { label: 'Muse Code', color: '#3d7fd6', metered: true },
  venice: { label: 'Venice', color: '#b07cc6', metered: true },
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
/** ほかのタスクから届いたものの、送り主 */
export interface Sender { id: string; title: string; service: ServiceId }
export interface UserItem extends Base { type: 'user'; text: string; images: string[]; from?: Sender; /** 頼んだことへの返事か */ reply?: boolean }
/** タスクどうしの伝言。相手の手が空くまで、受け取る側に置いておく */
export interface Message {
  id: string; at: number; from: Sender; text: string; reply: boolean
  /** 終わったら、送り主に返事を送る */
  ask: boolean
}
export interface TextItem extends Base { type: 'text'; text: string }
export interface ToolItem extends Base {
  type: 'tool'; title: string; detail: string; output: string
  status: 'running' | 'done' | 'failed' | 'declined'
  /** 実行中の通知を受けた時刻。終了の通知だけ届いた場合や古い履歴には無い */
  startedAt?: number
  /** 実行が終わった時刻。終了を確認できないまま途切れた場合は無い */
  endedAt?: number
  /** 画面に送るときに本文を省いた。開いたときに getItem で読み直す */
  clipped?: true
}
/** 前の版の「計画を確認」で出た計画。今は作られず、過去の履歴として読めるように残している */
export interface PlanItem extends Base { type: 'plan'; text: string; status: 'waiting' | 'approved' | 'closed' }
export interface ApprovalItem extends Base {
  type: 'approval'; title: string; detail: string; reason: string; risk: Risk; canRemember: boolean
  status: 'waiting' | 'approved' | 'declined' | 'closed'
  /** ユーザーが任せた範囲なので、確かめずに許可した記録 */
  auto?: boolean
}
export interface QuestionItem extends Base {
  type: 'question'; questions: Question[]; answers: Record<string, string[]>
  status: 'waiting' | 'answered' | 'closed'
}
export interface NoticeItem extends Base { type: 'notice'; text: string; level: 'info' | 'error' }
/**
 * AIが考えている間の記録。返答（TextItem）とは別のもので、ほかのタスクへの返事には使わない。
 * text は AI が中身を送らないモデルでは空のまま
 */
export interface ThoughtItem extends Base {
  type: 'thought'; text: string
  status: 'running' | 'done'
  startedAt?: number
  /** 考え終わった時刻。終わりを確認できないまま途切れた場合は無い */
  endedAt?: number
  /** 画面に送るときに本文を省いた。開いたときに getItem で読み直す */
  clipped?: true
}
/** 前のタスクから引き継いだときに、Orioが機械的に作るメモ。最初の依頼と一緒にAIへ渡す */
export interface HandoffItem extends Base { type: 'handoff'; text: string; /** 引き継ぎ元のタスク */ from: Sender }
export type Item = UserItem | TextItem | ToolItem | ThoughtItem | PlanItem | ApprovalItem | QuestionItem | NoticeItem | HandoffItem

export type Status = 'idle' | 'running' | 'waiting'
export interface ProgressStep { text: string; status: 'pending' | 'doing' | 'done' }
/** 作業。中に、AIとの会話であるタスクをいくつも持てる */
export interface Work { id: string; folder: string; title: string; createdAt: number }
/** タスク。1つのAIとの1つの会話 */
export interface SessionMeta {
  /** 入っている作業の番号 */
  work: string
  /** 作業の中で一番上に置く */
  pinned: boolean
  id: string; folder: string; service: ServiceId; title: string
  /** サービス側の会話の番号。続きから話すときに使う */
  ref: string
  createdAt: number; updatedAt: number
  status: Status
  activity: string
  /** AIから届いた、今の依頼の手順 */
  progress?: ProgressStep[]
  /** 今の依頼を始めた時刻。動いていなければ 0 か無い */
  runningSince?: number
  /** ほかのタスクをまとめる役 */
  lead: boolean
  /** 使うモデルと、考える深さ。空ならサービスの標準 */
  model: string; effort: string
  /** 標準以外のモデルを使ったことがある。会話に残るので、標準に戻すときに使う */
  picked?: boolean
  inbox: Message[]
  /** 止めたあとなど、届いた伝言を自動では渡さない */
  held: boolean
  /** 返事を待っているタスク */
  askers: { id: string }[]
  /** 完了して閉じた時刻。0 か無ければ閉じていない。閉じたタスクは通常の一覧から外し、「完了済み」に置く。会話は残す */
  closed?: number
  /** 引き継ぎ元のタスク */
  prev?: string
  /** 引き継ぎ先のタスク。あれば、このタスクには送れない */
  next?: string
  /** 引き継ぎの途中の印。決めてある引き継ぎ先の番号。起動時に残っていれば、引き継ぎを終わらせる */
  handingOff?: string
  /** 引き継ぎメモを、まだAIに渡していない */
  handoffPending?: boolean
  /** Gemini・Copilot・Muse Codeで、最後にルールを渡したときのタスクの設定と、そこからのターン数 */
  rules?: { key: string; turns: number }
}
export interface ModelInfo { id: string; label: string; efforts: string[]; /** 深さを選ばないときのもの。分からなければ空 */ effort: string; /** 選ばないときに使われるもの */ standard: boolean; /** 料金など */ note?: string; detail?: string }
/** used は使った割合（0〜100）、resetsAt は元に戻る時刻 */
export interface Limit { label: string; used: number; resetsAt: number | null }
export interface ServiceLimits { service: ServiceId; limits: Limit[]; note: string }
/** このPCの中で画像を作るソフト */
export type DrawEngine = 'comfy' | 'webui'
export const DRAW_PRESETS = {
  portrait: { label: '縦長', width: 832, height: 1216 },
  square: { label: '正方形', width: 1024, height: 1024 },
  landscape: { label: '横長', width: 1216, height: 832 },
} as const
export type DrawSize = keyof typeof DRAW_PRESETS
export const DRAW_NUMBERS = {
  width: { label: '幅', min: 64, max: 2048, step: 8 },
  height: { label: '高さ', min: 64, max: 2048, step: 8 },
  steps: { label: 'ステップ数', min: 1, max: 80, step: 1 },
  cfg: { label: 'CFG', min: 1, max: 20, step: 'any' },
  seed: { label: 'シード', min: 0, max: 4294967295, step: 1 },
} as const
export type DrawNumber = keyof typeof DRAW_NUMBERS
export function drawNumberError(name: DrawNumber, value: unknown): string {
  const { label, min, max, step } = DRAW_NUMBERS[name]
  if (typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max && (step === 'any' || value % step === 0)) return ''
  return `${label}は ${min}〜${max}${step === 8 ? ' の8の倍数' : step === 1 ? ' の整数' : ''}にしてください。`
}
/** SD WebUIの顔補正（ADetailer）の、再描画の強さ */
export const ADETAILER_DENOISE = { label: 'ADetailerの強さ', min: 0.05, max: 1, step: 'any' } as const
export function adetailerDenoiseError(value: unknown): string {
  const { label, min, max } = ADETAILER_DENOISE
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? '' : `${label}は ${min}〜${max} にしてください。`
}
/** モデルの一覧を取れないときに出す、代表的なもの */
export const ADETAILER_MODELS = ['face_yolov8n.pt', 'face_yolov8s.pt', 'hand_yolov8n.pt', 'mediapipe_face_full']
export interface DrawSettings {
  engine: DrawEngine; /** 空なら自動 */ model: string; vae: string; steps: number; cfg: number
  width: number; height: number; /** null なら毎回ランダム */ seed: number | null
  comfySampler: string; comfyScheduler: string; webuiSampler: string; webuiScheduler: string
  /** いつも付ける言葉と、いつも避ける言葉 */
  quality: string; negative: string
  /** 自分のワークフロー（ComfyUIの Export (API)）。空なら標準のもの */
  workflow: string; /** ソフトのフォルダー。空なら自動で探す */ comfyFolder: string; webuiFolder: string
  /** SD WebUIで、顔補正（ADetailer）を使うか。モデルと、再描画の強さ */
  adetailer: boolean; adetailerModel: string; adetailerDenoise: number
}
export interface DrawRequest {
  prompt: string; engine?: DrawEngine; negative?: string; size?: DrawSize; width?: number; height?: number
  model?: string; /** 空文字でソフトの既定VAE */ vae?: string; seed?: number | null; steps?: number; cfg?: number; sampler_name?: string; scheduler?: string
  /** 省略すると画像の設定に従う。SD WebUIだけ */ adetailer?: boolean; adetailer_model?: string; adetailer_denoise?: number
}
export type DrawAdetailerField = 'adetailer' | 'adetailer_model' | 'adetailer_denoise'
export type DrawWorkflowField = Exclude<keyof DrawRequest, 'engine' | 'size' | 'vae' | DrawAdetailerField>
export interface DrawChoices { models: string[]; vaes: string[]; samplers: string[]; schedulers: string[] }
export const DRAW_FALLBACKS = {
  comfy: { samplers: ['euler_ancestral', 'euler', 'dpmpp_2m', 'dpmpp_2m_sde', 'heun', 'ddim'], schedulers: ['normal', 'karras', 'exponential', 'simple', 'sgm_uniform'] },
  webui: { samplers: ['Euler a', 'Euler', 'DPM++ 2M', 'DPM++ 2M SDE', 'Heun', 'DDIM'], schedulers: ['Automatic', 'Uniform', 'Karras', 'Exponential', 'Polyexponential', 'SGM Uniform', 'KL Optimal', 'Align Your Steps', 'Simple', 'Normal', 'DDIM', 'Beta'] },
} satisfies Record<DrawEngine, Pick<DrawChoices, 'samplers' | 'schedulers'>>
export interface DrawState {
  engines: { id: DrawEngine; label: string; folder: string; running: boolean; ours: boolean }[]
  models: string[]; vaes: string[]; loras: string[]; choices: Record<DrawEngine, DrawChoices>
  workflow: { path: string; fields: DrawWorkflowField[]; error?: string } | null
  /** SD WebUIのADetailer。installed は、確かめられなければ null。note は使えないときの案内 */
  adetailer: { installed: boolean | null; models: string[]; note: string }
  /** 今していること。空なら何もしていない */ busy: string
}
export type ModelChoice = { model: string; effort: string }
export interface Session extends SessionMeta { items: Item[] }

/**
 * 任せる操作の種類。read: 読む・検索する / edit: 作る・変える（削除と移動は含めない）
 * auto: コマンドなどの確認を、公式ツールの自動判定に任せる
 * dev: Orioが形を確かめた、普段の開発コマンドと通常のGit管理（Codex、Venice、Gemini、Copilot、Muse Code）
 * commands: ユーザーが書いたClaude Codeの許可の規則に合うコマンド / image: 画像を作る / orio: 任せたフォルダーのタスクを読む・頼む・画面に出す
 */
export type TrustKind = 'read' | 'edit' | 'auto' | 'dev' | 'commands' | 'image' | 'orio'
export const TRUST_KINDS: Record<TrustKind, { label: string; hint: string }> = {
  read: { label: 'ファイルを読む・検索する', hint: '範囲の中のファイルを読むときに確かめません' },
  edit: { label: 'ファイルを作る・変える', hint: '削除と移動は、いつも確かめます' },
  auto: { label: 'コマンドなどの確認を、AIの自動判定に任せる', hint: 'Claude CodeとCodexの公式の機能です。安全かどうかをAIが見て進め、危ないと見たものは止めるか、確かめます。見落とすことがあり、範囲の外に触れるものも進むことがあります' },
  dev: { label: '普段の開発コマンドとGit管理', hint: 'Codex・Venice・Gemini・Copilot・Muse Codeで使えます。範囲の中での確認・ビルド・テストと、git status・diff・log・add・commit・push・pull などを確かめません。複数のコマンドをつないだ場合は、すべてのコマンドが条件に合うときだけ自動で許可します。強制プッシュや削除、範囲の外や .git の中に触れるもの、読み切れない書き方は確かめます。テストやビルドは、プロジェクトのスクリプトと設定のとおりに動きます' },
  commands: { label: '決めたコマンド（Claude Code）', hint: '下に書いた規則に合うコマンドだけを、確かめずに動かします' },
  image: { label: '画像を作る', hint: '範囲の中に保存するときに確かめません' },
  orio: { label: 'ほかのタスクとのやり取り', hint: '範囲の中のフォルダーのタスクを読む・頼む・画面に出すときに確かめません' },
}
/** AIごとに、任せる範囲が効くところ */
export const TRUST_REACH: Record<ServiceId, string> = {
  claude: '範囲内の読む・作る・変えるを確かめません。追加フォルダーは作業場所に足します。コマンドは、自動判定に任せるか、下に書いた規則に合うものだけです。',
  codex: '範囲内の変更を確かめません。追加フォルダーはサンドボックスの書き込み先に足します。サンドボックス内のコマンドは元から確かめません。サンドボックス外のコマンドの確認には「普段の開発コマンドとGit管理」や公式の自動判定を使えます。',
  venice: '範囲内の変更と「普段の開発コマンドとGit管理」はCodexと同じ条件で任せられます。公式の自動判定はCodexとClaude Codeで使えます。Veniceは専用のCodex設定で動きます。ほかのタスクがVeniceのタスクを立てたり、モデルを変えたりするときは、料金に関わるため確かめます。',
  gemini: '範囲内の読む・検索する・編集するを確かめません。追加フォルダーは作業場所に足します。コマンドは「普段の開発コマンドとGit管理」に当てはまるものだけ確かめず、ほかは確かめます（自動判定は使えません）。',
  copilot: '範囲内の読む・検索する・編集するを確かめません。追加フォルダーは公式の --add-dir で足します。コマンドは「普段の開発コマンドとGit管理」に当てはまるものだけ確かめず、ほかは確かめます（自動判定は使えません）。',
  muse: '範囲内の読む・検索する・編集するを確かめません。コマンドは「普段の開発コマンドとGit管理」に当てはまるものだけ確かめず、ほかは確かめます（自動判定は使えません）。',
}
/** 確かめずに進めてよい範囲。ユーザーだけが変えられ、AIの道具からは変えられない */
export interface TrustSettings {
  /** 任せるAI */
  services: ServiceId[]
  /** 開いている作業フォルダーを任せる */
  current: boolean
  /** 追加で任せるフォルダー（中の階層も含む） */
  folders: string[]
  kinds: TrustKind[]
  /** Claude Code の許可の規則。例 Bash(npm run test:*) */
  claudeRules: string[]
  /**
   * Orioの操作確認をすべて省略する。ほかの選択が空でも、すべてのAIとOrio自身の確認を、その都度「今回だけ許可」で進める。
   * AI側にいつまでも残る許可は足さない。PCとスマホの設定画面からユーザーが変更でき、AIの道具からは変えられない
   */
  skipAll: boolean
}
/** 操作確認をすべて省略する設定で許可したときに、記録に残す理由 */
export const SKIP_ALL_REASON = '共通設定で許可'
export interface Settings {
  palette: Palette; service: ServiceId; recent: string[]; models: Partial<Record<ServiceId, ModelChoice>>; draw: DrawSettings; trust: TrustSettings
  /** 新しいタスクのサービスを、利用枠の残りで選ぶ。タスクごとに手で変えられる */
  autoService: boolean
  /** 新しいタスクのモデルを、そのサービスの標準にする。タスクごとに手で変えられる */
  autoModel: boolean
  /** Orioの窓を見ていないときに、作業の完了や確認待ちをPCの通知で知らせる */
  notifyPc: boolean
}

/** 自動で選ぶとき、これ以下の残り（%）のサービスは避ける */
export const LOW_LEFT = 20
/** 確かめられた利用枠のうち、一番少ない残り（%）。確かめられなければ null */
export function leftOf(x: ServiceLimits | undefined): number | null {
  const left = (x?.limits ?? []).filter((l) => Number.isFinite(l.used)).map((l) => Math.max(0, Math.min(100, 100 - l.used)))
  return left.length ? Math.min(...left) : null
}
/**
 * 利用枠の残りで、新しいタスクのサービスを選ぶ。従量課金のものと、枠を確かめられないものは選ばない。
 * service が null なら、比べられないか、どれも残りが少ないので、手で選んでもらう
 */
export function pickService(all: ServiceLimits[], usable: ServiceId[], prefer?: ServiceId): { service: ServiceId | null; note: string } {
  const known = usable.filter((x) => !SERVICES[x].metered).map((id) => ({ id, left: leftOf(all.find((s) => s.service === id)) }))
    .filter((x): x is { id: ServiceId; left: number } => x.left !== null)
  if (!known.length) return { service: null, note: '利用枠を確かめられたサービスがないため、自動では選べません。' }
  const enough = known.filter((x) => x.left > LOW_LEFT)
  const list = known.map((x) => `${SERVICES[x.id].label} 残り${Math.round(x.left)}%`).join('、')
  if (!enough.length) return { service: null, note: `確かめられたサービスは、どれも残りが少なくなっています（${list}）。` }
  // 同じくらいなら、前に使ったものを選ぶ
  const best = enough.reduce((a, b) => (b.left > a.left || (b.left === a.left && b.id === prefer) ? b : a))
  return { service: best.id, note: `${SERVICES[best.id].label}を選びました（${list}）。` }
}
export interface ServiceState { id: ServiceId; label: string; found: boolean; hint: string }

/** サービス連携の画面に並べるもの */
export type LinkId = ServiceId | 'git' | 'github'
/** missing: 入っていない / signedOut: ログインしていない / ready: 使える / unknown: 公式の方法で確かめられない */
export type LinkState = 'missing' | 'signedOut' | 'ready' | 'unknown'
/** PCで、公式ツールのログインなどを新しい窓で開く操作。中身はOrioの側で決めたものだけで、画面からコマンドは渡せない */
export type LinkActionId = 'login' | 'logout' | 'switch' | 'key'
export interface LinkAction { id: LinkActionId; label: string; /** 新しい窓で動かすコマンド。見せるためのもの */ command: string; /** 押す前に確かめる言葉。空なら確かめない */ confirm: string; hint: string }
export interface LinkStatus {
  id: LinkId; label: string; state: LinkState
  /** 状態の説明。どうやって確かめたかも書く */
  note: string
  /** 見つかった本体の場所 */
  tool: string
  /** 意味の違うものを分けて並べる。Gitのコミットの名前と、GitHubのアカウントなど */
  facts: { label: string; value: string; hint?: string }[]
  /** 最初にすること */
  steps: string[]
  actions: LinkAction[]
  /** 入れ方などの公式のページ */
  docs: string
}
export interface Links { at: number; folder: string; links: LinkStatus[] }
export interface AppState {
  settings: Settings; services: ServiceState[]; works: Work[]; sessions: SessionMeta[]
  /** 再起動の予約があり、動いている作業が終わるのを待っている */
  restart: boolean
  /** 予約した再起動のあとの起動か。前に見ていた場所へ戻すのに使う */
  restarted: boolean
}
/** フォルダーを選ぶ画面の1階層。problem は、そのフォルダーを開けない理由 */
export interface Places { path: string; parent: string; problem: string; folders: { name: string; path: string }[]; more: boolean }
export interface FileEntry { name: string; path: string; dir: boolean }
export type FileView = { kind: 'text'; text: string; stamp: string; /** 編集できない理由。空なら編集できる */ locked: string } | { kind: 'image'; url: string } | { kind: 'none'; note: string }
export interface ChangedFile { path: string; from?: string; state: 'added' | 'changed' | 'deleted' | 'renamed' | 'conflict'; /** まだGitに追跡されていない新しいファイル */ untracked?: boolean }
export type DiffScope = 'head' | 'staged' | 'unstaged'
export interface Changes {
  files: CommitFile[]
  staged: CommitFile[]
  unstaged: CommitFile[]
  conflict: CommitFile[]
  /** 現在のブランチ名（detached HEAD や非Gitでは空） */
  branch: string
  /** 現在のHEADの短縮ハッシュ（初回コミット前や非Gitでは空） */
  head: string
  /** 上流ブランチ名（未設定なら空） */
  upstream: string
  ahead: number
  behind: number
  remotes: string[]
  doing: GitDoing
  note: string
}
export const emptyChanges = (note = ''): Changes => ({
  files: [], staged: [], unstaged: [], conflict: [], branch: '', head: '', upstream: '', ahead: 0, behind: 0, remotes: [], doing: '', note,
})
export interface CommitRef { name: string; kind: 'branch' | 'remote' | 'tag' | 'head' | 'stash'; current: boolean }
export interface Commit { hash: string; parents: string[]; author: string; at: number; refs: CommitRef[]; subject: string }
export interface History { commits: Commit[]; more: boolean; note: string; remotes: string[]; doing: GitDoing }
/** 途中で止まっているGitの操作 */
export type GitDoing = '' | 'merge' | 'rebase' | 'cherry-pick' | 'revert'
export type GitTarget = { kind: 'branch' | 'remote' | 'commit'; name: string }
export type GitAction =
  | { do: 'fetch' | 'continue' | 'abort' }
  | { do: 'stage' | 'unstage' | 'discard'; paths: string[] | 'all' }
  | { do: 'commit'; message: string; stageAll?: boolean }
  | { do: 'sync'; remote?: string }
  | { do: 'checkout' | 'deleteRemoteBranch' | 'deleteTag' | 'pull'; name: string }
  | { do: 'checkoutRemote'; name: string; as: string }
  | { do: 'detach' | 'cherryPick' | 'revert' | 'drop' | 'stashApply' | 'stashPop' | 'stashDrop'; hash: string }
  | { do: 'branch'; name: string; hash: string; checkout: boolean }
  | { do: 'renameBranch'; name: string; to: string }
  | { do: 'deleteBranch'; name: string; force: boolean }
  | { do: 'merge'; target: GitTarget; noFf: boolean }
  | { do: 'rebase'; target: GitTarget }
  | { do: 'tag'; name: string; hash: string; message: string }
  | { do: 'pushTag'; name: string; remote: string }
  | { do: 'push'; name: string; remote: string; force: boolean }
  | { do: 'reset'; hash: string; mode: 'soft' | 'mixed' | 'hard' }
  | { do: 'stash'; message: string; untracked: boolean }
  | { do: 'stashBranch'; hash: string; name: string }
export interface GitResult { note: string }
/** added と removed は行数。文字のファイルでなければ null */
export interface CommitFile extends ChangedFile { added: number | null; removed: number | null }
export interface CommitDetail { message: string; authorEmail: string; committer: string; committerEmail: string; files: CommitFile[]; note: string }
/** at は text の中で見つかった位置 */
export interface SearchHit { path: string; line: number; text: string; at: number }
export interface SearchResult { hits: SearchHit[]; note: string }
export interface FileDiff { before: string; after: string; note: string }
export interface PhoneDevice { id: string; name: string; createdAt: number; lastSeen: number }
export interface PendingApproval { session: SessionMeta; item: ApprovalItem }
/** スマホの通知の様子。key はブラウザーに渡す公開鍵 */
export interface PushState {
  on: boolean; key: string
  /** 許可待ちを知らせる（前の版で登録した端末も、知らせる） */
  approval: boolean
  /** 作業の完了と、質問の答え待ちを知らせる（前の版で登録した端末は、知らせない） */
  done: boolean
  /** 直近に配信サービスへ送った結果。届け先のURLや鍵は含めない */
  last?: PushResult
  /** 最後に配信サービスが受け取った時刻 */
  lastOk?: number
}
/** 配信サービスへ1回送った結果。note は状態の番号と、応答の短い抜粋だけ */
export interface PushResult { at: number; ok: boolean; note?: string }
export interface PhoneState { enabled: boolean; url: string; problem: string; devices: PhoneDevice[] }
export interface ImageInput { mime: string; data: string }

/** AIが、ユーザーの画面に出せるもの */
export const VIEWS = ['file', 'diff', 'history', 'work', 'files', 'changes', 'search', 'images', 'task', 'limits', 'settings', 'keys', 'terminal'] as const
export interface ShowRequest { view?: (typeof VIEWS)[number]; path?: string; line?: number; text?: string; task?: string; zoom?: 'in' | 'out' | 'reset' }
export type HubEvent =
  /** AIからの、画面に出す頼み。session を見ている画面だけが応じる */
  | { type: 'show'; session: string; show: ShowRequest }
  | { type: 'session'; meta: SessionMeta }
  | { type: 'item'; session: string; item: Item }
  | { type: 'removeItem'; session: string; id: string }
  | { type: 'deleted'; session: string }
  /** フォルダーの中か、Gitの記録が変わった */
  | { type: 'files'; folder: string }
  | { type: 'settings'; settings: Settings }
  | { type: 'services'; services: ServiceState[] }
  /** 画像を作る様子が変わった。folder は、画像が増えたフォルダー */
  | { type: 'draw'; busy: string; folder?: string }
  | { type: 'work'; work: Work }
  | { type: 'workDeleted'; work: string }
  /** 再起動の予約が変わった。problem は、始められずに取りやめた理由 */
  | { type: 'restart'; waiting: boolean; problem?: string }
  /**
   * ユーザーに知らせたい区切り。done: 終わった / failed: 問題が起きて終わった / question: 質問の答え待ち / approval: 許可待ち。
   * 手で止めたもの、再起動での復元、依頼元に返事をしただけのもの、ほかのタスクの返事を待つものでは出ない
   */
  | { type: 'attention'; session: string; kind: AttentionKind }
  /** PCの通知を押したときに、そのタスクを開く。PCの窓にだけ送る */
  | { type: 'openTask'; session: string }

export type AttentionKind = 'done' | 'failed' | 'question' | 'approval'

/** 画面から中心部分を呼ぶ窓口。PCではElectronの中で、スマホではTailscale越しのHTTPで呼ぶ */
export interface HubApi {
  state(): AppState
  /** Orioの再起動を予約する。動いている作業がすべて終わってから再起動する */
  restart(): void
  cancelRestart(): void
  openFolder(path: string): string
  /** PCの中のフォルダーをたどる。空なら、選び始める場所の一覧 */
  browse(folder: string): Promise<Places>
  /** 新しいフォルダーを作り、場所を返す */
  makeFolder(parent: string, name: string): Promise<string>
  forgetFolder(path: string): void
  listFiles(folder: string, relative: string): Promise<FileEntry[]>
  /** フォルダーの中のファイルの名前をすべて返す。Gitで無視しているものは除く */
  allFiles(folder: string): Promise<string[]>
  search(folder: string, text: string): Promise<SearchResult>
  readFile(folder: string, path: string): Promise<FileView>
  /** 開いたときの stamp と今の中身が違えば、上書きせずに断る。返すのは新しい stamp */
  writeFile(folder: string, path: string, text: string, stamp: string): Promise<string>
  createFile(folder: string, path: string, dir: boolean): Promise<void>
  renameFile(folder: string, from: string, to: string): Promise<void>
  git(folder: string, action: GitAction): Promise<GitResult>
  changes(folder: string): Promise<Changes>
  /** commit を渡すと、そのコミットで変わった内容。無ければ、scope に応じた差分（既定は最後のコミットと今の内容） */
  diff(folder: string, path: string, from?: string, commit?: string, scope?: DiffScope): Promise<FileDiff>
  history(folder: string, count: number): Promise<History>
  commit(folder: string, hash: string): Promise<CommitDetail>
  setSettings(patch: Partial<Pick<Settings, 'palette' | 'service' | 'models' | 'autoService' | 'autoModel' | 'notifyPc'>>): void
  /** 任せる範囲を変える。PCと登録済みスマホの設定画面から呼べる */
  setTrust(patch: Partial<TrustSettings>): void
  /** 任せる範囲をすべて解除する。PCと登録済みスマホの設定画面から呼べる */
  clearTrust(): void
  /** fresh なら、控えを使わずに調べ直す */
  models(service: ServiceId, fresh?: boolean): Promise<ModelInfo[]>
  drawState(): Promise<DrawState>
  setDraw(patch: Partial<DrawSettings>): void
  /** 画像を作って、フォルダーの中に保存する。返すのは保存した場所 */
  draw(folder: string, request: DrawRequest): Promise<{ path: string; seed: number | null }>
  cancelDraw(): Promise<void>
  /** Orioが起動した画像生成ソフトを止める */
  quitDraw(): void
  /** すべてのサービスの、利用枠の残り。recent なら、少し前に確かめた控えがあればそれを返す */
  limits(recent?: boolean): Promise<ServiceLimits[]>
  /** サービス連携の様子。公式の読み取りだけの確かめ方を使い、ログインの情報そのものは読まない。folder を渡すと、そのフォルダーのGitの設定も見る */
  links(folder?: string, fresh?: boolean): Promise<Links>
  /** work を渡さなければ、新しい作業を作ってその中に入れる。model を渡さなければ、設定で選んであるモデル */
  createSession(folder: string, service: ServiceId, work?: string, lead?: boolean, model?: ModelChoice): SessionMeta
  /** まとめ役と、使えるAIごとのタスクをそろえた作業を作る。返すのはまとめ役 */
  createTeam(folder: string): SessionMeta
  /** VeniceのAPIキーを確かめて登録する。空なら登録を消す。返すのは残高の説明 */
  setVeniceKey(key: string): Promise<string>
  setModel(id: string, model: string, effort: string): void
  /** あるタスクから別のタスクへ伝言を渡す。ask なら、終わったあとに返事が戻る */
  pass(from: string, to: string, text: string, ask: boolean): void
  /** 止めてある伝言を、受け取ったタスクに渡す */
  deliver(id: string): void
  dropInbox(id: string): void
  /** 作業の中のタスクをすべて止める */
  stopWork(id: string): Promise<void>
  pin(id: string, pinned: boolean): void
  renameWork(id: string, title: string): void
  /** 中のタスクもすべて消す */
  deleteWork(id: string): Promise<void>
  getSession(id: string): Session
  /** 画面で開くときの形。閉じて表示する道具や思考の長い本文を省く（clipped が付く） */
  viewSession(id: string): Session
  /** 省いて送った項目の全文 */
  getItem(id: string, item: string): Item
  rename(id: string, title: string): void
  deleteSession(id: string): Promise<void>
  /** 完了して閉じる。動いている、確認を待っている、やり取りが残っている、ピン止めしているタスクは断る */
  closeTask(id: string): void
  /** 閉じたタスクを、作業の一覧に戻す */
  reopenTask(id: string): void
  /** 引き継げない理由。空なら引き継げる */
  handoffBlocker(id: string): string
  /** 同じ設定の新しいタスクを作って引き継ぐ。返すのは新しいタスク。AIはユーザーの次の送信から動く */
  handoff(id: string): SessionMeta
  send(id: string, text: string, images: ImageInput[]): Promise<void>
  resolveApproval(id: string, item: string, decision: 'once' | 'session' | 'no'): void
  /** すべてのタスクの、答えを待っている許可。古い順 */
  pendingApprovals(): PendingApproval[]
  answerQuestion(id: string, item: string, answers: Record<string, string[]>): void
  stop(id: string): Promise<void>
  image(id: string, name: string): Promise<string>
}
