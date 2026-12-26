/** 保存していない編集。閉じても、Orioを終了しても残るように、この画面の記憶に置く */
export interface Draft { text: string; stamp: string }
const key = (folder: string, path: string) => `draft:${folder}|${path}`
export const getDraft = (folder: string, path: string): Draft | null => {
  try { return JSON.parse(localStorage.getItem(key(folder, path)) ?? 'null') } catch { return null }
}
export const hasDraft = (folder: string, path: string) => localStorage.getItem(key(folder, path)) !== null
export const setDraft = (folder: string, path: string, draft: Draft | null) => {
  if (draft) localStorage.setItem(key(folder, path), JSON.stringify(draft))
  else localStorage.removeItem(key(folder, path))
}
/** 名前を変えた、または消したファイルに合わせる。フォルダーなら中のファイルもまとめて行う */
export function moveDrafts(folder: string, from: string, to: string | null) {
  for (const name of Object.keys(localStorage)) {
    const start = key(folder, from)
    if (name !== start && !name.startsWith(`${start}/`)) continue
    if (to !== null) localStorage.setItem(key(folder, to) + name.slice(start.length), localStorage.getItem(name)!)
    localStorage.removeItem(name)
  }
}
