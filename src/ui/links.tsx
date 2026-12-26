import { useEffect, useState } from 'preact/hooks'
import { SERVICES, type LinkAction, type LinkState, type Links, type LinkStatus, type ServiceId } from '../shared.ts'
import { hub, phone, shell } from './api.ts'
import type { FormSpec } from './menu.tsx'
import { Dialog, Icon } from './parts.tsx'

const STATES: Record<LinkState, { label: string; tone: string }> = {
  ready: { label: '利用可能', tone: 'ok' },
  signedOut: { label: '未ログイン・未設定', tone: 'low' },
  missing: { label: '未インストール', tone: 'out' },
  unknown: { label: '状態未確認', tone: 'unknown' },
}
const colorOf = (x: LinkStatus) => (x.id in SERVICES ? SERVICES[x.id as ServiceId].color : x.id === 'github' ? '#c9d1d9' : '#f05133')

/** サービス連携。各AIとGit・GitHubの様子と、最初の手順、ログインや切り替えの入口 */
export function LinksDialog({ folder, onClose, onForm, onVenice, onNote }: {
  folder: string; onClose(): void; onForm(form: FormSpec): void
  /** VeniceのAPIキーの登録（keep が false なら消す） */
  onVenice(keep: boolean): void
  onNote(text: string): void
}) {
  const [data, setData] = useState<Links | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const load = (fresh = false) => {
    setBusy(true)
    setError('')
    hub.links(folder, fresh).then(setData, (e: Error) => setError(e.message)).finally(() => setBusy(false))
  }
  useEffect(() => load(), [folder])

  const open = (x: LinkStatus, action: LinkAction) => {
    const go = async () => {
      await shell.linkOpen(x.id, action.id)
      onNote(`${x.label}の「${action.label}」を新しい窓で開きました。${action.hint} 終わったら「調べ直す」を押してください。`)
    }
    if (action.confirm) onForm({ title: `${x.label}: ${action.label}しますか？`, lead: action.confirm, go: action.label, run: go })
    else go().catch((e: Error) => setError(e.message))
  }
  const gitName = (x: LinkStatus) => onForm({
    title: 'コミットに記録する名前とメール',
    lead: 'git config --global に保存します。コミットの記録に残る表示で、GitHubへのログインやプッシュの権限とは別です。フォルダーごとの設定（--local）があるときは、そちらが優先されます。',
    fields: [
      { id: 'name', type: 'text', label: '名前', value: x.facts.find((f) => f.label === 'コミットの名前（全体）' && f.value !== '未設定')?.value ?? '' },
      { id: 'email', type: 'text', label: 'メール（GitHubの noreply アドレスも使えます）', value: x.facts.find((f) => f.label === 'コミットのメール（全体）' && f.value !== '未設定')?.value ?? '' },
    ],
    go: '保存', run: async (v) => { await shell.setGitIdentity(v.name, v.email); load(true) },
  })
  const docs = (url: string) => (phone ? <a class="link" href={url} target="_blank" rel="noreferrer">公式の案内</a> : <button class="link" onClick={() => shell.openLink(url)}>公式の案内を開く</button>)

  return (
    <Dialog kind="links" label="サービス連携" onClose={onClose}>
      <div class="top">
        <h2>サービス連携</h2>
        <div class="limits-actions">
          <button class="icon" title="調べ直す" aria-label="調べ直す" disabled={busy} onClick={() => load(true)}><Icon name="reload" /></button>
          <button class="icon" title="閉じる" aria-label="閉じる" onClick={onClose}><Icon name="x" /></button>
        </div>
      </div>
      <p class="lead">各サービスの公式ツールの、読み取りだけの確かめ方で調べます。ログインは公式ツールの画面で行い、パスワードやトークンはOrioを通りません。AIの道具からは、ログインやアカウントを変えられません。{phone && 'ログインや切り替えは、PCのOrioの「設定 → サービス連携」から行います。'}</p>
      {error && <div class="warn">{error}</div>}
      <div aria-busy={busy}>
        {!data && !error && <p class="lead">調べています…</p>}
        {data?.links.map((x) => (
          <section key={x.id} class="link-card">
            <h3><i class="th" style={{ background: colorOf(x) }} />{x.label}<span class={`state ${STATES[x.state].tone}`}>{STATES[x.state].label}</span></h3>
            {x.note && <p class="lead">{x.note}</p>}
            {x.facts.length > 0 && <dl>{x.facts.map((f) => <div key={f.label}><dt>{f.label}</dt><dd>{f.value}{f.hint && <small>{f.hint}</small>}</dd></div>)}</dl>}
            <details open={x.state !== 'ready'}><summary>最初の手順</summary><ol>{x.steps.map((s) => <li key={s}>{s}</li>)}</ol></details>
            <div class="size">
              {!phone && x.actions.map((a) => <button key={a.id} class="sub" title={`新しい窓で ${a.command} を開きます`} onClick={() => open(x, a)}>{a.label}</button>)}
              {phone && x.actions.length > 0 && <small>PCで: {x.actions.map((a) => `${a.label}（${a.command}）`).join('、')}</small>}
              {!phone && x.id === 'git' && x.state !== 'missing' && <button class="sub" onClick={() => gitName(x)}>コミットの名前とメールを設定</button>}
              {!phone && x.id === 'venice' && x.state !== 'missing' && <><button class="sub" onClick={() => onVenice(true)}>{x.state === 'ready' ? 'APIキーを変える' : 'APIキーを登録する'}</button>{x.state === 'ready' && <button class="sub" onClick={() => onVenice(false)}>登録を消す</button>}</>}
              {docs(x.docs)}
            </div>
          </section>
        ))}
      </div>
      {data && <p class="lead when">{new Date(data.at).toLocaleTimeString('ja', { hour: '2-digit', minute: '2-digit' })} 時点。{folder ? 'Gitは開いているフォルダーの設定も見ています。' : ''}</p>}
    </Dialog>
  )
}
