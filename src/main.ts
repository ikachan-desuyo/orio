import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Script } from 'node:vm'
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, Notification, powerSaveBlocker, safeStorage, shell, Tray } from 'electron'
import QRCode from 'qrcode'
import type { Reply, ShellApi } from './bridge.ts'
import type { AttentionKind, HubEvent } from './shared.ts'
import { ClaudeAdapter } from './core/claude.ts'
import { CodexAdapter } from './core/codex.ts'
import { locate } from './core/files.ts'
import { CopilotAdapter } from './core/copilot.ts'
import { GeminiAdapter } from './core/gemini.ts'
import { linkCommand } from './core/links.ts'
import { MuseAdapter } from './core/muse.ts'
import { pcNotice, shouldNotifyPc } from './core/notify.ts'
import { childEnv, findTool } from './core/tools.ts'
import { Hub, HUB_METHODS } from './core/hub.ts'
import { PhoneServer } from './core/phone.ts'
import { isInside } from './core/risk.ts'
import { VeniceAdapter, type KeyBox } from './core/venice.ts'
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

/** 選べる表示の大きさ */
const ZOOMS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3]
const BAR = 44
/** 窓を出さずに、裏で始める */
const HIDDEN = '--hidden'
let zoom = 1
const viewFile = () => path.join(app.getPath('userData'), 'view.json')
function loadZoom() {
  try {
    const saved = JSON.parse(fs.readFileSync(viewFile(), 'utf8')).zoom
    if (ZOOMS.includes(saved)) zoom = saved
  } catch { /* まだ変えたことがない */ }
}

/** VeniceのAPIキー。Windowsの仕組みで暗号化し、このPCのこのユーザーだけが読めるようにする */
async function keyBox(): Promise<KeyBox> {
  const file = path.join(app.getPath('userData'), 'venice.key')
  let key = ''
  if (fs.existsSync(file)) try { key = (await safeStorage.decryptStringAsync(fs.readFileSync(file))).result } catch { /* 別のPCから写したものなど。登録し直してもらう */ }
  return {
    get: () => key,
    async set(value) {
      if (!value) fs.rmSync(file, { force: true })
      else {
        if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Error('このPCでは、キーを安全に保存できません。')
        fs.writeFileSync(file, await safeStorage.encryptStringAsync(value))
      }
      key = value
    },
  }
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
  async trash(folder, file) {
    if (!hub.state().settings.recent.includes(folder)) throw new Error('開いていないフォルダーです。')
    if (!file || file.split(/[\\/]/).includes('.git')) throw new Error('これは削除できません。')
    await locate(folder, path.dirname(file))
    const full = path.resolve(folder, file)
    if (!isInside(folder, full) || full === path.resolve(folder)) throw new Error('フォルダーの外のファイルは削除できません。')
    await shell.trashItem(full)
  },
  async reveal(folder, file) {
    if (!hub.state().settings.recent.includes(folder)) throw new Error('開いていないフォルダーです。')
    shell.showItemInFolder(await locate(folder, file))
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
  termClose: (id) => terminals.closeOne(id),
  clipboardText: () => clipboard.readText(),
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
  linkOpen(id, action) {
    const { file, args } = linkCommand(id, action, findTool)
    // 公式ツールの画面を、ユーザーが操作する新しい窓で開く。Orioは入力も出力も受け取らない
    const line = [`"${file}"`, ...args].join(' ')
    const child = spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/k', `"${line}"`], { cwd: os.homedir(), env: childEnv(), detached: true, stdio: 'ignore', windowsHide: false, windowsVerbatimArguments: true })
    child.on('error', () => {})
    child.unref()
  },
  async setGitIdentity(name, email) {
    const tool = findTool('git')
    if (!tool) throw new Error('Gitが見つかりません。')
    const clean = (x: unknown, what: string) => {
      if (typeof x !== 'string' || !x.trim() || x.length > 200 || /[\r\n\0]/.test(x)) throw new Error(`${what}を正しく入れてください。`)
      return x.trim()
    }
    const pairs: [string, string][] = [['user.name', clean(name, '名前')], ['user.email', clean(email, 'メール')]]
    if (!/^[^\s@]+@[^\s@]+$/.test(pairs[1]![1])) throw new Error('メールの形が正しくありません。')
    for (const [key, value] of pairs) {
      await new Promise<void>((resolve, reject) => execFile(tool, ['config', '--global', key, value], { env: childEnv(), windowsHide: true, timeout: 15_000 }, (error) => (error ? reject(new Error('Gitの設定を変えられませんでした。')) : resolve())))
    }
    await hub.links('', true)
  },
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
  tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Orioを開く', click: showWindow }, { label: '再起動', click: () => { try { hub.restart() } catch (error) { dialog.showErrorBox('Orio', (error as Error).message) } } }, { label: '終了', click: quit }]))
}
function showWindow() {
  if (!window) return
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}
/** 出している通知。手放すと、押されても気づけなくなるので持っておく。タスクごとに新しいもの1つにする */
const notices = new Map<string, Notification>()
function notifyPc(session: string, kind: AttentionKind) {
  const view = window && { visible: window.isVisible(), focused: window.isFocused(), minimized: window.isMinimized() }
  const state = hub.state()
  if (!shouldNotifyPc(state.settings.notifyPc, view) || !Notification.isSupported()) return
  const meta = state.sessions.find((x) => x.id === session)
  if (!meta) return
  const work = state.works.find((x) => x.id === meta.work)
  const notice = new Notification({ ...pcNotice(kind, meta.title, work?.title), icon: path.join(__dirname, 'icon.png') })
  notices.get(session)?.close()
  notices.set(session, notice)
  const forget = () => { if (notices.get(session) === notice) notices.delete(session) }
  notice.on('click', () => {
    forget()
    showWindow()
    window?.webContents.send('event', { type: 'openTask', session } satisfies HubEvent)
  })
  notice.on('close', forget)
  notice.show()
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

/** ビルドの途中や失敗のあとに再起動すると、開かなくなって、スマホからは直せなくなる */
function restartProblem(): string {
  if (app.isPackaged) return ''
  const again = 'ビルド（node build.mjs）が終わっているか確かめてください。'
  for (const x of ['main.cjs', 'preload.cjs', 'ui/index.html', 'ui/app.js', 'ui/style.css']) if (!fs.existsSync(path.join(__dirname, x))) return `Orioの本体のファイル（dist/${x}）がないため、再起動できません。${again}`
  // 動かさずに、文法だけを確かめる
  try { for (const x of ['main.cjs', 'preload.cjs']) new Script(fs.readFileSync(path.join(__dirname, x), 'utf8')) } catch { return `Orioの本体のファイルが壊れているため、再起動できません。${again}` }
  return ''
}
function restartNow() {
  // 窓を閉じて裏で動いていたときは、裏のまま始める。起動したときのフォルダーは引き継がない
  const hidden = phone.enabled && !window?.isVisible()
  const flags = process.argv.slice(1).filter((x) => x.startsWith('-') && x !== HIDDEN)
  app.relaunch({ args: [...(app.isPackaged ? [] : [app.getAppPath()]), ...flags, ...(hidden ? [HIDDEN] : [])] })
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
  window.once('ready-to-show', () => (process.argv.includes(HIDDEN) && phone.enabled ? undefined : process.env.ORIO_DATA ? window?.showInactive() : window?.show()))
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
  void app.whenReady().then(async () => {
    app.setAppUserModelId('orio')
    if (!process.argv.includes('--dev')) Menu.setApplicationMenu(null)
    const keys = await keyBox()
    hub = new Hub(app.getPath('userData'), { codex: new CodexAdapter(), claude: new ClaudeAdapter(), gemini: new GeminiAdapter(), copilot: new CopilotAdapter(), muse: new MuseAdapter(), venice: new VeniceAdapter(path.join(app.getPath('userData'), 'venice'), keys) })
    hub.restarter = { check: restartProblem, go: restartNow }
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
    // 作業が終わったり、確認を待ち始めたりしたら、窓を見ていないときにPCの通知で知らせる
    hub.listen((event) => { if (event.type === 'attention' && !quitting) notifyPc(event.session, event.kind) })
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
