import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// APIキーがあると、契約の利用枠ではなく従量課金になるため、各サービスのツールには渡さない
const REMOVED = new Set([
  'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'GEMINI_API_KEY',
  'GOOGLE_API_KEY', 'MODEL_API_KEY', 'META_API_KEY', 'VENICE_API_KEY', 'VENICE_INFERENCE_KEY',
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

/** 公式ツールの本体（exe）を探す。npmが作る .cmd は、終了や日本語の扱いが不安定なので使わない */
export function findTool(name: 'claude' | 'codex' | 'gemini'): string | null {
  const roaming = process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming')
  // Geminiは、GoogleのAntigravity CLI（agy）から使う
  const program = name === 'gemini' ? 'agy' : name
  const folders = [
    ...(process.env.PATH ?? process.env.Path ?? '').split(path.delimiter),
    path.join(roaming, 'fnm', 'aliases', 'default'),
    path.join(roaming, 'npm'),
    path.join(os.homedir(), '.local', 'bin'),
    path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'agy', 'bin'),
  ]
  for (const folder of folders) {
    if (!folder) continue
    const files = [path.join(folder, `${program}.exe`), ...(NPM_PLACES[name] ?? []).map((x) => path.join(folder, 'node_modules', x))]
    const found = files.find((file) => fs.existsSync(file))
    if (found) return found
  }
  return null
}
