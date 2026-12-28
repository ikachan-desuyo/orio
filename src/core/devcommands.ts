import path from 'node:path'
import { commandRisk, isInside } from './risk.ts'
import { isGuarded, real, type Trust } from './trust.ts'

/**
 * 「普段の開発コマンドとGit管理」（dev）を任せたときに、確かめずに動かしてよいコマンドかを決める。
 * 危ないものを探して除く（ブラックリスト）のではなく、知っている形のコマンドと引数だけを通す。
 * 読み切れない書き方（未対応の変数、サブシェル、リダイレクト、知らない記号など）は、すべて今までどおり確かめる。
 * PowerShell の if と exit は、条件と終了コードを確認できる形に限って受け付ける。
 */

type Token =
  | { t: 'word'; v: string; raw: string }
  | { t: 'sep' }
  | { t: 'pipe' }
  | { t: 'open' | 'close' | 'begin' | 'end' }
  | { t: 'status' | 'exitcode' }
  | { t: 'redirect' }

/** 出力を捨てるか、まとめるだけのリダイレクト。ファイルには書かない */
const REDIRECT = /^(?:2>&1|[2*]?>\$null|2?>\/dev\/null)(?=[\s;|)}]|$)/i
/** 引用符の外で使える文字。~ と ^ は先頭以外だけ（HEAD~1 など） */
const PLAIN = /[A-Za-z0-9_\-./\\:=*~^]/

/** コマンドを、言葉とつなぎの記号に分ける。読み切れない書き方なら null */
export function lex(command: string): Token[] | null {
  // PowerShell は飾りの引用符も引用符として読むので、どこにあっても断る
  if (/[‘-‟\u0000]/.test(command)) return null
  const out: Token[] = []
  const s = command
  let i = 0
  while (i < s.length) {
    const c = s[i]!
    if (c === ' ' || c === '\t') { i++; continue }
    if (c === '\n' || c === '\r' || c === ';') { out.push({ t: 'sep' }); i++; continue }
    if (s.startsWith('&&', i) || s.startsWith('||', i)) { out.push({ t: 'sep' }); i += 2; continue }
    if (c === '|') { out.push({ t: 'pipe' }); i++; continue }
    if (c === '(') { out.push({ t: 'open' }); i++; continue }
    if (c === ')') { out.push({ t: 'close' }); i++; continue }
    if (c === '{') { out.push({ t: 'begin' }); i++; continue }
    if (c === '}') { out.push({ t: 'end' }); i++; continue }
    const redirect = REDIRECT.exec(s.slice(i))
    if (redirect) { out.push({ t: 'redirect' }); i += redirect[0].length; continue }
    if (c === '$') {
      const found = /^\$(\?|lastexitcode)(?![\w:])/i.exec(s.slice(i))
      if (!found) return null
      out.push({ t: found[1] === '?' ? 'status' : 'exitcode' })
      i += found[0].length
      continue
    }
    // 1つの言葉。引用符の中身はつなげる
    const start = i
    let v = '', any = false
    while (i < s.length && !/[\s;|&(){}<>]/.test(s[i]!)) {
      const d = s[i]!
      if (d === "'") {
        const close = s.indexOf("'", i + 1)
        if (close < 0) return null
        v += s.slice(i + 1, close)
        i = close + 1
      } else if (d === '"') {
        let j = i + 1
        while (j < s.length && s[j] !== '"') j++
        if (j >= s.length) return null
        const inner = s.slice(i + 1, j)
        // 変数・式の展開と、シェルごとに意味の違う \" は断る
        if (/[$`]/.test(inner) || inner.endsWith('\\')) return null
        v += inner
        i = j + 1
      } else if (PLAIN.test(d)) {
        if ((d === '~' || d === '^' || d === '*') && !any) return null
        if (d === '~' && /[=:]$/.test(v)) return null
        // bash では \ が次の文字を打ち消すので、引用符や記号の前の \ は断る
        if (d === '\\' && i + 1 < s.length && !/[A-Za-z0-9_.\-]/.test(s[i + 1]!)) return null
        v += d
        i++
      } else return null
      any = true
    }
    if (!any) return null
    out.push({ t: 'word', v, raw: s.slice(start, i) })
  }
  return out
}

/** 1つのコマンドとパイプ内の位置、または読み取った exit 文 */
type Simple = { words: string[]; filter: boolean } | { keyword: 'exit' }

/** if (前の結果) { … } else { … } の形だけを、中のコマンドの並びとして読む。どちらに進んでも、すべてのコマンドを確かめる */
export function parse(tokens: Token[]): Simple[] | null {
  const found: Simple[] = []
  let i = 0
  const word = (v?: string) => {
    const x = tokens[i]
    return x?.t === 'word' && (v === undefined || x.v.toLowerCase() === v) ? x : null
  }
  const condition = (): boolean => {
    if (tokens[i]?.t !== 'open') return false
    i++
    if (word('-not')) i++
    if (tokens[i]?.t === 'status') i++
    else if (tokens[i]?.t === 'exitcode') {
      i++
      if (!word() || !/^-(eq|ne|gt|lt|ge|le)$/i.test((tokens[i] as { v: string }).v)) return false
      i++
      if (!word() || !/^\d+$/.test((tokens[i] as { v: string }).v)) return false
      i++
    } else return false
    if (tokens[i]?.t !== 'close') return false
    i++
    return true
  }
  const block = (): boolean => {
    if (tokens[i]?.t !== 'begin') return false
    i++
    if (!list(true)) return false
    if (tokens[i]?.t !== 'end') return false
    i++
    return true
  }
  const statement = (): boolean => {
    if (word('if')) {
      i++
      if (!condition() || !block()) return false
      while (word('elseif')) { i++; if (!condition() || !block()) return false }
      if (word('else')) { i++; if (!block()) return false }
      return true
    }
    // exit はシェルの構文として、引数を省略するか、終了コードをひとつだけ渡す形を読む
    if (word()?.raw.toLowerCase() === 'exit') {
      i++
      const arg = tokens[i]
      if (arg?.t === 'exitcode' || (arg?.t === 'word' && /^\d+$/.test(arg.raw))) i++
      found.push({ keyword: 'exit' })
      return true
    }
    let filter = false
    for (;;) {
      const words: string[] = []
      while (tokens[i]?.t === 'word') words.push((tokens[i++] as { v: string }).v)
      while (tokens[i]?.t === 'redirect') i++
      if (!words.length) return false
      found.push({ words, filter })
      if (tokens[i]?.t !== 'pipe') return true
      i++
      filter = true
    }
  }
  const list = (inner: boolean): boolean => {
    for (;;) {
      while (tokens[i]?.t === 'sep') i++
      if (i >= tokens.length || (inner && tokens[i]?.t === 'end')) return true
      if (!statement()) return false
      const next = tokens[i]
      if (next && next.t !== 'sep' && !(inner && next.t === 'end')) return false
    }
  }
  if (!list(false) || i < tokens.length) return null
  return found
}

/** 引数を確かめるための道具 */
interface Context { inside(file: string): boolean }

/** オプションと位置の引数の決まり */
interface Spec {
  /** 値を取らないオプション */
  flags?: string[]
  /** 次の言葉を値に取るオプション。値は場所として見ない */
  values?: string[]
  /** 次の言葉を場所に取るオプション */
  places?: string[]
  /** --x= のように、値をつなげて書くオプション */
  joined?: string[]
  /** -5 や -U3 のような形 */
  patterns?: RegExp[]
  /** 位置の引数の決まり */
  args?: 'paths' | 'refs' | 'names' | 'remote' | 'text' | 'none'
  /** 位置の引数の数の上限 */
  max?: number
  /** 位置の引数の数の下限 */
  min?: number
  /** -- の後ろを、そのまま渡す引数として受け付ける（場所だけ、オプションは不可） */
  pass?: boolean
  /** このどれかのオプションが無いと通さない */
  needs?: string[]
}

const NAME = /^[\w][\w./~^-]*$/
/** リモートの名前。URL や場所は、範囲の外への書き込みになりうるので受け付けない */
const REMOTE = /^[\w][\w.-]*$/

/** HEAD~1、main..dev、HEAD:src/a.ts、または範囲の中の場所 */
function refOrPath(arg: string, ctx: Context): boolean {
  if (NAME.test(arg) && !/[\\/]/.test(arg)) return true
  const blob = /^([\w][\w.~^-]+):(.*)$/.exec(arg)
  if (blob) return !path.isAbsolute(blob[2]!) && !blob[2]!.split(/[\\/]/).includes('..')
  return ctx.inside(arg)
}

function positional(kind: Spec['args'], arg: string, ctx: Context, index: number): boolean {
  if (arg.startsWith('-')) return false
  switch (kind) {
    case 'paths': return ctx.inside(arg)
    case 'refs': return refOrPath(arg, ctx)
    case 'names': return NAME.test(arg) && !arg.includes('..') && !arg.includes('\\')
    // 1つめはリモートの名前、2つめからは src:dst の形の名前（+ や :dst だけの削除は不可）
    case 'remote': return index === 0 ? REMOTE.test(arg) : /^[\w][\w./-]*(:[\w][\w./-]*)?$/.test(arg) && !arg.includes('..')
    case 'text': return true
    default: return false
  }
}

function matches(spec: Spec, args: string[], ctx: Context): boolean {
  let count = 0, passing = false
  const seen = new Set<string>()
  for (let k = 0; k < args.length; k++) {
    const arg = args[k]!
    if (passing) {
      // PowerShell は -- を捨てることがあるので、渡す引数にもオプションは許さない
      if (arg.startsWith('-') || !ctx.inside(arg)) return false
      continue
    }
    if (arg === '--') {
      if (spec.pass) { passing = true; continue }
      if (spec.args !== 'paths' && spec.args !== 'refs') return false
      continue
    }
    if (arg.startsWith('-') && arg !== '-') {
      seen.add(arg)
      if (spec.flags?.includes(arg)) continue
      if (spec.values?.includes(arg) || spec.places?.includes(arg)) {
        const value = args[++k]
        if (value === undefined) return false
        if (spec.places?.includes(arg) && !ctx.inside(value)) return false
        continue
      }
      if (spec.joined?.some((x) => arg.startsWith(x) && arg.length > x.length)) { seen.add(spec.joined.find((x) => arg.startsWith(x))!); continue }
      if (spec.patterns?.some((x) => x.test(arg))) continue
      return false
    }
    if (!positional(spec.args ?? 'none', arg, ctx, count)) return false
    count++
  }
  if (spec.max !== undefined && count > spec.max) return false
  if (spec.min !== undefined && count < spec.min) return false
  if (spec.needs && !spec.needs.some((x) => seen.has(x))) return false
  return true
}

/** git のログや差分を見るときに、よく使うオプション */
const LOOK = {
  flags: ['--oneline', '--graph', '--decorate', '--no-decorate', '--all', '--stat', '--shortstat', '--numstat', '--name-only', '--name-status', '-p', '--patch', '--no-patch', '-s',
    '--no-merges', '--merges', '--first-parent', '--reverse', '--abbrev-commit', '--no-color', '--color', '--follow', '--date-order', '--topo-order', '--summary', '--raw',
    '--cached', '--staged', '--check', '-w', '--ignore-all-space', '-b', '--ignore-space-change', '-R', '--minimal', '--no-renames', '-M', '--find-renames', '--word-diff', '--full-diff', '--left-right', '--cherry-pick'],
  values: ['-n', '--max-count', '--author', '--since', '--until', '--after', '--before', '--grep', '--format', '--pretty', '--date', '--skip', '-S', '-G', '-L'],
  joined: ['--max-count=', '--author=', '--since=', '--until=', '--after=', '--before=', '--grep=', '--format=', '--pretty=', '--date=', '--skip=', '--decorate=', '--color=',
    '--stat=', '--word-diff=', '--diff-filter=', '--unified=', '--relative=', '--abbrev=', '-S', '-G'],
  patterns: [/^-\d+$/, /^-n\d+$/, /^-U\d+$/],
  args: 'refs',
} satisfies Spec

/** 通常のGit管理。履歴を書き換える・捨てる・消す操作と、設定を変える操作は入れない */
const GIT: Record<string, Spec | ((args: string[], ctx: Context) => boolean)> = {
  status: { flags: ['-s', '--short', '-b', '--branch', '--porcelain', '-v', '--verbose', '--long', '--show-stash', '--ignored', '-uno', '-unormal', '-uall', '--ahead-behind', '--no-ahead-behind'], joined: ['--porcelain=', '--untracked-files=', '--ignored='], args: 'paths' },
  diff: LOOK,
  log: LOOK,
  show: LOOK,
  shortlog: { flags: ['-s', '-n', '-e', '-sn', '-sne', '--summary', '--numbered', '--email', '--all', '--no-merges'], joined: ['--since=', '--until=', '--author='], args: 'refs' },
  blame: { flags: ['-w', '-s', '-e', '--porcelain', '--line-porcelain', '-M'], values: ['-L'], args: 'refs' },
  describe: { flags: ['--tags', '--always', '--dirty', '--long', '--all'], joined: ['--abbrev=', '--match='], args: 'names' },
  'rev-parse': { flags: ['--abbrev-ref', '--show-toplevel', '--short', '--verify', '--is-inside-work-tree', '--symbolic-full-name', '--show-prefix', '-q', '--quiet'], joined: ['--short='], args: 'refs' },
  'ls-files': { flags: ['-m', '--modified', '-o', '--others', '--exclude-standard', '-c', '--cached', '-d', '--deleted', '-s', '--stage', '-u', '--unmerged'], args: 'paths' },
  branch: {
    flags: ['-a', '--all', '-r', '--remotes', '-v', '-vv', '--verbose', '--list', '-l', '--show-current', '--no-color', '--color', '--merged', '--no-merged', '--track', '--no-track'],
    joined: ['--sort=', '--format=', '--contains=', '--merged=', '--no-merged=', '--points-at=', '--set-upstream-to='], values: ['--contains', '--sort', '--format'], args: 'names', max: 2,
  },
  add: { flags: ['-A', '--all', '-u', '--update', '-N', '--intent-to-add', '-v', '--verbose', '-n', '--dry-run', '--no-all'], args: 'paths' },
  commit: { flags: ['-a', '--all', '-am', '-q', '--quiet', '-v', '--verbose', '-s', '--signoff', '--allow-empty'], values: ['-m', '--message'], joined: ['--message='], args: 'paths' },
  push: { flags: ['-u', '--set-upstream', '-q', '--quiet', '-v', '--verbose', '--tags', '--follow-tags', '-n', '--dry-run', '--no-progress'], args: 'remote', max: 4 },
  pull: { flags: ['--ff-only', '--no-rebase', '--rebase', '-r', '--no-edit', '-q', '--quiet', '-v', '--verbose', '--tags', '--prune', '-p', '--autostash'], args: 'remote', max: 2 },
  fetch: { flags: ['--all', '--prune', '-p', '--tags', '--no-tags', '-q', '--quiet', '-v', '--verbose'], args: 'remote', max: 2 },
  switch: { flags: ['-c', '--create', '--detach', '-q', '--quiet', '--track', '--no-track', '-t'], args: 'names', min: 1, max: 2 },
  // 名前だけの checkout はファイルの変更を捨てることもあるので、新しいブランチを作る形だけ
  checkout: { flags: ['-b', '-q', '--quiet', '--track', '--no-track'], args: 'names', min: 1, max: 2, needs: ['-b'] },
  merge: { flags: ['--no-ff', '--ff-only', '--ff', '--no-edit', '--continue', '-q', '--quiet', '--squash', '--stat', '--no-stat'], values: ['-m'], args: 'names' },
  tag: { flags: ['-l', '--list', '-n', '-a', '--annotate'], values: ['-m', '--message'], joined: ['--sort=', '--contains=', '--points-at='], args: 'names', max: 2 },
  stash: (args, ctx) => {
    const [sub = '', ...rest] = args
    if (sub === 'list') return matches({ flags: ['--oneline', '--stat'], args: 'none' }, rest, ctx)
    if (sub === 'show') return matches({ flags: ['-p', '--patch', '--stat', '--name-only'], args: 'names', max: 1 }, rest, ctx)
    if (sub === 'pop' || sub === 'apply') return matches({ flags: ['-q', '--quiet', '--index'], args: 'names', max: 1 }, rest, ctx)
    const push = { flags: ['-u', '--include-untracked', '-q', '--quiet', '-k', '--keep-index', '--staged', '-S'], values: ['-m', '--message'], args: 'paths' } satisfies Spec
    if (sub === 'push') return matches(push, rest, ctx)
    return (!sub || sub.startsWith('-')) && matches(push, args, ctx)
  },
  remote: (args, ctx) => {
    const [sub = '', ...rest] = args
    if (sub === 'show' || sub === 'get-url') return matches({ args: 'names', min: 1, max: 1 }, rest, ctx)
    return matches({ flags: ['-v', '--verbose'], args: 'none' }, args, ctx)
  },
  // 設定は読むだけ
  config: (args, ctx) => {
    const reads = ['--get', '--get-all', '--get-regexp', '--list', '-l']
    if (!matches({ flags: [...reads, '--show-origin', '--local', '--global', '--name-only'], args: 'names', max: 1 }, args, ctx)) return false
    return args.some((x) => reads.includes(x)) || (args.length === 1 && !args[0]!.startsWith('-'))
  },
  version: { args: 'none' },
}

function git(args: string[], ctx: Context): boolean {
  let k = 0
  // 前に付けられるのは、ページャーを使わない指定だけ。-C や -c（設定の上書き）は受け付けない
  while (args[k] === '--no-pager' || args[k] === '-P') k++
  const sub = args[k]
  if (sub === '--version' && k === args.length - 1) return true
  const spec = sub === undefined ? undefined : Object.hasOwn(GIT, sub) ? GIT[sub] : undefined
  if (!spec) return false
  const rest = args.slice(k + 1)
  return typeof spec === 'function' ? spec(rest, ctx) : matches(spec, rest, ctx)
}

/** npm などで動かすスクリプト。名前は package.json にあるものを前提に、形だけを見る */
function scripts(args: string[], ctx: Context, run: string[]): boolean {
  const [sub, ...rest] = args
  if (sub === '-v' || sub === '--version') return rest.length === 0
  if (sub === 'test' || sub === 't') return matches({ flags: ['--silent', '-s'], args: 'none', pass: true }, rest, ctx)
  if (sub !== undefined && run.includes(sub)) {
    const name = rest.findIndex((x) => !x.startsWith('-'))
    if (name < 0) return matches({ flags: ['--silent', '-s'], args: 'none' }, rest, ctx)
    if (!/^[\w][\w:.-]*$/.test(rest[name]!)) return false
    return matches({ flags: ['--silent', '-s', '--if-present'], args: 'none' }, rest.slice(0, name), ctx)
      && matches({ args: 'none', pass: true }, rest.slice(name + 1), ctx)
  }
  return false
}

const BUILD = ['--release', '--all', '--workspace', '-q', '--quiet', '--all-targets', '--lib', '--bins', '--tests', '--locked', '--offline', '-v', '--verbose']
type Check = (args: string[], ctx: Context) => boolean
/** 最初の言葉ごとの決まり。.exe などは外して、小文字で引く */
const COMMANDS: Record<string, Check> = {
  git,
  npm: (a, c) => scripts(a, c, ['run', 'run-script']) || (a[0] === 'ls' && matches({ flags: ['--all', '--json'], joined: ['--depth='], args: 'names' }, a.slice(1), c)),
  pnpm: (a, c) => scripts(a, c, ['run']),
  yarn: (a, c) => scripts(a, c, ['run']),
  bun: (a, c) => scripts(a, c, ['run']),
  // 範囲の中のスクリプトを動かすか、テストを動かす。-e などの文字列の実行や、外のモジュールの読み込みは受け付けない
  node: (a, c) => (a.length === 1 && (a[0] === '-v' || a[0] === '--version'))
    || matches({ flags: ['--test', '--experimental-strip-types', '--no-warnings', '--enable-source-maps', '--test-force-exit'], joined: ['--test-name-pattern=', '--test-timeout='], args: 'paths', min: 1, pass: true }, a, c)
    || (a.includes('--test') && matches({ flags: ['--test', '--experimental-strip-types', '--no-warnings', '--test-force-exit'], joined: ['--test-name-pattern=', '--test-timeout='], args: 'paths' }, a, c)),
  tsc: (a, c) => matches({ flags: ['--noEmit', '--pretty', '-b', '--build', '--listFiles', '-v', '--version'], places: ['-p', '--project'], args: 'none' }, a, c),
  cargo: (a, c) => {
    const [sub, ...rest] = a
    if (sub === 'fmt') return matches({ flags: ['--check', '--all'], args: 'none' }, rest, c) && rest.includes('--check')
    return ['build', 'test', 'check', 'clippy'].includes(sub ?? '') && matches({ flags: BUILD, values: ['-p', '--package', '--features', '--bin', '--test'], joined: ['--features='], args: 'names', pass: true }, rest, c)
  },
  go: (a, c) => {
    const [sub, ...rest] = a
    return ['build', 'test', 'vet'].includes(sub ?? '') && matches({ flags: ['-v', '-race', '-short', '-cover'], values: ['-run'], places: ['-o'], joined: ['-count=', '-run=', '-timeout='], args: 'paths' }, rest, c)
  },
  dotnet: (a, c) => {
    const [sub, ...rest] = a
    return ['build', 'test'].includes(sub ?? '') && matches({ flags: ['--no-restore', '--nologo', '--no-build'], values: ['-c', '--configuration', '-v', '--verbosity', '--filter'], args: 'paths' }, rest, c)
  },
  pytest: (a, c) => matches({ flags: ['-q', '-v', '-x', '-s', '-vv', '--quiet', '--verbose', '--exitfirst'], values: ['-k', '-m'], args: 'paths' }, a, c),
  python: (a, c) => a[0] === '-m' && ['pytest', 'unittest', 'py_compile'].includes(a[1] ?? '') && matches({ flags: ['-q', '-v', '-x', '-s', '-vv'], values: ['-k'], args: 'paths' }, a.slice(2), c),
  // 読む・見るだけのもの
  ls: (a, c) => matches({ patterns: [/^-[alhRt1AF]+$/], args: 'paths' }, a, c),
  dir: (a, c) => matches({ args: 'paths' }, a, c),
  'get-childitem': (a, c) => matches({ flags: ['-Recurse', '-Force', '-Name', '-File', '-Directory'], values: ['-Filter', '-Include', '-Exclude', '-Depth'], places: ['-Path', '-LiteralPath'], args: 'paths' }, a, c),
  cat: (a, c) => matches({ patterns: [/^-[nA]+$/], args: 'paths', min: 1 }, a, c),
  type: (a, c) => matches({ args: 'paths', min: 1 }, a, c),
  'get-content': (a, c) => matches({ flags: ['-Raw'], values: ['-Tail', '-TotalCount', '-Head', '-First', '-Last', '-Encoding'], places: ['-Path', '-LiteralPath'], args: 'paths' }, a, c),
  head: (a, c) => matches({ values: ['-n', '-c'], patterns: [/^-\d+$/], args: 'paths' }, a, c),
  tail: (a, c) => matches({ values: ['-n', '-c'], patterns: [/^-\d+$/], args: 'paths' }, a, c),
  wc: (a, c) => matches({ patterns: [/^-[lwcm]+$/], args: 'paths' }, a, c),
  pwd: (a) => a.length === 0,
  'get-location': (a) => a.length === 0,
  echo: (a, c) => matches({ args: 'text' }, a, c),
  'write-output': (a, c) => matches({ args: 'text' }, a, c),
  'write-host': (a, c) => matches({ args: 'text' }, a, c),
  'test-path': (a, c) => matches({ places: ['-Path', '-LiteralPath'], args: 'paths' }, a, c),
  // 最初の位置の引数は探す文字、残りは場所
  grep: (a, c) => search(a, c, { patterns: [/^-[inlcwFvrRHhsoE]+$/], values: ['-e', '-A', '-B', '-C'], joined: ['--include=', '--exclude='] }),
  rg: (a, c) => search(a, c, { flags: ['--hidden', '--files', '--json'], patterns: [/^-[inlcwFvHS]+$/], values: ['-g', '--glob', '-t', '--type', '-e', '-A', '-B', '-C'] }),
  'select-string': (a, c) => matches({ flags: ['-SimpleMatch', '-CaseSensitive', '-NotMatch', '-List', '-Quiet', '-AllMatches'], values: ['-Pattern', '-Context'], places: ['-Path', '-LiteralPath'], args: 'paths' }, a, c),
}
const ALIASES: Record<string, string> = { gci: 'get-childitem', gc: 'get-content', sls: 'select-string', py: 'python', python3: 'python' }

function search(args: string[], ctx: Context, spec: Spec): boolean {
  // -e で探す文字を渡したときは、位置の引数はすべて場所
  if (args.includes('-e')) return matches({ ...spec, args: 'paths' }, args, ctx)
  const first = args.findIndex((x, k) => !x.startsWith('-') && !spec.values?.includes(args[k - 1] ?? ''))
  if (first < 0) return matches({ ...spec, args: 'paths' }, args, ctx)
  return matches({ ...spec, args: 'paths' }, [...args.slice(0, first), ...args.slice(first + 1)], ctx)
}

/** パイプの後ろで、前の出力を絞るだけのもの。ファイルは読まない */
const FILTERS: Record<string, Spec> = {
  'select-object': { flags: ['-Unique'], values: ['-First', '-Last', '-Skip', '-ExpandProperty', '-Property'], args: 'names' },
  select: { flags: ['-Unique'], values: ['-First', '-Last', '-Skip', '-ExpandProperty', '-Property'], args: 'names' },
  'select-string': { flags: ['-SimpleMatch', '-CaseSensitive', '-NotMatch', '-AllMatches'], values: ['-Pattern', '-Context'], args: 'text', max: 1 },
  sls: { flags: ['-SimpleMatch', '-CaseSensitive', '-NotMatch', '-AllMatches'], values: ['-Pattern', '-Context'], args: 'text', max: 1 },
  'out-string': { args: 'none' },
  'measure-object': { flags: ['-Line', '-Word', '-Character'], args: 'none' },
  'sort-object': { flags: ['-Unique', '-Descending'], args: 'names', max: 1 },
  head: { values: ['-n'], patterns: [/^-\d+$/], args: 'none' },
  tail: { values: ['-n'], patterns: [/^-\d+$/], args: 'none' },
  wc: { patterns: [/^-[lwc]+$/], args: 'none' },
  grep: { patterns: [/^-[inlcwFvE]+$/], values: ['-e', '-A', '-B', '-C'], args: 'text', max: 1 },
  findstr: { patterns: [/^\/[insvxbelr]+$/i], args: 'text', max: 1 },
}

const nameOf = (word: string) => {
  const name = word.toLowerCase().replace(/\.(exe|cmd|bat)$/, '')
  return ALIASES[name] ?? name
}

export const DEV_REASON = '任せた「普段の開発コマンドとGit管理」の形で、範囲の中なので、確かめずに許可しました。'

/** 作業場所を動かすコマンド。ユーザーが許可したあとは、その実行の間は、場所を言い切れないので自動では許可しない */
const MOVES = /(^|[\s;&|({])(cd|chdir|pushd|popd|sl|set-location|push-location|pop-location)(\.exe)?(?=[\s;&|)}]|$)/i
export const movesFolder = (command: unknown) => typeof command === 'string' && MOVES.test(command)

/**
 * dev を任せていて、コマンドのすべての部分が、知っている形で範囲の中に収まるか。
 * cwd はコマンドを動かす場所。言い切れないときは呼ぶ側で folder を渡す
 */
export function devCommand(trust: Trust | null | undefined, command: unknown, cwd: string, folder: string): boolean {
  if (!trust || !trust.kinds.includes('dev') || typeof command !== 'string' || !command.trim() || command.length > 4000) return false
  const inside = (file: string) => {
    if (!file || file.startsWith('~')) return false
    // Windows の区切りとしての \ と、bash の打ち消しとしての \ の、どちらで読んでも範囲の中
    return [file, file.replace(/\\(.)/g, '$1')].every((x) => {
      const full = real(path.resolve(cwd, x))
      return trust.roots.some((root) => isInside(root, full)) && !isGuarded(trust, full)
    })
  }
  if (!inside('.')) return false
  // 念のため、注意点の見つかったものは確かめる
  const risk = commandRisk(folder, command, cwd)
  if (risk.destructive || risk.outside.length) return false
  const tokens = lex(command)
  const parts = tokens && parse(tokens)
  if (!parts?.length) return false
  const ctx: Context = { inside }
  return parts.every((part) => {
    if ('keyword' in part) return true
    const { words, filter } = part
    const [first = '', ...args] = words
    if (!/^[A-Za-z][\w.-]*$/.test(first)) return false
    const name = nameOf(first)
    if (filter) { const spec = Object.hasOwn(FILTERS, name) ? FILTERS[name] : undefined; return !!spec && matches(spec, args, ctx) }
    const check = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined
    return !!check && check(args, ctx)
  })
}
