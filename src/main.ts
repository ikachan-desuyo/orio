import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, Menu, powerSaveBlocker, shell, Tray } from 'electron'
import QRCode from 'qrcode'
import type { Reply, ShellApi } from './bridge.ts'
import { ClaudeAdapter } from './core/claude.ts'
import { CodexAdapter } from './core/codex.ts'
import { Hub, HUB_METHODS } from './core/hub.ts'
import { PhoneServer } from './core/phone.ts'
import { isInside } from './core/risk.ts'
import { childEnv } from './core/tools.ts'
import { publicOrigin, share, unshare } from './tailscale.ts'
import { Terminals } from './terminal.ts'

if (process.env.ORIO_DATA) app.setPath('userData', path.resolve(process.env.ORIO_DATA))

/** `orio フォルダー` の形で渡された場所 */
function folderFrom(argv: string[], cwd: string): string | null {
  const value = argv.slice(app.isPackaged ? 1 : 2).find((x) => !x.startsWith('-'))
  if (!value) return null
  const full = path.resolve(cwd, value)
  try { return fs.statSync(full).isDirectory() ? full : null } catch { return null }
}

function findEditor(): string | null {
  const places = [
    path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Microsoft VS Code'),
    path.join(process.env.ProgramFiles ?? '', 'Microsoft VS Code'),
    ...(process.env.PATH ?? '').split(path.delimiter).filter((x) => /VS Code[\\/]bin[\\/]?$/i.test(x)).map((x) => path.dirname(x)),
  ]
  return places.map((x) => path.join(x, 'Code.exe')).find((x) => fs.existsSync(x)) ?? null
}

/** 選べる表示の大きさ */
const ZOOMS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3]
const BAR = 44
let zoom = 1
const viewFile = () => path.join(app.getPath('userData'), 'view.json')
function loadZoom() {
  try {
    const saved = JSON.parse(fs.readFileSync(viewFile(), 'utf8')).zoom
    if (ZOOMS.includes(saved)) zoom = saved
  } catch { /* まだ変えたことがない */ }
}

let window: BrowserWindow | null = null
let hub: Hub
let phone: PhoneServer
let phoneProblem = ''
let tray: Tray | null = null
let quitting = false
const terminals = new Terminals((id, data) => { if (!quitting) window?.webContents.send('terminal', id, data) })
let startFolder = folderFrom(process.argv, process.cwd())

const shellApi: ShellApi = {
  pickFolder() {
    return dialog.showOpenDialogSync(window!, { title: '開くフォルダーを選ぶ', properties: ['openDirectory'] })?.[0] ?? null
  },
  openInEditor(folder, file) {
    const editor = findEditor()
    if (!editor) throw new Error('VS Codeが見つかりません。')
    const name = file?.replace(/:\d+(:\d+)?$/, '')
    if (name && !isInside(folder, name)) throw new Error('フォルダーの外のファイルは開けません。')
    const target = path.resolve(folder)
    if (!fs.existsSync(target)) throw new Error(`フォルダーが見つかりません: ${folder}`)
    spawn(editor, file ? [target, '--goto', path.resolve(target, file)] : [target], { env: childEnv(), detached: true, stdio: 'ignore' }).unref()
  },
  openLink(url) {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
  },
  titleBar(color, symbol) { window?.setTitleBarOverlay({ color, symbolColor: symbol, height: Math.round(BAR * zoom) }) },
  zoom(to) {
    if (to === 'now') return zoom
    const at = ZOOMS.indexOf(zoom)
    const next = to === 'reset' ? 1 : ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, at + (to === 'in' ? 1 : -1)))]!
    if (next === zoom) return zoom
    zoom = next
    window?.webContents.setZoomFactor(zoom)
    // 窓の右上のボタンの高さも、画面の帯に合わせる
    window?.setTitleBarOverlay({ height: Math.round(BAR * zoom) })
    fs.writeFileSync(viewFile(), JSON.stringify({ zoom }))
    return zoom
  },
  fullScreen() { window?.setFullScreen(!window.isFullScreen()) },
  termStart: (folder, cols, rows) => {
    if (!hub.state().settings.recent.includes(folder)) throw new Error('開いていないフォルダーです。')
    return terminals.start(folder, cols, rows)
  },
  termWrite: (id, data) => terminals.write(id, data),
  termResize: (id, cols, rows) => terminals.resize(id, cols, rows),
  async phoneState() { return { enabled: phone.enabled, url: phone.publicOrigin, problem: phoneProblem, devices: phone.devices } },
  async phoneEnable() {
    try { await openPhone() } catch (error) { if (!phone.enabled) await phone.stop(); throw error }
    phoneProblem = ''
    phone.enabled = true
  },
  async phoneDisable() {
    phone.enabled = false
    phoneProblem = ''
    await phone.stop()
    await unshare(phone.port)
  },
  async phonePair() {
    if (!phone.running) throw new Error('スマホ連携が始まっていません。')
    const pairing = phone.startPairing()
    return { ...pairing, qr: await QRCode.toDataURL(`${phone.publicOrigin}/#pair=${pairing.code}`, { margin: 2, width: 240 }) }
  },
  phoneForget: (id) => phone.forget(id),
  startFolder() {
    const folder = startFolder
    startFolder = null
    return folder
  },
}

async function openPhone() {
  phone.publicOrigin = await publicOrigin()
  await phone.start()
  await share(phone.port)
}

/** 作業中やスマホ連携中は、窓を閉じても裏で動き続ける。止めるのは右下のアイコンから */
function showTray() {
  if (tray) return
  tray = new Tray(path.join(__dirname, 'icon.png'))
  tray.setToolTip('Orio')
  tray.on('click', showWindow)
  tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Orioを開く', click: showWindow }, { label: '終了', click: quit }]))
}
function showWindow() {
  if (!window) return
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}
function quit() {
  if (hub.busy) {
    const answer = dialog.showMessageBoxSync({
      type: 'warning', title: 'Orio', message: `${hub.busy}件の作業が途中です。終了すると止まります。`,
      buttons: ['作業を続ける', '止めて終了'], defaultId: 0, cancelId: 0, noLink: true,
    })
    if (answer === 0) return
  }
  quitting = true
  app.quit()
}

const SHELL_METHODS = Object.keys(shellApi)

function createWindow() {
  window = new BrowserWindow({
    width: 1280, height: 820, minWidth: 720, minHeight: 480, backgroundColor: '#121515', show: false,
    title: 'Orio', icon: path.join(__dirname, 'icon.png'),
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#181b1b', symbolColor: '#ececec', height: Math.round(BAR * zoom) },
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, zoomFactor: zoom },
  })
  const page = window.webContents
  // AIの返答に含まれるリンクで、アプリの画面そのものが別のページに変わらないようにする
  page.setWindowOpenHandler(({ url }) => { shellApi.openLink(url); return { action: 'deny' } })
  page.on('did-finish-load', () => page.setZoomFactor(zoom))
  page.on('will-navigate', (event) => event.preventDefault())
  page.session.setPermissionRequestHandler((_, permission, done) => done(permission === 'clipboard-sanitized-write'))
  // 確認用に別の保存先で動かすときは、使っている窓から入力を奪わない
  window.once('ready-to-show', () => (process.env.ORIO_DATA ? window?.showInactive() : window?.show()))
  window.on('focus', () => window?.flashFrame(false))
  window.on('close', (event) => {
    if (quitting || (!hub.busy && !phone.enabled)) return
    event.preventDefault()
    const first = !tray
    showTray()
    window!.hide()
    if (first) tray!.displayBalloon({ title: 'Orioは裏で動いています', content: '開き直すときも終了するときも、右下のアイコンから操作できます。' })
  })
  // Windowsの終了を妨げない
  window.on('query-session-end', () => { quitting = true })
  window.on('closed', () => { window = null })
  void window.loadFile(path.join(__dirname, 'ui', 'index.html'))
}

// 2つ目を起動したときは、開きたい場所だけを先に動いている方へ渡す（引数の並びはChromiumが変えることがある）
if (!app.requestSingleInstanceLock({ folder: startFolder })) {
  app.quit()
} else {
  app.on('second-instance', (_, _argv, _cwd, data) => {
    if (!window) return
    showWindow()
    const folder = (data as { folder?: unknown } | null)?.folder
    if (typeof folder === 'string') window.webContents.send('openFolder', folder)
  })
  app.on('window-all-closed', () => app.quit())
  app.on('will-quit', () => {
    quitting = true
    terminals.close()
    hub?.close()
    void phone?.stop()
  })
  void app.whenReady().then(() => {
    app.setAppUserModelId('orio')
    if (!process.argv.includes('--dev')) Menu.setApplicationMenu(null)
    hub = new Hub(app.getPath('userData'), { codex: new CodexAdapter(), claude: new ClaudeAdapter() })
    phone = new PhoneServer(app.getPath('userData'), hub, path.join(__dirname, 'ui'), Number(process.env.ORIO_PORT) || undefined)
    if (phone.enabled) {
      showTray()
      // PCの起動直後は、Tailscaleの準備がまだのことがある
      const retry = () => {
        if (!phone.enabled || quitting) return
        openPhone().then(() => { phoneProblem = '' }, (error: Error) => { phoneProblem = error.message; setTimeout(retry, 30_000) })
      }
      retry()
    }
    const last = new Map<string, string>()
    let awake: number | null = null
    hub.listen((event) => {
      window?.webContents.send('event', event)
      // 作業の途中でPCが眠って止まらないようにする
      if (hub.busy && awake === null) awake = powerSaveBlocker.start('prevent-app-suspension')
      else if (!hub.busy && awake !== null) { powerSaveBlocker.stop(awake); awake = null }
      if (event.type !== 'session') return
      // 別の画面を見ている間に、確認待ちになったり終わったりしたら知らせる
      const changed = last.get(event.meta.id) !== event.meta.status && last.has(event.meta.id)
      last.set(event.meta.id, event.meta.status)
      if (changed && event.meta.status !== 'running' && window && !window.isFocused()) window.flashFrame(true)
    })
    ipcMain.handle('orio', async (event, target: unknown, method: string, args: unknown[]): Promise<Reply> => {
      try {
        if (event.senderFrame !== window?.webContents.mainFrame) throw new Error('この画面からは呼べません。')
        const allowed: readonly string[] = target === 'hub' ? HUB_METHODS : target === 'shell' ? SHELL_METHODS : []
        if (!allowed.includes(method)) throw new Error(`対応していない呼び出しです: ${method}`)
        const api = (target === 'hub' ? hub : shellApi) as unknown as Record<string, (...args: unknown[]) => unknown>
        return { ok: true, value: await api[method]!(...args) }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    })
    loadZoom()
    createWindow()
  })
}
