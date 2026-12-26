import { render } from 'preact'
import type { ComponentType } from 'preact'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { SERVICES, type AppState, type FileEntry, type Mode, type Palette, type ServiceId, type Session, type SessionMeta, type ChangedFile, type Changes } from '../shared.ts'
import { bridge, hub, phone, shell } from './api.ts'
import { HistoryPane } from './history.tsx'
import { MAX_IMAGES, readImage, type Draft } from './images.ts'
import { Dialog, Icon, ItemView, type Act } from './parts.tsx'
import { Pairing, PhoneSettings } from './phone.tsx'
import { ChangeList, Viewer, type Shown } from './viewer.tsx'
import { web } from './web.ts'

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
const when = (time: number) => {
  const date = new Date(time)
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString('ja', { hour: '2-digit', minute: '2-digit' }) : date.toLocaleDateString('ja', { month: 'numeric', day: 'numeric' })
}
const Thread = ({ id }: { id: ServiceId }) => <i class="th" style={{ background: SERVICES[id].color }} />

function Files({ folder, relative = '', depth = 0, onOpen, onInsert, version }: { folder: string; relative?: string; depth?: number; onOpen(path: string): void; onInsert(path: string): void; version: number }) {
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
  return <>{entries?.map((x) => (
    <div key={x.path}>
      <div class="file">
        <button style={{ paddingLeft: `${6 + depth * 14}px` }} title={x.path} aria-expanded={x.dir ? open.has(x.path) : undefined}
          onClick={() => {
            if (!x.dir) return onOpen(x.path)
            const next = new Set(open)
            if (!next.delete(x.path)) next.add(x.path)
            setOpen(next)
          }}><span class="tw">{x.dir ? (open.has(x.path) ? '▾' : '▸') : ''}</span>{x.name}</button>
        <button class="put" title="入力欄に名前を入れる" onClick={() => onInsert(x.path)}>入力へ</button>
      </div>
      {x.dir && open.has(x.path) && <Files {...{ folder, onOpen, onInsert, version }} relative={x.path} depth={depth + 1} />}
    </div>
  ))}</>
}

interface Command { label: string; note: string; run(): void }
function Finder({ commands, onClose }: { commands: Command[]; onClose(): void }) {
  const [text, setText] = useState('')
  const [at, setAt] = useState(0)
  const words = text.toLowerCase().split(/\s+/).filter(Boolean)
  const found = commands.filter((x) => words.every((w) => `${x.label} ${x.note}`.toLowerCase().includes(w))).slice(0, 40)
  const run = (command?: Command) => { if (command) { onClose(); command.run() } }
  return (
    <Dialog kind="find" label="検索" onClose={onClose}>
      <input autofocus aria-label="作業・フォルダー・操作を検索" placeholder="作業・フォルダー・操作を検索" value={text} onInput={(e) => { setText(e.currentTarget.value); setAt(0) }}
        onKeyDown={(e) => {
          if (e.isComposing) return
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setAt((at + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % Math.max(1, found.length)) }
          else if (e.key === 'Enter') { e.preventDefault(); run(found[at]) }
        }} />
      <ul>{found.map((x, i) => <li key={i}><button aria-selected={i === at} onMouseMove={() => setAt(i)} onClick={() => run(x)}><span>{x.label}</span><small>{x.note}</small></button></li>)}</ul>
      {!found.length && <p class="empty">見つかりません。</p>}
    </Dialog>
  )
}

interface DraftBox { text: string; images: Draft[] }
const EMPTY: DraftBox = { text: '', images: [] }

function App() {
  const [app, setApp] = useState<AppState | null>(null)
  const [folder, setFolder] = useState('')
  const [current, setCurrent] = useState<Session | null>(null)
  const [tab, setTab] = useState<'work' | 'files' | 'changes'>('work')
  const [drafts, setDrafts] = useState<Record<string, DraftBox>>({})
  const [dialog, setDialog] = useState<'find' | 'settings' | 'delete' | 'phone' | null>(null)
  const [picture, setPicture] = useState('')
  const [toast, setToast] = useState('')
  const [dropping, setDropping] = useState(false)
  const [naming, setNaming] = useState(false)
  const [sending, setSending] = useState(false)
  const [version, setVersion] = useState(0)
  const [shown, setShown] = useState<Shown | null>(null)
  /** コミットの履歴。ファイルを開いている間は、その下に残しておく */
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
  const panes = useRef<HTMLDivElement>(null)
  const place = useRef({ folder: '', session: '', covers: false })
  place.current = { folder, session: current?.id ?? '', covers: narrow || wide }
  const input = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const feed = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const wanted = useRef('')

  /** 広く表示しているものを閉じて、会話を前に出す */
  const uncover = useCallback(() => { if (place.current.covers) { setGraph(false); setShown((x) => (x?.full ? null : x)) } }, [])
  const fail = useCallback((error: unknown) => setToast(error instanceof Error ? error.message : String(error)), [])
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
      wanted.current = ''
      setFolder(full)
      setCurrent(null)
      setShown(null)
      setGraph(false)
      setOnList(true)
    } catch (error) { fail(error) }
  }, [])
  const pick = useCallback(() => { shell.pickFolder().then(openFolder, fail) }, [])

  const openSession = useCallback(async (meta: SessionMeta) => {
    wanted.current = meta.id
    try {
      const session = await hub.getSession(meta.id)
      if (wanted.current !== meta.id) return
      stick.current = true
      setNaming(false)
      setOnList(false)
      uncover()
      if (place.current.folder !== meta.folder) setShown(null)
      setFolder(meta.folder)
      setCurrent(session)
    } catch (error) { fail(error) }
  }, [])

  useEffect(() => {
    // 作業の途中でも、ファイルが変わったら一覧と表示を新しくする
    let timer: ReturnType<typeof setTimeout> | undefined
    const changed = () => { timer ??= setTimeout(() => { timer = undefined; setVersion((x) => x + 1) }, 1000) }
    window.addEventListener('focus', changed)
    const size = matchMedia('(max-width:700px)')
    size.addEventListener('change', () => setNarrow(size.matches))
    if (phone) {
      let lost = false
      web.state((state) => {
        setLink(state)
        if (state !== 'ok') { lost = true; return }
        if (!lost && document.visibilityState === 'visible' && !place.current.folder) return
        lost = false
        // 切れていた間に進んだ分を読み直す
        hub.state().then(setApp, () => {})
        const { session } = place.current
        if (session) hub.getSession(session).then((x) => setCurrent((now) => (now?.id === session ? x : now)), () => {})
        changed()
      })
    }
    bridge.onEvent((event) => {
      if (event.type === 'settings') setApp((x) => x && { ...x, settings: event.settings })
      if (event.type === 'session') {
        setApp((x) => x && { ...x, sessions: [...x.sessions.filter((s) => s.id !== event.meta.id), event.meta] })
        setCurrent((x) => (x?.id === event.meta.id ? { ...x, ...event.meta } : x))
        if (event.meta.status !== 'running') setVersion((x) => x + 1)
      }
      if (event.type === 'item') {
        if (event.item.type === 'tool' && event.item.status !== 'running') changed()
        setCurrent((x) => {
          if (x?.id !== event.session) return x
          const at = x.items.findIndex((i) => i.id === event.item.id)
          return { ...x, items: at < 0 ? [...x.items, event.item] : x.items.with(at, event.item) }
        })
      }
      if (event.type === 'removeItem') setCurrent((x) => (x?.id === event.session ? { ...x, items: x.items.filter((i) => i.id !== event.id) } : x))
      if (event.type === 'deleted') {
        setApp((x) => x && { ...x, sessions: x.sessions.filter((s) => s.id !== event.session) })
        setCurrent((x) => (x?.id === event.session ? null : x))
      }
    })
    bridge.onOpenFolder(openFolder)
    hub.state().then(async (state) => { setApp(state); await openFolder(await shell.startFolder()) }, fail)
  }, [])

  // 件数を左のバーに出すので、一覧を開いていなくても調べておく
  useEffect(() => { setChanges(null) }, [folder])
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

  useLayoutEffect(() => { if (stick.current && feed.current) feed.current.scrollTop = feed.current.scrollHeight }, [current])

  // ---------------------------------------------------------------- 入力欄

  const key = current?.id ?? `new:${folder}`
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
    const press = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.key.toLowerCase() === 'j' && hasFolder && !phone) { event.preventDefault(); toggleTerm() }
      // ターミナルの中では、ターミナルのキー操作を優先する
      if ((event.target as Element).closest?.('.term')) return
      if (event.ctrlKey && event.key.toLowerCase() === 'k') { event.preventDefault(); setDialog('find') }
      if (event.ctrlKey && event.key.toLowerCase() === 'n') { event.preventDefault(); wanted.current = ''; setCurrent(null); uncover() }
      if (event.ctrlKey && event.key.toLowerCase() === 'o') { event.preventDefault(); pick() }
    }
    const events = { paste, dragenter: enter, dragleave: leave, dragover: over, drop, keydown: press } as Record<string, any>
    for (const [name, listener] of Object.entries(events)) window.addEventListener(name, listener)
    return () => { for (const [name, listener] of Object.entries(events)) window.removeEventListener(name, listener) }
  }, [hasFolder])

  useEffect(() => { if (folder && !phone) input.current?.focus() }, [key])

  const running = !!current && current.status !== 'idle' && !(current.status === 'waiting' && current.items.at(-1)?.type === 'plan')
  const service = current?.service ?? app?.settings.service ?? 'claude'
  const mode = current?.mode ?? app?.settings.mode ?? 'plan'
  const missing = app?.services.find((x) => x.id === service && !x.found)

  const send = async () => {
    if (running || sending || missing || (!draft.text.trim() && !draft.images.length)) return
    setSending(true)
    const { text, images } = draft
    try {
      let id = current?.id
      if (!id) {
        const meta = await hub.createSession(folder, service, mode)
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

  const mine = sessions.filter((x) => x.folder === folder)
  const editor = (file?: string) => { shell.openInEditor(folder, file).catch(fail) }
  const follow = (href: string) => {
    if (/^https?:/i.test(href)) { if (phone) window.open(href, '_blank', 'noopener'); else shell.openLink(href).catch(fail) }
    else if (href && !href.startsWith('#')) {
      let file = href
      try { file = decodeURIComponent(href) } catch { /* 元のまま使う */ }
      const [, name = '', line] = /^(.*?)(?:(?:#L|:)(\d+).*)?$/.exec(file.replace(/^\/(?=[a-z]:)/i, ''))!
      openFile(name.toLowerCase().startsWith(folder.toLowerCase().replaceAll('\\', '/') + '/') || name.toLowerCase().startsWith(folder.toLowerCase() + '\\') ? name.slice(folder.length + 1) : name, Number(line) || undefined)
    }
  }
  const fresh = () => { wanted.current = ''; setCurrent(null); setOnList(false); setShown(null); uncover(); input.current?.focus() }
  const openFile = (path: string, line?: number) => setShown({ path, mode: 'text', line })
  const openChange = (x: ChangedFile) => setShown({ path: x.path, from: x.from, mode: 'diff', full: true })
  const leave = () => { wanted.current = ''; setCurrent(null); setFolder(''); setShown(null); setGraph(false) }
  const toggleGraph = () => { setGraph(!graph || !!shown); setShown(null) }
  const full = !narrow && wide && (graph || !!shown?.full)
  const turnWide = () => { localStorage.setItem('history-wide', wide ? 'no' : 'yes'); setWide(!wide) }
  const drag = (event: PointerEvent) => {
    const bar = event.currentTarget as HTMLElement
    bar.setPointerCapture(event.pointerId)
    bar.onpointermove = (e) => { const box = panes.current!.getBoundingClientRect(); setWidth(Math.min(75, Math.max(25, ((box.right - e.clientX) / box.width) * 100))) }
    bar.onpointerup = () => { bar.onpointermove = null; setWidth((x) => { localStorage.setItem('viewer', String(x)); return x }) }
  }
  const commands: Command[] = [
    ...(folder ? [{ label: '新しい作業', note: 'Ctrl+N', run: fresh }, { label: 'VS Codeでこのフォルダーを開く', note: '', run: () => editor() }] : []),
    { label: 'フォルダーを開く', note: 'Ctrl+O', run: pick },
    ...(folder ? [{ label: 'ターミナル', note: 'Ctrl+J', run: toggleTerm }, { label: 'コミットの履歴', note: '', run: () => { setGraph(true); setShown(null) } }] : []),
    { label: 'スマホ連携', note: '', run: () => setDialog('phone') },
    { label: '表示を大きくする', note: 'Ctrl++', run: () => zoom('in') }, { label: '表示を小さくする', note: 'Ctrl+-', run: () => zoom('out') }, { label: '表示を元の大きさに戻す', note: 'Ctrl+0', run: () => zoom('reset') },
    { label: '設定', note: '配色・表示の大きさ', run: () => setDialog('settings') },
    ...sessions.map((x) => ({ label: x.title, note: base(x.folder), run: () => { void openSession(x) } })),
    ...app.settings.recent.map((x) => ({ label: base(x), note: 'フォルダー', run: () => { void openFolder(x) } })),
  ]

  return (
    <div class={`app ${narrow ? 'narrow' : ''} ${phone ? 'phone' : ''}`}>
      {!phone && <header class="bar">
        <div class="brand"><img src="logo.svg" alt="" /><b>Orio</b></div>
        <button class="cmd" onClick={() => setDialog('find')}>作業・フォルダー・操作を検索　Ctrl+K</button><span />
      </header>}
      {phone && link === 'lost' && <p class="lost" role="status">つなぎ直しています</p>}
      {!folder ? (
        <div class="body start"><main class="hello"><div>
          <img src="logo.svg" alt="" /><h1>フォルダーを開いて始める</h1>
          <p class="lead">CodexとClaude Codeが、そのフォルダーの中で作業します。</p>
          {!phone && <><button class="go" onClick={pick}>フォルダーを開く</button><p class="lead">窓にフォルダーを落としても開けます。</p></>}
          {phone && !app.settings.recent.length && <p class="lead">先にPCのOrioでフォルダーを開いてください。</p>}
          {app.settings.recent.length > 0 && <h2>最近開いたフォルダー</h2>}
          {app.settings.recent.map((x) => (
            <div class="recent" key={x}><button onClick={() => openFolder(x)}>{base(x)}<small>{x}</small></button><button class="icon" hidden={phone} title="一覧から外す" aria-label={`${base(x)}を一覧から外す`} onClick={() => hub.forgetFolder(x).catch(fail)}><Icon name="x" /></button></div>
          ))}
          {app.services.filter((x) => !x.found).map((x) => <div class="warn" key={x.id}>{x.hint}</div>)}
        </div></main></div>
      ) : (
        <div class={`body ${narrow ? (shown || graph ? 'see-view' : onList ? 'see-list' : 'see-main') : ''}`}>
          <nav class="rail">
            <button aria-pressed={tab === 'work'} onClick={() => setTab('work')}><Icon name="work" />作業</button>
            <button aria-pressed={tab === 'files'} onClick={() => setTab('files')}><Icon name="files" />ファイル</button>
            <button aria-pressed={tab === 'changes'} onClick={() => setTab('changes')}><Icon name="changes" />変更{!!changes?.files.length && <span class="num" aria-label={`${changes.files.length}個`}>{changes.files.length > 99 ? '99+' : changes.files.length}</span>}</button>
            <button aria-pressed={graph} onClick={toggleGraph}><Icon name="history" />履歴</button>
            {!phone && <><button class="end" title="Ctrl+J" aria-pressed={termOpen} onClick={toggleTerm}><Icon name="term" /><small>ターミナル</small></button>
              <button onClick={() => setDialog('phone')}><Icon name="phone" />スマホ</button></>}
            <button onClick={() => setDialog('settings')}><Icon name="settings" />設定</button>
          </nav>
          <aside class="list">
            <div class="where"><b title={folder}>{base(folder)}</b>
              <button class="icon" hidden={phone} title="VS Codeで開く" aria-label="VS Codeで開く" onClick={() => editor()}><Icon name="code" /></button>
              <button class="icon" title="別のフォルダーに切り替える" aria-label="別のフォルダーに切り替える" onClick={leave}><Icon name="swap" /></button>
            </div>
            {tab === 'work' ? <>
              <button class="new" onClick={fresh}><Icon name="plus" />新しい作業</button>
              <div class="scroll">
                {mine.map((x) => (
                  <button class="task" key={x.id} aria-pressed={x.id === current?.id} onClick={() => openSession(x)}><b>{x.title}</b>
                    <small><Thread id={x.service} />{x.status === 'idle' ? `${SERVICES[x.service].label}・${when(x.updatedAt)}` : <span class={x.status === 'waiting' ? 'wait' : ''}>{x.status === 'waiting' ? '確認待ち' : x.activity}</span>}</small>
                  </button>
                ))}
                {!mine.length && <p class="empty">このフォルダーでの作業はまだありません。</p>}
              </div>
            </> : tab === 'files' ? <div class="scroll"><Files key={folder} folder={folder} version={version} onOpen={openFile} onInsert={(x) => { uncover(); insert(x); setOnList(false) }} /></div>
              : <div class="scroll"><ChangeList data={changes} active={shown?.mode === 'diff' && !shown.commit ? shown.path : ''} onOpen={openChange} /></div>}
          </aside>
          <div class="work"><div class={`panes ${full ? 'full' : ''}`} ref={panes}>
          <main class="main">
            {(current || narrow) && (
              <div class="head">
                {narrow && <button class="icon" aria-label="一覧に戻る" onClick={() => setOnList(true)}><Icon name="back" /></button>}
                {!current ? <h1>新しい作業</h1> : <>
                {naming
                  ? <input autofocus aria-label="作業の名前" defaultValue={current.title} onBlur={(e) => { setNaming(false); hub.rename(current.id, e.currentTarget.value).catch(fail) }} onKeyDown={(e) => { if (e.key === 'Enter' && !e.isComposing) e.currentTarget.blur() }} />
                  : <h1 title="ダブルクリックで名前を変える" onDblClick={() => setNaming(true)}>{current.title}</h1>}
                <span><Thread id={current.service} />{SERVICES[current.service].label}</span>
                <button class="icon" title="この作業を消す" aria-label="この作業を消す" onClick={() => setDialog('delete')}><Icon name="trash" /></button></>}
              </div>
            )}
            <div class="feed" ref={feed} onScroll={(e) => { const x = e.currentTarget; stick.current = x.scrollHeight - x.scrollTop - x.clientHeight < 60 }}>
              {current ? (
                <div class="in">
                  {current.items.map((x) => <ItemView key={x.id} item={x} session={current.id} busy={running} act={act} onImage={setPicture} onRevise={() => { input.current?.focus() }} onLink={follow} />)}
                  {current.status === 'running' && <p class="now" role="status"><i class="dot" />{current.activity}</p>}
                </div>
              ) : <div class="blank"><b>何をしますか？</b><p>{base(folder)} の中で作業します。画像は貼り付けて渡せます。</p></div>}
            </div>
            <div class="comp"><div class="box">
              {draft.images.length > 0 && <div class="shots">{draft.images.map((x) => (
                <div class="shot" key={x.id}><button aria-label="画像を大きく見る" onClick={() => setPicture(x.url)}><img src={x.url} alt="送る画像" /></button>
                  <button class="x" aria-label="この画像を外す" onClick={() => edit((d) => ({ ...d, images: d.images.filter((i) => i.id !== x.id) }))}><Icon name="x" /></button></div>
              ))}</div>}
              <textarea ref={input} aria-label="依頼を入力" placeholder={running ? '作業中です。次の依頼を書いておけます' : current?.items.at(-1)?.type === 'plan' && current.status === 'waiting' ? '計画の直してほしいところを書く' : phone ? '依頼を書く' : '依頼を書く（Enterで送信、Shift+Enterで改行）'}
                value={draft.text} onInput={(e) => { const text = e.currentTarget.value; edit((x) => ({ ...x, text })) }}
                onKeyDown={(e) => { if (e.key === 'Enter' && !phone && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); void send() } }} />
              {missing && <div class="warn">{missing.hint}</div>}
              <div class="row"><div class="opts">
                <button class="icon" title="画像を選ぶ" aria-label="画像を選ぶ" onClick={() => picker.current!.click()}><Icon name="plus" /></button>
                <input ref={picker} type="file" accept="image/*" multiple hidden onChange={(e) => { const files = [...(e.currentTarget.files ?? [])]; e.currentTarget.value = ''; void addFiles(files) }} />
                {!current && app.services.map((x) => (
                  <button key={x.id} class="chip" aria-pressed={x.id === service} onClick={() => hub.setSettings({ service: x.id }).catch(fail)}><Thread id={x.id} />{x.label}</button>
                ))}
                <span class="sep" />
                {(Object.keys(MODES) as Mode[]).map((x) => (
                  <button key={x} class="chip" title={MODES[x].hint} aria-pressed={x === mode} disabled={running}
                    onClick={() => (current ? hub.setMode(current.id, x) : hub.setSettings({ mode: x })).catch(fail)}>{MODES[x].label}</button>
                ))}
                </div>
                {running
                  ? <button class="send" title="止める" aria-label="止める" onClick={() => hub.stop(current!.id).catch(fail)}><Icon name="stop" /></button>
                  : <button class="send" title="送信" aria-label="送信" disabled={sending || !!missing || (!draft.text.trim() && !draft.images.length)} onClick={send}><Icon name="up" /></button>}
              </div>
            </div></div>
          </main>
          {(shown || graph) && <>
            {!narrow && <div class="grip" onPointerDown={drag} />}
            <div class="side" style={narrow ? undefined : { width: `${width}%` }}>
              {graph && <div class="under" hidden={!!shown}><HistoryPane key={folder} folder={folder} version={version} wide={narrow ? null : wide} onWide={turnWide} onOpen={(x, commit) => setShown({ path: x.path, from: x.from, mode: 'diff', commit, full: true })} onClose={() => setGraph(false)} /></div>}
              {shown && <Viewer wide={!narrow && (graph || shown.full) ? wide : null} onWide={turnWide} folder={folder} shown={shown} version={version} onMode={(mode) => setShown({ ...shown, mode })} onClose={() => setShown(null)} onEditor={(file) => editor(file)} />}</div>
          </>}
          </div>
          {Pane && <div class="terms" hidden={!termOpen}>{terms.map((x) => <Pane.view key={x} folder={x} palette={palette} visible={termOpen && x === folder} onError={fail} />)}</div>}
          </div>
        </div>
      )}
      {dialog === 'find' && <Finder commands={commands} onClose={() => closed('find')} />}
      {dialog === 'settings' && <Dialog label="設定" onClose={() => closed('settings')}>
        <div class="top"><h2>設定</h2><button class="icon" aria-label="閉じる" title="閉じる" onClick={() => setDialog(null)}><Icon name="x" /></button></div>
        {!phone && <><h3>表示の大きさ</h3><div class="size"><button class="sub" aria-label="小さくする" onClick={() => zoom('out')}>−</button><output>{Math.round(scale * 100)}%</output><button class="sub" aria-label="大きくする" onClick={() => zoom('in')}>＋</button><button class="sub" disabled={scale === 1} onClick={() => zoom('reset')}>元に戻す</button></div>
          <p class="lead">Ctrlを押しながら、＋、−、スクロールでも変えられます。</p></>}
        <h3>配色</h3><div class="pals">{(Object.keys(PALETTES) as Palette[]).map((x) => (
        <button key={x} aria-pressed={x === palette} onClick={() => hub.setSettings({ palette: x }).catch(fail)}><i class="sw" style={{ background: `linear-gradient(90deg,${PALETTES[x].colors[0]} 50%,${PALETTES[x].colors[1]} 50%)` }} />{PALETTES[x].label}</button>
      ))}</div></Dialog>}
      {dialog === 'phone' && <Dialog label="スマホ連携" onClose={() => closed('phone')}><PhoneSettings onError={fail} /></Dialog>}
      {dialog === 'delete' && current && <Dialog label="作業を消す" onClose={() => closed('delete')}><h2>「{current.title}」を消しますか？</h2>
        <p class="lead">会話と、貼り付けた画像をOrioから消します。元には戻せません。作ったファイルと、{SERVICES[current.service].label}側に残る記録は消えません。</p>
        <div class="acts"><button class="go" onClick={() => { setDialog(null); hub.deleteSession(current.id).catch(fail) }}>消す</button><button class="sub" onClick={() => setDialog(null)}>やめる</button></div></Dialog>}
      {picture && <Dialog kind="view" label="画像" onClose={() => setPicture('')}><img src={picture} alt="画像" onClick={() => setPicture('')} /></Dialog>}
      {dropping && <div class="drop">{folder ? '画像は入力欄へ、フォルダーは開きます' : 'フォルダーをここに落として開く'}</div>}
      {toast && <div class="toast" role="alert">{toast}</div>}
    </div>
  )
}

render(<App />, document.getElementById('root')!)
