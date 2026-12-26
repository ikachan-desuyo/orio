import { FitAddon } from '@xterm/addon-fit'
import { Terminal, type IBufferLine } from '@xterm/xterm'
import { useEffect, useRef, useState } from 'preact/hooks'
import { bridge, shell } from './api.ts'
import { Icon } from './parts.tsx'
import { findTerminalLinks, type TerminalTarget } from './terminal-links.mts'

/** CSSの色（color-mix）を、xtermが読める形にする */
function hex(name: string): string {
  const probe = document.createElement('i')
  probe.style.color = `var(${name})`
  document.body.append(probe)
  const paint = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!
  paint.fillStyle = getComputedStyle(probe).color
  paint.fillRect(0, 0, 1, 1)
  probe.remove()
  return '#' + [...paint.getImageData(0, 0, 1, 1).data].slice(0, 3).map((x) => x.toString(16).padStart(2, '0')).join('')
}

/** 1行の文字と、それぞれの文字が何マス目にあるか（全角は2マス） */
function readLine(line: IBufferLine, cols: number) {
  let text = ''
  const from: number[] = [], to: number[] = []
  for (let x = 0; x < cols; x++) {
    const cell = line.getCell(x)
    if (!cell) break
    const width = cell.getWidth()
    if (!width) continue
    const chars = cell.getChars() || ' '
    text += chars
    for (let i = 0; i < chars.length; i++) { from.push(x + 1); to.push(x + width) }
  }
  return { text, from, to }
}

type Handlers = { onError(error: unknown): void; onTarget(target: TerminalTarget): void }

/** ターミナル1つ。隠れても、動いているものと出力はそのまま残す */
function TerminalView({ folder, active, palette, handlers }: { folder: string; active: boolean; palette: string; handlers: { current: Handlers } }) {
  const place = useRef<HTMLDivElement>(null)
  const state = useRef<{ terminal: Terminal; fit: FitAddon } | null>(null)
  const [round, setRound] = useState(0)

  useEffect(() => {
    const onError = (error: unknown) => handlers.current.onError(error)
    const terminal = new Terminal({ fontFamily: 'Consolas, "Yu Gothic UI", monospace', fontSize: 13, cursorBlink: true, scrollback: 5000 })
    const fit = new FitAddon()
    terminal.loadAddon(fit)
    terminal.open(place.current!)
    state.current = { terminal, fit }
    terminal.attachCustomKeyEventHandler((event) => {
      if (!event.ctrlKey || event.type !== 'keydown') return true
      const key = event.key.toLowerCase()
      // 選んでいればコピー、いなければいつもの中断
      if (key === 'c' && terminal.hasSelection()) { void navigator.clipboard.writeText(terminal.getSelection()); terminal.clearSelection(); return false }
      return key !== 'v' && key !== 'j'
    })
    // Ctrl を押しながらのクリックで、URL は既定のブラウザー、ファイルは右の表示で開く
    const links = terminal.registerLinkProvider({
      provideLinks(y, done) {
        const line = terminal.buffer.active.getLine(y - 1)
        if (!line) return done(undefined)
        const { text, from, to } = readLine(line, terminal.cols)
        const found = findTerminalLinks(text, folder)
        done(found.length ? found.map((x) => ({
          text: x.text,
          range: { start: { x: from[x.start]!, y }, end: { x: to[x.end - 1]!, y } },
          activate: (event: MouseEvent) => { if (event.ctrlKey) handlers.current.onTarget(x.target) },
        })) : undefined)
      },
    })
    // 右クリック：選んでいればコピー、いなければ貼り付け
    const menu = (event: MouseEvent) => {
      event.preventDefault()
      event.stopPropagation()
      if (terminal.hasSelection()) {
        navigator.clipboard.writeText(terminal.getSelection()).catch(onError)
        terminal.clearSelection()
      } else {
        shell.clipboardText().then((text) => { if (text) terminal.paste(text) }, onError)
      }
      terminal.focus()
    }
    place.current!.addEventListener('contextmenu', menu, true)
    let id = '', ended = false
    let early: [string, string | null][] = []
    const receive = (data: string | null) => {
      if (data !== null) return terminal.write(data)
      ended = true
      terminal.write('\r\n（終了しました。Enterで新しく始めます）')
    }
    const off = bridge.onTerminal((from, data) => { if (!id) early.push([from, data]); else if (from === id) receive(data) })
    terminal.onData((data) => {
      if (!ended) shell.termWrite(id, data).catch(onError)
      else if (data === '\r') setRound((x) => x + 1)
    })
    terminal.onResize(({ cols, rows }) => { if (id) shell.termResize(id, cols, rows).catch(onError) })
    fit.fit()
    let gone = false
    shell.termStart(folder, terminal.cols, terminal.rows).then((x) => {
      id = x
      // 始まるのを待つあいだに閉じられていたら、すぐ終える
      if (gone) { shell.termClose(id).catch(onError); return }
      for (const [from, data] of early) if (from === id) receive(data)
      early = []
    }, onError)
    const watch = new ResizeObserver(() => { if (place.current?.clientHeight) fit.fit() })
    watch.observe(place.current!)
    return () => {
      gone = true
      if (id && !ended) shell.termClose(id).catch(onError)
      place.current?.removeEventListener('contextmenu', menu, true)
      off(); watch.disconnect(); links.dispose(); terminal.dispose()
    }
  }, [round])

  useEffect(() => {
    const background = hex('--pane'), ink = hex('--ink'), accent = hex('--ac')
    state.current!.terminal.options.theme = { background, foreground: ink, cursor: accent, cursorAccent: background, selectionBackground: `${accent}55`, black: background, brightBlack: hex('--c') }
  }, [palette, round])
  useEffect(() => { if (active) { state.current?.fit.fit(); state.current?.terminal.focus() } }, [active, round])

  return <div class="term" hidden={!active} ref={place} />
}

let made = 0

/** 1つのフォルダーのターミナルたち。右の一覧で切り替え、＋で増やす */
export function TerminalPane({ folder, visible, palette, onError, onHide, onOpen, onLink }: {
  folder: string; visible: boolean; palette: string
  onError(error: unknown): void; onHide(): void; onOpen(path: string, line?: number): void; onLink(url: string): void
}) {
  const [list, setList] = useState<number[]>([])
  const [current, setCurrent] = useState(0)
  const handlers = useRef<Handlers>({ onError, onTarget: () => {} })
  handlers.current = { onError, onTarget: (x) => { if (x.kind === 'url') onLink(x.url); else onOpen(x.path, x.line) } }

  const add = () => { const key = ++made; setList((all) => [...all, key]); setCurrent(key) }
  const remove = (key: number) => {
    const at = list.indexOf(key)
    const rest = list.filter((x) => x !== key)
    setList(rest)
    if (!rest.length) { setCurrent(0); onHide(); return }
    if (current === key) setCurrent(rest[Math.min(at, rest.length - 1)]!)
  }
  // 出すときに1つもなければ、1つ始める
  useEffect(() => { if (visible && !list.length) add() }, [visible, list.length])

  return <div class="tgroup" hidden={!visible}>
    <div class="thead">
      <span>ターミナル</span>
      <button class="icon" title="新しいターミナル" aria-label="新しいターミナル" onClick={add}><Icon name="plus" /></button>
      <button class="icon" title="パネルを隠す（Ctrl+J）" aria-label="ターミナルのパネルを隠す" onClick={onHide}><Icon name="x" /></button>
    </div>
    <div class="tbody">
      <div class="tmain">{list.map((key) => <TerminalView key={key} folder={folder} active={visible && key === current} palette={palette} handlers={handlers} />)}</div>
      <ul class="tlist" aria-label="ターミナルの一覧">
        {list.map((key, i) => <li key={key} class={key === current ? 'on' : ''}>
          <button class="name" aria-current={key === current} title="このターミナルに切り替える" onClick={() => setCurrent(key)}><Icon name="term" /><span>powershell{list.length > 1 ? ` ${i + 1}` : ''}</span></button>
          <button class="kill" title="このターミナルを終える" aria-label={`powershell ${i + 1} を終える`} onClick={() => remove(key)}><Icon name="trash" /></button>
        </li>)}
      </ul>
    </div>
  </div>
}
