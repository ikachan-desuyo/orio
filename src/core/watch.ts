import fs from 'node:fs'
import path from 'node:path'

/** 画面に出る内容に関わらない変化。Gitの中身の置き場と、書き込み中の印、入れた部品 */
export function isNoise(name: string): boolean {
  const parts = name.split(/[\\/]/), git = parts.indexOf('.git')
  return parts.includes('node_modules') || (git >= 0 && (parts[git + 1] === undefined || parts[git + 1] === 'objects' || name.endsWith('.lock')))
}

/**
 * フォルダーの中と、Gitの記録（コミット、ブランチ）の変化を知らせる。
 * Orioの外でコミットしたときも、開いたままの画面を新しくするため
 */
export function watchFolder(folder: string, gitDir: string, changed: () => void): () => void {
  const watchers: fs.FSWatcher[] = []
  let timer: NodeJS.Timeout | undefined
  // 続けて変わる間も、1秒に1回までにする
  const soon = () => { timer ??= setTimeout(() => { timer = undefined; changed() }, 1000) }
  const add = (place: string, recursive: boolean, noise: (name: string) => boolean) => {
    try {
      const watcher = fs.watch(place, { recursive, persistent: false }, (_, name) => { if (name === null || !noise(name)) soon() })
      // フォルダーが消えたときなど。見張れなくても、画面に戻ったときの読み直しは働く
      watcher.on('error', () => watcher.close())
      watchers.push(watcher)
    } catch {}
  }
  add(folder, true, isNoise)
  const relative = path.relative(folder, gitDir)
  // 開いたのがリポジトリの途中のフォルダーのとき
  if (gitDir && (relative.startsWith('..') || path.isAbsolute(relative))) add(gitDir, true, (name) => isNoise(`.git/${name}`))
  return () => { clearTimeout(timer); for (const x of watchers) x.close() }
}
