import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// APIキーがあると、契約の利用枠ではなく従量課金になるため、各サービスのツールには渡さない
const REMOVED = new Set([
  'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'GEMINI_API_KEY',
  'GOOGLE_API_KEY', 'MODEL_API_KEY', 'META_API_KEY', 'VENICE_API_KEY', 'VENICE_INFERENCE_KEY',
  // 確認をすべて省く指定。Orioの許可の確認を通らなくなるので渡さない
  'COPILOT_ALLOW_ALL',
  'PYTHONPATH', 'ELECTRON_RUN_AS_NODE', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT',
])

export function childEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !REMOVED.has(key.toUpperCase())) env[key] = value
  }
  return { ...env, ...extra }
}

const NPM_PLACES: Record<string, string[]> = {
  claude: ['@anthropic-ai/claude-code/bin/claude.exe'],
  codex: [
    '@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe',
    '@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe',
  ],
}

export type ToolName = 'claude' | 'codex' | 'gemini' | 'copilot' | 'muse' | 'gh' | 'git'

/** 公式ツールの本体（exe）を探す。npmが作る .cmd は、終了や日本語の扱いが不安定なので使わない */
export function findTool(name: ToolName): string | null {
  const roaming = process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming')
  const local = process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local')
  // Geminiは、GoogleのAntigravity CLI（agy）から使う
  const program = name === 'gemini' ? 'agy' : name
  const folders = [
    ...(process.env.PATH ?? process.env.Path ?? '').split(path.delimiter),
    path.join(roaming, 'fnm', 'aliases', 'default'),
    path.join(roaming, 'npm'),
    path.join(os.homedir(), '.local', 'bin'),
    path.join(local, 'agy', 'bin'),
    path.join(local, 'GitHubCopilotCLI'),
    path.join(local, 'Microsoft', 'WinGet', 'Links'),
    path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'GitHub CLI'),
    path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'cmd'),
  ]
  for (const folder of folders) {
    // VS Code の copilot-shim は、本体が無いと入れようとするので使わない
    if (!folder || /copilot-shim/i.test(folder)) continue
    const files = [path.join(folder, `${program}.exe`), ...(NPM_PLACES[name] ?? []).map((x) => path.join(folder, 'node_modules', x))]
    const found = files.find((file) => fs.existsSync(file))
    if (found) return found
  }
  return null
}
