import { useCallback, useEffect, useState } from 'preact/hooks'
import type { PhoneState, PushState } from '../shared.ts'
import { shell } from './api.ts'
import { Icon } from './parts.tsx'
import { choosePush, disablePush, enablePush, pushProblem, pushState, testPush } from './push.ts'
import { web } from './web.ts'

const HASH = /^#pair=([A-Za-z0-9]+)$/

/** スマホ側: 登録の画面 */
export function Pairing({ onDone }: { onDone(): void }) {
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const pair = async (value: string) => {
    setBusy(true)
    setError('')
    try { await web.pair(value); onDone() } catch (e) { setError((e as Error).message) }
    setBusy(false)
  }
  useEffect(() => {
    const found = HASH.exec(location.hash)?.[1]
    if (!found) return
    // 番号をアドレスや履歴に残さない
    history.replaceState(null, '', location.pathname)
    void pair(found)
  }, [])
  return (
    <main class="hello"><div>
      <img src="logo.svg" alt="" /><h1>このスマホを登録</h1>
      <p class="lead">PCのOrioで「スマホ」を開き、「スマホを登録」を押すと番号が出ます。</p>
      <form class="pair" onSubmit={(e) => { e.preventDefault(); void pair(code) }}>
        <input aria-label="登録の番号" placeholder="8文字の番号" autocomplete="off" autocapitalize="characters" value={code} onInput={(e) => setCode(e.currentTarget.value)} />
        <button class="go" disabled={busy || !code.trim()}>登録する</button>
      </form>
      {error && <div class="warn">{error}</div>}
    </div></main>
  )
}

/** スマホ側: このスマホに通知するかどうか */
export function PushSettings({ onError }: { onError(error: unknown): void }) {
  const [state, setState] = useState<PushState | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem] = useState(pushProblem)
  useEffect(() => { pushState().then(setState, onError) }, [])
  const run = async (work: () => Promise<PushState>) => { setBusy(true); try { setState(await work()) } catch (error) { onError(error) } setBusy(false) }
  const when = (at: number) => new Date(at).toLocaleString('ja', { dateStyle: 'short', timeStyle: 'medium' })
  return (
    <>
      <h3>スマホへの通知</h3>
      <p class="lead">通知は外部の配信サービス（Apple、Google、Mozilla、Microsoft）を通るため、「Orioで許可待ちがあります」「Orioで作業が終わりました」「Orioで確認待ちがあります」（テスト通知は「Orioのテスト通知です」）の決まった言葉だけを送ります。タスク名や内容は、通知を押してOrioを開いてから確かめます。PCが起きていて、Orioが動いている間だけ届きます。このスマホでOrioを前に出して見ている間は、画面の中で分かるので届きません（テスト通知は届きます）。</p>
      {problem && <div class="warn">{problem}</div>}
      {state && !problem && <div class="size">
        {state.on
          ? <><span>このスマホに通知します</span><button class="sub" disabled={busy} onClick={() => run(disablePush)}>通知をやめる</button></>
          : <button class="go" disabled={busy} onClick={() => run(enablePush)}>このスマホに通知する</button>}
      </div>}
      {state && !problem && state.on && <div class="size">
        <span>届くか確かめる</span><button class="sub" disabled={busy} onClick={() => run(testPush)}>{busy ? '送っています' : 'テスト通知を送る'}</button>
      </div>}
      {state && !problem && (state.last || state.lastOk) && <>
        {state.last && !state.last.ok && <div class="warn"><b>最後の通知を送れませんでした（{when(state.last.at)}）</b>{state.last.note ?? '理由が分かりません。'}</div>}
        <p class="lead">{state.lastOk ? `最後に配信サービスへ送れた時刻: ${when(state.lastOk)}` : 'まだ配信サービスへ送れたことがありません'}。送れていても届かないときは、スマホの通知の設定（集中モードや、Orioの通知の許可）を確かめてください。</p>
      </>}
      {state && !problem && <>
        <label class="check"><input type="checkbox" disabled={busy} checked={state.approval} onChange={(e) => run(() => choosePush({ approval: e.currentTarget.checked }))} />許可待ち<small>AIが操作の許可を待っているとき。押すと、許可待ちの一覧が開きます。</small></label>
        <label class="check"><input type="checkbox" disabled={busy} checked={state.done} onChange={(e) => run(() => choosePush({ done: e.currentTarget.checked }))} />作業の完了と確認待ち<small>タスクの作業が終わったときと、計画や質問の確認を待ち始めたとき。押すと、そのタスクが開きます。手で止めたときや、ほかのタスクに頼まれた返事を返しただけのときは知らせません。</small></label>
        <p class="lead">管理役のタスクから頼まれて動いたタスクは、途中で終わっても知らせず、頼んだ元のタスクが終わったときにまとめて知らせます。</p>
        {!state.on && <p class="lead">選んだものは、「このスマホに通知する」を押すと届きます。</p>}
      </>}
    </>
  )
}

/** PC側: スマホ連携の設定 */
export function PhoneSettings({ onError }: { onError(error: unknown): void }) {
  const [state, setState] = useState<PhoneState | null>(null)
  const [pair, setPair] = useState<{ code: string; until: number; qr: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const load = useCallback(() => shell.phoneState().then((next) => {
    // 新しい端末が増えたら、番号は使い終わっている
    setState((before) => { if (before && next.devices.length > before.devices.length) setPair(null); return next })
  }, onError), [])
  useEffect(() => { void load(); const timer = setInterval(load, 2000); return () => clearInterval(timer) }, [])
  useEffect(() => {
    if (!pair) return
    const timer = setTimeout(() => setPair(null), pair.until - Date.now())
    return () => clearTimeout(timer)
  }, [pair])
  const run = async (work: () => Promise<unknown>) => { setBusy(true); try { await work() } catch (error) { onError(error) } await load(); setBusy(false) }
  if (!state) return null
  return (
    <>
      <h2>スマホ連携</h2>
      {!state.enabled ? <>
        <p class="lead">Tailscaleを通して、スマホから作業の様子を見たり、依頼や許可をしたりできます。同じTailscaleに入っていて、ここで登録したスマホだけが使えます。</p>
        <p class="lead">始めると、このPCのTailscaleに中継の設定（8443番）を1つ足します。ほかのアプリの中継の設定には影響しません。</p>
        <div class="acts"><button class="go" disabled={busy} onClick={() => run(() => shell.phoneEnable())}>{busy ? '準備しています' : 'スマホ連携を始める'}</button></div>
      </> : <>
        {state.problem && <div class="warn"><b>今はつながりません</b>{state.problem}</div>}
        {pair ? (
          <div class="qr"><img src={pair.qr} alt="登録用のQRコード" /><div><p>スマホのカメラで読み取ってください。</p><p class="lead">読み取れないときは、スマホで {state.url} を開いて、この番号を入れます。</p><strong>{pair.code}</strong><p class="lead">10分間、1台だけ使えます。</p></div></div>
        ) : <p class="lead">スマホで開く場所: {state.url || '確認しています'}</p>}
        <p class="lead">スマホのOrioの「設定」で通知を有効にすると、許可待ちがあるときに通知が届きます。作業の完了と確認待ちの通知も、同じところで選べます。iPhoneでは、Safariで「ホーム画面に追加」したOrioから開いて有効にしてください（iOS 16.4以降）。</p>
        {state.devices.map((x) => (
          <div class="recent" key={x.id}><div>{x.name}<small>最後に使った日時 {new Date(x.lastSeen).toLocaleString('ja', { dateStyle: 'short', timeStyle: 'short' })}</small></div><button class="icon" title="登録を消す" aria-label={`${x.name}の登録を消す`} onClick={() => run(() => shell.phoneForget(x.id))}><Icon name="trash" /></button></div>
        ))}
        <div class="acts"><button class="go" disabled={busy} onClick={() => run(async () => setPair(await shell.phonePair()))}>スマホを登録</button><button class="sub" disabled={busy} onClick={() => run(() => shell.phoneDisable())}>連携をやめる</button></div>
        <p class="lead">窓を閉じても、Orioは裏で動き続けます。終了は右下のアイコンからできます。PCがスリープ中はつながりません。</p>
      </>}
    </>
  )
}
