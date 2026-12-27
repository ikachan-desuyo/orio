import fs from 'node:fs'
import path from 'node:path'
import type { Limit, ModelInfo } from '../shared.ts'
import type { Adapter, Run } from './adapter.ts'
import { CodexAdapter, type Tokens } from './codex.ts'
import { childEnv, findTool } from './tools.ts'

type Json = Record<string, any>
/** APIキーの置き場。暗号化のしかたは、アプリの側で決める */
export interface KeyBox { get(): string; set(key: string): void | Promise<void> }

const API = 'https://api.venice.ai/api/v1'
const KEY_ENV = 'VENICE_API_KEY'
/** 一覧に標準の印が無いときに使う */
const FALLBACK = 'deepseek-v4-pro-0813'
const CATALOG_TIME = 60 * 60_000
/** 大きい画像を読み込むと、Veniceの送信サイズの上限に達して、その会話が続けられなくなる */
const IMAGE_NOTE = `ユーザーに見せるためだけに、ローカルの画像ファイルを view_image などで読み込まないでください。チャットに表示するには、Markdown の ![説明](相対パス) と書くだけで足ります。大きい画像を読み込むと、Veniceの送信サイズの上限に達して、会話を続けられなくなります。画像の中身を確かめるよう頼まれたときだけ読み込んでください。`

/** Veniceのエラーを、分かる言葉にする。413は本文がHTMLのことがあるので、そのまま見せない */
export function veniceError(text: string): string {
  if (/\b413\b|payload too large|request entity too large/i.test(text)) return '送った画像や会話の合計サイズが大きすぎるため、Veniceが受け付けられませんでした。履歴に大きい画像が残っている場合は、新しいタスクを立てて続けてください。'
  if (/\b402\b/.test(text)) return `Veniceの残高が足りないか、キーの上限に達したため、止まりました。\n${text}`
  if (/\b401\b/.test(text)) return `VeniceのAPIキーが使えませんでした。設定から登録し直してください。\n${text}`
  return text
}

/** Venice（使った分だけの従量課金）。Codexの公式ツールの接続先を変えて動かす */
export class VeniceAdapter implements Adapter {
  #codex: CodexAdapter
  #catalog: { at: number; list: Promise<Json[]> } | null = null

  constructor(private home: string, private keys: KeyBox, private api = API, private tool: () => { file: string | null; args: string[] } = () => ({ file: findTool('codex'), args: ['app-server'] }), patience?: number) {
    this.#codex = new CodexAdapter(() => this.#command(), patience, {
      name: 'Venice',
      models: () => this.models(),
      thread: async (model) => {
        const size = (await this.#specs()).find((x) => x.id === model)?.model_spec.availableContextTokens
        return { model, modelProvider: 'venice', config: size ? { model_context_window: size } : {} }
      },
      explain: veniceError,
      instructions: IMAGE_NOTE,
      spent: async (run, model, tokens) => {
        const cost = await this.#cost(model, tokens)
        run.sink.notice(cost === null ? 'Veniceの使用料: 単価が分からないため、計算できませんでした。' : `Veniceの使用料: 約 $${cost.toFixed(4)}（概算）`)
      },
    })
  }

  /** Codexのログイン情報、設定、連携サービスをVeniceのモデルに渡さないよう、置き場所を分ける */
  #command() {
    const key = this.keys.get()
    if (!key) throw new Error(this.missing())
    fs.mkdirSync(this.home, { recursive: true })
    fs.writeFileSync(path.join(this.home, 'config.toml'), `# Orioが起動のたびに書き直します
model_provider = "venice"
# 検索しないときも課金されることがあるため
web_search = "disabled"
tool_output_token_limit = 16000

[model_providers.venice]
name = "Venice"
base_url = ${JSON.stringify(this.api)}
env_key = "${KEY_ENV}"
wire_api = "responses"

[windows]
sandbox = "unelevated"

[features]
apps = false

# 子のAIで使用料が膨らむのを防ぐ
[agents]
enabled = false

# 実行するコマンドにはキーを見せない
[shell_environment_policy]
exclude = ["${KEY_ENV}"]
`)
    return { ...this.tool(), env: childEnv({ [KEY_ENV]: key, CODEX_HOME: this.home }) }
  }

  missing() { return this.keys.get() ? '' : 'VeniceのAPIキーを登録すると使えます。使った分だけ、Veniceの料金がかかります。' }

  async run(run: Run) {
    if (!this.keys.get()) throw new Error(this.missing())
    if (run.images.length) {
      const model = run.model || this.#standard(await this.#specs()), spec = (await this.#specs()).find((x) => x.id === model)?.model_spec
      if (spec && !spec.capabilities?.supportsVision) throw new Error(`${spec.name}は画像を読めません。画像を外すか、画像を読めるモデルに変えてください。`)
    }
    return this.#codex.run(run)
  }

  /** モデルの一覧。キーが要らない公開の情報 */
  #specs(): Promise<Json[]> {
    if (!this.#catalog || Date.now() - this.#catalog.at > CATALOG_TIME) {
      const list = (async () => {
        const response = await fetch(`${this.api}/models?type=text`, { signal: AbortSignal.timeout(15_000) })
        if (!response.ok) throw new Error(`Veniceのモデルの一覧を受け取れませんでした（HTTP ${response.status}）。`)
        return ((await response.json()) as Json).data as Json[]
      })()
      this.#catalog = { at: Date.now(), list }
      list.catch(() => { this.#catalog = null })
    }
    return this.#catalog.list
  }
  #standard(list: Json[]) { return list.find((x) => x.model_spec.traits?.includes('default_code'))?.id ?? FALLBACK }

  async models(): Promise<ModelInfo[]> {
    const list = await this.#specs(), standard = this.#standard(list)
    const usable = list.filter(({ id, model_spec: x }) => !x.offline && !id.startsWith('e2ee-') && x.capabilities?.supportsFunctionCalling && x.capabilities.supportsResponseSchema && x.pricing?.input && x.pricing.output
      && !(Date.parse(x.deprecation?.removesAt) < Date.now()))
    const price = (x: Json) => x.model_spec.pricing.input.usd + x.model_spec.pricing.output.usd
    return usable.sort((a, b) => Number(b.id === standard) - Number(a.id === standard) || price(a) - price(b)).map(({ id, model_spec: x }) => ({
      id, label: x.name ?? id, efforts: x.capabilities.reasoningEffortOptions ?? [], effort: x.capabilities.defaultReasoningEffort ?? '', standard: id === standard,
      note: `$${x.pricing.input.usd} / $${x.pricing.output.usd}`,
      detail: `100万トークンあたり 入力 $${x.pricing.input.usd}、出力 $${x.pricing.output.usd}。${x.privacy === 'private' ? 'Veniceは内容を記録しません' : x.privacy === 'anonymized' ? '内容は、匿名にして他社へ送られます' : ''}。画像は${x.capabilities.supportsVision ? '読めます' : '読めません'}。`,
    }))
  }

  async #cost(model: string, { input, cached, output }: Tokens): Promise<number | null> {
    const price = (await this.#specs().catch(() => [])).find((x) => x.id === model)?.model_spec.pricing
    if (!price?.input || !price.output) return null
    return ((input - cached) * price.input.usd + cached * (price.cache_input?.usd ?? price.input.usd) + output * price.output.usd) / 1_000_000
  }

  /** キーが使えるかを調べて、残高の説明を返す。料金はかからない */
  async #check(key: string): Promise<string> {
    let response: Response
    try { response = await fetch(`${this.api}/api_keys/rate_limits`, { headers: { authorization: `Bearer ${key}` }, redirect: 'error', signal: AbortSignal.timeout(20_000) }) } catch { throw new Error('Veniceに接続できませんでした。') }
    if ([401, 402, 403].includes(response.status)) throw new Error('このキーは使えませんでした。コピーした内容を確かめてください。')
    if (!response.ok) throw new Error(`Veniceがエラーを返しました（HTTP ${response.status}）。`)
    const { data } = await response.json() as Json, own: Json = data?.balances ?? {}
    const parts = ([['USD', '$'], ['BUNDLED_CREDITS', 'プラン付属 $'], ['DIEM', 'DIEM ']] as const).filter(([name]) => typeof own[name] === 'number').map(([name, head]) => `${head}${own[name].toFixed(2)}`)
    const text = parts.length ? `残高 ${parts.join('、')}` : '残高は分かりませんでした'
    return data?.accessPermitted === false ? `このキーでは今は使えません（${text}）` : text
  }
  balance() { return this.#check(this.keys.get()) }

  /** 空なら登録を消す */
  async setKey(key: string): Promise<string> {
    if (key && !/^[\x21-\x7e]{10,300}$/.test(key)) throw new Error('キーの形が正しくありません。コピーした内容を確かめてください。')
    const note = key ? await this.#check(key) : ''
    await this.keys.set(key)
    // 次に使うときに、新しいキーで起動し直す
    this.#codex.close()
    return note
  }
  async limits(): Promise<Limit[]> { return [] }
  close() { this.#codex.close() }
}
