import { useEffect, useState } from 'preact/hooks'
import type { Places } from '../shared.ts'
import { hub } from './api.ts'
import { Dialog, Icon } from './parts.tsx'

/** スマホで、PCの中のフォルダーを選ぶ。作業フォルダーを開くときは新しく作ることもできる */
export function FolderPicker({ onOpen, onClose, actionLabel = 'このフォルダーを開く', canCreate = true }: { onOpen(path: string): void | Promise<void>; onClose(): void; actionLabel?: string; canCreate?: boolean }) {
  const [at, setAt] = useState<Places | null>(null)
  const [error, setError] = useState('')
  const [name, setName] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const run = async (work: () => void | Promise<void>) => {
    setBusy(true)
    setError('')
    try { await work() } catch (cause) { setError((cause as Error).message) }
    setBusy(false)
  }
  const go = (path: string) => run(async () => { setAt(await hub.browse(path)); setName(null) })
  useEffect(() => { void go('') }, [])
  const make = () => run(async () => onOpen(await hub.makeFolder(at!.path, name!)))
  return (
    <Dialog kind="folders" label="フォルダーを選ぶ" onClose={onClose}>
      <div class="top"><h2>フォルダーを選ぶ</h2><button class="icon" aria-label="閉じる" title="閉じる" onClick={onClose}><Icon name="x" /></button></div>
      {at?.path && <div class="at"><button class="icon" aria-label="1つ上へ" title="1つ上へ" disabled={busy} onClick={() => go(at.parent)}><Icon name="back" /></button><b>{at.path}</b></div>}
      {error && <div class="warn" role="alert">{error}</div>}
      <div class="places" aria-busy={busy} key={at?.path}>
        {at?.folders.map((x) => (
          <button key={x.path} disabled={busy} onClick={() => go(x.path)}><Icon name="files" /><span>{x.name}{!at.path && x.name !== x.path && <small>{x.path}</small>}</span><Icon name="next" /></button>
        ))}
        {at && !at.folders.length && <p class="empty">この中にフォルダーはありません。</p>}
        {at?.more && <p class="empty">多いため、一部だけを出しています。</p>}
      </div>
      {at?.path && (name === null ? <>
        {at.problem && <p class="lead">{at.problem}</p>}
        <div class="acts">{canCreate && <button class="sub" disabled={busy} onClick={() => setName('')}>ここに新しく作る</button>}<button class="go" disabled={busy || !!at.problem} onClick={() => run(() => onOpen(at.path))}>{actionLabel}</button></div>
      </> : (
        <form onSubmit={(e) => { e.preventDefault(); if (name.trim() && !busy) void make() }}>
          <input autofocus aria-label="新しいフォルダーの名前" placeholder="新しいフォルダーの名前" value={name} onInput={(e) => setName(e.currentTarget.value)} />
          <div class="acts"><button type="button" class="sub" disabled={busy} onClick={() => setName(null)}>やめる</button><button class="go" disabled={busy || !name.trim()}>作って開く</button></div>
        </form>
      ))}
    </Dialog>
  )
}
