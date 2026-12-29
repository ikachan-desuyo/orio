import { useEffect, useState } from 'preact/hooks'
import type { ChangedFile, Changes, CommitFile, DiffScope, GitAction, GitDoing } from '../shared.ts'
import { hub, phone } from './api.ts'
import type { FormSpec, MenuItem, OpenMenu } from './menu.tsx'
import { Icon } from './parts.tsx'
import { byPlace, ChangeRow } from './viewer.tsx'

const DOING: Record<Exclude<GitDoing, ''>, string> = {
  merge: '合流（merge）',
  rebase: '付け替え（rebase）',
  'cherry-pick': 'コミットの取り込み（cherry-pick）',
  revert: '打ち消し（revert）',
}

/** タブを切り替えても書きかけのコミットメッセージが消えないように、フォルダーごとに覚えておく */
const drafts = new Map<string, string>()

function remoteOf(upstream: string, remotes: string[]): string {
  const matched = remotes.filter((r) => upstream.startsWith(`${r}/`)).sort((a, b) => b.length - a.length)[0]
  return matched ?? (remotes.includes('origin') ? 'origin' : remotes[0] ?? '')
}

export function ChangesPane({
  folder, data, active, onOpen, onRefresh, onHistory, onMenu, onForm, onNote,
}: {
  folder: string
  data: Changes | null
  active: { path: string; scope?: DiffScope } | null
  onOpen(file: ChangedFile, scope: DiffScope): void
  onRefresh(): void
  onHistory(): void
  onMenu: OpenMenu
  onForm(form: FormSpec): void
  onNote(text: string): void
}) {
  const [message, setMessage] = useState(() => drafts.get(folder) ?? '')
  const [busy, setBusy] = useState(false)
  const [openConflict, setOpenConflict] = useState(true)
  const [openStaged, setOpenStaged] = useState(true)
  const [openUnstaged, setOpenUnstaged] = useState(true)

  useEffect(() => { setMessage(drafts.get(folder) ?? '') }, [folder])
  const updateMessage = (next: string) => {
    setMessage(next)
    if (next) drafts.set(folder, next)
    else drafts.delete(folder)
  }

  const run = async (action: GitAction, doneText = ''): Promise<boolean> => {
    if (busy) return false
    setBusy(true)
    try {
      const { note } = await hub.git(folder, action)
      if (note) onNote(note)
      else if (doneText) onNote(doneText)
      return true
    } catch (error) {
      onNote(error instanceof Error ? error.message : String(error))
      return false
    } finally {
      setBusy(false)
      onRefresh()
    }
  }

  /** Form ダイアログ内から呼ぶ用。失敗はダイアログに表示させるため例外をそのまま投げる */
  const runThrow = async (action: GitAction, doneText = '') => {
    setBusy(true)
    try {
      const { note } = await hub.git(folder, action)
      if (note) onNote(note)
      else if (doneText) onNote(doneText)
    } finally {
      setBusy(false)
      onRefresh()
    }
  }

  if (!data) return null
  const isRepo = !/Gitで管理されていない|Gitが見つかりません/.test(data.note)
  if (!isRepo) return <div class="scroll"><p class="empty">{data.note}</p></div>

  const staged = byPlace(data.staged)
  const unstaged = byPlace(data.unstaged)
  const conflict = byPlace(data.conflict)
  const totalChanges = staged.length + unstaged.length + conflict.length
  const branchLabel = data.branch || (data.head ? `HEAD (${data.head})` : '初回コミット前')
  const defaultRemote = remoteOf(data.upstream, data.remotes)

  const pickRemoteField = () => ({
    id: 'remote',
    type: 'select' as const,
    label: '送り先',
    value: defaultRemote,
    options: data.remotes.map((r): [string, string] => [r, r]),
  })

  const openPushDialog = (withForce = true) => {
    if (!data.branch || !data.remotes.length) return
    onForm({
      title: `「${data.branch}」をプッシュしますか？`,
      lead: data.upstream ? `上流ブランチ（${data.upstream}）へプッシュします。` : 'リモートへブランチを公開し、上流として設定します。',
      fields: [
        pickRemoteField(),
        ...(withForce ? [{ id: 'force', type: 'check' as const, label: '強制する（リモートの履歴を置き換える。ほかの人の新しいコミットがあれば止まります）', value: false }] : []),
      ],
      go: 'プッシュ',
      run: (v) => runThrow({ do: 'push', name: data.branch, remote: v.remote, force: !!v.force }, 'プッシュしました。'),
    })
  }

  const pushNow = () => {
    if (!data.branch || !data.remotes.length || !data.head) return
    if (data.upstream || data.remotes.length === 1) {
      void run({ do: 'push', name: data.branch, remote: defaultRemote, force: false }, 'プッシュしました。')
    } else {
      openPushDialog(false)
    }
  }

  const syncNow = () => {
    if (!data.branch) return
    if (data.upstream) {
      void run({ do: 'sync' }, '同期しました。')
      return
    }
    if (!data.remotes.length || !data.head) return
    if (data.remotes.length === 1) {
      void run({ do: 'sync', remote: data.remotes[0] }, 'プッシュして上流を設定しました。')
    } else {
      onForm({
        title: `「${data.branch}」をリモートに公開しますか？`,
        lead: '上流ブランチが未設定のため、選んだリモートへ初回プッシュします。',
        fields: [pickRemoteField()],
        go: '公開してプッシュ',
        run: (v) => runThrow({ do: 'sync', remote: v.remote }, 'プッシュして上流を設定しました。'),
      })
    }
  }

  const openStashDialog = () => {
    onForm({
      title: '変更を退避する',
      lead: 'コミットしていない変更をしまい、最後のコミットの状態に戻します。履歴からいつでも取り出せます。',
      fields: [
        { id: 'message', type: 'text', label: 'メモ（なくてもよい）', optional: true },
        { id: 'untracked', type: 'check', label: '新しいファイルも含める', value: true },
      ],
      go: '退避する',
      run: (v) => runThrow({ do: 'stash', message: v.message, untracked: v.untracked }, '変更を退避しました。'),
    })
  }

  const confirmDiscardOne = (file: CommitFile) => {
    if (file.untracked) {
      onForm({
        title: '新しいファイルを削除しますか？',
        lead: `未追跡ファイル「${file.path}」を削除します。`,
        warn: '削除したファイルは元に戻せません（ごみ箱には入りません）。',
        go: '削除する',
        run: () => runThrow({ do: 'discard', paths: [file.path] }, 'ファイルを削除しました。'),
      })
      return
    }
    onForm({
      title: '変更を破棄しますか？',
      lead: `「${file.path}」の未ステージの変更を元に戻します。`,
      warn: '破棄した変更は元に戻せません。迷うときは「退避（stash）」を使ってください。',
      go: '破棄する',
      run: () => runThrow({ do: 'discard', paths: [file.path] }, '変更を破棄しました。'),
    })
  }

  const confirmDiscardAll = () => {
    const untrackedCount = unstaged.filter((f) => f.untracked).length
    const lines = [`「変更」にある ${unstaged.length} 個のファイルの変更を元に戻します。`]
    if (untrackedCount) lines.push(`未追跡の新しいファイル ${untrackedCount} 個も削除されます。`)
    if (staged.length) lines.push('ステージ済みの変更はそのまま残ります。')
    onForm({
      title: '未ステージの変更をすべて破棄しますか？',
      lead: lines.join('\n'),
      warn: untrackedCount
        ? '破棄した変更と削除された未追跡ファイルは元に戻せません（ごみ箱には入りません）。迷うときは「退避（stash）」を使ってください。'
        : '破棄した変更は元に戻せません。迷うときは「退避（stash）」を使ってください。',
      go: 'すべて破棄',
      run: () => runThrow({ do: 'discard', paths: 'all' }, '未ステージの変更をすべて破棄しました。'),
    })
  }

  const stageAllOnCommit = staged.length === 0 && unstaged.length > 0
  const canCommit = !busy && !data.doing && conflict.length === 0 && !!message.trim() && (staged.length > 0 || unstaged.length > 0)
  const commit = async () => {
    if (!canCommit) return
    const ok = await run({ do: 'commit', message, stageAll: stageAllOnCommit }, 'コミットしました。')
    if (ok) updateMessage('')
  }

  const canPull = !busy && !data.doing && !!data.upstream
  const canPush = !busy && !data.doing && !!data.branch && !!data.remotes.length && !!data.head
  const canSync = !busy && !data.doing && !!data.branch && (!!data.upstream || (!!data.remotes.length && !!data.head))
  const canFetch = !busy && !!data.remotes.length
  const canStash = !busy && !data.doing && totalChanges > 0 && !!data.head

  const moreItems = (): MenuItem[] => [
    { label: 'リモートの新しい状態を取り寄せる（fetch）', off: !canFetch, run: () => { void run({ do: 'fetch' }, 'リモートの状態を取り寄せました。') } },
    { label: '取り込む（pull）', off: !canPull, run: () => { void run({ do: 'pull', name: data.upstream }, '取り込みました。') } },
    { label: 'プッシュ（詳細・強制）…', off: !canPush, run: () => openPushDialog(true) },
    null,
    { label: '変更を退避する（stash）…', off: !canStash, run: openStashDialog },
    null,
    { label: 'コミットの履歴を開く', run: onHistory },
  ]

  const isActive = (path: string, scope: DiffScope) =>
    active?.path === path && (active.scope === scope || (!active.scope && scope === 'unstaged'))

  return (
    <div class="sc" aria-busy={busy}>
      <div class="sc-head">
        <div class="sc-status" title={data.upstream ? `${branchLabel}（上流: ${data.upstream}）` : branchLabel}>
          <Icon name="history" />
          <span class="sc-branch">{branchLabel}</span>
          {(data.ahead > 0 || data.behind > 0) && (
            <span class="sc-sync-count" aria-label={`未プッシュ ${data.ahead} 件、未取り込み ${data.behind} 件`}>
              {data.ahead > 0 && `↑${data.ahead}`}
              {data.ahead > 0 && data.behind > 0 && ' '}
              {data.behind > 0 && `↓${data.behind}`}
            </span>
          )}
          {!phone && (
            <div class="sc-head-btns">
              <button class="icon" title="読み込み直す" aria-label="変更を読み込み直す" disabled={busy} onClick={onRefresh}><Icon name="reload" /></button>
              <button class="icon" title="その他のGit操作" aria-label="その他のGit操作" disabled={busy} onClick={(e) => onMenu(e, moreItems())}><Icon name="more" /></button>
            </div>
          )}
        </div>
        {!phone && (
          <div class="sc-bar" role="toolbar" aria-label="Git操作">
            <button class="icon" disabled={!canSync}
              title={data.upstream ? `同期（${data.upstream} を取り込んでプッシュ${data.behind || data.ahead ? ` / ↓${data.behind} ↑${data.ahead}` : ''}）` : data.remotes.length ? 'ブランチをリモートへ初回プッシュ' : 'リモートが設定されていません'}
              aria-label="同期" onClick={syncNow}><Icon name="sync" /></button>
            <button class="icon" disabled={!canPull}
              title={data.upstream ? `${data.upstream} を取り込む（pull）` : '上流ブランチが設定されていません'}
              aria-label="取り込む" onClick={() => { void run({ do: 'pull', name: data.upstream }, '取り込みました。') }}><Icon name="download" /></button>
            <button class="icon" disabled={!canPush}
              title={data.branch ? (data.remotes.length ? `「${data.branch}」をプッシュ` : 'リモートが設定されていません') : 'ブランチに切り替えてからプッシュしてください'}
              aria-label="プッシュ" onClick={pushNow}><Icon name="upload" /></button>
            <button class="icon" disabled={!canFetch}
              title={data.remotes.length ? 'リモートの新しい状態を取り寄せる（fetch）' : 'リモートが設定されていません'}
              aria-label="取り寄せ" onClick={() => { void run({ do: 'fetch' }, 'リモートの状態を取り寄せました。') }}><Icon name="cloudDown" /></button>
            <button class="icon" disabled={!canStash}
              title={canStash ? '変更を退避する（stash）' : '退避できる変更がありません'}
              aria-label="変更を退避" onClick={openStashDialog}><Icon name="stash" /></button>
          </div>
        )}
      </div>

      {data.doing && (
        <div class="warn sc-doing">
          <b>{DOING[data.doing]}が途中で止まっています</b>
          <span>{conflict.length ? `${conflict.length}個のファイルで変更が重なっています。直して保存してから「続ける」を押してください。` : '内容を確かめてから「続ける」を押してください。'}</span>
          {!phone && (
            <div class="sc-doing-acts">
              <button class="sub" disabled={busy} onClick={() => { void run({ do: 'continue' }, '操作を完了しました。') }}>続ける</button>
              <button class="sub" disabled={busy} onClick={() => { void run({ do: 'abort' }, '操作を取りやめました。') }}>取りやめる</button>
            </div>
          )}
        </div>
      )}

      {!phone && (
        <div class="sc-commit">
          <textarea
            rows={2}
            aria-label="コミットメッセージ"
            placeholder="コミットメッセージ（Ctrl+Enter）"
            value={message}
            disabled={busy}
            onInput={(e) => updateMessage(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing && e.keyCode !== 229) {
                e.preventDefault()
                void commit()
              }
            }}
          />
          <button
            class="go sc-commit-btn"
            disabled={!canCommit}
            title={
              conflict.length > 0 ? '変更の重なりを解消してください'
                : data.doing ? '途中で止まっている操作を完了または取りやめてください'
                  : !message.trim() ? 'コミットメッセージを入力してください'
                    : stageAllOnCommit ? '未ステージの変更をすべてステージしてコミットします（Ctrl+Enter）'
                      : 'ステージ済みの変更をコミットします（Ctrl+Enter）'
            }
            onClick={() => { void commit() }}
          >
            {busy ? '実行しています…' : stageAllOnCommit ? 'すべてステージしてコミット' : staged.length > 0 ? `コミット（${staged.length}）` : 'コミット'}
          </button>
        </div>
      )}

      <div class="scroll sc-list">
        {conflict.length > 0 && (
          <section class="sc-sec">
            <div class="sc-sec-head conflict">
              <button class="sc-sec-toggle" aria-expanded={openConflict} onClick={() => setOpenConflict(!openConflict)}>
                <Icon name="next" /><span>変更の重なり</span><span class="num">{conflict.length}</span>
              </button>
            </div>
            {openConflict && conflict.map((file) => (
              <div key={`c:${file.path}`} class="sc-row">
                <ChangeRow file={file} place active={isActive(file.path, 'head')} onOpen={(f) => onOpen(f, 'head')} />
                {!phone && (
                  <div class="sc-row-acts">
                    <button class="icon" title="ステージ" aria-label={`${file.path} をステージ`} disabled={busy} onClick={() => { void run({ do: 'stage', paths: [file.path] }) }}><Icon name="plus" /></button>
                  </div>
                )}
              </div>
            ))}
          </section>
        )}

        {staged.length > 0 && (
          <section class="sc-sec">
            <div class="sc-sec-head">
              <button class="sc-sec-toggle" aria-expanded={openStaged} onClick={() => setOpenStaged(!openStaged)}>
                <Icon name="next" /><span>ステージ済みの変更</span><span class="num">{staged.length}</span>
              </button>
              {!phone && (
                <div class="sc-sec-acts">
                  <button class="icon" title="すべて戻す（アンステージ）" aria-label="すべて戻す" disabled={busy} onClick={() => { void run({ do: 'unstage', paths: 'all' }) }}><Icon name="minus" /></button>
                </div>
              )}
            </div>
            {openStaged && staged.map((file) => (
              <div key={`s:${file.path}`} class="sc-row">
                <ChangeRow file={file} place active={isActive(file.path, 'staged')} onOpen={(f) => onOpen(f, 'staged')} />
                {!phone && (
                  <div class="sc-row-acts">
                    <button class="icon" title="戻す（アンステージ）" aria-label={`${file.path} を戻す`} disabled={busy} onClick={() => { void run({ do: 'unstage', paths: file.from ? [file.path, file.from] : [file.path] }) }}><Icon name="minus" /></button>
                  </div>
                )}
              </div>
            ))}
          </section>
        )}

        {unstaged.length > 0 && (
          <section class="sc-sec">
            <div class="sc-sec-head">
              <button class="sc-sec-toggle" aria-expanded={openUnstaged} onClick={() => setOpenUnstaged(!openUnstaged)}>
                <Icon name="next" /><span>変更</span><span class="num">{unstaged.length}</span>
              </button>
              {!phone && (
                <div class="sc-sec-acts">
                  <button class="icon" title="すべて破棄" aria-label="未ステージの変更をすべて破棄" disabled={busy} onClick={confirmDiscardAll}><Icon name="undo" /></button>
                  <button class="icon" title="すべてステージ" aria-label="すべてステージ" disabled={busy} onClick={() => { void run({ do: 'stage', paths: 'all' }) }}><Icon name="plus" /></button>
                </div>
              )}
            </div>
            {openUnstaged && unstaged.map((file) => (
              <div key={`u:${file.path}`} class="sc-row">
                <ChangeRow file={file} place active={isActive(file.path, 'unstaged')} onOpen={(f) => onOpen(f, 'unstaged')} />
                {!phone && (
                  <div class="sc-row-acts">
                    <button class="icon" title={file.untracked ? 'ファイルを削除' : '変更を破棄'} aria-label={`${file.path} の変更を破棄`} disabled={busy} onClick={() => confirmDiscardOne(file)}><Icon name="undo" /></button>
                    <button class="icon" title="ステージ" aria-label={`${file.path} をステージ`} disabled={busy} onClick={() => { void run({ do: 'stage', paths: [file.path] }) }}><Icon name="plus" /></button>
                  </div>
                )}
              </div>
            ))}
          </section>
        )}

        {data.note ? <p class="empty">{data.note}</p> : totalChanges === 0 && <p class="empty">最後のコミットからの変更はありません。</p>}
      </div>
    </div>
  )
}
