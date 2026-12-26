import { Dialog } from './parts.tsx'

/** キー操作の一覧。実際の動き、操作の検索、一覧の画面で、同じものを使う */
export interface Shortcut {
  group: string; keys: string[]; label: string; run(): void
  /** 今は使えないときは false */
  ready?: boolean
  /** ターミナルの中でも効かせる。付けないものは、ターミナルのキー操作を優先する */
  terminal?: boolean
  /** 小さな窓を開いている間も効かせる */
  anywhere?: boolean
  /** 一覧に載せるだけで、別の場所が受け取る */
  shown?: boolean
}

/** 押されたキーを Ctrl+Shift+P のような形にする */
export function keyName(event: KeyboardEvent): string {
  // 日本語入力がオンでも、配列が違っても、英字は同じキーとして扱う
  const letter = /^Key([A-Z])$/.exec(event.code)?.[1]
  // 日本語配列では「`」が Shift+@ にあるので、VS Codeと同じく @ のキーで受ける
  const at = event.key === '`' || event.key === '~' || (event.key === '@' && event.code === 'BracketLeft')
  const key = letter ?? (at ? '`' : event.key.length === 1 ? event.key.toUpperCase() : event.key)
  return [event.ctrlKey && 'Ctrl', event.shiftKey && !(at && event.key === '`' && event.code === 'BracketLeft') && 'Shift', event.altKey && 'Alt', key].filter(Boolean).join('+')
}

const NAMES: Record<string, string> = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓' }
const readable = (keys: string) => keys.replace(/Arrow\w+/g, (x) => NAMES[x] ?? x)

export function ShortcutList({ shortcuts, onClose }: { shortcuts: Shortcut[]; onClose(): void }) {
  const groups = [...new Set(shortcuts.map((x) => x.group))]
  return (
    <Dialog kind="keys" label="キー操作の一覧" onClose={onClose}>
      <h2>キー操作の一覧</h2>
      {groups.map((group) => <section key={group}><h3>{group}</h3><dl>{shortcuts.filter((x) => x.group === group && x.keys.length).map((x) => (
        <div key={x.label}><dt>{x.label}</dt><dd>{x.keys.map((k) => <kbd key={k}>{readable(k)}</kbd>)}</dd></div>
      ))}</dl></section>)}
    </Dialog>
  )
}
