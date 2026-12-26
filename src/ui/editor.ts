import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { HighlightStyle, indentUnit, LanguageDescription, syntaxHighlighting } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { goToNextChunk, goToPreviousChunk, MergeView, unifiedMergeView } from '@codemirror/merge'
import { findNext, findPrevious, gotoLine, highlightSelectionMatches, openSearchPanel, search, searchKeymap } from '@codemirror/search'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView, keymap, lineNumbers, type Command } from '@codemirror/view'
import { tags as t } from '@lezer/highlight'

const colors = syntaxHighlighting(HighlightStyle.define([
  { tag: [t.keyword, t.operatorKeyword, t.modifier, t.tagName], color: 'var(--k)' },
  { tag: [t.string, t.regexp, t.special(t.string), t.attributeValue], color: 'var(--s)' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.definition(t.variableName), t.className, t.typeName, t.heading], color: 'var(--f)' },
  { tag: [t.number, t.bool, t.null, t.atom, t.attributeName, t.link], color: 'var(--n)' },
  { tag: [t.comment, t.meta], color: 'var(--c)' },
  { tag: t.heading, fontWeight: 'bold' },
]))
const look = EditorView.theme({
  '&': { height: '100%', color: 'var(--ink)', backgroundColor: 'var(--bg)', fontSize: '13px' },
  '&.cm-focused': { outline: 'none' },
  '.cm-content': { caretColor: 'var(--ink)' },
  '.cm-scroller': { fontFamily: 'Consolas, Menlo, "Yu Gothic UI", monospace', lineHeight: '1.65' },
  '.cm-gutters': { backgroundColor: 'var(--bg)', color: 'var(--c)', border: '0' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, .cm-content ::selection': { backgroundColor: 'color-mix(in srgb, var(--ac) 30%, transparent) !important' },
  '.cm-selectionMatch': { backgroundColor: 'color-mix(in srgb, var(--ac) 18%, transparent)' },
  '.cm-searchMatch': { backgroundColor: 'color-mix(in srgb, var(--ac) 35%, transparent)' },
  '.cm-panels': { backgroundColor: 'var(--pane)', color: 'var(--ink)', borderColor: 'var(--line)' },
  '.cm-textfield': { backgroundColor: 'var(--bg)', borderColor: 'var(--line)' },
  '.cm-button': { backgroundImage: 'none', backgroundColor: 'var(--soft)', borderColor: 'var(--line)' },
  '.cm-changedLine': { backgroundColor: 'color-mix(in srgb, #5fbf7a 20%, var(--bg)) !important' },
  '.cm-deletedChunk': { backgroundColor: 'color-mix(in srgb, #ff5a5a 20%, var(--bg)) !important' },
  '.cm-changedText': { background: 'color-mix(in srgb, #5fbf7a 28%, transparent) !important' },
  '.cm-deletedChunk .cm-deletedText': { background: 'color-mix(in srgb, #ff5a5a 30%, transparent) !important' },
  // 左右に並べたときの左側（変更前）は、消えた行なので赤くする
  '&.cm-merge-a .cm-changedLine': { backgroundColor: 'color-mix(in srgb, #ff5a5a 20%, var(--bg)) !important' },
  '&.cm-merge-a .cm-changedText': { background: 'color-mix(in srgb, #ff5a5a 30%, transparent) !important' },
  '&.cm-merge-a .cm-changeGutter .cm-changedLineGutter': { backgroundColor: '#ff5a5a' },
  '.cm-changeGutter .cm-changedLineGutter': { backgroundColor: '#5fbf7a' },
  '.cm-collapsedLines': { background: 'var(--soft)', color: 'var(--mute)', padding: '4px 12px' },
}, { dark: true })

const move = (end: boolean, select: boolean): Command => (view) => {
  const head = end ? view.state.doc.length : 0
  view.dispatch({ selection: { anchor: select ? view.state.selection.main.anchor : head, head }, scrollIntoView: true })
  return true
}
// 画面の外の行はまだ作られていないので、全体に関わる操作は自分で受け取る
const whole = [
  { key: 'Mod-a', run: ((view) => { view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } }); return true }) as Command },
  { key: 'Mod-Home', run: move(false, false), shift: move(false, true) }, { key: 'Mod-End', run: move(true, false), shift: move(true, true) },
]
let wrapping = false

export type ViewerCommand = 'find' | 'findNext' | 'findPrevious' | 'line' | 'next' | 'previous' | 'wrap'
/** 編集できるようにするときに渡す */
export interface Editing { onChange(): void }
/** 字下げは、そのファイルの書き方に合わせる */
function unitOf(text: string): string {
  const found = /^(\t| {2,8})(?=\S)/m.exec(text)?.[1]
  return found ?? '  '
}
export interface Shower { text(): string; run(command: ViewerCommand): void; scroller: HTMLElement; destroy(): void }

/** ファイルの表示。before があれば差分として見せ、split なら左右に並べる */
export function show(parent: HTMLElement, name: string, text: string, before: string | null, split: boolean, line: number, scroll: number, editing: Editing | null = null): Shower {
  const language = new Compartment(), wrap = new Compartment()
  const common = (label: string) => [
    lineNumbers(), look, colors, search({ top: true }), highlightSelectionMatches(), keymap.of([...whole, ...searchKeymap, ...(editing ? [...historyKeymap, ...defaultKeymap, indentWithTab] : [])]),
    ...(editing ? [history(), indentUnit.of(unitOf(text)), EditorView.updateListener.of((x) => { if (x.docChanged) editing.onChange() })] : [EditorState.readOnly.of(true)]), EditorView.contentAttributes.of({ 'aria-label': label }), language.of([]),
    EditorState.phrases.of({ Find: '検索', next: '次', previous: '前', all: 'すべて', 'match case': '大文字小文字を区別', regexp: '正規表現', 'by word': '単語単位', close: '閉じる', Replace: '置き換え', replace: '置き換える', 'replace all': 'すべて置き換える', 'Go to line': '移る行の番号', go: '移る', '$ unchanged lines': '変わっていない $ 行' }),
    wrap.of(before !== null || wrapping ? EditorView.lineWrapping : []),
  ]
  const collapseUnchanged = { margin: 3, minSize: 6 }
  // 標準のままだと、変更の多いファイルで残り全部が1つの変更になる。細かく調べ、長くかかるときは打ち切る
  const diffConfig = { scanLimit: 5000, timeout: 500 }
  let views: EditorView[], result: Omit<Shower, 'run' | 'text'>
  if (before !== null && split) {
    const merge = new MergeView({
      parent, collapseUnchanged, diffConfig,
      a: { doc: before, extensions: common(`${name}（変更前）`) }, b: { doc: text, extensions: common(`${name}（変更後）`) },
    })
    views = [merge.a, merge.b]
    result = { scroller: merge.dom, destroy: () => merge.destroy() }
  } else {
    const view = new EditorView({
      parent,
      state: EditorState.create({ doc: text, extensions: [...common(name), ...(before === null ? [] : [unifiedMergeView({ original: before, mergeControls: false, collapseUnchanged, diffConfig })])] }),
    })
    views = [view]
    result = { scroller: view.scrollDOM, destroy: () => view.destroy() }
  }
  void LanguageDescription.matchFilename(languages, name.split(/[\\/]/).at(-1)!)?.load().then((x) => { for (const view of views) view.dispatch({ effects: language.reconfigure(x) }) }, () => {})
  if (line > 0) {
    const view = views.at(-1)!
    const at = view.state.doc.line(Math.min(line, view.state.doc.lines)).from
    view.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: 'center' }) })
  } else if (scroll) requestAnimationFrame(() => { result.scroller.scrollTop = scroll })
  const run = (command: ViewerCommand) => {
    // 左右に並べているときは、最後に触った方。触っていなければ変更後の方
    const view = views.find((x) => x.dom.contains(document.activeElement)) ?? views.at(-1)!
    if (command === 'wrap') {
      if (before !== null) return
      wrapping = !wrapping
      view.dispatch({ effects: wrap.reconfigure(wrapping ? EditorView.lineWrapping : []) })
      return
    }
    if (command === 'next' || command === 'previous') view.focus()
    ;({ find: openSearchPanel, findNext, findPrevious, line: gotoLine, next: goToNextChunk, previous: goToPreviousChunk } as const)[command](view)
  }
  return { ...result, run, text: () => views.at(-1)!.state.doc.toString() }
}
