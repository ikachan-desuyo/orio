import type { HubEvent, SessionMeta } from '../shared.ts'

/**
 * 今開いているフォルダーのファイルが変わったかもしれない知らせか。
 * ほかのフォルダーのタスクで道具が終わるたびに git status を呼ぶと、スマホでは通信が増えて、会話の読み込みと回線を取り合う。
 * フォルダーが分からないタスクは、念のため変わったものとみなす。
 */
export function touchesFolder(event: HubEvent, folder: string, sessions: readonly SessionMeta[] | undefined): boolean {
  if (!folder) return false
  if (event.type === 'session') return event.meta.folder === folder
  if (event.type === 'item') {
    const meta = sessions?.find((x) => x.id === event.session)
    return !meta || meta.folder === folder
  }
  return false
}
