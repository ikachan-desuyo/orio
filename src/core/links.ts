import { execFile } from 'node:child_process'
import os from 'node:os'
import { SERVICES, type LinkAction, type LinkActionId, type LinkId, type LinkStatus, type ServiceId } from '../shared.ts'
import type { Adapter } from './adapter.ts'
import { childEnv, type ToolName } from './tools.ts'

/** 公式ツールを、読み取りだけのために動かす。返すのは終了コードと出力。失敗しても投げない */
export type Probe = (file: string, args: string[], cwd?: string) => Promise<{ code: number; out: string; err: string }>
export const probe: Probe = (file, args, cwd = os.tmpdir()) => new Promise((resolve) => {
  const child = execFile(file, args, { cwd, env: childEnv({ GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0', NO_COLOR: '1' }), windowsHide: true, timeout: 20_000, encoding: 'utf8', maxBuffer: 2_000_000 }, (error, out, err) => {
    const code = error ? (typeof (error as NodeJS.ErrnoException & { code?: unknown }).code === 'number' ? Number((error as { code: number }).code) : -1) : 0
    resolve({ code, out: String(out ?? ''), err: String(err ?? '') })
  })
  child.stdin?.end()
})

interface Plan {
  label: string
  tool: ToolName
  docs: string
  steps: string[]
  /** 新しい窓で動かす、公式のコマンド。引数はここで決めたものだけ */
  actions: { id: LinkActionId; label: string; args: string[]; confirm?: string; hint?: string }[]
}

/** 各サービスの、最初の手順と、PCの新しい窓で開く公式の操作 */
export const LINK_PLANS: Record<Exclude<LinkId, 'venice' | 'git'>, Plan> = {
  codex: {
    label: 'Codex', tool: 'codex', docs: 'https://developers.openai.com/codex/cli',
    steps: ['Codex CLI を入れます（npm install -g @openai/codex）。', '「ログイン」を押し、開いた窓とブラウザーで ChatGPT のアカウントを選びます。'],
    actions: [
      { id: 'login', label: 'ログイン', args: ['login'], hint: '別のアカウントに切り替えるときは、先に「ログアウト」をしてから、もう一度ログインします。' },
      { id: 'logout', label: 'ログアウト', args: ['logout'], confirm: 'このPCのCodexからログアウトします。Codexのタスクは、ログインし直すまで使えません。' },
    ],
  },
  claude: {
    label: 'Claude Code', tool: 'claude', docs: 'https://docs.claude.com/en/docs/claude-code/setup',
    steps: ['Claude Code を入れます。', '「ログイン」を押し、開いた窓とブラウザーで Claude のアカウントを選びます。'],
    actions: [
      { id: 'login', label: 'ログイン・切り替え', args: ['auth', 'login'], hint: 'ログインし直すと、そのアカウントに切り替わります。' },
      { id: 'logout', label: 'ログアウト', args: ['auth', 'logout'], confirm: 'このPCのClaude Codeからログアウトします。Claude Codeのタスクは、ログインし直すまで使えません。' },
    ],
  },
  gemini: {
    label: 'Gemini（Antigravity CLI）', tool: 'gemini', docs: 'https://antigravity.google/docs',
    steps: ['Antigravity CLI（agy）を入れます。', '「ログイン」を押し、開いた窓とブラウザーで Google のアカウントを選びます。'],
    actions: [
      { id: 'login', label: 'ログイン', args: ['login'], hint: '別のアカウントに切り替えるときは、先に「ログアウト」をしてから、もう一度ログインします。' },
      { id: 'logout', label: 'ログアウト', args: ['logout'], confirm: 'このPCのAntigravity CLIからログアウトし、保存されたログイン情報を消します。' },
    ],
  },
  copilot: {
    label: 'GitHub Copilot CLI', tool: 'copilot', docs: 'https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli',
    steps: ['GitHub Copilot CLI を入れます（winget install GitHub.Copilot か npm install -g @github/copilot）。', '「ログイン」を押し、開いた窓とブラウザーで、Copilotを契約している GitHub のアカウントを選びます。', 'ログインの情報は、公式ツールがWindowsの資格情報マネージャーに保存します。Orioは読みません。'],
    actions: [
      { id: 'login', label: 'ログイン・アカウントを足す', args: ['login'] },
      { id: 'switch', label: 'アカウントを切り替える', args: [], hint: '開いた copilot で /user switch と入れ、使うアカウントを選びます。終わったら /exit で閉じます。' },
    ],
  },
  muse: {
    label: 'Muse Code', tool: 'muse', docs: 'https://dev.meta.ai/docs/muse-code',
    steps: ['Muse Code を入れます（PowerShellで irm https://dev.meta.ai/install.ps1 | iex）。', '「ログイン」を押し、開いた muse で「Sign in with your browser」を選びます。開いたあとは /login でも選び直せます。', 'APIキーでログインすると、使った分だけ料金がかかります。サブスクリプションの枠を使うときは、ブラウザーでログインします。'],
    actions: [
      { id: 'login', label: 'ログイン・切り替え', args: [], hint: '開いた muse で /login と入れ、アカウントを選びます。終わったら閉じます。' },
      { id: 'logout', label: 'ログアウト', args: ['logout'], confirm: 'このPCのMuse Codeからログアウトし、保存されたログインとキーを消します。' },
    ],
  },
  github: {
    label: 'GitHub（GitHub CLI）', tool: 'gh', docs: 'https://cli.github.com/',
    steps: ['GitHub CLI（gh）を入れます（winget install GitHub.cli）。', '「ログイン」を押し、開いた窓の質問に答えて、ブラウザーでアカウントを選びます。', 'ここでのアカウントは、プッシュやプルのときにGitHubへつなぐためのものです。コミットに記録される名前やメールとは別です。'],
    actions: [
      { id: 'login', label: 'ログイン・アカウントを足す', args: ['auth', 'login'] },
      { id: 'switch', label: 'アカウントを切り替える', args: ['auth', 'switch'], hint: 'アカウントが2つ以上あるときに、使うものを選びます。' },
      { id: 'logout', label: 'ログアウト', args: ['auth', 'logout'], confirm: 'このPCのGitHub CLIから、アカウントのログインを外します。プッシュやプルができなくなることがあります。' },
    ],
  },
}

/** PCで開いてよい操作。画面から届いた名前を、ここで決めた中身に置き換える */
export function linkCommand(id: unknown, action: unknown, find: (name: ToolName) => string | null): { file: string; args: string[]; plan: Plan['actions'][number] } {
  const plan = LINK_PLANS[id as keyof typeof LINK_PLANS]
  const step = plan?.actions.find((x) => x.id === action)
  if (!plan || !step) throw new Error('その操作はできません。')
  const file = find(plan.tool)
  if (!file) throw new Error(`${plan.label}が見つかりません。先に入れてください。`)
  return { file, args: step.args, plan: step }
}

const actionsOf = (plan: Plan, tool: string): LinkAction[] => plan.actions.map((x) => ({ id: x.id, label: x.label, command: [tool.split(/[\\/]/).pop()!.replace(/\.exe$/i, ''), ...x.args].join(' '), confirm: x.confirm ?? '', hint: x.hint ?? '' }))
const firstLine = (text: string) => text.trim().split(/\r?\n/).find(Boolean)?.slice(0, 200) ?? ''
/** リモートの場所に入っていることがある、名前とパスワードを外す */
export const plainRemote = (url: string) => url.replace(/^(\w[\w+.-]*:\/\/)[^@/]*@/, '$1')

export interface LinkInputs {
  find(name: ToolName): string | null
  run: Probe
  adapters: Partial<Record<ServiceId, Adapter>>
  /** Veniceの使えない理由。空なら使える */
  venice: string
}

/** 各サービスの様子を、公式の読み取りだけの確かめ方で調べる。ログインの情報そのものは読まない */
export async function checkLinks(input: LinkInputs, folder: string): Promise<LinkStatus[]> {
  const { find, run } = input
  const base = (id: Exclude<LinkId, 'venice' | 'git'>): { plan: Plan; tool: string; status: LinkStatus } => {
    const plan = LINK_PLANS[id]
    const tool = find(plan.tool) ?? ''
    return { plan, tool, status: { id, label: plan.label, state: tool ? 'unknown' : 'missing', note: tool ? '' : '公式ツールが見つかりません。', tool, facts: [], steps: plan.steps, actions: tool ? actionsOf(plan, tool) : [], docs: plan.docs } }
  }
  const tasks: Promise<LinkStatus>[] = []

  tasks.push((async () => {
    const { tool, status } = base('codex')
    if (!tool) return status
    const x = await run(tool, ['login', 'status'])
    const text = `${x.out}\n${x.err}`
    if (/not logged in/i.test(text)) return { ...status, state: 'signedOut', note: 'codex login status で確かめました。ログインしていません。' }
    if (x.code === 0 && /logged in/i.test(text)) return { ...status, state: 'ready', note: 'codex login status で確かめました。', facts: [{ label: 'ログインの方法', value: firstLine(text).replace(/^logged in using\s*/i, '') }] }
    return { ...status, note: `codex login status で確かめられませんでした。${firstLine(text)}` }
  })())

  tasks.push((async () => {
    const { tool, status } = base('claude')
    if (!tool) return status
    const x = await run(tool, ['auth', 'status', '--json'])
    let data: Record<string, unknown> | null = null
    try { data = JSON.parse(x.out) } catch { /* 下で扱う */ }
    if (!data || typeof data.loggedIn !== 'boolean') return { ...status, note: `claude auth status で確かめられませんでした。${firstLine(x.err)}` }
    if (!data.loggedIn) return { ...status, state: 'signedOut', note: 'claude auth status で確かめました。ログインしていません。' }
    const facts = [
      typeof data.email === 'string' && { label: 'アカウント', value: data.email },
      typeof data.subscriptionType === 'string' && { label: '契約', value: data.subscriptionType },
      typeof data.authMethod === 'string' && { label: 'ログインの方法', value: data.authMethod },
    ].filter(Boolean) as LinkStatus['facts']
    return { ...status, state: 'ready', note: 'claude auth status で確かめました。', facts }
  })())

  tasks.push((async () => {
    const { tool, status } = base('gemini')
    if (!tool) return status
    // ログインの状態だけを示す公式のコマンドがないため、利用枠を読むだけの agy usage で確かめる
    const x = await run(tool, ['usage', '--json'])
    let groups: unknown[] = []
    try { groups = JSON.parse(x.out).command?.data?.groups ?? [] } catch { /* 下で扱う */ }
    if (x.code === 0 && groups.length) return { ...status, state: 'ready', note: 'agy usage で利用枠を読めたので、ログインしています。' }
    if (/log ?in|sign ?in|auth/i.test(`${x.out}${x.err}`)) return { ...status, state: 'signedOut', note: `agy usage で確かめました。${firstLine(x.err || x.out)}` }
    return { ...status, note: 'agy usage で利用枠を読めず、ログインの状態を確かめられませんでした。' }
  })())

  tasks.push((async () => {
    const { tool, status } = base('copilot')
    if (!tool) return status
    // 公式に、ログインの状態だけを読むコマンドがない。会話を始めたときの結果だけを手がかりにする
    const seen = input.adapters.copilot?.seen
    const when = seen ? new Date(seen.at).toLocaleString('ja') : ''
    if (seen?.ok) return { ...status, state: 'ready', note: `${when} に会話を始められました（公式ツールには、状態だけを確かめるコマンドがありません）。` }
    if (seen) return { ...status, state: 'signedOut', note: `${when} に、ログインしていないため会話を始められませんでした。` }
    return { ...status, note: '状態未確認です。公式ツールに、ログインの状態だけを確かめるコマンドがないため、最初の会話で分かります。入っているだけでは、ログイン済みとはみなしません。' }
  })())

  tasks.push((async () => {
    const { tool, status } = base('muse')
    if (!tool) return status
    const adapter = input.adapters.muse
    if (!adapter?.account) return { ...status, note: '状態未確認です。' }
    try {
      const x = await adapter.account()
      return { ...status, state: x.signedIn === null ? 'unknown' : x.signedIn ? 'ready' : 'signedOut', note: x.note, facts: x.who ? [{ label: 'アカウント', value: x.who }] : [] }
    } catch (error) { return { ...status, note: `状態未確認です。${(error as Error).message}` } }
  })())

  tasks.push((async () => {
    const { tool, status } = base('github')
    if (!tool) return status
    // --no-refresh で、確かめるときにトークンを新しくしない（読むだけにする）。トークンは出させない
    const x = await run(tool, ['auth', 'status', '--json', 'hosts', '--no-refresh'])
    let hosts: Record<string, { state?: string; active?: boolean; host?: string; login?: string; tokenSource?: string; gitProtocol?: string }[]> | null = null
    try { hosts = JSON.parse(x.out).hosts } catch { /* 下で扱う */ }
    if (!hosts) return { ...status, note: `gh auth status で確かめられませんでした。${firstLine(x.err)}` }
    const all = Object.values(hosts).flat()
    if (!all.length) return { ...status, state: 'signedOut', note: 'gh auth status で確かめました。どのアカウントにもログインしていません。' }
    const facts = all.map((a) => ({
      label: `${a.active ? '使っているアカウント' : 'ほかのアカウント'}（${a.host}）`, value: String(a.login ?? ''),
      hint: [a.state === 'success' ? '' : 'ログインの期限切れなど、問題があります', a.gitProtocol && `Gitの接続: ${a.gitProtocol}`, a.tokenSource && `保存先: ${a.tokenSource === 'keyring' ? 'Windowsの資格情報マネージャー' : a.tokenSource}`].filter(Boolean).join('、'),
    }))
    const good = all.some((a) => a.active && a.state === 'success')
    return { ...status, state: good ? 'ready' : 'signedOut', note: good ? 'gh auth status で確かめました。' : 'gh auth status で確かめました。使えるアカウントがありません。', facts }
  })())

  tasks.push((async () => {
    const tool = find('git') ?? ''
    const status: LinkStatus = { id: 'git', label: 'Git', state: tool ? 'ready' : 'missing', note: '', tool, facts: [], docs: 'https://git-scm.com/downloads/win', actions: [],
      steps: ['Git for Windows を入れます（winget install Git.Git）。', 'コミットに記録する名前とメールを決めます。これはコミットの記録に残る表示で、GitHubへのログインとは別です。'] }
    if (!tool) return { ...status, note: 'Gitが見つかりません。' }
    const get = async (args: string[], cwd?: string) => (await run(tool, ['config', ...args], cwd)).out.trim()
    const [name, email] = await Promise.all([get(['--global', '--get', 'user.name']), get(['--global', '--get', 'user.email'])])
    status.facts.push({ label: 'コミットの名前（全体）', value: name || '未設定', hint: 'git config --global user.name' }, { label: 'コミットのメール（全体）', value: email || '未設定', hint: 'git config --global user.email' })
    if (folder) {
      const [localName, localEmail, remotes] = await Promise.all([get(['--local', '--get', 'user.name'], folder), get(['--local', '--get', 'user.email'], folder), run(tool, ['remote', '-v'], folder)])
      if (localName || localEmail) status.facts.push({ label: 'コミットの名前（このフォルダーだけ）', value: localName || '全体と同じ' }, { label: 'コミットのメール（このフォルダーだけ）', value: localEmail || '全体と同じ' })
      const seen = new Set<string>()
      for (const line of remotes.out.split(/\r?\n/)) {
        const [, remote, url] = /^(\S+)\s+(\S+)\s+\(fetch\)$/.exec(line) ?? []
        if (!remote || !url || seen.has(remote)) continue
        seen.add(remote)
        status.facts.push({ label: `リモート ${remote}`, value: plainRemote(url), hint: 'プッシュやプルの相手。つなぐときのアカウントは、下のGitHubで決まります' })
      }
      if (remotes.code === 0 && !seen.size) status.facts.push({ label: 'リモート', value: 'なし', hint: 'このフォルダーには、プッシュする相手が設定されていません' })
    }
    status.note = name && email ? 'git config で確かめました。' : 'コミットの名前かメールが未設定です。'
    if (!name || !email) status.state = 'signedOut'
    return status
  })())

  const links = await Promise.all(tasks)
  const venice: LinkStatus = {
    id: 'venice', label: `${SERVICES.venice.label}（従量課金）`, state: input.venice ? (/キー/.test(input.venice) ? 'signedOut' : 'missing') : 'ready',
    note: input.venice || 'APIキーを登録済みです。', tool: '', facts: [], actions: [], docs: 'https://venice.ai/settings/api',
    steps: ['Veniceのサイトで「Inference Only」のAPIキーを作り、1日の上限を付けます。', '下の「APIキーを登録する」から貼り付けます。キーは暗号化してこのPCに保存します。', 'Codexの公式ツールを使ってつなぐので、codex が必要です（Codexへのログインは不要です）。'],
  }
  const order: LinkId[] = ['codex', 'claude', 'gemini', 'copilot', 'muse', 'venice', 'git', 'github']
  return [...links, venice].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
}
