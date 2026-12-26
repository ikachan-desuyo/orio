import { useCallback, useEffect, useState } from 'preact/hooks'
import type { PhoneState } from '../shared.ts'
import { shell } from './api.ts'
import { Icon } from './parts.tsx'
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
        <p class="lead">始めると、このPCのTailscaleに中継の設定（8443番）を1つ足します。Voice Bridgeの設定は変わりません。</p>
        <div class="acts"><button class="go" disabled={busy} onClick={() => run(() => shell.phoneEnable())}>{busy ? '準備しています' : 'スマホ連携を始める'}</button></div>
      </> : <>
        {state.problem && <div class="warn"><b>今はつながりません</b>{state.problem}</div>}
        {pair ? (
          <div class="qr"><img src={pair.qr} alt="登録用のQRコード" /><div><p>スマホのカメラで読み取ってください。</p><p class="lead">読み取れないときは、スマホで {state.url} を開いて、この番号を入れます。</p><strong>{pair.code}</strong><p class="lead">10分間、1台だけ使えます。</p></div></div>
        ) : <p class="lead">スマホで開く場所: {state.url || '確認しています'}</p>}
        {state.devices.map((x) => (
          <div class="recent" key={x.id}><div>{x.name}<small>最後に使った日時 {new Date(x.lastSeen).toLocaleString('ja', { dateStyle: 'short', timeStyle: 'short' })}</small></div><button class="icon" title="登録を消す" aria-label={`${x.name}の登録を消す`} onClick={() => run(() => shell.phoneForget(x.id))}><Icon name="trash" /></button></div>
        ))}
        <div class="acts"><button class="go" disabled={busy} onClick={() => run(async () => setPair(await shell.phonePair()))}>スマホを登録</button><button class="sub" disabled={busy} onClick={() => run(() => shell.phoneDisable())}>連携をやめる</button></div>
        <p class="lead">窓を閉じても、Orioは裏で動き続けます。終了は右下のアイコンからできます。PCがスリープ中はつながりません。</p>
      </>}
    </>
  )
}
