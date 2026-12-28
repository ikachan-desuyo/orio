import DOMPurify from 'dompurify'
import { marked } from 'marked'
import { createContext, type ComponentChildren } from 'preact'
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { resolveMarkdownImage } from '../file-images.mts'
import { resolveMarkdownLink } from '../file-links.mts'
import { progressSummary } from '../progress.mts'
import { SERVICES, type SessionMeta, type UserItem } from '../shared.ts'
import type { ApprovalItem, HandoffItem, Item, PlanItem, ProgressStep, QuestionItem, ThoughtItem, ToolItem } from '../shared.ts'
import { hub, phone } from './api.ts'
import { earlierBoundary, historyStart, rowId, visibleConversation } from './conversation-window.mts'
import { PREVIEW_SIDE, previewUrl, THUMB_SIDE, watchImage, type Picture } from './lazy-image.ts'
import { finishedToolTime, formatElapsed, toolStart } from './tool-time.mts'
import { COMMAND_TITLE, groupConversation, summarizeWork, workLabel, type WorkItem } from './work-group.mts'

const ICONS = {
  work: 'M4 5h16v11H9l-5 4z', files: 'M3 6h6l2 2h10v11H3z', plus: 'M12 5v14M5 12h14', x: 'M6 6l12 12M18 6L6 18', up: 'M12 19V5M6 11l6-6 6 6',
  stop: 'M7 7h10v10H7z', trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13', code: 'M9 7l-5 5 5 5M15 7l5 5-5 5', swap: 'M4 8h14l-4-4M20 16H6l4 4',
  search: 'M10 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM14.5 14.5L20 20', settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM9 15a2 2 0 1 0 0 4 2 2 0 0 0 0-4z', back: 'M15 5l-7 7 7 7', changes: 'M7 4v12M3 12l4 4 4-4M17 20V8M13 12l4-4 4 4', term: 'M4 5h16v14H4zM7 9l3 3-3 3M12 15h5', phone: 'M8 3h8v18H8zM11 18h2',
  history: 'M7 8v8M7 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM7 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM17 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM17 10c0 4-10 2-10 6', file: 'M6 3h8l4 4v14H6zM14 3v4h4', next: 'M9 5l7 7-7 7', opened: 'M3 19V6h6l2 2h8v3M3 19l3-8h16l-3 8z', image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9v.01', tag: 'M4 4h8l8 8-8 8-8-8zM8 8v.01', tree: 'M4 6h8M9 12h11M9 18h11M5 10v8', rows: 'M4 6h16M4 12h16M4 18h16', split: 'M4 5h16v14H4zM12 5v14', widen: 'M9 4H4v5M15 20h5v-5M4 4l6 6M20 20l-6-6', pin: 'M9 4h6l-1 6 4 4H6l4-4zM12 14v6', more: 'M5 12v.01M12 12v.01M19 12v.01', save: 'M5 4h11l3 3v13H5zM8 4v5h7V4M8 20v-6h8v6', undo: 'M9 14l-5-5 5-5M4 9h10a6 6 0 0 1 0 12h-3', download: 'M12 4v11M7 11l5 5 5-5M4 20h16', check: 'M5 12l5 5 9-10', down: 'M6 9l6 6 6-6', gauge: 'M4 18a9 9 0 1 1 16 0M12 15l4-5M12 15v.01', pass: 'M4 12h13M12 6l6 6-6 6M21 5v14', stash: 'M4 6h16v4H4zM5 10v9h14v-9M10 14h4', reload: 'M19 12a7 7 0 1 1-2-5l2 2M19 4v5h-5',
}
export const Icon = ({ name }: { name: keyof typeof ICONS }) => <svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS[name]} /></svg>

type MarkdownProps = { folder: string; onLink(href: string): void; onImage(source: Picture): void }

export function Markdown({ text, folder, onLink, onImage }: MarkdownProps & { text: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const { html, images } = useMemo(() => {
    const images: { href: string; alt: string; title: string | null }[] = []
    const renderer = new marked.Renderer()
    const renderLink = renderer.link
    renderer.link = function (token) {
      const link = resolveMarkdownLink(folder, token.href)
      return link ? renderLink.call(this, { ...token, href: link.href }) : this.parser.parseInline(token.tokens)
    }
    // Markdown に書かれた URL は img の src に入れず、読み込み対象を番号で参照する。
    renderer.image = function ({ href, text, tokens, title }) {
      const alt = tokens ? this.parser.parseInline(tokens, this.parser.textRenderer) : text
      const index = images.push({ href, alt, title }) - 1
      return `<span data-md-image="${index}"></span>`
    }
    const html = DOMPurify.sanitize(marked.parse(text, { async: false, breaks: true, gfm: true, renderer }), {
      FORBID_TAGS: ['style', 'form', 'input', 'button', 'img', 'picture', 'source', 'image', 'feimage'],
      FORBID_ATTR: ['style', 'id', 'class', 'poster'],
    })
    return { html, images }
  }, [text, folder])

  // 画像は画面に近づいたものだけ、縮めて読み込む（共有の上限付き置き場で持つので、返答が追記されても読み直さない）。
  useLayoutEffect(() => {
    if (!images.length) return
    let current = true
    const stops: (() => void)[] = []
    for (const slot of ref.current!.querySelectorAll<HTMLSpanElement>('span[data-md-image]')) {
      const image = images[Number(slot.dataset.mdImage)]
      if (!image) continue
      const alt = image.alt || '画像'
      const note = (status?: string) => {
        slot.className = 'md-image-note'
        slot.textContent = status ? `${alt}（${status}）` : alt
      }
      const path = resolveMarkdownImage(folder, image.href)
      if (!path) { note(); continue }
      note('読み込み中')
      const readFull = () => hub.readFile(folder, path).then((view) => {
        if (view.kind !== 'image') throw new Error(view.kind === 'none' ? view.note : 'この画像は表示できません。')
        return view.url
      })
      let shown = 0
      stops.push(watchImage(slot, `md\n${folder}\n${path}`, {
        show: (url) => {
          const turn = ++shown
          const img = document.createElement('img')
          img.className = 'md-image'
          img.alt = alt
          if (image.title) img.title = image.title
          img.src = url
          void img.decode().catch(() => {}).then(() => {
            if (!current || turn !== shown) return
            const button = slot.closest('a') ? null : document.createElement('button')
            if (button) {
              button.type = 'button'
              button.className = 'md-image-button'
              button.setAttribute('aria-label', `${alt}を大きく見る`)
              button.append(img)
            }
            const control = button ?? img
            control.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); onImage(readFull) })
            slot.className = ''
            slot.style.minWidth = slot.style.minHeight = ''
            slot.replaceChildren(control)
          })
        },
        hide: () => {
          shown++
          if (!current) return
          // 画面外で手放すときは、高さを保ったまま文字に戻し、表示位置がずれないようにする
          const box = slot.getBoundingClientRect()
          note('読み込み中')
          slot.style.minWidth = `${Math.round(box.width)}px`
          slot.style.minHeight = `${Math.round(box.height)}px`
        },
        fail: () => { shown++; if (current) note('表示できません') },
      }, async (signal) => previewUrl(await readFull(), PREVIEW_SIDE, signal)))
    }
    return () => { current = false; for (const stop of stops) stop() }
  }, [folder, html, images, onImage])

  return <div ref={ref} class="md" onClick={(e) => {
    const link = (e.target as Element).closest('a[href]')
    if (link) { e.preventDefault(); onLink(link.getAttribute('href')!) }
  }} dangerouslySetInnerHTML={{ __html: html }} />
}

export function Dialog({ kind, onClose, children, label }: { kind?: string; onClose(): void; children: ComponentChildren; label: string }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current!.showModal() }, [])
  return <dialog ref={ref} class={kind} aria-label={label} onClose={onClose} onClick={(e) => { if (e.target === ref.current) ref.current!.close() }}>{children}</dialog>
}

/** 要素が画面に近づいたら、小さく縮めた画像を読み込む。上限を超えて手放されたら空に戻る */
export function useLazyImage(key: string, side: number, read: () => Promise<string>) {
  const ref = useRef<HTMLButtonElement>(null)
  const [url, setUrl] = useState('')
  useEffect(() => {
    setUrl('')
    return watchImage(ref.current!, key, { show: setUrl, hide: () => setUrl(''), fail: () => setUrl('') }, async (signal) => previewUrl(await read(), side, signal))
  }, [key, side])
  return [ref, url] as const
}

export function StoredImage({ session, name, onOpen }: { session: string; name: string; onOpen(source: Picture): void }) {
  const [ref, url] = useLazyImage(`shot\n${session}\n${name}`, THUMB_SIDE, () => hub.image(session, name))
  return <div class="shot"><button ref={ref} aria-label="画像を大きく見る" onClick={() => onOpen(() => hub.image(session, name))}>{url && <img src={url} alt="貼り付けた画像" />}</button></div>
}

const Code = ({ text }: { text: string }) => (
  <pre class="code">{text.split('\n').map((line, i) => <span key={i} class={/^\+(?!\+\+)/.test(line) ? 'add' : /^-(?!--)/.test(line) ? 'del' : ''}>{line}{'\n'}</span>)}</pre>
)

const ToolNow = createContext(0)

function ToolClock({ active, children }: { active: boolean; children: ComponentChildren }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  return <ToolNow.Provider value={now}>{children}</ToolNow.Provider>
}

function RunningToolTime({ start, count = 1 }: { start: number | null; count?: number }) {
  const now = useContext(ToolNow)
  return <span class="tool-time running" lang="en">Running{start !== null && ` ${formatElapsed(Math.max(0, now - start))}`}{count > 1 && ` (${count})`}</span>
}

/** 見出しは常に表示し、中身とその画像の監視は展開中だけ持つ。 */
function LazyDetails({ className, summary, body, initialOpen = false, onChange }: {
  className: string; summary: ComponentChildren; body(): ComponentChildren; initialOpen?: boolean; onChange?(open: boolean): void
}) {
  const [open, setOpen] = useState(initialOpen)
  return <details class={className} open={open} onToggle={(e) => {
    const next = e.currentTarget.open
    setOpen(next)
    onChange?.(next)
  }}><summary>{summary}</summary>{open && body()}</details>
}

type WorkOpen = { initialOpen?: boolean; onChange?(open: boolean): void }

/** 開いている会話の番号。省いて送られた本文を読み直すときに使う */
const SessionId = createContext('')
/** 読み直した全文。閉じて開き直すたびに取りに行かないよう、少しだけ覚えておく */
const fullItems = new Map<string, ToolItem | ThoughtItem>()
const FULL_KEEP = 40

/** 本文を省いて送られた項目（clipped）なら、開いたときに全文を取りに行く */
function useFullItem<T extends ToolItem | ThoughtItem>(item: T): { full: T | null; error: string } {
  const session = useContext(SessionId)
  const key = `${session}\n${item.id}`
  const cached = item.clipped ? fullItems.get(key) as T | undefined : undefined
  const [state, setState] = useState<{ key: string; item?: T; error: string }>({ key, item: cached, error: '' })
  useEffect(() => {
    if (!item.clipped || cached || !session) return
    let current = true
    setState({ key, error: '' })
    hub.getItem(session, item.id).then((full) => {
      // 取りに行っている間に、ほかの項目に替わったか、別の形に変わったものは使わない
      if (full.type !== item.type) throw new Error('この項目の中身を読めませんでした。')
      fullItems.delete(key)
      fullItems.set(key, full as T)
      for (const old of [...fullItems.keys()].slice(0, -FULL_KEEP)) fullItems.delete(old)
      if (current) setState({ key, item: full as T, error: '' })
    }).catch((error: unknown) => { if (current) setState({ key, error: error instanceof Error ? error.message : String(error) }) })
    return () => { current = false }
  }, [key, item.clipped])
  if (!item.clipped) return { full: item, error: '' }
  // 全文が届くまでは null で返し、呼ぶ側で「読み込み中」を出す
  const full = cached ?? (state.key === key ? state.item ?? null : null)
  return { full, error: full || state.key !== key ? '' : state.error }
}

function ToolBody({ item }: { item: ToolItem }) {
  const { full, error } = useFullItem(item)
  if (error) return <p class="note error">{error}</p>
  if (!full) return <p>読み込み中…</p>
  return <>
    {full.detail && <Code text={full.detail} />}
    {full.output && <Code text={full.output} />}
    {!full.detail && !full.output && <p>表示する内容はありません。</p>}
  </>
}

function ThoughtBody({ item }: { item: ThoughtItem }) {
  const { full, error } = useFullItem(item)
  if (error) return <p class="note error">{error}</p>
  if (!full) return <p>読み込み中…</p>
  return <pre class="thought-text">{full.text}</pre>
}

function Tool({ item, grouped = false, ...open }: { item: ToolItem; grouped?: boolean } & WorkOpen) {
  const mark = { running: '', done: '', failed: '失敗', declined: '不許可' }[item.status]
  const elapsed = finishedToolTime(item)
  const newline = item.detail.indexOf('\n')
  return (
    <LazyDetails className="tool" {...open} summary={<>
        {grouped && <Icon name="next" />}
        {(!grouped || !item.detail) && <b>{item.title}</b>}
        <code>{newline < 0 ? item.detail : item.detail.slice(0, newline)}</code>
        {mark && <span class="bad">{mark}</span>}
        {item.status === 'running' && <RunningToolTime start={toolStart(item)} />}
        {elapsed !== null && <span class="tool-time" lang="en">{formatElapsed(elapsed)}</span>}
    </>} body={() => <ToolBody item={item} />} />
  )
}

/** 考えていた時間と、AIが送ってきた思考の中身。返答とは分けて、畳んでおく */
function Thought({ item, ...open }: { item: ThoughtItem } & WorkOpen) {
  const elapsed = finishedToolTime(item)
  const head = <>
    <b>考えています</b>
    {item.status === 'running' && <RunningToolTime start={toolStart(item)} />}
    {elapsed !== null && <span class="tool-time" lang="en">{formatElapsed(elapsed)}</span>}
  </>
  // 中身がまだ無い（または届かないAIの）ときは、開いても何も無いので、開けない1行にする。中身が届いたら開けるようになる
  if (!item.text) return <div class="tool thought flat" title={item.status === 'running' ? '考えている内容はまだ届いていません' : '思考の内容はこのAIからは届きません'}>{head}</div>
  return (
    <LazyDetails className="tool thought" {...open} summary={<><Icon name="next" />{head}</>}
      body={() => <ThoughtBody item={item} />} />
  )
}

/** 今の依頼を始めてからの時間。動いている間だけ時計を進める */
export function TurnTime({ since }: { since?: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!since) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [since])
  if (!since) return null
  return <span class="tool-time running" lang="en">Running {formatElapsed(Math.max(0, now - since))}</span>
}

export function ProgressMeter({ done, total }: { done: number; total: number }) {
  return <span class="step-meter"><span>{done}/{total}</span><progress value={done} max={total} aria-hidden="true" /></span>
}

const STEP_STATE = {
  done: { mark: '✓', label: '完了' },
  doing: { mark: '●', label: '進行中' },
  pending: { mark: '○', label: '未着手' },
}

export function TaskProgress({ steps }: { steps: ProgressStep[] }) {
  const { done, total, current } = progressSummary(steps)
  return <details class="task-progress">
    <summary>
      <Icon name="next" /><span class="step-heading">進行状況</span><ProgressMeter done={done} total={total} />
      {current && <span class="step-current" title={current}>{current}</span>}
    </summary>
    <ul role="list" aria-label="手順">
      {steps.map((step, index) => {
        const { mark, label } = STEP_STATE[step.status]
        return <li key={index} class={step.status}><span class="step-mark" role="img" aria-label={label} title={label}>{mark}</span>{step.text}</li>
      })}
    </ul>
  </details>
}

/** 任せた範囲で確かめずに許可したものの、1行の記録 */
const AutoApproval = ({ item }: { item: ApprovalItem }) => <p class="auto" title={item.detail}>任せた範囲で許可: {item.title}</p>

/** 続けて並ぶ作業過程（道具・思考・自動許可）を、1つの折りたたみにまとめる。閉じていても、動いている時間と失敗は見える */
function WorkGroup({ items }: { items: WorkItem[] }) {
  const opened = useRef(new Set<string>())
  const s = summarizeWork(items)
  const { title, breakdown } = workLabel(s)
  return (
    <LazyDetails className="tool command-group work-group" summary={<>
        <Icon name="next" />
        <b>{title}</b>
        {breakdown && <span class="work-count">{breakdown}</span>}
        {s.runningTools > 0 ? <RunningToolTime start={s.runningToolStart} count={s.runningTools} />
          : s.thinking ? <RunningToolTime start={s.thinkingStart} />
          : s.longest !== null && <span class="tool-time" lang="en">{s.commands > 1 && 'Longest '}{formatElapsed(s.longest)}</span>}
        {s.failed > 0 && <span class="bad">失敗 {s.failed}件</span>}
        {s.declined > 0 && <span class="bad">不許可 {s.declined}件</span>}
    </>} body={() => <div class="command-items">
      {items.map((item) => {
        if (item.type === 'approval') return <AutoApproval key={item.id} item={item} />
        const onChange = (open: boolean) => { if (open) opened.current.add(item.id); else opened.current.delete(item.id) }
        const initialOpen = opened.current.has(item.id)
        return item.type === 'thought' ? <Thought key={item.id} item={item} initialOpen={initialOpen} onChange={onChange} />
          : <Tool key={item.id} item={item} grouped={item.title === COMMAND_TITLE} initialOpen={initialOpen} onChange={onChange} />
      })}
    </div>} />
  )
}

function Plan({ item, busy, act, onRevise, ...markdown }: MarkdownProps & { item: PlanItem; busy: boolean; act: Act; onRevise(): void }) {
  return (
    <section class={`card ${item.status === 'waiting' ? 'open' : ''}`}>
      <h2>計画</h2>
      <Markdown text={item.text} {...markdown} />
      {item.status === 'waiting'
        ? <div class="acts"><button class="go" disabled={busy} onClick={() => act((id) => hub.approvePlan(id, item.id))}>進めてもらう</button><button class="sub" onClick={onRevise}>直してほしい</button></div>
        : <p class="acts done">{item.status === 'approved' ? '了承しました' : '実行していません'}</p>}
    </section>
  )
}

/** 許可を求めるカード。会話の中でも、許可待ちの一覧でも、同じ警告と確かめ方を使う */
export function Approval({ item, act, from, onOpen, focus }: { item: ApprovalItem; act: Act; /** 一覧で出すときの、タスク */ from?: SessionMeta; onOpen?(): void; focus?: boolean }) {
  const { outside, destructive } = item.risk
  const [sure, setSure] = useState(false)
  // 離れた場所からは状況が見えにくいので、フォルダーの外に触れるものも二度確かめる
  const careful = destructive || (phone && outside.length > 0)
  const answer = (decision: 'once' | 'session' | 'no') => act((id) => hub.resolveApproval(id, item.id, decision))
  const card = useRef<HTMLElement>(null)
  useEffect(() => { if (focus) card.current?.scrollIntoView({ block: 'start' }) }, [focus])
  // 任せた範囲で確かめずに許可したものは、記録として1行で見せる
  if (item.auto) return <AutoApproval item={item} />
  return (
    <section ref={card} class={`card ${item.status === 'waiting' ? 'open' : ''} ${focus ? 'focus' : ''}`}>
      {from && <p class="task"><i class="th" style={{ background: SERVICES[from.service].color }} />{onOpen ? <button class="link" onClick={onOpen}>{from.title}</button> : from.title}<small>{SERVICES[from.service].label}</small></p>}
      <h2>{item.title}{item.status === 'waiting' && '：許可しますか？'}</h2>
      {item.reason && <p class="why">{item.reason}</p>}
      {item.detail && <Code text={item.detail} />}
      {outside.length > 0 && <div class="warn"><b>開いているフォルダーの外に触れます</b>{outside.join('、')}</div>}
      {destructive && <div class="warn"><b>元に戻しにくい操作です</b>消す、または上書きする操作が含まれています。</div>}
      {item.status !== 'waiting' ? <p class="acts done">{{ approved: '許可しました', declined: '許可しませんでした', closed: '答える前に終わりました' }[item.status]}</p>
        : (
          <div class="acts">
            {careful && !sure
              ? <button class="go" onClick={() => setSure(true)}>内容を確かめて許可へ進む</button>
              : <button class="go" onClick={() => answer('once')}>{careful ? '本当に許可する' : '許可する'}</button>}
            {item.canRemember && !destructive && !outside.length && <button class="sub" onClick={() => answer('session')}>今回の作業中は許可</button>}
            <button class="sub" onClick={() => answer('no')}>許可しない</button>
          </div>
        )}
    </section>
  )
}

function Ask({ item, act }: { item: QuestionItem; act: Act }) {
  const [picked, setPicked] = useState<Record<string, string[]>>({})
  const [free, setFree] = useState<Record<string, string>>({})
  const answers = Object.fromEntries(item.questions.map((q) => {
    const own = free[q.id]?.trim()
    return [q.id, q.multiple ? [...(picked[q.id] ?? []), ...(own ? [own] : [])] : own ? [own] : (picked[q.id] ?? [])]
  }))
  if (item.status !== 'waiting') {
    return <section class="card">{item.questions.map((q) => <div class="q" key={q.id}><h2>{q.question}</h2><p class="done">{item.answers[q.id]?.join('、') || '答えていません'}</p></div>)}</section>
  }
  return (
    <section class="card open">
      {item.questions.map((q) => (
        <div class="q" key={q.id}>
          <h2>{q.question}</h2>
          {q.options.map((o) => {
            const on = (picked[q.id] ?? []).includes(o.label)
            return (
              <button key={o.label} class="opt" aria-pressed={on} onClick={() => {
                const before = picked[q.id] ?? []
                setPicked({ ...picked, [q.id]: on ? before.filter((x) => x !== o.label) : q.multiple ? [...before, o.label] : [o.label] })
              }}>{o.label}{o.description && <small>{o.description}</small>}</button>
            )
          })}
          <input aria-label={`${q.question} 自分の言葉で答える`} placeholder="自分の言葉で答える" value={free[q.id] ?? ''} onInput={(e) => setFree({ ...free, [q.id]: e.currentTarget.value })} />
        </div>
      ))}
      <div class="acts"><button class="go" disabled={!Object.values(answers).every((x) => x.length)} onClick={() => act((id) => hub.answerQuestion(id, item.id, answers))}>答える</button></div>
    </section>
  )
}

/** ほかのタスクから届いたもの。長い返事は畳んでおく */
function Received({ item, onOpen, ...markdown }: MarkdownProps & { item: UserItem; onOpen(id: string): void }) {
  const from = item.from!
  return (
    <LazyDetails className="card from" initialOpen={item.text.length < 600}
      summary={<><i class="th" style={{ background: SERVICES[from.service].color }} /><button class="link" onClick={(e) => { e.preventDefault(); onOpen(from.id) }}>{from.title}</button><span>{item.reply ? 'からの返事' : 'からの伝言'}</span></>}
      body={() => <Markdown text={item.text} {...markdown} />} />
  )
}

/** 前のタスクから引き継いだときのメモ。Orioが機械的に作ったもので、畳んでおく。見出しから前のタスクを開ける */
function Handoff({ item, onOpen }: { item: HandoffItem; onOpen(id: string): void }) {
  return (
    <LazyDetails className="card from handoff"
      summary={<><i class="th" style={{ background: SERVICES[item.from.service]?.color }} /><span>引き継ぎメモ：</span><button class="link" onClick={(e) => { e.preventDefault(); onOpen(item.from.id) }}>{item.from.title}</button><span>から</span></>}
      body={() => <pre class="thought-text">{item.text}</pre>} />
  )
}

export type Act = (run: (session: string) => Promise<unknown>) => void
type ItemViewProps = MarkdownProps & {
  item: Item; session: string; busy: boolean; act: Act
  onRevise(): void
  /** 送り主のタスクを開く */
  onOpen(id: string): void
  onPass?(text: string): void
}

export function ConversationItems({ items, onEarlier, ...props }: Omit<ItemViewProps, 'item'> & { items: Item[]; onEarlier(): void }) {
  const rows = useMemo(() => groupConversation(items), [items])
  const [boundary, setBoundary] = useState(() => earlierBoundary(rows))
  const start = historyStart(rows, boundary)
  const visible = useMemo(() => visibleConversation(rows, start), [rows, start])
  const anchor = useRef<{ area: Element; row: Element; top: number } | null>(null)
  useLayoutEffect(() => {
    // ストリーミングの暫定行が消えたときは、残った境目から続ける。
    if (boundary && (start !== boundary.index || !rows[start] || rowId(rows[start]!) !== boundary.id)) {
      setBoundary(start ? { id: rowId(rows[start]!), index: start } : null)
    }
    const held = anchor.current
    anchor.current = null
    if (held?.row.isConnected) held.area.scrollTop += held.row.getBoundingClientRect().top - held.top
  }, [boundary, rows, start])
  const earlier = (button: HTMLButtonElement) => {
    const area = button.closest('.feed')
    const row = button.nextElementSibling
    if (area && row) anchor.current = { area, row, top: row.getBoundingClientRect().top }
    onEarlier()
    setBoundary(earlierBoundary(rows, start))
  }
  return <SessionId.Provider value={props.session}><ToolClock active={items.some((item) => (item.type === 'tool' || item.type === 'thought') && item.status === 'running')}>
    {start > 0 && <button key="earlier" class="sub earlier" onClick={(e) => earlier(e.currentTarget)}>前のやり取りを表示</button>}
    {visible.map((row) => row.kind === 'work'
      ? <WorkGroup key={rowId(row)} items={row.items} />
      : <ItemView key={rowId(row)} item={row.item} {...props} />)}
  </ToolClock></SessionId.Provider>
}

function ItemView({ item, session, busy, act, onRevise, onPass, onOpen, ...markdown }: ItemViewProps) {
  switch (item.type) {
    case 'user': if (item.from) return <Received item={item} onOpen={onOpen} {...markdown} />
      return <div class="me">{item.images.length > 0 && <div class="shots">{item.images.map((x) => <StoredImage key={x} session={session} name={x} onOpen={markdown.onImage} />)}</div>}{item.text}</div>
    case 'text': return <div class="said"><Markdown text={item.text} {...markdown} />{onPass && <button class="pass" title="この返答を、ほかのタスクに渡して意見や作業を頼む" onClick={() => onPass(item.text)}><Icon name="pass" />ほかのタスクに渡す</button>}</div>
    case 'tool': return <Tool item={item} />
    case 'thought': return <Thought item={item} />
    case 'plan': return <Plan item={item} busy={busy} act={act} onRevise={onRevise} {...markdown} />
    case 'approval': return <Approval item={item} act={act} />
    case 'question': return <Ask item={item} act={act} />
    case 'notice': return <p class={`note ${item.level}`}>{item.text}</p>
    case 'handoff': return <Handoff item={item} onOpen={onOpen} />
    default: return null
  }
}
