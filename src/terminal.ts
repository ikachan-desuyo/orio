import { spawn, spawnSync } from 'node:child_process'
import path from 'node:path'
import * as pty from 'node-pty'

/** PCの画面だけで使うターミナル */
export class Terminals {
  #all = new Map<string, pty.IPty>()
  constructor(private emit: (id: string, data: string | null) => void) {}

  start(folder: string, cols: number, rows: number): string {
    const id = crypto.randomUUID()
    const shell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const env = Object.fromEntries(Object.entries(process.env).filter(([key, value]) => value !== undefined && !/^(ELECTRON|ORIO)_/i.test(key))) as Record<string, string>
    const terminal = pty.spawn(shell, ['-NoLogo'], { cwd: folder, cols, rows, env, name: 'xterm-256color' })
    this.#all.set(id, terminal)
    terminal.onData((data) => this.emit(id, data))
    terminal.onExit(() => { if (this.#all.delete(id)) this.emit(id, null) })
    return id
  }
  write(id: string, data: string) { this.#all.get(id)?.write(data) }
  resize(id: string, cols: number, rows: number) { if (cols > 1 && rows > 1) this.#all.get(id)?.resize(cols, rows) }
  /** 1つだけ終える。中で動いているコマンドも一緒に止める。画面を止めないよう、待たない */
  closeOne(id: string) {
    const terminal = this.#all.get(id)
    if (!terminal) return
    this.#all.delete(id)
    const kill = spawn('taskkill', ['/PID', String(terminal.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    kill.on('error', () => { try { terminal.kill() } catch { /* もう終わっている */ } })
  }
  close() {
    for (const terminal of this.#all.values()) spawnSync('taskkill', ['/PID', String(terminal.pid), '/T', '/F'], { windowsHide: true, timeout: 5000 })
    this.#all.clear()
  }
}
