import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ServiceId, TrustKind, TrustSettings } from '../shared.ts'
import { isInside } from './risk.ts'

/** 1回の実行に渡す、解決済みの任せる範囲 */
export interface Trust {
  /** 任せたフォルダー。実体の場所 */
  roots: string[]
  /** 作業フォルダーの外にある、任せたフォルダー。AIのツールに追加の作業場所として渡す */
  extra: string[]
  kinds: TrustKind[]
  /** コマンドなどの確認を、公式ツールの自動判定に任せる。作業フォルダーが範囲の中のときだけ */
  auto: boolean
  /** Claude Code の許可の規則。commands を任せたときだけ入る */
  rules: string[]
  /** 範囲の中でも、自動では許可しない場所（Orioのデータ、AIの設定） */
  protect: string[]
}

export const TRUST_DEFAULTS: TrustSettings = { services: [], current: false, folders: [], kinds: [], claudeRules: [], skipAll: false }
const KINDS: TrustKind[] = ['read', 'edit', 'auto', 'dev', 'commands', 'image', 'orio']
const SERVICE_IDS: ServiceId[] = ['codex', 'claude', 'gemini', 'venice', 'copilot', 'muse']
/** どのフォルダーの中でも、許可の設定やGitの中身なので、自動では触らせない */
const GUARDED = new Set(['.git', '.claude', '.codex', '.gemini', '.agents', '.copilot', '.github', '.muse'])
const MAX_FOLDERS = 30
const MAX_RULES = 50

/** まだ無いファイルは、あるところまでの実体の場所につなげる */
export function real(file: string): string {
  const full = path.resolve(file)
  try { return fs.realpathSync.native(full) } catch {}
  const parent = path.dirname(full)
  return parent === full ? full : path.join(real(parent), path.basename(full))
}

/** 自動で許可しない場所 */
export function guardedPaths(dataRoot: string): string[] {
  const home = os.homedir()
  return [dataRoot, path.join(home, '.claude'), path.join(home, '.codex'), path.join(home, '.gemini'), path.join(home, '.claude.json')].map(real)
}

export const isGuarded = (trust: Trust, file: string) =>
  trust.protect.some((x) => isInside(x, file)) || file.split(/[\\/]/).some((part) => GUARDED.has(part.toLowerCase()))

/**
 * files がすべて任せた範囲の中で、kind が任されているか。
 * 文字列のコマンドから推し量ることはせず、AIのツールが構造で渡した場所だけを見る
 */
export function trusted(trust: Trust | null | undefined, kind: TrustKind, files: string[], base: string): boolean {
  if (!trust || !trust.kinds.includes(kind) || !files.length) return false
  return files.every((file) => {
    if (typeof file !== 'string' || !file || file.startsWith('~')) return false
    const full = real(path.resolve(base, file))
    return trust.roots.some((root) => isInside(root, full)) && !isGuarded(trust, full)
  })
}

/**
 * Claude Code の Glob と Grep が見る場所。パターンにも別のフォルダーを書けるので、合わせて返す。
 * 場所を言い切れない書き方なら null（いつもどおり確かめる）
 */
export function searchPlaces(name: string, input: Record<string, unknown>, folder: string): string[] | null {
  const base = input.path ?? folder
  const pattern = name === 'Glob' ? input.pattern : input.glob ?? ''
  if (typeof base !== 'string' || !base || base.startsWith('~') || typeof pattern !== 'string') return null
  if (!pattern) return name === 'Glob' ? null : [base]
  // 上の階層、~、[.] や {.,x} のように、展開すると別の場所になりうるもの
  if (/\.\.|^\s*~|\[[^\]]*\.|[{,(|]\s*\.|\{[^}]*[{/\\:~]|\{\s*,|,\s*[,}]/.test(pattern)) return null
  return [base, path.resolve(folder, base, pattern)]
}

/** 設定から、そのタスクで使う範囲を作る。任せていなければ null */
export function resolveTrust(settings: TrustSettings, service: ServiceId, folder: string, dataRoot: string): Trust | null {
  if (!settings.services.includes(service) || !settings.kinds.length) return null
  const here = real(folder)
  const roots = [...(settings.current ? [here] : []), ...settings.folders.map(real)]
  if (!roots.length) return null
  const protect = guardedPaths(dataRoot)
  return {
    roots, kinds: [...settings.kinds], protect,
    auto: settings.kinds.includes('auto') && (service === 'claude' || service === 'codex') && roots.some((x) => isInside(x, here)),
    extra: settings.folders.map(real).filter((x) => !isInside(here, x) && !protect.some((p) => isInside(p, x) || isInside(x, p))),
    rules: settings.kinds.includes('commands') ? [...settings.claudeRules] : [],
  }
}

/** 決めたコマンドだけを通す、狭い規則か。末尾の * 以外の広げ方や、つなぎの記号は受け付けない */
export function checkRule(rule: string): string {
  const found = /^(Bash|PowerShell)\((.+)\)$/.exec(rule)
  if (!found) return '規則は Bash(コマンド) か PowerShell(コマンド) の形で書いてください。例: Bash(npm run test:*)'
  const body = found[2]!.replace(/(:\*| \*)$/, '')
  if (!/^[\w.-]+( [\w./=@:-]+)*$/.test(body)) return `「${rule}」は広すぎるか、使えない文字が入っています。コマンドの名前から書き、* は最後にだけ付けてください。`
  return ''
}

/** 画面から届いた設定を確かめる。危ない場所や広すぎる規則は断る */
export function checkTrust(patch: Partial<TrustSettings>, now: TrustSettings, dataRoot: string, checkNewFolder?: (folder: string) => string): TrustSettings {
  const next: TrustSettings = { ...now }
  if (patch.services !== undefined) {
    if (!Array.isArray(patch.services) || patch.services.some((x) => !SERVICE_IDS.includes(x))) throw new Error('任せるAIの指定が正しくありません。')
    next.services = [...new Set(patch.services)]
  }
  if (patch.kinds !== undefined) {
    if (!Array.isArray(patch.kinds) || patch.kinds.some((x) => !KINDS.includes(x))) throw new Error('任せる操作の指定が正しくありません。')
    next.kinds = [...new Set(patch.kinds)]
  }
  if (patch.current !== undefined) {
    if (typeof patch.current !== 'boolean') throw new Error('作業フォルダーの指定が正しくありません。')
    next.current = patch.current
  }
  if (patch.folders !== undefined) {
    if (!Array.isArray(patch.folders) || patch.folders.length > MAX_FOLDERS) throw new Error('任せるフォルダーの指定が正しくありません。')
    const home = real(os.homedir()), protect = guardedPaths(dataRoot)
    next.folders = [...new Set(patch.folders.map((x) => {
      if (typeof x !== 'string' || !path.isAbsolute(x)) throw new Error('フォルダーは、ドライブから始まる場所で指定してください。')
      // スマホ独自の制限は新しく足す場所だけに適用する。保存済みの場所はそのまま残せる
      if (checkNewFolder && now.folders.includes(x)) return x
      let full: string
      if (checkNewFolder) full = checkNewFolder(x)
      else {
        try { full = fs.realpathSync.native(x) } catch { throw new Error(`フォルダーが見つかりません: ${x}`) }
        if (!fs.statSync(full).isDirectory()) throw new Error(`フォルダーではありません: ${x}`)
      }
      if (path.parse(full).root === full) throw new Error('ドライブ全体は任せられません。')
      if (isInside(full, home)) throw new Error('ホームフォルダーや、それを含むフォルダーは任せられません。')
      if (protect.some((p) => isInside(p, full) || isInside(full, p))) throw new Error('Orioのデータや、AIの設定の置き場は任せられません。')
      return full
    }))]
  }
  if (patch.claudeRules !== undefined) {
    if (!Array.isArray(patch.claudeRules) || patch.claudeRules.length > MAX_RULES) throw new Error('規則の指定が正しくありません。')
    const rules = patch.claudeRules.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean)
    for (const rule of rules) { const problem = checkRule(rule); if (problem) throw new Error(problem) }
    next.claudeRules = [...new Set(rules)]
  }
  if (patch.skipAll !== undefined) {
    if (typeof patch.skipAll !== 'boolean') throw new Error('操作確認を省略する設定の指定が正しくありません。')
    next.skipAll = patch.skipAll
  }
  return next
}

/** 前の版の設定や、壊れた設定は、任せない形に寄せる */
export function loadTrust(value: unknown): TrustSettings {
  const x = (value && typeof value === 'object' ? value : {}) as Partial<TrustSettings>
  const list = <T>(v: unknown, ok: (y: unknown) => boolean) => (Array.isArray(v) ? v.filter(ok) as T[] : [])
  return {
    services: list<ServiceId>(x.services, (y) => SERVICE_IDS.includes(y as ServiceId)),
    current: x.current === true,
    folders: list<string>(x.folders, (y) => typeof y === 'string' && path.isAbsolute(y)),
    kinds: list<TrustKind>(x.kinds, (y) => KINDS.includes(y as TrustKind)),
    claudeRules: list<string>(x.claudeRules, (y) => typeof y === 'string' && !checkRule(y)),
    skipAll: x.skipAll === true,
  }
}
