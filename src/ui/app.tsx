import { render } from 'preact'
import type { ComponentType } from 'preact'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { resolveMarkdownLink } from '../file-links.mts'
import type { HubEvent } from '../shared.ts'
import { ADETAILER_DENOISE, DRAW_NUMBERS, DRAW_PRESETS, leftOf, LOW_LEFT, pickService, SERVICES, type AppState, type ModelChoice, type PendingApproval, type DrawEngine, type DrawNumber, type DrawSize, type DrawState, type FileEntry, type Mode, type Palette, type ServiceId, type ShowRequest, type Session, type SessionMeta, type Work, type ChangedFile, type Changes } from '../shared.ts'
import { bridge, hub, hubWith, phone, shell } from './api.ts'
import { touchesFolder } from './folder-events.mts'
import { DRAW_FORM, drawOptions, DrawPane, type DrawForm } from './draw.tsx'
import { FolderPicker } from './folders.tsx'
import { hasDraft, moveDrafts } from './drafts.ts'
import { HistoryPane } from './history.tsx'
import { MAX_IMAGES, readImage, type Draft } from './images.ts'
import { fullUrl, type Picture } from './lazy-image.ts'
import { keyName, ShortcutList, type Shortcut } from './keys.tsx'
import { Form, Menu, type Field, type FormSpec, type MenuAt, type MenuItem, type OpenMenu } from './menu.tsx'
import { LinksDialog } from './links.tsx'
import { LimitsCard, LimitsDialog, ModelPicker, type QuotaReading } from './models.tsx'
import { ConversationItems, Dialog, Icon, TaskProgress, TurnTime, type Act } from './parts.tsx'
import { Pairing, PhoneSettings, PushSettings } from './phone.tsx'
import { register } from './push.ts'
import { WaitingBar, WaitingList } from './waiting.tsx'
import { waitingLabel, waitingScope } from './waiting-scope.mts'
import { SearchPane } from './search.tsx'
import { TrustPanel } from './trust.tsx'
import { ChangeList, Kind, onViewer, STATES, Viewer, type Shown } from './viewer.tsx'
import { web } from './web.ts'
import { groupWorks, Thread, WorkList } from './works.tsx'

const PALETTES: Record<Palette, { label: string; colors: [string, string] }> = {
  shinryoku: { label: '深緑と鳥の子', colors: ['#17403b', '#f3d9a0'] },
  budou: { label: '葡萄と若草', colors: ['#472232', '#c8db7c'] },
  miru: { label: '海松と桃', colors: ['#3d401d', '#f3a3b4'] },
}
const MODES: Record<Mode, { label: string; hint: string }> = {
  plan: { label: '計画を確認', hint: '変更の前に計画を見せてもらい、了承してから進めます' },
  ask: { label: 'すぐ始める', hint: '計画なしで始め、必要なところで許可を求めます' },
}
const base = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
/** ロゴマークに添える文字。iの点と下の糸で、束ねる線のモチーフにつなげる */
const Wordmark = ({ large }: { large?: boolean }) => (
  <span class={`wordmark${large ? ' large' : ''}`} role="img" aria-label="Orio"><span aria-hidden="true">Or<span class="wi">ı</span>o</span></span>
)

/** 変わったファイルと、それを含むフォルダーの印。フォルダーは中に変更があることだけを色で示す */
const marksOf = (changes: Changes | null) => {
  const marks = new Map<string, ChangedFile['state']>()
  for (const { path, state } of changes?.files ?? []) {
    marks.set(path, state)
    for (let at = path.lastIndexOf('/'); at > 0; at = path.lastIndexOf('/', at - 1)) marks.set(path.slice(0, at), 'changed')
  }
  return marks
}
function Files({ folder, relative = '', depth = 0, active, marks, onOpen, onInsert, onMenu, version }: { onMenu(event: MouseEvent, entry: FileEntry): void; active: string; marks: Map<string, ChangedFile['state']>; folder: string; relative?: string; depth?: number; onOpen(path: string): void; onInsert(path: string): void; version: number }) {
  const [entries, setEntries] = useState<FileEntry[] | null>(null)
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    hub.listFiles(folder, relative).then((x) => { if (current) { setEntries(x); setError('') } }, (e: Error) => { if (current) setError(e.message) })
    return () => { current = false }
  }, [folder, relative, version])
  if (error) return <p class="empty">{error}</p>
  if (entries?.length === 0 && !depth) return <p class="empty">このフォルダーは空です。</p>
  return <>{entries?.map((x) => {
    const state = marks.get(x.path)
    return <div key={x.path}>
      <div class={`file ${state ?? ''} ${active === x.path ? 'on' : ''}`} onContextMenu={(e) => onMenu(e, x)}>
        <button style={{ '--depth': depth }} title={x.path} aria-current={active === x.path || undefined} aria-expanded={x.dir ? open.has(x.path) : undefined}
          onClick={() => {
            if (!x.dir) return onOpen(x.path)
            const next = new Set(open)
            if (!next.delete(x.path)) next.add(x.path)
            setOpen(next)
          }}>{Array.from({ length: depth }, (_, i) => <i key={i} class="guide" />)}<span class="tw">{x.dir && <Icon name="next" />}</span>{x.dir ? <span class="kind dir"><Icon name={open.has(x.path) ? 'opened' : 'files'} /></span> : <Kind path={x.path} />}<span class="name">{x.name}</span></button>
        <button class="put" title="入力欄に名前を入れる" onClick={() => onInsert(x.path)}>入力へ</button>
        {!x.dir && hasDraft(folder, x.path) && <i class="unsaved" title="保存していない編集があります" />}
        {state && (x.dir ? <span class="dot" title="中に変更があります" /> : <b class="letter" title={STATES[state][1]}>{STATES[state][0]}</b>)}
      </div>
      {x.dir && open.has(x.path) && <Files {...{ folder, active, marks, onOpen, onInsert, onMenu, version }} relative={x.path} depth={depth + 1} />}
    </div>
  })}</>
}

interface Command { label: string; note: string; run(): void }
type FinderKind = 'find' | 'commands' | 'open' | 'recent'
const FINDERS: Record<FinderKind, string> = { find: '作業・ファイル・操作・文字を検索', commands: '操作を検索', open: 'ファイルを名前で開く（:10 で行、> で操作）', recent: '最近開いたフォルダーを検索' }
function Finder({ kind, items, commands, folder, onFile, onText, onClose }: { kind: FinderKind; items: Command[]; commands: Command[]; folder: string; onFile(path: string, line?: number): void; onText(text: string): void; onClose(): void }) {
  const [text, setText] = useState('')
  const [at, setAt] = useState(0)
  const [files, setFiles] = useState<string[] | null>(null)
  const [error, setError] = useState('')
  useEffect(() => { if (kind === 'open' || (kind === 'find' && folder)) hub.allFiles(folder).then(setFiles, (e: Error) => setError(e.message)) }, [])
  const list = useRef<HTMLUListElement>(null)
  useEffect(() => { list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }) }, [at])
  const found = useMemo((): Command[] => {
    const forFiles = kind === 'open' && !text.startsWith('>')
    const line = forFiles ? Number(/:(\d+)$/.exec(text)?.[1]) || undefined : undefined
    const words = text.replace(/^>/, '').replace(forFiles ? /:\d*$/ : /$^/, '').replaceAll('\\', '/').toLowerCase().split(/\s+/).filter(Boolean)
    // 名前が合うものを先に、場所だけが合うものを後にする
    const score = (path: string) => {
      const low = path.toLowerCase(), name = base(low)
      if (!words.every((w) => low.includes(w))) return -1
      return words.every((w) => name.startsWith(w)) ? 0 : words.every((w) => name.includes(w)) ? 1 : 2
    }
    const byName = (max: number): Command[] => (files ?? []).map((path) => ({ path, score: score(path) })).filter((x) => x.score >= 0)
      .sort((a, b) => a.score - b.score || a.path.length - b.path.length).slice(0, max)
      .map(({ path }) => ({ label: base(path), note: path.slice(0, -base(path).length - 1), run: () => onFile(path, line) }))
    if (forFiles) return byName(60)
    const matched = (kind === 'open' ? commands : items).filter((x) => words.every((w) => `${x.label} ${x.note}`.toLowerCase().includes(w))).slice(0, 60)
    if (kind !== 'find' || !folder || !words.length) return matched
    // 上の検索欄だけで、ファイルの名前と中の文字まで探せるようにする
    return [...matched, ...byName(20), { label: `「${text.trim()}」をすべてのファイルの中から探す`, note: 'Ctrl+Shift+F', run: () => onText(text.trim()) }]
  }, [kind, text, files, items, commands, folder])
  const run = (command?: Command) => { if (command) { onClose(); command.run() } }
  const label = FINDERS[kind]
  return (
    <Dialog kind="find" label={label} onClose={onClose}>
      <input autofocus aria-label={label} placeholder={label} value={text} onInput={(e) => { setText(e.currentTarget.value); setAt(0) }}
        onKeyDown={(e) => {
          if (e.isComposing) return
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setAt((at + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % Math.max(1, found.length)) }
          else if (e.key === 'Enter') { e.preventDefault(); run(found[at]) }
        }} />
      <ul ref={list}>{found.map((x, i) => <li key={i}><button aria-selected={i === at} onMouseMove={() => setAt(i)} onClick={() => run(x)}><span>{x.label}</span><small>{x.note}</small></button></li>)}</ul>
      {!found.length && <p class="empty">{error || (kind === 'open' && !files ? '読み込んでいます' : '見つかりません。')}</p>}
    </Dialog>
  )
}

/** ファイルの表示の中で受け取るもの。一覧に載せるだけ */
const EDIT_KEYS: [string, string][] = [
  ['Ctrl+Z', '元に戻す'], ['Ctrl+Y', 'やり直す'], ['Alt+ArrowUp', '行を上へ動かす（下は Alt+↓）'], ['Shift+Alt+ArrowDown', '行を下に複製（上は Shift+Alt+↑）'],
  ['Ctrl+Shift+K', '行を削除'], ['Ctrl+/', 'コメントにする・戻す'], ['Ctrl+D', '同じ言葉を続けて選ぶ'], ['Ctrl+]', '字下げを増やす（減らすは Ctrl+[）'],
]

interface DraftBox { text: string; images: Draft[] }
const EMPTY: DraftBox = { text: '', images: [] }

/** 再起動のあとに戻す場所と、書きかけの依頼。貼った画像は大きいので残さない */
const BACK = 'restart-back'
/** スマホの完了の通知から開くタスク */
const TASK_ID = /^[A-Za-z0-9-]{1,80}$/
const TASK_HASH = /^#task=([A-Za-z0-9-]{1,80})$/

type SessionChange = Extract<HubEvent, { type: 'session' | 'item' | 'removeItem' }>

function applySessionChange(session: Session, event: SessionChange): Session {
  if (event.type === 'session') return { ...event.meta, items: session.items }
  if (event.type === 'removeItem') return { ...session, items: session.items.filter((item) => item.id !== event.id) }
  const at = session.items.findIndex((item) => item.id === event.item.id)
  return { ...session, items: at < 0 ? [...session.items, event.item] : session.items.with(at, event.item) }
}

function App() {
  const [app, setApp] = useState<AppState | null>(null)
  const [folder, setFolder] = useState('')
  const [current, setCurrent] = useState<Session | null>(null)
  const [opening, setOpening] = useState<{ id: string; error?: string } | null>(null)
  const taskMetas = useRef(app?.sessions)
  taskMetas.current = app?.sessions
  const [tab, setTab] = useState<'work' | 'files' | 'search' | 'changes' | 'draw'>('work')
  const [drawForm, setDrawForm] = useState<DrawForm>(DRAW_FORM)
  const [drawing, setDrawing] = useState({ busy: '', made: 0 })
  const [drafts, setDrafts] = useState<Record<string, DraftBox>>({})
  const [dialog, setDialog] = useState<FinderKind | 'keys' | 'settings' | 'phone' | 'limits' | 'folders' | 'links' | null>(null)
  const [menu, setMenu] = useState<MenuAt | null>(null)
  /** 控えの有無は画面の外に置いてあるので、変わったら描き直す */
  const [, redraw] = useState(0)
  const [form, setForm] = useState<FormSpec | null>(null)
  /** 新しいタスクを足す作業。空なら、新しい作業を作る */
  const [target, setTarget] = useState('')
  /** 自動選択がオンのとき、この新しいタスクだけ手で選んだもの。設定は変えない */
  const [override, setOverride] = useState<{ service?: ServiceId; model?: ModelChoice & { for: ServiceId } }>({})
  const [quota, setQuota] = useState<QuotaReading>({ at: 0, list: null, busy: false, error: '' })
  const quotaInFlight = useRef(false)
  /** 拡大表示している画像。会話の画像は開くときに元の大きさで読み込み、blob: URL にして閉じたら解放する */
  const [picture, setPictureUrl] = useState('')
  const pictureTurn = useRef(0)
  const [toast, setToast] = useState('')
  const [dropping, setDropping] = useState(false)
  const [naming, setNaming] = useState(false)
  const [sending, setSending] = useState(false)
  const [version, setVersion] = useState(0)
  const [shown, setShown] = useState<Shown | null>(null)
  /** コミットの履歴。ファイルを開いている間は、その下に残しておく */
  const [listOff, setListOff] = useState(false)
  const [query, setQuery] = useState('')
  /** 開いたファイルの跡。前後に移るときに使う */
  const trail = useRef<{ list: Shown[]; at: number }>({ list: [], at: -1 })
  const shortcuts = useRef<Shortcut[]>([])
  const [graph, setGraph] = useState(false)
  const [changes, setChanges] = useState<Changes | null>(null)
  /** 履歴と差分を、会話を隠して広く表示するか */
  const [wide, setWide] = useState(() => localStorage.getItem('history-wide') !== 'no')
  const [width, setWidth] = useState(() => Number(localStorage.getItem('viewer')) || 46)
  const [terms, setTerms] = useState<string[]>([])
  const [termOpen, setTermOpen] = useState(false)
  const [Pane, setPane] = useState<{ view: ComponentType<any> } | null>(null)
  const [narrow, setNarrow] = useState(() => matchMedia('(max-width:700px)').matches)
  /** 狭い画面で、一覧と会話のどちらを見ているか */
  const [onList, setOnList] = useState(true)
  const [link, setLink] = useState<'ok' | 'lost' | 'unpaired'>('ok')
  /** すべてのタスクの許可待ち（スマホとPC） */
  const [pending, setPending] = useState<PendingApproval[]>([])
  /** 許可待ちの一覧を開いているか。focus は通知から開いた許可、missed はそれがもう答え済みだったか */
  const [waitList, setWaitList] = useState<{ focus: string; missed: boolean } | null>(null)
  const panes = useRef<HTMLDivElement>(null)
  const place = useRef({ folder: '', session: '', covers: false, loading: false })
  place.current = { folder, session: current?.id ?? '', covers: narrow || wide, loading: !!opening }
  const input = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const feed = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const wanted = useRef<{ id: string; changes: SessionChange[]; abort: AbortController } | null>(null)
  /** 読み込み中の会話をあきらめる。スマホでは通信も切って、次の読み込みに回線を空ける */
  const dropWanted = () => { wanted.current?.abort.abort(); wanted.current = null }
  /** AIからの、画面に出す頼みに応じる */
  const respond = useRef<(x: ShowRequest) => void>(() => {})

  /** 広く表示しているものを閉じて、会話を前に出す */
  const uncover = useCallback(() => { if (place.current.covers) { setGraph(false); setShown((x) => (x?.full ? null : x)) } }, [])
  const fail = useCallback((error: unknown) => setToast(error instanceof Error ? error.message : String(error)), [])
  const setPicture = useCallback((source: Picture) => {
    const turn = ++pictureTurn.current
    if (typeof source === 'string') { setPictureUrl(source); return }
    source().then((data) => { if (turn === pictureTurn.current) setPictureUrl(fullUrl(data)) }, (error) => { if (turn === pictureTurn.current) fail(error) })
  }, [fail])
  // 閉じたり別の画像に替えたりしたら、前の blob: URL を解放する（送る前の画像は data: URL なので対象外）
  useEffect(() => () => { if (picture.startsWith('blob:')) URL.revokeObjectURL(picture) }, [picture])
  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(''), 6000)
    return () => clearTimeout(timer)
  }, [toast])

  // ---------------------------------------------------------------- 表示の大きさ

  const [scale, setScale] = useState(1)
  const zoom = useCallback((to: 'in' | 'out' | 'reset') => { shell.zoom(to).then((x) => { setScale(x); setToast(`表示の大きさ ${Math.round(x * 100)}%`) }, fail) }, [])
  useEffect(() => {
    if (phone) return
    shell.zoom('now').then(setScale, fail)
    // ターミナルの中でも効くように、先に受け取る
    const press = (event: KeyboardEvent) => {
      if (!event.ctrlKey || event.altKey || event.metaKey) return
      // 日本語配列では「+」が「;」のキーにあり、「=」は「-」のキーにある
      const to = event.key === '0' ? 'reset' : event.key === '-' || event.key === '_' || event.code === 'Minus' ? 'out' : ['+', '=', ';'].includes(event.key) ? 'in' : null
      if (!to) return
      event.preventDefault()
      event.stopPropagation()
      zoom(to)
    }
    let turned = 0
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return
      event.preventDefault()
      event.stopPropagation()
      // タッチパッドでは細かく届くので、ある程度たまってから1段変える
      if (turned * event.deltaY < 0) turned = 0
      turned += event.deltaY
      if (Math.abs(turned) < 50) return
      zoom(turned < 0 ? 'in' : 'out')
      turned = 0
    }
    window.addEventListener('keydown', press, true)
    window.addEventListener('wheel', wheel, { capture: true, passive: false })
    return () => { window.removeEventListener('keydown', press, true); window.removeEventListener('wheel', wheel, true) }
  }, [])

  // ---------------------------------------------------------------- 開く

  const openFolder = useCallback(async (path: string | null) => {
    if (!path) return
    try {
      const full = await hub.openFolder(path)
      dropWanted()
      setOpening(null)
      setFolder(full)
      setCurrent(null)
      setTarget('')
      setShown(null)
      setGraph(false)
      setOnList(true)
    } catch (error) { fail(error) }
  }, [])
  const pick = useCallback(() => { shell.pickFolder().then(openFolder, fail) }, [])

  const readSession = useCallback(async (id: string, accept: (session: Session) => void, reject: (error: unknown) => void) => {
    // 前の読み込みが残っていたら止める（同じ回線を取り合って、新しいほうが遅れないように）
    wanted.current?.abort.abort()
    const request = { id, changes: [] as SessionChange[], abort: new AbortController() }
    wanted.current = request
    try {
      // 閉じて表示する道具や思考の長い本文は省いて受け取り、開いたときに読み直す
      const session = await hubWith(request.abort.signal, 'viewSession', id)
      if (wanted.current === request) accept(request.changes.reduce(applySessionChange, session))
    } catch (error) {
      if (wanted.current === request) reject(error)
    } finally {
      if (wanted.current === request) wanted.current = null
    }
  }, [])

  const openSession = useCallback(async (task: SessionMeta | string) => {
    const id = typeof task === 'string' ? task : task.id
    const meta = typeof task === 'string' ? taskMetas.current?.find((x) => x.id === id) : task
    const show = (at: string) => {
      stick.current = true
      setNaming(false)
      setOnList(false)
      uncover()
      if (place.current.folder !== at) setShown(null)
      setFolder(at)
      setTarget('')
    }
    if (!wanted.current && !place.current.loading && place.current.session === id) {
      show(place.current.folder)
      if (feed.current) feed.current.scrollTop = feed.current.scrollHeight
      return
    }
    setOpening({ id })
    if (meta) {
      show(meta.folder)
      setCurrent((x) => x?.id === id ? x : { ...meta, items: [] })
    } else {
      setOnList(false)
      uncover()
    }
    await readSession(id, (session) => {
      if (!meta) show(session.folder)
      setCurrent(session)
      setOpening(null)
    }, (error) => {
      setOpening({ id, error: error instanceof Error ? error.message : String(error) })
      if (!place.current.folder) fail(error)
    })
  }, [])

  /** 許可待ちを読み直す */
  const reloadPending = useCallback(() => { return hub.pendingApprovals().then((list) => { setPending(list); return list }) }, [])
  /** 通知から開いたとき。「タスク/項目」の番号で、該当の許可を一覧の中で示す */
  const openApproval = useCallback((open: string) => {
    const focus = open.split('/')[1] ?? ''
    setWaitList({ focus, missed: false })
    reloadPending()?.then((list) => setWaitList((x) => (x && x.focus === focus && focus ? { ...x, missed: !list.some((p) => p.item.id === focus) } : x)), fail)
  }, [])

  /** 通知から、そのタスクを開く */
  const openTask = (id: string) => { void openSession(id) }

  useEffect(() => {
    // 作業の途中でも、ファイルが変わったら一覧と表示を新しくする
    let timer: ReturnType<typeof setTimeout> | undefined
    const changed = () => { timer ??= setTimeout(() => { timer = undefined; setVersion((x) => x + 1) }, 1000) }
    window.addEventListener('focus', changed)
    const size = matchMedia('(max-width:700px)')
    size.addEventListener('change', () => setNarrow(size.matches))
    let waits: ReturnType<typeof setTimeout> | undefined
    const pendingChanged = () => { waits ??= setTimeout(() => { waits = undefined; reloadPending()?.catch(() => {}) }, 300) }
    // 隠れていた間やほかの画面で、増えたり答えたりした許可を反映する
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') pendingChanged() })
    if (!phone) { window.addEventListener('focus', pendingChanged); pendingChanged() }
    if (phone) {
      // 通知から開いたとき
      const found = /^#approval=([A-Za-z0-9/:_-]*)$/.exec(location.hash)?.[1]
      if (found !== undefined) { history.replaceState(null, '', location.pathname); openApproval(found) }
      // 完了の通知から開いたとき
      const task = TASK_HASH.exec(location.hash)?.[1]
      if (task) { history.replaceState(null, '', location.pathname); openTask(task) }
      // 通知を押したとき、もう開いていた画面に届く
      navigator.serviceWorker?.addEventListener('message', (event) => {
        if (event.data?.type === 'orio-approval') openApproval(String(event.data.open ?? ''))
        if (event.data?.type === 'orio-task' && TASK_ID.test(String(event.data.open ?? ''))) openTask(event.data.open)
      })
      register()?.catch(() => {})
      let lost = false
      web.state((state) => {
        setLink(state)
        if (state !== 'ok') { lost = true; return }
        // 切れていた間に増えた許可や、ほかの画面で答えた許可を反映する
        pendingChanged()
        if (!lost && document.visibilityState === 'visible' && !place.current.folder) return
        lost = false
        // 切れていた間に進んだ分を読み直す
        hub.state().then(setApp, () => {})
        const { session, loading } = place.current
        if (session && !loading && !wanted.current) void readSession(session, (x) => setCurrent((now) => now?.id === session ? x : now), () => {})
        changed()
      })
    }
    bridge.onEvent((event) => {
      if (event.type === 'session' || event.type === 'item' || event.type === 'removeItem') {
        const id = event.type === 'session' ? event.meta.id : event.session
        // 履歴を取り寄せている間の追記や確定を、取得した履歴にも反映する。
        if (wanted.current?.id === id) wanted.current.changes.push(event)
        setCurrent((x) => x?.id === id ? applySessionChange(x, event) : x)
      }
      if (event.type === 'settings') setApp((x) => x && { ...x, settings: event.settings })
      // PCの通知が押された
      if (event.type === 'openTask') openTask(event.session)
      if (event.type === 'show' && event.session === place.current.session) respond.current(event.show)
      // Orioの外でファイルが変わったり、コミットされたりしたとき
      if (event.type === 'files' && event.folder === place.current.folder) setVersion((x) => x + 1)
      if (event.type === 'restart') {
        setApp((x) => x && { ...x, restart: event.waiting })
        if (event.problem) setToast(`再起動を取りやめました。${event.problem}`)
      }
      if (event.type === 'services') setApp((x) => x && { ...x, services: event.services })
      if (event.type === 'draw') { setDrawing((x) => ({ busy: event.busy, made: x.made + (event.folder ? 1 : 0) })); if (event.folder) changed() }
      if (event.type === 'work') setApp((x) => x && { ...x, works: [...x.works.filter((w) => w.id !== event.work.id), event.work] })
      if (event.type === 'workDeleted') { setApp((x) => x && { ...x, works: x.works.filter((w) => w.id !== event.work) }); setTarget((x) => (x === event.work ? '' : x)) }
      if (event.type === 'session') {
        setApp((x) => x && { ...x, sessions: [...x.sessions.filter((s) => s.id !== event.meta.id), event.meta] })
        setPending((all) => (all.some((x) => x.session.id === event.meta.id) ? all.map((x) => (x.session.id === event.meta.id ? { ...x, session: event.meta } : x)) : all))
        // ほかのフォルダーのタスクが終わっても、今のフォルダーの git status は変わらない
        if (event.meta.status !== 'running' && touchesFolder(event, place.current.folder, taskMetas.current)) setVersion((x) => x + 1)
      }
      if (event.type === 'item') {
        if (event.item.type === 'tool' && event.item.status !== 'running' && touchesFolder(event, place.current.folder, taskMetas.current)) changed()
        if (event.item.type === 'approval') {
          const item = event.item
          // 答えたものはすぐ外す。増えたものは、タスクの情報ごと読み直す
          if (item.status !== 'waiting') setPending((all) => all.filter((x) => x.item.id !== item.id))
          else pendingChanged()
        }
      }
      if (event.type === 'deleted') {
        if (wanted.current?.id === event.session) dropWanted()
        setOpening((x) => x?.id === event.session ? null : x)
        setApp((x) => x && { ...x, sessions: x.sessions.filter((s) => s.id !== event.session) })
        setCurrent((x) => (x?.id === event.session ? null : x))
        setPending((all) => all.filter((x) => x.session.id !== event.session))
      }
    })
    bridge.onOpenFolder(openFolder)
    const back = phone ? null : localStorage.getItem(BACK)
    hub.state().then(async (state) => {
      setApp(state)
      const start = await shell.startFolder()
      if (start || !back || !state.restarted) return openFolder(start)
      // 再起動の前に見ていた場所へ戻す
      const { folder: at, session, texts } = JSON.parse(back) as { folder: string; session: string; texts: [string, string][] }
      setDrafts(Object.fromEntries(texts.map(([key, text]) => [key, { text, images: [] }])))
      const meta = state.sessions.find((x) => x.id === session)
      if (meta) await openSession(meta)
      else if (state.settings.recent.includes(at)) await openFolder(at)
    }).catch(fail)
  }, [])

  useEffect(() => {
    if (phone || !folder) return
    localStorage.setItem(BACK, JSON.stringify({ folder, session: current?.id ?? '', texts: Object.entries(drafts).filter(([, x]) => x.text).map(([key, x]) => [key, x.text]) }))
  }, [folder, current?.id, drafts])

  // 件数を左のバーに出すので、一覧を開いていなくても調べておく
  useEffect(() => { setChanges(null); setQuery(''); trail.current = { list: [], at: -1 } }, [folder])
  useEffect(() => {
    const { list, at } = trail.current
    if (!shown || list[at] === shown) return
    const next = [...list.slice(0, at + 1), shown].slice(-50)
    trail.current = { list: next, at: next.length - 1 }
  }, [shown])
  useEffect(() => {
    if (!folder) return
    let current = true
    hub.changes(folder).catch((error: Error): Changes => ({ files: [], note: error.message })).then((x) => { if (current) setChanges(x) })
    return () => { current = false }
  }, [folder, version])

  const palette = app?.settings.palette
  useLayoutEffect(() => {
    if (!palette) return
    document.documentElement.dataset.p = palette
    // 窓の右上のボタンも、同じ色に合わせる
    const paint = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!
    const hex = (name: string) => {
      const probe = document.createElement('i')
      probe.style.color = `var(${name})`
      document.body.append(probe)
      paint.fillStyle = getComputedStyle(probe).color
      paint.fillRect(0, 0, 1, 1)
      probe.remove()
      return '#' + [...paint.getImageData(0, 0, 1, 1).data].slice(0, 3).map((x) => x.toString(16).padStart(2, '0')).join('')
    }
    if (phone) return
    shell.titleBar(hex('--pane'), hex('--ink')).catch(() => {})
  }, [palette])

  useLayoutEffect(() => { if (stick.current && feed.current) feed.current.scrollTop = feed.current.scrollHeight }, [current, onList])
  useEffect(() => {
    const area = feed.current
    const content = area?.firstElementChild
    if (!area || !content || !current?.id) return
    const observer = new ResizeObserver(() => { if (stick.current) area.scrollTop = area.scrollHeight })
    observer.observe(content)
    return () => observer.disconnect()
  }, [current?.id])

  // ---------------------------------------------------------------- 入力欄

  const key = current?.id ?? `new:${folder}:${target}`
  const draft = drafts[key] ?? EMPTY
  const latest = useRef(key)
  latest.current = key
  const edit = useCallback((change: (x: DraftBox) => DraftBox, target = latest.current) => setDrafts((all) => ({ ...all, [target]: change(all[target] ?? EMPTY) })), [])
  const insert = useCallback((text: string) => { edit((x) => ({ ...x, text: x.text + (x.text && !/\s$/.test(x.text) ? ' ' : '') + text + ' ' })); input.current?.focus() }, [])

  const addFiles = useCallback(async (files: File[]) => {
    const target = latest.current
    for (const file of files) {
      if (!file.type.startsWith('image/')) {
        const path = bridge.pathOf(file)
        if (path) insert(/\s/.test(path) ? `"${path}"` : path)
        continue
      }
      try {
        const image = await readImage(file)
        edit((x) => {
          if (x.images.length < MAX_IMAGES) return { ...x, images: [...x.images, image] }
          setToast(`画像は一度に${MAX_IMAGES}枚までです。`)
          return x
        }, target)
      } catch (error) { fail(error) }
    }
    input.current?.focus()
  }, [])

  const hasFolder = !!folder
  const toggleTerm = useCallback(() => {
    const { folder } = place.current
    void import('./terminal.tsx').then((x) => {
      setPane({ view: x.TerminalPane })
      setTerms((all) => (all.includes(folder) ? all : [...all, folder]))
      setTermOpen((x) => !x)
    }, fail)
  }, [])
  // 別のフォルダーに移ったら、そのフォルダーのターミナルを用意する
  useEffect(() => { if (termOpen && folder) setTerms((all) => (all.includes(folder) ? all : [...all, folder])) }, [folder, termOpen])
  useEffect(() => {
    const paste = (event: ClipboardEvent) => {
      const files = [...(event.clipboardData?.files ?? [])]
      if (!files.length || !hasFolder) return
      event.preventDefault()
      void addFiles(files)
    }
    let depth = 0
    const carries = (event: DragEvent) => !!event.dataTransfer?.types.includes('Files')
    const enter = (event: DragEvent) => { if (carries(event)) { depth++; setDropping(true) } }
    const leave = (event: DragEvent) => { if (carries(event) && --depth <= 0) { depth = 0; setDropping(false) } }
    const over = (event: DragEvent) => { if (carries(event)) event.preventDefault() }
    const drop = (event: DragEvent) => {
      if (!carries(event)) return
      event.preventDefault()
      depth = 0
      setDropping(false)
      const items = [...event.dataTransfer!.items].filter((x) => x.kind === 'file')
      const directory = items.find((x) => x.webkitGetAsEntry()?.isDirectory)?.getAsFile()
      const files = [...event.dataTransfer!.files]
      if (directory) void openFolder(bridge.pathOf(directory))
      else if (hasFolder) void addFiles(files)
      else setToast('先にフォルダーを開いてください。')
    }
    const events = { paste, dragenter: enter, dragleave: leave, dragover: over, drop } as Record<string, any>
    for (const [name, listener] of Object.entries(events)) window.addEventListener(name, listener)
    return () => { for (const [name, listener] of Object.entries(events)) window.removeEventListener(name, listener) }
  }, [hasFolder])

  useEffect(() => {
    if (phone) return
    // ターミナルやファイルの表示より先に受け取る
    const press = (event: KeyboardEvent) => {
      if (event.metaKey || event.getModifierState('AltGraph')) return
      const name = keyName(event)
      const inTerminal = !!(event.target as Element).closest?.('.term')
      const opened = !!document.querySelector('dialog[open]')
      // 使えない操作でも、ブラウザーとしての動きをさせないために受け取るだけはする
      const found = shortcuts.current.find((x) => !x.shown && x.keys.includes(name))
      if (!found || (inTerminal && !found.terminal) || (opened && !found.anywhere)) return
      event.preventDefault()
      event.stopPropagation()
      if (found.ready !== false && !event.repeat) found.run()
    }
    window.addEventListener('keydown', press, true)
    return () => window.removeEventListener('keydown', press, true)
  }, [])

  useEffect(() => { if (folder && !phone && !opening) input.current?.focus({ preventScroll: true }) }, [key, !!opening])

  const running = !!current && current.status !== 'idle' && !(current.status === 'waiting' && current.items.at(-1)?.type === 'plan')
  const starting = !current && !!folder
  const ready = !!app, sidebarQuota = !phone && !narrow && tab === 'work' && !listOff
  const quotaDialog = dialog === 'limits'
  const checkQuota = useCallback((fresh = false) => {
    if (quotaInFlight.current) return
    quotaInFlight.current = true
    setQuota((x) => ({ ...x, busy: true, error: '' }))
    // hub.limits の引数は recent。普段は2分の控えを使い、手動更新で調べ直す。
    void hub.limits(!fresh).then(
      (list) => setQuota({ at: Date.now(), list, busy: false, error: '' }),
      (e: Error) => setQuota({ at: 0, list: [], busy: false, error: e.message }),
    ).finally(() => { quotaInFlight.current = false })
  }, [])
  useEffect(() => {
    if (ready && (starting || sidebarQuota || (!phone && !folder))) checkQuota()
  }, [ready, starting, sidebarQuota, folder, checkQuota])
  useEffect(() => { if (quotaDialog) checkQuota() }, [quotaDialog, checkQuota])
  // 手で選んだものは、その新しいタスクだけに使う
  useEffect(() => setOverride({}), [folder, target])
  const usableIds = (app?.services ?? []).filter((x) => x.found).map((x) => x.id)
  const auto = !current && app?.settings.autoService ? (quota.list ? pickService(quota.list, usableIds, app.settings.service) : { service: null, note: '利用枠を確かめています…' }) : null
  const service = current?.service ?? override.service ?? auto?.service ?? app?.settings.service ?? 'claude'
  const mode = current?.mode ?? app?.settings.mode ?? 'plan'
  const ownModel = override.model?.for === service ? override.model : undefined
  const picked = current ?? ownModel ?? (app?.settings.autoModel ? { model: '', effort: '' } : { model: '', effort: '', ...app?.settings.models[service] })
  const missing = app?.services.find((x) => x.id === service && !x.found)
  /** 新しいタスクの画面の、サービスごとの残りの見せ方。確かめられないものは「未確認」とし、十分とは扱わない */
  const quotaOf = (id: ServiceId): { text: string; tone: string; hint: string } => {
    if (SERVICES[id].metered) return { text: '従量課金', tone: '', hint: '使った分だけ料金がかかります。自動では選びません' }
    if (!quota.list) return { text: '確認中', tone: '', hint: '利用枠を確かめています' }
    const x = quota.list.find((s) => s.service === id), left = leftOf(x)
    if (left === null) return { text: '未確認', tone: 'unknown', hint: x?.note || quota.error || '利用枠を確かめられませんでした' }
    return { text: `残り${Math.round(left)}%`, tone: left <= 10 ? 'out' : left <= 30 ? 'low' : '', hint: x!.limits.map((l) => `${l.label} 残り${Math.round(Math.max(0, 100 - l.used))}%`).join('、') }
  }
  /** 新しいタスクのサービスを選ぶ。自動選択がオンなら、設定は変えずに、このタスクだけに効かせる */
  const chooseService = (id: ServiceId) => {
    if (app?.settings.autoService) setOverride((x) => ({ ...x, service: id }))
    else hub.setSettings({ service: id }).catch(fail)
  }
  const chooseModel = (model: string, effort: string) => {
    if (current) hub.setModel(current.id, model, effort).catch(fail)
    else if (app?.settings.autoModel) setOverride((x) => ({ ...x, model: { model, effort, for: service } }))
    else hub.setSettings({ models: { [service]: { model, effort } } }).catch(fail)
  }

  const send = async () => {
    if (opening || running || sending || missing || current?.next || (!draft.text.trim() && !draft.images.length)) return
    setSending(true)
    const { text, images } = draft
    try {
      let id = current?.id
      if (!id) {
        // 画面に見えているサービスとモデルで、最初の依頼から始める
        const meta = await hub.createSession(folder, service, mode, target || undefined, undefined, { model: picked.model, effort: picked.effort })
        setOverride({})
        id = meta.id
        await openSession(meta)
      }
      stick.current = true
      edit(() => EMPTY, key)
      try { await hub.send(id, text, images.map((x) => x.image)) } catch (error) { edit(() => ({ text, images }), id); throw error }
    } catch (error) { fail(error) } finally { setSending(false) }
  }

  // 閉じた知らせは少し遅れて届くので、その間に開いた別の窓まで閉じない
  const closed = (name: typeof dialog) => setDialog((x) => (x === name ? null : x))
  const act: Act = (run) => { if (current) { stick.current = true; run(current.id).catch(fail) } }
  const sessions = useMemo(() => (app?.sessions ?? []).toSorted((a, b) => b.updatedAt - a.updatedAt), [app?.sessions])
  if (phone && link === 'unpaired') return <div class="app phone"><Pairing onDone={() => location.reload()} /></div>
  if (!app) return phone ? <p class="empty">PCのOrioにつないでいます…</p> : null

  const groups = groupWorks(app.works.filter((x) => x.folder === folder), sessions)
  const mine = groups.flatMap((x) => x.tasks)
  const work = app.works.find((x) => x.id === (current?.work ?? target))
  const showMenu: OpenMenu = (event, items) => { event.preventDefault(); if (items.length) setMenu({ x: event.clientX, y: event.clientY, items }) }
  const usable = app.services.filter((x) => x.found)
  const nameOf = (x: { id: ServiceId; label: string }) => (SERVICES[x.id].metered ? `${x.label}・従量課金` : x.label)
  const free = usable.filter((x) => !SERVICES[x.id].metered)
  const veniceReady = usable.some((x) => x.id === 'venice'), veniceHint = app?.services.find((x) => x.id === 'venice')?.hint ?? ''
  const veniceKey = () => setForm({
    title: 'VeniceのAPIキー', lead: 'Veniceの「Settings → API」で「Inference Only」のキーを作り、貼り付けてください。1日の上限を付けておくと、使いすぎを防げます。キーは暗号化してこのPCに保存します。',
    warn: '使った分だけ、Veniceの料金がかかります。依頼の文章と、AIが読んだファイルの中身はVeniceに送られます。',
    fields: [{ id: 'key', type: 'text', secret: true, label: 'APIキー' }], go: '確かめて登録', run: async (v) => { setToast(`Veniceを使えます。${await hub.setVeniceKey(v.key)}`) },
  })
  const dropVenice = () => setForm({ title: 'VeniceのAPIキーを消しますか？', lead: 'このPCに保存したキーを消します。会話は残ります。キーそのものを使えなくするには、Veniceのサイトで消してください。', go: '消す', run: () => hub.setVeniceKey('') })
  const makeLead = (x: Work) => setForm({
    title: 'まとめ役を立てる', lead: 'ほかのタスクに仕事を分けて頼み、返事を集めて報告するタスクです。作業の一番上にピン止めします。',
    fields: [{ id: 'service', type: 'select', label: 'まとめ役に使うAI', value: usable.some((s) => s.id === service) ? service : usable[0]?.id ?? '', options: usable.map((s) => [s.id, nameOf(s)]) }],
    go: '立てる', run: async (v) => openSession(await hub.createSession(folder, v.service, mode, x.id, true)),
  })
  const drawSettings = (state: DrawState | null) => {
    if (!state) { hub.drawState().then(drawSettings, fail); return }
    const x = app.settings.draw
    const place = (id: DrawEngine) => { const at = state.engines.find((e) => e.id === id)?.folder; return at ? `今は ${at}` : '今は見つかっていません' }
    const sampling = (id: DrawEngine) => state.choices[id]
    const number = (id: DrawNumber, label: string): Field => ({ ...DRAW_NUMBERS[id], id, type: 'number', label, value: String(x[id] ?? ''), optional: id === 'seed' })
    setForm({
      title: '画像の設定', lead: '画像の画面やAIの画像生成で、値を指定しなかった項目にこの既定値を使います。自分のワークフローでは、対応するプレースホルダーがある項目に使われます。', fields: [
        { id: 'engine', type: 'select', label: '使うソフト', value: x.engine, options: [['comfy', 'ComfyUI'], ['webui', 'SD WebUI']] },
        { id: 'model', type: 'dropdown', label: '既定のモデル', value: x.model, options: (v) => [['', '自動'], ...drawOptions(state.choices[v.engine as DrawEngine].models, v.model, (m) => m.replace(/\.[^.]+$/, ''))] },
        { id: 'vae', type: 'dropdown', label: '既定のVAE', value: x.vae, options: (v) => [['', v.engine === 'comfy' ? 'モデル内蔵' : 'SD WebUIの設定に従う'], ...drawOptions(state.choices[v.engine as DrawEngine].vaes, v.vae)] },
        { id: 'preset', type: 'dropdown', label: '既定のサイズ', value: '', options: [['', '幅と高さを指定'], ...Object.entries(DRAW_PRESETS).map(([id, { label, width, height }]): [string, string] => [id, `${label}（${width}×${height}）`])] },
        { ...number('width', '幅（64〜2048、8の倍数）'), when: (v) => !v.preset },
        { ...number('height', '高さ（64〜2048、8の倍数）'), when: (v) => !v.preset },
        number('steps', 'ステップ数（1〜80）'), number('cfg', 'CFG（指示への忠実さ、1〜20）'), number('seed', 'シード（空ならランダム）'),
        { id: 'comfySampler', type: 'dropdown', label: 'ComfyUIのサンプラー', value: x.comfySampler, options: drawOptions(sampling('comfy').samplers, x.comfySampler), when: (v) => v.engine === 'comfy' },
        { id: 'comfyScheduler', type: 'dropdown', label: 'ComfyUIのスケジューラー', value: x.comfyScheduler, options: drawOptions(sampling('comfy').schedulers, x.comfyScheduler), when: (v) => v.engine === 'comfy' },
        { id: 'webuiSampler', type: 'dropdown', label: 'SD WebUIのサンプラー', value: x.webuiSampler, options: drawOptions(sampling('webui').samplers, x.webuiSampler), when: (v) => v.engine === 'webui' },
        { id: 'webuiScheduler', type: 'dropdown', label: 'SD WebUIのスケジューラー', value: x.webuiScheduler, options: drawOptions(sampling('webui').schedulers, x.webuiScheduler), when: (v) => v.engine === 'webui' },
        { id: 'adetailer', type: 'check', label: `顔補正（ADetailer）を使う${state.adetailer.installed === false ? '（SD WebUIに入っていないようです）' : ''}`, value: x.adetailer, when: (v) => v.engine === 'webui' },
        { id: 'adetailerModel', type: 'dropdown', label: 'ADetailerのモデル', value: x.adetailerModel, options: drawOptions(state.adetailer.models, x.adetailerModel), when: (v) => v.engine === 'webui' && v.adetailer },
        { ...ADETAILER_DENOISE, id: 'adetailerDenoise', type: 'number', label: `ADetailerの強さ（${ADETAILER_DENOISE.min}〜${ADETAILER_DENOISE.max}）`, value: String(x.adetailerDenoise), when: (v) => v.engine === 'webui' && v.adetailer },
        { id: 'quality', type: 'text', label: 'いつも付ける言葉', value: x.quality, optional: true },
        { id: 'negative', type: 'text', label: 'いつも避ける言葉', value: x.negative, optional: true },
        { id: 'workflow', type: 'text', label: '自分のワークフロー（ComfyUIの Export (API) の場所。空なら標準）', value: x.workflow, optional: true, when: (v) => v.engine === 'comfy' },
        { id: 'comfyFolder', type: 'text', label: `ComfyUIのフォルダー（空なら自動で探します。${place('comfy')}）`, value: x.comfyFolder, optional: true },
        { id: 'webuiFolder', type: 'text', label: `SD WebUIのフォルダー（空なら自動で探します。${place('webui')}）`, value: x.webuiFolder, optional: true },
      ], go: '保存', run: ({ preset, ...v }) => {
        const size = DRAW_PRESETS[preset as DrawSize]
        return hub.setDraw({ ...v, width: size?.width ?? Number(v.width), height: size?.height ?? Number(v.height), steps: Number(v.steps), cfg: Number(v.cfg), seed: v.seed === '' ? null : Number(v.seed), adetailerDenoise: v.adetailerDenoise === '' ? NaN : Number(v.adetailerDenoise) })
      },
    })
  }
  const makeTeam = () => { hub.createTeam(folder, mode).then(openSession).catch(fail) }
  /** 今のタスクから、ほかのタスクか新しいタスクへ渡す */
  const passOn = (from: SessionMeta, text: string) => {
    const others = mine.filter((x) => x.work === from.work && x.id !== from.id)
    const options: [string, string][] = [...others.map((x): [string, string] => [x.id, `${x.title}（${SERVICES[x.service].label}）`]), ...usable.map((x): [string, string] => [`new:${x.id}`, `新しいタスク（${nameOf(x)}）`])]
    setForm({
      title: 'ほかのタスクに渡す', lead: '相手はこの会話を見ていません。頼みたいことや前提も書き足してください。',
      fields: [{ id: 'to', type: 'select', label: '渡す相手', value: options[0]?.[0] ?? '', options }, { id: 'text', type: 'area', label: '渡す文章', value: text }, { id: 'ask', type: 'check', label: '終わったら、返事をこのタスクに届けて続ける', value: true }],
      go: '渡す', run: async (v) => {
        const to: string = v.to.startsWith('new:') ? (await hub.createSession(folder, v.to.slice(4), from.mode, from.work)).id : v.to
        await hub.pass(from.id, to, v.text, v.ask)
        setToast('渡しました。')
      },
    })
  }
  const workMenu = (x: Work): MenuItem[] => [
    { label: 'タスクを足す', run: () => fresh(x.id) },
    { label: 'まとめ役を立てる…', off: !usable.length, run: () => makeLead(x) },
    { label: '動いているタスクをすべて止める', off: !groups.find((g) => g.work.id === x.id)?.tasks.some((t) => t.status !== 'idle' || t.inbox.length), run: () => { hub.stopWork(x.id).catch(fail) } },
    { label: '名前を変える…', run: () => setForm({ title: '作業の名前を変える', fields: [{ id: 'title', type: 'text', label: '名前', value: x.title }], go: '変える', run: (v) => hub.renameWork(x.id, v.title) }) },
    null,
    { label: '作業を消す…', danger: true, run: () => setForm({ title: `作業「${x.title}」を消しますか？`, lead: `中のタスク${app.sessions.filter((s) => s.work === x.id).length}件（完了済みを含む）の会話と、貼り付けた画像をOrioから消します。作ったファイルと、AIの側に残る記録は消えません。`, warn: '元には戻せません。', go: '消す', run: () => hub.deleteWork(x.id) }) },
  ]
  const removeTask = (x: SessionMeta) => setForm({ title: `タスク「${x.title}」を消しますか？`, lead: `会話と、貼り付けた画像をOrioから消します。作ったファイルと、${SERVICES[x.service].label}の側に残る記録は消えません。`, warn: '元には戻せません。', go: '消す', run: () => hub.deleteSession(x.id) })
  const pin = (x: SessionMeta) => { hub.pin(x.id, !x.pinned).catch(fail) }
  /** 閉じられるか。中心部分でも確かめる */
  const closable = (x: SessionMeta) => !x.pinned && x.status === 'idle' && !x.inbox.length && !x.askers.length
  const closeTask = (x: SessionMeta) => { hub.closeTask(x.id).then(() => setToast(`「${x.title}」を完了済みに移しました。会話はそこから読めます。`)).catch(fail) }
  const reopenTask = (x: SessionMeta) => { hub.reopenTask(x.id).catch(fail) }
  /** 引き継げない理由。空なら引き継げる。中心部分でも確かめる */
  const handoffWhy = (x: SessionMeta): string => {
    if (x.next) return '引き継ぎ済み'
    if (x.closed) return '完了済み'
    if (x.handingOff) return '引き継ぎ中'
    if (x.status === 'running') return '作業中'
    if (x.status === 'waiting') return '確認待ち'
    if (x.inbox.length) return '届いた伝言が残っている'
    if (x.askers.length) return 'ほかのタスクが返事を待っている'
    if (app.sessions.some((s) => s.askers.some((a) => a.id === x.id) || s.inbox.some((m) => m.ask && m.from.id === x.id))) return 'ほかのタスクの返事を待っている'
    return ''
  }
  const handoff = (x: SessionMeta) => {
    hub.handoff(x.id).then((made) => { setToast(`「${made.title}」を新しいタスクに引き継ぎました。次に送ったときに、引き継ぎメモと一緒に始めます。`); return openSession(made) }).catch(fail)
  }
  /** 引き継ぎ先のタスクを開く */
  const followNext = (x: SessionMeta) => {
    const to = app.sessions.find((s) => s.id === x.next)
    if (to) void openSession(to)
    else setToast('引き継ぎ先のタスクは、もうありません。')
  }
  const taskMenu = (x: SessionMeta): MenuItem[] => x.closed ? [
    x.next ? { label: '引き継ぎ先へ移動', run: () => followNext(x) } : { label: '作業の一覧に戻す', run: () => reopenTask(x) },
    null,
    { label: 'タスクを消す…', danger: true, run: () => removeTask(x) },
  ] : [
    { label: x.pinned ? '完了して閉じる（ピン止め中はできません）' : '完了して閉じる', off: !closable(x), run: () => closeTask(x) },
    { label: handoffWhy(x) ? `新しいタスクに引き継ぐ（${handoffWhy(x)}のためできません）` : '新しいタスクに引き継ぐ', off: !!handoffWhy(x), run: () => handoff(x) },
    { label: x.pinned ? 'ピン止めを外す' : '一番上にピン止め', run: () => pin(x) },
    { label: 'ここからほかのタスクに頼む…', off: !usable.length, run: () => passOn(x, '') },
    { label: '名前を変える…', run: () => setForm({ title: 'タスクの名前を変える', fields: [{ id: 'title', type: 'text', label: '名前', value: x.title }], go: '変える', run: (v) => hub.rename(x.id, v.title) }) },
    null,
    { label: 'タスクを消す…', danger: true, run: () => removeTask(x) },
  ]
  const changed = () => setVersion((x) => x + 1)
  /** x が無ければ、開いているフォルダーそのもの */
  const fileMenu = (x: FileEntry | null): MenuItem[] => {
    if (phone) return []
    const at = !x ? '' : x.dir ? `${x.path}/` : x.path.slice(0, x.path.length - x.name.length)
    const make = (dir: boolean) => setForm({ title: dir ? '新しいフォルダー' : '新しいファイル', lead: at ? `${at} の中に作ります。` : undefined, fields: [{ id: 'name', type: 'text', label: '名前' }], go: '作る',
      run: async (v) => { const path = at + v.name.trim().replaceAll('\\', '/'); await hub.createFile(folder, path, dir); changed(); if (!dir) openFile(path) } })
    const inside = (path?: string) => !!path && !!x && (path === x.path || path.startsWith(`${x.path}/`))
    return [
      { label: '新しいファイル…', run: () => make(false) }, { label: '新しいフォルダー…', run: () => make(true) },
      ...(x ? [null,
        { label: '名前や場所を変える…', run: () => setForm({ title: '名前や場所を変える', fields: [{ id: 'to', type: 'text', label: 'フォルダーからの場所と名前', value: x.path }], go: '変える', run: async (v) => {
          const to = v.to.trim().replaceAll('\\', '/')
          await hub.renameFile(folder, x.path, to)
          moveDrafts(folder, x.path, to)
          if (inside(shown?.path)) setShown({ path: to + shown!.path.slice(x.path.length), mode: 'text' })
          changed()
        } }) },
        { label: 'ごみ箱へ移す…', danger: true, run: () => setForm({ title: `「${x.name}」をごみ箱へ移しますか？`, lead: x.dir ? '中のファイルも一緒に移します。' : undefined, go: 'ごみ箱へ移す', run: async () => { await shell.trash(folder, x.path); moveDrafts(folder, x.path, null); if (inside(shown?.path)) setShown(null); changed() } }) },
        null,
        { label: '入力欄に名前を入れる', run: () => { uncover(); insert(x.path) } },
        { label: '場所をコピー', run: () => { navigator.clipboard.writeText(`${folder}\\${x.path.replaceAll('/', '\\')}`).catch(fail) } },
        { label: 'エクスプローラーで見る', run: () => { shell.reveal(folder, x.path).catch(fail) } }] : []),
    ]
  }
  const follow = (href: string) => {
    const link = resolveMarkdownLink(folder, href)
    if (link?.kind === 'external') { if (phone) window.open(link.href, '_blank', 'noopener'); else shell.openLink(link.href).catch(fail) }
    if (link?.kind === 'file') openFile(link.path, link.line)
  }
  const fresh = (to = '') => { dropWanted(); setOpening(null); setTarget(to); setOverride({}); setCurrent(null); setOnList(false); setShown(null); uncover(); input.current?.focus() }
  const openFile = (path: string, line?: number) => setShown({ path, mode: 'text', line })
  const openChange = (x: ChangedFile) => setShown({ path: x.path, from: x.from, mode: 'diff', full: true })
  const leave = () => { dropWanted(); setOpening(null); setCurrent(null); setFolder(''); setShown(null); setGraph(false) }
  const toggleGraph = () => { setGraph(!graph || !!shown); setShown(null) }
  const full = !narrow && wide && (graph || !!shown?.full)
  const turnWide = () => { localStorage.setItem('history-wide', wide ? 'no' : 'yes'); setWide(!wide) }
  const drag = (event: PointerEvent) => {
    const bar = event.currentTarget as HTMLElement
    bar.setPointerCapture(event.pointerId)
    bar.onpointermove = (e) => { const box = panes.current!.getBoundingClientRect(); setWidth(Math.min(75, Math.max(25, ((box.right - e.clientX) / box.width) * 100))) }
    bar.onpointerup = () => { bar.onpointermove = null; setWidth((x) => { localStorage.setItem('viewer', String(x)); return x }) }
  }
  const showTab = (name: typeof tab) => { setTab(name); setListOff(false); setOnList(true); if (narrow) { setShown(null); setGraph(false) } }
  /** 狭い画面では、履歴が一覧の代わりに出る */
  const on = (name: typeof tab) => tab === name && !(narrow && graph)
  const marks = useMemo(() => marksOf(changes), [changes])
  respond.current = ({ view, path, line, text, task, zoom: to }) => {
    if (to && !phone) zoom(to)
    if (view === 'file' && path) openFile(path, line)
    else if (view === 'diff' && path) setShown({ path, from: changes?.files.find((x) => x.path === path)?.from, mode: 'diff' })
    else if (view === 'history') { setGraph(true); setShown(null) }
    else if (view === 'search') { if (text !== undefined) setQuery(text); showTab('search') }
    else if (view === 'images') showTab('draw')
    else if (view === 'work' || view === 'files' || view === 'changes') showTab(view)
    else if (view === 'limits' || view === 'settings') setDialog(view)
    else if (view === 'keys' && !phone) setDialog('keys')
    else if (view === 'terminal' && !phone) { if (!termOpen) toggleTerm() }
    else if (view === 'task') { const x = sessions.find((s) => s.id === task); if (x) void openSession(x) }
  }
  const showSearch = () => { showTab('search'); setTimeout(() => { const box = document.getElementById('search') as HTMLInputElement | null; box?.focus(); box?.select() }, 50) }
  const step = (by: number) => {
    const { list, at } = trail.current
    // 閉じているときに「前へ」を押したら、最後に見ていたものを開き直す
    const next = !shown && by < 0 ? at : at + by
    if (!list[next]) return
    trail.current.at = next
    setShown(list[next])
  }
  const nextTask = (by: number) => {
    if (!mine.length) return
    const at = mine.findIndex((x) => x.id === current?.id)
    void openSession(mine[at < 0 ? (by > 0 ? 0 : mine.length - 1) : (at + by + mine.length) % mine.length]!)
  }
  const has = !!folder, viewing = has && !!shown, diffing = viewing && shown.mode === 'diff'
  const open = (name: typeof dialog) => () => setDialog(name)
  shortcuts.current = [
    // Ctrl+K で検索の窓が開いているところへ続けて Ctrl+S が来た形。保存の Ctrl+S より先に見る
    ...(dialog === 'find' ? [{ group: '', keys: ['Ctrl+S'], label: '', anywhere: true, run: open('keys') }] : []),
    { group: '探す・開く', keys: ['Ctrl+P', 'Ctrl+E'], label: 'ファイルを名前で開く', ready: has, terminal: true, anywhere: true, run: open('open') },
    { group: '探す・開く', keys: ['Ctrl+Shift+P', 'F1'], label: '操作を検索', terminal: true, anywhere: true, run: open('commands') },
    { group: '探す・開く', keys: ['Ctrl+K'], label: '作業・ファイル・操作・文字を検索', anywhere: true, run: open('find') },
    { group: '探す・開く', keys: ['Ctrl+Shift+F'], label: 'すべてのファイルから文字を探す', ready: has, terminal: true, run: showSearch },
    { group: '探す・開く', keys: ['Ctrl+O', 'Ctrl+K Ctrl+O'], label: 'フォルダーを開く', anywhere: true, run: () => { setDialog(null); pick() } },
    { group: '探す・開く', keys: ['Ctrl+R'], label: '最近開いたフォルダー', anywhere: true, run: open('recent') },
    { group: '作業', keys: ['Ctrl+N'], label: '新しい作業', ready: has, run: () => fresh() },
    { group: '作業', keys: ['Ctrl+Shift+N'], label: '今の作業に新しいタスクを足す', ready: !!work, run: () => fresh(work!.id) },
    { group: '作業', keys: ['Ctrl+PageDown', 'Ctrl+Tab'], label: '次のタスク', ready: has, run: () => nextTask(1) },
    { group: '作業', keys: ['Ctrl+PageUp', 'Ctrl+Shift+Tab'], label: '前のタスク', ready: has, run: () => nextTask(-1) },
    { group: '作業', keys: ['F2'], label: 'タスクの名前を変える', ready: !!current, run: () => { uncover(); setNaming(true) } },
    { group: '作業', keys: ['Ctrl+Alt+I'], label: '入力欄に移る', ready: has, terminal: true, run: () => { uncover(); setOnList(false); setTimeout(() => input.current?.focus(), 50) } },
    { group: '画面', keys: ['Ctrl+B'], label: '左の一覧を出す・隠す', ready: has && !narrow, terminal: true, run: () => setListOff(!listOff) },
    { group: '画面', keys: ['Ctrl+Shift+E'], label: 'ファイルの一覧', ready: has, terminal: true, run: () => showTab('files') },
    { group: '画面', keys: ['Ctrl+Shift+G'], label: '変更の一覧', ready: has, terminal: true, run: () => showTab('changes') },
    { group: '画面', keys: [], label: '画像を作る', ready: has, run: () => showTab('draw') },
    { group: '画面', keys: [], label: 'コミットの履歴', ready: has, run: () => { setGraph(true); setShown(null) } },
    { group: '画面', keys: ['Ctrl+J', 'Ctrl+`'], label: 'ターミナルを出す・隠す', ready: has, terminal: true, run: toggleTerm },
    { group: '画面', keys: ['Ctrl+\\'], label: '会話と並べる・広く表示する', ready: has && !narrow && (graph || !!shown?.full), run: turnWide },
    { group: '画面', keys: ['Ctrl+,'], label: '設定', terminal: true, anywhere: true, run: open('settings') },
    { group: '画面', keys: ['F11'], label: '全画面にする・戻す', terminal: true, anywhere: true, run: () => { shell.fullScreen().catch(fail) } },
    { group: '画面', keys: ['Ctrl++'], label: '表示を大きくする', shown: true, run: () => zoom('in') },
    { group: '画面', keys: ['Ctrl+-'], label: '表示を小さくする', shown: true, run: () => zoom('out') },
    { group: '画面', keys: ['Ctrl+0'], label: '表示を元の大きさに戻す', shown: true, run: () => zoom('reset') },
    { group: '編集', keys: ['Ctrl+S'], label: '保存', ready: viewing && !diffing && !phone, run: () => onViewer('save') },
    { group: 'ファイルの表示', keys: ['Ctrl+F'], label: 'ファイルの中を検索', ready: viewing, run: () => onViewer('find') },
    { group: 'ファイルの表示', keys: ['F3'], label: '次の検索結果', ready: viewing, run: () => onViewer('findNext') },
    { group: 'ファイルの表示', keys: ['Shift+F3'], label: '前の検索結果', ready: viewing, run: () => onViewer('findPrevious') },
    { group: 'ファイルの表示', keys: ['Ctrl+G'], label: '行の番号で移る', ready: viewing, run: () => onViewer('line') },
    { group: 'ファイルの表示', keys: ['F7', 'Alt+F5'], label: '次の変更へ', ready: diffing, run: () => onViewer('next') },
    { group: 'ファイルの表示', keys: ['Shift+F7', 'Shift+Alt+F5'], label: '前の変更へ', ready: diffing, run: () => onViewer('previous') },
    { group: 'ファイルの表示', keys: ['Alt+Z'], label: '長い行を折り返す・戻す', ready: viewing && !diffing, run: () => onViewer('wrap') },
    { group: 'ファイルの表示', keys: ['Alt+ArrowLeft'], label: '前に見ていたファイル', ready: has, run: () => step(-1) },
    { group: 'ファイルの表示', keys: ['Alt+ArrowRight'], label: '次に見ていたファイル', ready: has, run: () => step(1) },
    { group: 'ファイルの表示', keys: ['Ctrl+Shift+T'], label: '閉じたファイルを開き直す', ready: has && !shown, run: () => step(-1) },
    { group: 'ファイルの表示', keys: ['Ctrl+W', 'Ctrl+F4'], label: 'ファイルや履歴を閉じる', ready: viewing || graph, run: () => { if (shown) setShown(null); else setGraph(false) } },
    { group: '探す・開く', keys: ['Ctrl+K Ctrl+S'], label: 'キー操作の一覧', shown: true, run: open('keys') },
    ...EDIT_KEYS.map(([keys, label]) => ({ group: '編集', keys: [keys], label, shown: true, ready: false, run() {} })),
  ]
  const busy = app.sessions.filter((x) => x.status === 'running' || (x.status === 'waiting' && x.activity !== '計画の確認待ち')).length
  const restart = () => { setDialog(null); hub.restart().catch(fail) }
  const actions: Command[] = [
    ...shortcuts.current.filter((x) => x.label && x.ready !== false).map((x) => ({ label: x.label, note: x.keys[0] ?? '', run: x.run })),
    ...(folder && !phone ? [{ label: '新しいファイル', note: '', run: () => { fileMenu(null)[0]?.run() } }] : []),
    { label: '利用枠の残りを見る', note: '各AIとVenice', run: () => setDialog('limits') },
    ...(folder ? [{ label: 'チームで始める', note: 'まとめ役と、AIごとのタスク', run: makeTeam }] : []),
    { label: 'スマホ連携', note: '', run: () => setDialog('phone') },
    { label: 'サービス連携', note: 'ログイン・アカウント・Git', run: () => setDialog('links') },
    { label: 'Orioを再起動', note: '動いている作業が終わってから', run: restart },
    { label: '配色を選ぶ', note: '設定', run: () => setDialog('settings') },
  ]
  const recents: Command[] = app.settings.recent.map((x) => ({ label: base(x), note: 'フォルダー', run: () => { void openFolder(x) } }))
  const finders: Record<FinderKind, Command[]> = {
    commands: actions, open: actions, recent: recents,
    find: [...actions, ...sessions.map((x) => ({ label: x.title, note: app.works.find((w) => w.id === x.work)?.title ?? base(x.folder), run: () => { void openSession(x) } })), ...recents],
  }
  // PCでは、今開いているタスクの許可は会話に出ているので、ほかのタスクの分だけ知らせる
  const scope = { phone, open: opening ? '' : current?.id ?? '' }
  const waiting = waitingScope(pending, scope)
  const finder = dialog === 'find' || dialog === 'commands' || dialog === 'open' || dialog === 'recent' ? dialog : null
  // スマホの会話画面では下の並びが隠れるので、見出しからも利用枠の残りを開けるようにする
  const limitsButton = <button class="icon" title="すべてのAIの利用枠の残り" aria-label="利用枠の残り" onClick={() => setDialog('limits')}><Icon name="gauge" /></button>

  return (
    <div class={`app ${narrow ? 'narrow' : ''} ${phone ? 'phone' : ''}`}>
      {!phone && <header class="bar">
        <div class="brand"><img src="logo.svg" alt="" /><Wordmark /></div>
        <button class="cmd" onClick={() => setDialog('find')}>作業・ファイル・操作・文字を検索　Ctrl+K</button><span />
      </header>}
      {app.restart && <div class="restarting" role="status"><i class="dot" /><span>{busy ? `動いている作業${busy}件が終わったら、Orioを再起動します` : 'Orioを再起動します'}</span><button onClick={() => hub.cancelRestart().catch(fail)}>取り消す</button></div>}
      {phone && link === 'lost' && <p class="lost" role="status">つなぎ直しています</p>}
      {waiting.length > 0 && !waitList && <WaitingBar label={waitingLabel(waiting.length, scope)} onOpen={() => { setWaitList({ focus: '', missed: false }); reloadPending()?.catch(fail) }} />}
      {!folder ? (
        <div class="body start"><main class="hello"><div>
          <div class="hello-brand"><img src="logo.svg" alt="" /><Wordmark large /></div><h1>フォルダーを開いて始める</h1>
          <p class="lead">Codex、Claude Code、Gemini、Copilot、Muse Codeが、そのフォルダーの中で作業します。</p>
          {!phone && <><button class="go" onClick={pick}>フォルダーを開く</button><p class="lead">窓にフォルダーを落としても開けます。</p></>}
          {phone && <><button class="go" onClick={() => setDialog('folders')}>フォルダーを選ぶ・新しく作る</button><p class="lead">PCの中のフォルダーから選べます。</p></>}
          {app.settings.recent.length > 0 && <h2>最近開いたフォルダー</h2>}
          {app.settings.recent.map((x) => (
            <div class="recent" key={x}><button onClick={() => openFolder(x)}>{base(x)}<small>{x}</small></button><button class="icon" hidden={phone} title="一覧から外す" aria-label={`${base(x)}を一覧から外す`} onClick={() => hub.forgetFolder(x).catch(fail)}><Icon name="x" /></button></div>
          ))}
          <h2>サービス連携</h2>
          <p class="lead">{(() => { const off = app.services.filter((x) => !x.found); return off.length ? `まだ使えないもの: ${off.map((x) => x.label).join('、')}。` : 'すべてのAIの公式ツールが見つかりました。' })()}ログイン、アカウントの切り替え、Gitの名前とGitHubのアカウントは、ここで確かめられます。</p>
          <button class="sub" onClick={() => setDialog('links')}>サービス連携を開く</button>
        </div></main></div>
      ) : (
        <div class={`body ${narrow ? (shown || graph ? 'see-view' : onList ? 'see-list' : 'see-main') : listOff ? 'nolist' : ''}`}>
          <nav class="rail">
            <button aria-pressed={on('work')} onClick={() => showTab('work')}><Icon name="work" />作業</button>
            <button aria-pressed={on('files')} onClick={() => showTab('files')}><Icon name="files" />ファイル</button>
            {/* PCでは上の検索欄から探す。スマホには上の欄がないので、ここに置く */}
            {phone && <button aria-pressed={on('search')} onClick={showSearch}><Icon name="search" />検索</button>}
            <button aria-pressed={on('changes')} onClick={() => showTab('changes')}><Icon name="changes" />変更{!!changes?.files.length && <span class="num" aria-label={`${changes.files.length}個`}>{changes.files.length > 99 ? '99+' : changes.files.length}</span>}</button>
            <button aria-pressed={graph} onClick={toggleGraph}><Icon name="history" />履歴</button>
            <button aria-pressed={on('draw')} onClick={() => showTab('draw')}><Icon name="image" />画像</button>
            {/* PCは「作業」タブ左下の残量カードから見られる。スマホにはカードがないので、ここに置く */}
            {phone && <button class="end" title="すべてのAIの利用枠の残り" onClick={() => setDialog('limits')}><Icon name="gauge" />残量</button>}
            {!phone && <><button class="end" title="Ctrl+J" aria-pressed={termOpen} onClick={toggleTerm}><Icon name="term" /><small>ターミナル</small></button>
              <button onClick={() => setDialog('phone')}><Icon name="phone" />スマホ</button></>}
            <button onClick={() => setDialog('settings')}><Icon name="settings" />設定</button>
          </nav>
          <aside class="list">
            <div class="where"><b title={folder}>{base(folder)}</b>
              <button class="icon" hidden={phone || tab !== 'files'} title="新しいファイルやフォルダーを作る" aria-label="新しいファイルやフォルダーを作る" onClick={(e) => showMenu(e, fileMenu(null))}><Icon name="plus" /></button>
              <button class="icon" title="別のフォルダーに切り替える" aria-label="別のフォルダーに切り替える" onClick={leave}><Icon name="swap" /></button>
            </div>
            {tab === 'work' ? <>
              <button class="new" onClick={() => fresh()}><Icon name="plus" />新しい作業</button>
              <div class="scroll">
                <WorkList key={folder} groups={groups} current={current?.id ?? ''} target={target} onOpen={openSession} onNew={fresh} onPin={pin} onMenu={showMenu} workMenu={workMenu} taskMenu={taskMenu} />
                {!groups.length && <p class="empty">このフォルダーでの作業はまだありません。</p>}
              </div>
              {sidebarQuota && <LimitsCard quota={quota} services={app.services} onRefresh={() => checkQuota(true)} onDetails={() => setDialog('limits')} />}
            </> : tab === 'files' ? <div class="scroll" onContextMenu={(e) => { if (e.target === e.currentTarget) showMenu(e, fileMenu(null)) }}><Files onMenu={(e, x) => showMenu(e, fileMenu(x))} key={folder} folder={folder} active={shown && !shown.commit ? shown.path : ''} marks={marks} version={version} onOpen={openFile} onInsert={(x) => { uncover(); insert(x); setOnList(false) }} /></div>
              : tab === 'draw' ? <DrawPane key={folder} folder={folder} settings={app.settings.draw} form={drawForm} busy={drawing.busy} made={drawing.made} active={shown?.path ?? ''} onForm={setDrawForm} onOpen={openFile} onInsert={(x) => { uncover(); insert(x); setOnList(false) }} onSettings={drawSettings} onError={fail} />
              : tab === 'search' ? <SearchPane folder={folder} text={query} onText={setQuery} onOpen={openFile} />
              : <div class="scroll"><ChangeList data={changes} active={shown?.mode === 'diff' && !shown.commit ? shown.path : ''} onOpen={openChange} /></div>}
          </aside>
          <div class="work"><div class={`panes ${full ? 'full' : ''}`} ref={panes}>
          <main class="main">
            {(current || work || narrow) && (
              <div class="head">
                {narrow && <button class="icon" aria-label="一覧に戻る" onClick={() => setOnList(true)}><Icon name="back" /></button>}
                {work && work.title !== current?.title && <span class="path" title={work.title}>{work.title}<Icon name="next" /></span>}
                {opening ? <h1>{current?.id === opening.id ? current.title : 'タスク'}</h1> : !current ? <><h1>{work ? '新しいタスク' : '新しい作業'}</h1>{phone && limitsButton}</> : <>
                {naming
                  ? <input autofocus aria-label="タスクの名前" defaultValue={current.title} onBlur={(e) => { setNaming(false); hub.rename(current.id, e.currentTarget.value).catch(fail) }} onKeyDown={(e) => { if (e.key === 'Enter' && !e.isComposing) e.currentTarget.blur() }} />
                  : <h1 title="ダブルクリックで名前を変える" onDblClick={() => setNaming(true)}>{current.title}</h1>}
                <span><Thread id={current.service} />{SERVICES[current.service].label}{current.next ? '・引き継ぎ済み' : current.closed ? '・完了済み' : ''}</span>
                {phone && limitsButton}
                {!current.closed && <button class="icon" title={handoffWhy(current) ? `新しいタスクに引き継ぐ（${handoffWhy(current)}のためできません）` : '新しいタスクに引き継ぐ（会話が長くなったときに、同じ設定で新しく始める）'} aria-label="新しいタスクに引き継ぐ" disabled={!!handoffWhy(current)} onClick={() => handoff(current)}><Icon name="pass" /></button>}
                {current.next
                  ? <button class="sub" title="引き継ぎ先のタスクを開く" onClick={() => followNext(current)}>引き継ぎ先へ移動</button>
                  : current.closed
                  ? <button class="sub" title="作業の一覧に戻す" onClick={() => reopenTask(current)}>一覧に戻す</button>
                  : <button class="icon" title={closable(current) ? '完了して閉じる（会話は「完了済み」に残ります）' : current.pinned ? 'ピン止めしているタスクは閉じられません。先にピン止めを外してください' : '動いている、確認を待っている、やり取りが残っているタスクは閉じられません'} aria-label="完了して閉じる" disabled={!closable(current)} onClick={() => closeTask(current)}><Icon name="check" /></button>}
                <button class="icon" title="このタスクを消す" aria-label="このタスクを消す" onClick={() => removeTask(current)}><Icon name="trash" /></button></>}
              </div>
            )}
            <div class="feed" ref={feed} onScroll={(e) => { const x = e.currentTarget; stick.current = x.scrollHeight - x.scrollTop - x.clientHeight < 60 }}>
              {current || opening ? (
                <div class="in">
                  {opening ? <div class="blank" role="status">
                    <p>{opening.error ?? '会話を読み込んでいます…'}</p>
                    {opening.error && <button class="sub" onClick={() => openSession(opening.id)}>読み直す</button>}
                  </div> : current && <>
                    <ConversationItems key={current.id} items={current.items} session={current.id} folder={current.folder} busy={running} act={act}
                      onImage={setPicture} onRevise={() => input.current?.focus()} onLink={follow} onEarlier={() => { stick.current = false }}
                      onOpen={(id) => {
                        const sender = sessions.find((s) => s.id === id)
                        if (sender) void openSession(sender)
                        else setToast('このタスクは、もうありません。')
                      }}
                      onPass={usable.length ? (text) => passOn(current, text) : undefined} />
                    {/* 考えている時間は上の作業過程に出るので、ここは依頼全体の経過として、同じ言葉を繰り返さない */}
                    {current.status === 'running' && <p class="now" role="status" title="この依頼を始めてからの時間"><i class="dot" />{current.activity === '考えています' ? '依頼を進めています' : current.activity}<TurnTime since={current.runningSince} /></p>}
                    {current.status === 'idle' && (() => { const busy = mine.filter((x) => x.askers.some((a) => a.id === current.id) || x.inbox.some((m) => m.ask && m.from.id === current.id)); return busy.length > 0 && <p class="now" role="status"><i class="dot" />{busy.map((x) => `「${x.title}」`).join('')}の返事を待っています</p> })()}
                  </>}
                </div>
              ) : <div class="blank"><b>何をしますか？</b><p>{work ? `「${work.title}」に、新しいタスクを足します。使うAIは、タスクごとに選べます。` : `${base(folder)} の中で作業します。画像は貼り付けて渡せます。`}</p>{!work && free.length > 0 && <button class="sub" onClick={makeTeam}>チームで始める</button>}{!work && free.length > 0 && <small>まとめ役と、{free.map((x) => x.label).join('、')}のタスクを用意します。</small>}</div>}
            </div>
            <div class="comp" inert={!!opening}>
              {current && current.inbox.length > 0 && <div class="strip inbox"><span>{current.inbox.map((x) => `「${x.from.title}」`).filter((x, i, all) => all.indexOf(x) === i).join('')}から{current.inbox.length}件届いています。{current.held ? '止めているので、まだ渡していません。' : '手が空いたら渡します。'}</span>
                {current.held && !running && <button class="sub" onClick={() => act((id) => hub.deliver(id))}>渡す</button>}
                <button class="sub" onClick={() => act((id) => hub.dropInbox(id))}>取り消す</button></div>}
              {current?.status === 'running' && !!current.progress?.length && <TaskProgress key={current.id} steps={current.progress} />}
              {current?.next ? <div class="strip inbox handed" role="status">
                <span>このタスクは引き継ぎ済みです。続きは{(() => { const to = app.sessions.find((s) => s.id === current.next); return to ? `「${to.title}」` : '引き継ぎ先のタスク' })()}で行います。ここからは送れません。</span>
                <button class="go" onClick={() => followNext(current)}>引き継ぎ先へ移動</button></div>
              : <div class="box">
              {draft.images.length > 0 && <div class="shots">{draft.images.map((x) => (
                <div class="shot" key={x.id}><button aria-label="画像を大きく見る" onClick={() => setPicture(x.url)}><img src={x.url} alt="送る画像" /></button>
                  <button class="x" aria-label="この画像を外す" onClick={() => edit((d) => ({ ...d, images: d.images.filter((i) => i.id !== x.id) }))}><Icon name="x" /></button></div>
              ))}</div>}
              <textarea ref={input} aria-label="依頼を入力" placeholder={running ? '作業中です。次の依頼を書いておけます' : current?.items.at(-1)?.type === 'plan' && current.status === 'waiting' ? '計画の直してほしいところを書く' : phone ? '依頼を書く' : '依頼を書く（Enterで送信、Shift+Enterで改行）'}
                value={draft.text} onInput={(e) => { const text = e.currentTarget.value; edit((x) => ({ ...x, text })) }}
                onKeyDown={(e) => { if (e.key === 'Enter' && !phone && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); void send() } }} />
              {missing && <div class="warn">{missing.hint}{missing.id === 'venice' && !phone && /キー/.test(missing.hint) ? <> <button class="link" onClick={veniceKey}>キーを登録する</button></> : <> <button class="link" onClick={() => setDialog('links')}>サービス連携を開く</button></>}</div>}
              {!current && (app.settings.autoService || app.settings.autoModel) && <div class="picking" role="status">
                <span>{app.settings.autoService && (override.service
                  ? `サービスは、この新しいタスクだけ手で${SERVICES[service].label}を選んでいます。`
                  : auto?.service ? `サービスは自動で選びます。${auto.note}` : `サービスを自動で選べません。${auto?.note ?? ''}${quota.list ? `手で選んでください（今は${SERVICES[service].label}）。` : ''}`)}
                {app.settings.autoModel && (ownModel ? 'モデルは、手で選んだものを使います。' : 'モデルは、そのサービスの標準を使います。')}</span>
                {(override.service || ownModel) && <button class="link" onClick={() => setOverride({})}>自動に戻す</button>}
                {app.settings.autoService && <button class="link" disabled={quota.busy} onClick={() => checkQuota(true)}>残りを調べ直す</button>}
              </div>}
              <div class="row"><div class="opts">
                <button class="icon" title="画像を選ぶ" aria-label="画像を選ぶ" onClick={() => picker.current!.click()}><Icon name="plus" /></button>
                <input ref={picker} type="file" accept="image/*" multiple hidden onChange={(e) => { const files = [...(e.currentTarget.files ?? [])]; e.currentTarget.value = ''; void addFiles(files) }} />
                {!current && app.services.map((x) => {
                  const left = quotaOf(x.id)
                  return <button key={x.id} class="chip" aria-pressed={x.id === service} title={left.hint} onClick={() => chooseService(x.id)}><Thread id={x.id} />{x.label}{left.text && <small class={`left ${left.tone}`}>{left.text}</small>}</button>
                })}
                {!missing && <ModelPicker service={service} model={picked.model} effort={picked.effort} disabled={running} narrow={narrow} onLimits={() => setDialog('limits')} onChange={chooseModel} />}
                <span class="sep" />
                <span class="modes">{(Object.keys(MODES) as Mode[]).map((x) => (
                  <button key={x} class="chip" title={MODES[x].hint} aria-pressed={x === mode} disabled={running}
                    onClick={() => (current ? hub.setMode(current.id, x) : hub.setSettings({ mode: x })).catch(fail)}>{MODES[x].label}</button>
                ))}</span>
                </div>
                {running
                  ? <button class="send" title="止める" aria-label="止める" onClick={() => hub.stop(current!.id).catch(fail)}><Icon name="stop" /></button>
                  : <button class="send" title="送信" aria-label="送信" disabled={sending || !!missing || (!draft.text.trim() && !draft.images.length)} onClick={send}><Icon name="up" /></button>}
              </div>
            </div>}</div>
          </main>
          {(shown || graph) && <>
            {!narrow && <div class="grip" onPointerDown={drag} />}
            <div class="side" style={narrow ? undefined : { width: `${width}%` }}>
              {graph && <div class="under" hidden={!!shown}><HistoryPane key={folder} folder={folder} version={version} wide={narrow ? null : wide} onWide={turnWide} onOpen={(x, commit) => setShown({ path: x.path, from: x.from, mode: 'diff', commit, full: true })} onClose={() => setGraph(false)} onMenu={showMenu} onForm={setForm} onNote={setToast} onDone={changed} /></div>}
              {shown && <Viewer wide={!narrow && (graph || shown.full) ? wide : null} onWide={turnWide} folder={folder} shown={shown} version={version} onMode={(mode) => setShown({ ...shown, mode })} onClose={() => setShown(null)} onSaved={changed} onDraft={() => redraw((x) => x + 1)} />}</div>
          </>}
          </div>
          {Pane && <div class="terms" hidden={!termOpen}>{terms.map((x) => <Pane.view key={x} folder={x} palette={palette} visible={termOpen && x === folder} onError={fail} onHide={() => setTermOpen(false)} onOpen={openFile} onLink={(url: string) => { shell.openLink(url).catch(fail) }} />)}</div>}
          </div>
        </div>
      )}
      {finder && <Finder key={finder} kind={finder} items={finders[finder]} commands={actions} folder={folder} onFile={openFile} onText={(x) => { setQuery(x); showSearch() }} onClose={() => closed(finder)} />}
      {dialog === 'keys' && <ShortcutList shortcuts={shortcuts.current.filter((x) => x.label)} onClose={() => closed('keys')} />}
      {dialog === 'settings' && <Dialog label="設定" onClose={() => closed('settings')}>
        <div class="top"><h2>設定</h2><button class="icon" aria-label="閉じる" title="閉じる" onClick={() => setDialog(null)}><Icon name="x" /></button></div>
        {!phone && <><h3>表示の大きさ</h3><div class="size"><button class="sub" aria-label="小さくする" onClick={() => zoom('out')}>−</button><output>{Math.round(scale * 100)}%</output><button class="sub" aria-label="大きくする" onClick={() => zoom('in')}>＋</button><button class="sub" disabled={scale === 1} onClick={() => zoom('reset')}>元に戻す</button></div>
          <p class="lead">Ctrlを押しながら、＋、−、スクロールでも変えられます。</p></>}
        <h3>配色</h3><div class="pals">{(Object.keys(PALETTES) as Palette[]).map((x) => (
        <button key={x} aria-pressed={x === palette} onClick={() => hub.setSettings({ palette: x }).catch(fail)}><i class="sw" style={{ background: `linear-gradient(90deg,${PALETTES[x].colors[0]} 50%,${PALETTES[x].colors[1]} 50%)` }} />{PALETTES[x].label}</button>
      ))}</div>
        <h3>新しいタスクのAI</h3>
        <label class="check"><input type="checkbox" checked={app.settings.autoService} onChange={(e) => hub.setSettings({ autoService: e.currentTarget.checked }).catch(fail)} />サービスを自動選択<small>利用枠の短期・週間の残りを確かめられたAIから、残りの多いものを選びます。残り{LOW_LEFT}%以下のものと、確かめられないもの、従量課金のものは選びません。比べられないときは、手で選びます。</small></label>
        <label class="check"><input type="checkbox" checked={app.settings.autoModel} onChange={(e) => hub.setSettings({ autoModel: e.currentTarget.checked }).catch(fail)} />モデルを自動選択<small>選んだAIの標準のモデルを使います。</small></label>
        <p class="lead">オンでも、新しいタスクの画面でタスクごとに手で選び直せます。今あるタスクは切り替えません。</p>
        {!phone && <><h3>PCへの通知</h3>
          <label class="check"><input type="checkbox" checked={app.settings.notifyPc} onChange={(e) => hub.setSettings({ notifyPc: e.currentTarget.checked }).catch(fail)} />作業が終わったらPCに通知する<small>タスクの作業が終わったときや、計画・質問・許可の確認を待ち始めたときに、Windowsの通知で知らせます。通知を押すと、そのタスクを開きます。Orioの窓を前に出して見ている間は出しません。手で止めたときや、ほかのタスクに頼まれた返事を返しただけのときも出しません。</small></label></>}
        <h3>サービス連携</h3><p class="lead">各AI、Venice、Git・GitHubの、インストールとログインの様子、最初の手順、アカウントの切り替え。</p>
        <button class="sub" onClick={() => setDialog('links')}>サービス連携を開く</button>
        <TrustPanel trust={app.settings.trust} onError={fail} />
        {!phone && <><h3>Venice（従量課金）</h3><div class="size"><button class="sub" onClick={() => { setDialog(null); veniceKey() }}>{veniceReady ? 'APIキーを変える' : 'APIキーを登録する'}</button>{veniceReady && <button class="sub" onClick={() => { setDialog(null); dropVenice() }}>登録を消す</button>}<button class="link" onClick={() => shell.openLink('https://venice.ai/settings/api')}>キーを作るページを開く</button></div></>}
        <h3>Orioの再起動</h3><p class="lead">新しくビルドしたOrioに切り替えるときなどに使います。動いている作業が終わってから再起動し、会話は残ります。{phone ? '少しの間つながらなくなり、自動でつなぎ直します。' : '開いているターミナルは閉じます。'}</p>
        <button class="sub" disabled={app.restart} onClick={restart}>{app.restart ? '再起動を待っています' : 'Orioを再起動する'}</button>
        {!phone && <><h3>キー操作</h3><button class="sub" onClick={() => setDialog('keys')}>キー操作の一覧を見る</button></>}
        {phone && <><PushSettings onError={fail} />
          <h3>Venice（従量課金）</h3><p>{veniceReady ? 'APIキーは登録済みです' : /キー/.test(veniceHint) ? 'APIキーは未登録です' : veniceHint}</p><p class="lead">登録や変更はPCの設定で行います。</p>
          <h3>画像を作るソフト</h3><p class="lead">変更は、PCの「画像」の歯車から行います。</p></>}</Dialog>}
      {dialog === 'phone' && <Dialog label="スマホ連携" onClose={() => closed('phone')}><PhoneSettings onError={fail} /></Dialog>}
      {dialog === 'folders' && <FolderPicker onClose={() => closed('folders')} onOpen={(x) => { setDialog(null); void openFolder(x) }} />}
      {dialog === 'limits' && <LimitsDialog quota={quota} onRefresh={() => checkQuota(true)} onClose={() => closed('limits')} />}
      {dialog === 'links' && <LinksDialog folder={folder} onClose={() => closed('links')} onForm={setForm} onNote={setToast} onVenice={(keep) => { setDialog(null); if (keep) veniceKey(); else dropVenice() }} />}
      {waitList && <WaitingList pending={waitList.focus ? pending : waiting} focus={waitList.focus} missed={waitList.missed} onClose={() => setWaitList(null)} onReload={() => { reloadPending()?.catch(fail) }} onError={fail}
        onOpenTask={(id) => { const x = app.sessions.find((s) => s.id === id); setWaitList(null); if (x) void openSession(x); else setToast('このタスクは、もうありません。') }} />}
      {form && <Form key={form.title} spec={form} onClose={() => setForm((x) => (x === form ? null : x))} />}
      {menu && <Menu at={menu} onClose={() => setMenu(null)} />}
      {picture && <Dialog kind="view" label="画像" onClose={() => setPicture('')}><img src={picture} alt="画像" onClick={() => setPicture('')} /></Dialog>}
      {dropping && <div class="drop">{folder ? '画像は入力欄へ、フォルダーは開きます' : 'フォルダーをここに落として開く'}</div>}
      {toast && <div class="toast" role="alert">{toast}</div>}
    </div>
  )
}

render(<App />, document.getElementById('root')!)
