/** PCは20秒ごとに ping を送る。2回分届かなければ、つながっていないとみなす */
export const STALE_MS = 45_000

/** EventSource.readyState の値（Nodeのテストでも使えるよう、数で持つ） */
const CLOSED = 2

/**
 * スマホの画面に戻ったとき、つなぎ直すか。
 * つながったままなら何もしない（つなぎ直すと、開いている会話を丸ごと読み直すことになり、ほかの読み込みと回線を取り合う）。
 * 閉じている、または長く何も届いていない（裏にいる間に切られたのに、まだ気づいていない）ときだけ、つなぎ直す。
 */
export function shouldReconnect(readyState: number | undefined, lastSeen: number, now: number): boolean {
  if (readyState === undefined || readyState === CLOSED) return true
  return now - lastSeen > STALE_MS
}
