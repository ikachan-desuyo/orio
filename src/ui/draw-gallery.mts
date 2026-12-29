import { fileImageMime } from '../file-images.mts'
import type { FileEntry } from '../shared.ts'

export const DRAW_THUMB_PAGE = 24

export interface DrawGalleryState {
  folder: string
  /** 全画像パス（新しい順） */
  images: string[]
  /** 現在の表示上限枚数 */
  limit: number
}

export interface DrawGalleryView {
  /** 表示中の画像パス（新しい順） */
  visible: string[]
  /** まだ表示していない残り枚数 */
  remaining: number
  /** 全件数 */
  total: number
}

function stem(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}

/** 拡張子を除いた名前で自然順の降順にし、同じ秒の連番（foo.png, foo-2.png, foo-10.png）も新しい順にする */
function compareNewestFirst(a: FileEntry, b: FileEntry): number {
  return stem(b.name).localeCompare(stem(a.name), 'ja', { numeric: true })
    || b.name.localeCompare(a.name, 'ja', { numeric: true })
}

/** フォルダー一覧から表示できる画像だけを抽出し、新しい順のパス一覧を返す */
export function collectDrawImages(entries: readonly FileEntry[]): string[] {
  return entries
    .filter((entry) => !entry.dir && !!fileImageMime(entry.name))
    .sort(compareNewestFirst)
    .map((entry) => entry.path)
}

export function createDrawGallery(folder: string, pageSize = DRAW_THUMB_PAGE): DrawGalleryState {
  return { folder, images: [], limit: pageSize }
}

/** フォルダーを切り替えたときだけ表示枚数と一覧を初期化する */
export function switchDrawFolder(state: DrawGalleryState, folder: string, pageSize = DRAW_THUMB_PAGE): DrawGalleryState {
  return state.folder === folder ? state : createDrawGallery(folder, pageSize)
}

/** 画像一覧を更新する。同じフォルダーなら開いている表示枚数を保つ */
export function updateDrawImages(state: DrawGalleryState, folder: string, entries: readonly FileEntry[], pageSize = DRAW_THUMB_PAGE): DrawGalleryState {
  const images = collectDrawImages(entries)
  const limit = state.folder === folder ? state.limit : pageSize
  return { folder, images, limit }
}

/** 表示枚数を 1 ページ分増やす。すでに全件表示済みなら変えない */
export function showMoreDrawImages(state: DrawGalleryState, pageSize = DRAW_THUMB_PAGE): DrawGalleryState {
  if (state.limit >= state.images.length) return state
  return { ...state, limit: state.limit + pageSize }
}

export function drawGalleryView(state: DrawGalleryState): DrawGalleryView {
  const total = state.images.length
  const visible = state.images.slice(0, state.limit)
  return { visible, remaining: Math.max(0, total - visible.length), total }
}
