import { HighlightStyle, LanguageDescription, LanguageSupport, LRLanguage, StreamLanguage, syntaxHighlighting, type TagStyle } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import type { Extension } from '@codemirror/state'
import { styleTags, tags as t, type Tag } from '@lezer/highlight'

// VS Codeの標準の暗いテーマ（Dark+）の色
const BLUE = '#569cd6', PURPLE = '#c586c0', ORANGE = '#ce9178', YELLOW = '#dcdcaa', TEAL = '#4ec9b0', SKY = '#9cdcfe'
const GREEN = '#6a9955', NUMBER = '#b5cea8', GOLD = '#d7ba7d', RED = '#d16969', GRAY = '#808080', PLAIN = '#d4d4d4'

/** どの言語でも同じ決まり */
const common: TagStyle[] = [
  { tag: [t.keyword, t.definitionKeyword, t.modifier, t.operatorKeyword, t.self, t.null, t.bool, t.atom, t.special(t.brace), t.function(t.punctuation)], color: BLUE },
  { tag: [t.controlKeyword, t.moduleKeyword, t.processingInstruction], color: PURPLE },
  { tag: [t.string, t.special(t.string), t.character, t.attributeValue, t.monospace], color: ORANGE },
  { tag: t.regexp, color: RED },
  { tag: t.escape, color: GOLD },
  { tag: [t.number, t.integer, t.float, t.unit, t.color], color: NUMBER },
  { tag: t.comment, color: GREEN },
  { tag: [t.variableName, t.propertyName, t.attributeName, t.definition(t.propertyName)], color: SKY },
  { tag: [t.function(t.variableName), t.function(t.definition(t.variableName)), t.function(t.propertyName), t.standard(t.variableName), t.macroName, t.meta], color: YELLOW },
  { tag: [t.typeName, t.className, t.namespace, t.annotation], color: TEAL },
  { tag: t.tagName, color: BLUE },
  { tag: [t.angleBracket, t.documentMeta], color: GRAY },
  { tag: t.labelName, color: '#c8c8c8' },
  { tag: [t.operator, t.punctuation, t.bracket, t.separator], color: PLAIN },
  { tag: t.heading, color: BLUE, fontWeight: 'bold' },
  { tag: t.strong, color: BLUE, fontWeight: 'bold' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.quote, color: GREEN },
  { tag: t.link, color: ORANGE },
  { tag: t.url, color: SKY, textDecoration: 'underline' },
  { tag: t.inserted, color: NUMBER }, { tag: t.deleted, color: ORANGE }, { tag: t.changed, color: BLUE },
]

/** 言語ごとの決まり。HTMLの中のCSSのように混ざっていても、その部分だけに効くよう、構文の一番上の名前で見分ける */
const special: Record<string, TagStyle[]> = {
  // CSS、SCSS、Less
  StyleSheet: [
    { tag: [t.tagName, t.className, t.constant(t.className), t.labelName, t.attributeName, t.definitionOperator], color: GOLD },
    { tag: [t.keyword, t.definitionKeyword, t.controlKeyword], color: PURPLE },
    { tag: [t.atom, t.color], color: ORANGE },
    { tag: t.operatorKeyword, color: YELLOW },
    { tag: t.modifier, color: BLUE },
    { tag: t.unit, color: NUMBER },
  ],
  // JavaScript、TypeScript。自分で作った部品のタグは、HTMLのタグと色を分ける
  Script: [{ tag: t.tagName, color: TEAL }, { tag: t.standard(t.tagName), color: BLUE }],
  // YAML
  Stream: [{ tag: t.definition(t.propertyName), color: BLUE }, { tag: t.content, color: ORANGE }],
  // MarkdownとHTML
  Document: [{ tag: t.processingInstruction, color: '#6796e6' }],
}

/** 先に置いた方が優先される */
export const highlighters = [
  ...Object.entries(special).map(([name, styles]) => Object.assign(HighlightStyle.define(styles), { scope: (type: { name: string }) => type.name === name })),
  HighlightStyle.define(common),
]
export const colors: Extension = highlighters.map((x) => syntaxHighlighting(x))

/** VS Codeと分類が違うところの直し */
const script = { 'await yield of as satisfies': t.controlKeyword }
const FIXES: Record<string, Record<string, Tag>> = {
  JavaScript: script, TypeScript: script, JSX: script, TSX: script,
  Python: { from: t.moduleKeyword, 'Decorator/VariableName': t.function(t.variableName), 'TypeDef/VariableName ClassDefinition/ArgList/VariableName': t.className },
  Java: { 'module package import': t.keyword, 'ClassDeclaration/Definition InterfaceDeclaration/Definition EnumDeclaration/Definition': t.className },
  C: { 'TypeSize PrimitiveType': t.keyword }, 'C++': { 'TypeSize PrimitiveType': t.keyword },
}

/** 流れや取り込みのキーワード。宣言などのキーワードと区別しない言語で、色を分けるために使う */
const CONTROL = new Set(('if then else elif elsif elseif fi endif unless switch case esac when default for foreach forelse in do done while until loop repeat end break continue next redo return yield await ' +
  'try catch finally throw rescue ensure raise trap goto guard defer fallthrough import export using include require source begin process').split(' '))
type Token = (stream: any, state: any) => string | null
const split = (token: Token, name: string): Token => (stream, state) => {
  const kind = token(stream, state)
  // クラスなどの名前は、すぐ前の言葉で見分ける
  if ((kind === 'def' || kind === 'variable') && /\b(class|struct|interface|enum|record|trait|protocol)\s+$/.test(stream.string.slice(0, stream.start))) return 'typeName'
  // C#の組み込みの型は、VS Codeではキーワードの色
  if (name === 'C#' && kind === 'type' && /^[a-z]/.test(stream.current())) return 'keyword'
  return kind === 'keyword' && CONTROL.has(stream.current().toLowerCase()) ? 'controlKeyword' : kind
}

const word = (text: string) => new RegExp(`^(?:${text})(?![\\w-])`, 'i')
const batch = StreamLanguage.define<{ start: boolean }>({
  name: 'bat',
  startState: () => ({ start: true }),
  token(stream, state) {
    if (stream.sol()) state.start = true
    if (stream.eatSpace()) return null
    const start = state.start
    if (stream.eat('@')) return null
    if (start && (stream.match(/^::.*/) || stream.match(/^rem(?=\s|$).*/i))) return 'comment'
    if (start && stream.match(/^:[\w.-]+/)) { state.start = false; return 'labelName' }
    if (stream.match(/^[&|()]+/)) { state.start = true; return 'operator' }
    state.start = false
    if (stream.match(/^%~?\w*:[^%\s]*%|^%%?~?[\w-]+%?|^%\*|^![\w-]+!/)) return 'variableName'
    if (stream.match(/^"/)) { while (!stream.eol() && stream.next() !== '"'); return 'string' }
    if (stream.match(word('if|else|for|in|do|goto|call|exit|not|exist|defined|errorlevel'))) { state.start = true; return 'controlKeyword' }
    if (start && stream.match(word('echo|set|setlocal|endlocal|cd|chdir|pushd|popd|start|copy|xcopy|move|del|erase|md|mkdir|rd|rmdir|ren|type|title|pause|cls|shift|path|chcp|color|dir'))) return 'keyword'
    if (stream.match(/^\d+(?![\w.])/)) return 'number'
    if (!stream.match(/^[\w.\\/:-]+/)) stream.next()
    return null
  },
  languageData: { commentTokens: { line: 'rem' } },
})
/** .gitignore など、# の行だけに意味があるもの */
const ignore = StreamLanguage.define({
  name: 'ignore',
  token(stream) { const note = stream.sol() && stream.peek() === '#'; stream.skipToEnd(); return note ? 'comment' : 'string' },
  languageData: { commentTokens: { line: '#' } },
})

/** 標準の一覧に無い拡張子 */
const MORE: [RegExp, string][] = [
  [/\.(jsonc|json5|webmanifest|map|code-workspace)$|^\.(prettierrc|babelrc|eslintrc)$/i, 'JSON'],
  [/\.(csproj|vbproj|fsproj|vcxproj|props|targets|xaml|resx|config|nuspec|slnx|plist)$/i, 'XML'],
  [/\.(zsh|ksh|command)$|^\.?(bashrc|bash_profile|zshrc|zprofile|profile)$/i, 'Shell'],
  [/^\.env(\..+)?$|^\.(editorconfig|npmrc|gitconfig|gitmodules)$|\.(conf|cfg)$/i, 'Properties files'],
  [/\.(pyi|pyw)$/i, 'Python'], [/\.mdx$/i, 'Markdown'], [/\.(svelte|astro)$/i, 'Vue'], [/\.(psm1|psd1)$/i, 'PowerShell'],
]

/** ファイルの名前から、色分けの仕方を選ぶ。分からなければ null */
export async function languageOf(path: string): Promise<Extension | null> {
  const name = path.split(/[\\/]/).at(-1)!
  if (/\.(bat|cmd)$/i.test(name)) return batch
  if (/^\.(git|docker|npm|eslint|prettier)ignore$|^\.gitattributes$/i.test(name)) return ignore
  const wanted = MORE.find(([test]) => test.test(name))?.[1]
  const found = wanted ? languages.find((x) => x.name === wanted) : LanguageDescription.matchFilename(languages, name)
  if (!found) return null
  const support = await found.load()
  const { language } = support, fixes = FIXES[found.name]
  if (language instanceof LRLanguage && fixes) return new LanguageSupport(language.configure({ props: [styleTags(fixes)] }), support.support)
  if (language instanceof StreamLanguage) {
    const parser = (language as unknown as { streamParser: { token: Token } }).streamParser
    return new LanguageSupport(StreamLanguage.define({ ...parser, token: split(parser.token, found.name) } as Parameters<typeof StreamLanguage.define>[0]), support.support)
  }
  return support
}
