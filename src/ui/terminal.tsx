import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import { useEffect, useRef, useState } from 'preact/hooks'
import { bridge, shell } from './api.ts'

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

export function TerminalPane({ folder, visible, palette, onError }: { folder: string; visible: boolean; palette: string; onError(error: unknown): void }) {
  const place = useRef<HTMLDivElement>(null)
  const state = useRef<{ terminal: Terminal; fit: FitAddon } | null>(null)
  const [round, setRound] = useState(0)

  useEffect(() => {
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
    shell.termStart(folder, terminal.cols, terminal.rows).then((x) => { id = x; for (const [from, data] of early) if (from === id) receive(data); early = [] }, onError)
    const watch = new ResizeObserver(() => { if (place.current?.clientHeight) fit.fit() })
    watch.observe(place.current!)
    return () => { off(); watch.disconnect(); terminal.dispose() }
  }, [round])

  useEffect(() => {
    const background = hex('--pane'), ink = hex('--ink'), accent = hex('--ac')
    state.current!.terminal.options.theme = { background, foreground: ink, cursor: accent, cursorAccent: background, selectionBackground: `${accent}55`, black: background, brightBlack: hex('--c') }
  }, [palette, round])
  useEffect(() => { if (visible) { state.current?.fit.fit(); state.current?.terminal.focus() } }, [visible, round])

  return <div class="term" hidden={!visible} ref={place} />
}
