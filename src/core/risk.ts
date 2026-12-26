import path from 'node:path'
import type { Risk } from '../shared.ts'

export function isInside(folder: string, target: string): boolean {
  const relative = path.relative(path.resolve(folder), path.resolve(folder, target))
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))
}

const DESTRUCTIVE = new RegExp([
  String.raw`(^|[\s;&|("'{])(rm|del|erase|rmdir|rd|ri|remove-item|clear-content|format(?=(\.com)?\s+[a-z]:)|diskpart|shred|truncate)(\.exe)?(?=[\s;"']|$)`,
  String.raw`\bgit\s+(-\S+\s+)*(clean|reset\s+--hard|checkout\s+(--|\.)|restore|branch\s+-D|push\s+.*(--force|-f\b))`,
  String.raw`\.(delete|unlink|rmtree|rmSync|unlinkSync)\(|::delete\(`,
].join('|'), 'i')

// C:\… や /c/…、~/、..\ の形。URLの一部は拾わない
const PATHS = /"([a-z]:[\\/][^"]*)"|'([a-z]:[\\/][^']*)'|(?<![\w/])([a-z]:[\\/][^\s"'|<>;,)]*)|(?<![\w:/.~])\/([a-z])\/([^\s"'|<>;,)]*)|(?<![\w./\\])((?:\.\.|~)(?:[\\/][^\s"'|<>;,)]*)?)(?=[\s"'|<>;,)]|$)|((?:\$HOME|\$env:\w+|%\w+%)[\\/][^\s"'|<>;,)]*)/gi

/**
 * コマンドの文面から、注意して見てもらう点を探す。
 * 見落としはありうるので、目立たせるためだけに使い、許可を省く理由には使わない。
 */
export function commandRisk(folder: string, command: string, cwd = folder): Risk {
  const outside = new Set<string>()
  if (!isInside(folder, cwd)) outside.add(cwd)
  // 実行するシェル自体の場所は、触れる対象ではない
  const body = command.replace(/^\s*"?[a-z]:[\\/][^"]*?(powershell|pwsh|cmd|bash)(\.exe)?"?\s/i, '')
  for (const m of body.matchAll(PATHS)) {
    const vague = m[7]
    const found = m[1] ?? m[2] ?? m[3] ?? (m[4] ? `${m[4]}:/${m[5]}` : m[6])
    if (vague) outside.add(vague)
    else if (found && (found.startsWith('~') || !isInside(folder, path.resolve(cwd, found)))) outside.add(found)
  }
  return { outside: [...outside], destructive: DESTRUCTIVE.test(body) }
}

export function fileRisk(folder: string, files: string[], destructive = false): Risk {
  return { outside: files.filter((file) => !isInside(folder, file)), destructive }
}
