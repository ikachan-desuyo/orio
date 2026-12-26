import type { Commit, CommitRef, GitAction, GitTarget } from '../shared.ts'
import type { FormSpec, MenuItem } from './menu.tsx'

export interface GitTools {
  /** 今いるブランチ。ブランチの上にいなければ空 */
  branch: string
  remotes: string[]
  run(action: GitAction): Promise<unknown>
  /** 確かめずにすぐ行う。失敗は画面の下に出す */
  now(action: GitAction): void
  ask(form: FormSpec): void
  copy(text: string): void
}

const short = (hash: string) => hash.slice(0, 8)
const here = (t: GitTools) => (t.branch ? `今のブランチ「${t.branch}」` : '今いる場所')
const pickRemote = (t: GitTools) => ({ id: 'remote', type: 'select' as const, label: '送り先', value: t.remotes.includes('origin') ? 'origin' : t.remotes[0] ?? '', options: t.remotes.map((x): [string, string] => [x, x]) })

const merge = (t: GitTools, target: GitTarget, label: string): MenuItem => ({
  label: '今のブランチに合流する（merge）…',
  run: () => t.ask({ title: `「${label}」を合流しますか？`, lead: `${here(t)}に、「${label}」の変更を取り込みます。`, fields: [{ id: 'noFf', type: 'check', label: '早送りできるときも、合流のコミットを作る', value: true }], go: '合流する', run: (v) => t.run({ do: 'merge', target, noFf: v.noFf }) }),
})
const rebase = (t: GitTools, target: GitTarget, label: string): MenuItem => ({
  label: '今のブランチをここに付け替える（rebase）…',
  run: () => t.ask({ title: `「${label}」の上に付け替えますか？`, lead: `${here(t)}のコミットを、「${label}」の上に作り直します。`, warn: 'コミットの番号が変わります。すでにプッシュしたブランチでは、強制プッシュが必要になります。', go: '付け替える', run: () => t.run({ do: 'rebase', target }) }),
})
const newBranch = (t: GitTools, hash: string): MenuItem => ({
  label: 'ブランチを作る…',
  run: () => t.ask({ title: 'ブランチを作る', lead: `${short(hash)} から始めます。`, fields: [{ id: 'name', type: 'text', label: 'ブランチの名前' }, { id: 'checkout', type: 'check', label: '作ったブランチに切り替える', value: true }], go: '作る', run: (v) => t.run({ do: 'branch', name: v.name.trim(), hash, checkout: v.checkout }) }),
})

export function commitMenu(c: Commit, t: GitTools): MenuItem[] {
  const hash = c.hash, target: GitTarget = { kind: 'commit', name: hash }, joined = c.parents.length > 1
  const lead = `${short(hash)}　${c.subject}`
  return [
    { label: 'タグを付ける…', run: () => t.ask({ title: 'タグを付ける', lead, fields: [{ id: 'name', type: 'text', label: 'タグの名前' }, { id: 'message', type: 'text', label: '説明（なくてもよい）', optional: true }], go: '付ける', run: (v) => t.run({ do: 'tag', name: v.name.trim(), hash, message: v.message }) }) },
    newBranch(t, hash),
    null,
    { label: 'チェックアウト…', run: () => t.ask({ title: 'このコミットをチェックアウトしますか？', lead, warn: 'ブランチの上ではない状態になります。ここから続けてコミットするなら、「ブランチを作る」を使ってください。', go: 'チェックアウト', run: () => t.run({ do: 'detach', hash }) }) },
    { label: 'このコミットを取り込む（cherry-pick）…', run: () => t.ask({ title: 'このコミットを取り込みますか？', lead: `${lead}\n${here(t)}に、同じ変更のコミットを作ります。${joined ? '合流のコミットなので、1つ目の親から見た変更を使います。' : ''}`, go: '取り込む', run: () => t.run({ do: 'cherryPick', hash }) }) },
    { label: 'このコミットを打ち消す（revert）…', run: () => t.ask({ title: 'このコミットを打ち消しますか？', lead: `${lead}\n${here(t)}に、逆の変更のコミットを作ります。履歴は消えません。${joined ? '合流のコミットなので、1つ目の親から見た変更を打ち消します。' : ''}`, go: '打ち消す', run: () => t.run({ do: 'revert', hash }) }) },
    { label: 'このコミットを取り除く（drop）…', off: joined || !c.parents.length, danger: true, run: () => t.ask({ title: 'このコミットを取り除きますか？', lead, warn: `${here(t)}の履歴から消し、後のコミットを作り直します。すでにプッシュしたコミットでは、強制プッシュが必要になります。`, go: '取り除く', run: () => t.run({ do: 'drop', hash }) }) },
    null,
    merge(t, target, short(hash)), rebase(t, target, short(hash)),
    { label: '今のブランチをここまで戻す（reset）…', danger: true, run: () => t.ask({ title: 'ここまで戻しますか？', lead: `${lead}\n${here(t)}の先頭を、このコミットに移します。`, fields: [{ id: 'mode', type: 'select', label: '今の変更の扱い', value: 'mixed', options: [['soft', '残す。コミットする準備ができた状態にする（soft）'], ['mixed', 'ファイルの変更は残す（mixed）'], ['hard', '捨てる。コミットしていない変更は元に戻せません（hard）']] }], go: '戻す', run: (v) => t.run({ do: 'reset', hash, mode: v.mode }) }) },
    null,
    { label: 'コミットの番号をコピー', run: () => t.copy(hash) },
    { label: 'コミットの件名をコピー', run: () => t.copy(c.subject) },
  ]
}

export function refMenu(ref: CommitRef, c: Commit, t: GitTools): MenuItem[] {
  const { name } = ref, copy: MenuItem = { label: '名前をコピー', run: () => t.copy(name) }
  if (ref.kind === 'branch') {
    const others: MenuItem[] = ref.current ? [] : [
      { label: 'チェックアウト', run: () => t.now({ do: 'checkout', name }) },
      merge(t, { kind: 'branch', name }, name), rebase(t, { kind: 'branch', name }, name), null,
    ]
    return [
      ...others,
      { label: 'プッシュ…', off: !t.remotes.length, run: () => t.ask({ title: `「${name}」をプッシュしますか？`, fields: [pickRemote(t), { id: 'force', type: 'check', label: '強制する（リモートの履歴を置き換える。ほかの人の新しいコミットがあれば止まります）' }], go: 'プッシュ', run: (v) => t.run({ do: 'push', name, remote: v.remote, force: v.force }) }) },
      { label: '名前を変える…', run: () => t.ask({ title: 'ブランチの名前を変える', fields: [{ id: 'to', type: 'text', label: '新しい名前', value: name }], go: '変える', run: (v) => t.run({ do: 'renameBranch', name, to: v.to.trim() }) }) },
      { label: '削除…', danger: true, off: ref.current, run: () => t.ask({ title: `ブランチ「${name}」を削除しますか？`, lead: '手元のブランチだけを消します。リモートのブランチは残ります。', fields: [{ id: 'force', type: 'check', label: '合流していなくても削除する（ここだけにあるコミットは見えなくなります）' }], go: '削除', run: (v) => t.run({ do: 'deleteBranch', name, force: v.force }) }) },
      null, copy,
    ]
  }
  if (ref.kind === 'remote') return [
    { label: 'チェックアウト…', run: () => t.ask({ title: `「${name}」をチェックアウト`, lead: '手元に、つながったブランチを作って切り替えます。', fields: [{ id: 'as', type: 'text', label: '手元のブランチの名前', value: name.slice(name.indexOf('/') + 1) }], go: 'チェックアウト', run: (v) => t.run({ do: 'checkoutRemote', name, as: v.as.trim() }) }) },
    { label: '今のブランチに取り込む（pull）…', run: () => t.ask({ title: `「${name}」を取り込みますか？`, lead: `リモートの新しい状態を取り寄せて、${here(t)}に合流します。`, go: '取り込む', run: () => t.run({ do: 'pull', name }) }) },
    merge(t, { kind: 'remote', name }, name), rebase(t, { kind: 'remote', name }, name), null,
    { label: 'リモートから削除…', danger: true, run: () => t.ask({ title: `リモートの「${name}」を削除しますか？`, warn: '同じリモートを使っているほかの人からも見えなくなります。', go: 'リモートから削除', run: () => t.run({ do: 'deleteRemoteBranch', name }) }) },
    null, copy,
  ]
  if (ref.kind === 'tag') return [
    { label: 'タグをプッシュ…', off: !t.remotes.length, run: () => t.ask({ title: `タグ「${name}」をプッシュしますか？`, fields: [pickRemote(t)], go: 'プッシュ', run: (v) => t.run({ do: 'pushTag', name, remote: v.remote }) }) },
    { label: 'タグを削除…', danger: true, run: () => t.ask({ title: `タグ「${name}」を削除しますか？`, lead: '手元のタグだけを消します。', go: '削除', run: () => t.run({ do: 'deleteTag', name }) }) },
    null, copy,
  ]
  if (ref.kind === 'stash') return [
    { label: '取り出す（残しておく）', run: () => t.now({ do: 'stashApply', hash: c.hash }) },
    { label: '取り出して消す（pop）', run: () => t.now({ do: 'stashPop', hash: c.hash }) },
    { label: 'ブランチにする…', run: () => t.ask({ title: '退避した変更をブランチにする', fields: [{ id: 'name', type: 'text', label: 'ブランチの名前' }], go: '作る', run: (v) => t.run({ do: 'stashBranch', hash: c.hash, name: v.name.trim() }) }) },
    { label: '消す…', danger: true, run: () => t.ask({ title: 'この退避を消しますか？', lead: c.subject, warn: '退避した変更は、元に戻せなくなります。', go: '消す', run: () => t.run({ do: 'stashDrop', hash: c.hash }) }) },
  ]
  return commitMenu(c, t)
}

export function workingMenu(head: string, t: GitTools): MenuItem[] {
  return [
    { label: '変更を退避する（stash）…', run: () => t.ask({ title: '変更を退避する', lead: 'コミットしていない変更をしまい、最後のコミットの状態に戻します。履歴からいつでも取り出せます。', fields: [{ id: 'message', type: 'text', label: 'メモ（なくてもよい）', optional: true }, { id: 'untracked', type: 'check', label: '新しいファイルも含める', value: true }], go: '退避する', run: (v) => t.run({ do: 'stash', message: v.message, untracked: v.untracked }) }) },
    { label: '変更を捨てる…', danger: true, run: () => t.ask({ title: 'コミットしていない変更を捨てますか？', lead: '最後のコミットの状態に戻します。まだGitに加えていない新しいファイルは残ります。', warn: '捨てた変更は元に戻せません。迷うときは「退避する」を使ってください。', go: '捨てる', run: () => t.run({ do: 'reset', hash: head, mode: 'hard' }) }) },
  ]
}
