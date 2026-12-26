import { build } from 'esbuild'
import fs from 'node:fs'

fs.rmSync('dist', { recursive: true, force: true })
const node = { bundle: true, platform: 'node', target: 'node24', logLevel: 'warning' }
await Promise.all([
  // Agent SDK は自分のファイルの場所を調べるので、まとめずにそのまま読み込む
  build({ ...node, entryPoints: ['src/main.ts'], outfile: 'dist/main.cjs', format: 'cjs', external: ['electron', '@anthropic-ai/claude-agent-sdk', 'node-pty'] }),
  build({ ...node, entryPoints: ['src/preload.ts'], outfile: 'dist/preload.cjs', format: 'cjs', external: ['electron'] }),
  build({ ...node, entryPoints: ['src/core/index.ts'], outfile: 'dist/core.mjs', format: 'esm', external: ['@anthropic-ai/claude-agent-sdk', 'web-push'] }),
  build({ bundle: true, platform: 'browser', target: ['chrome140', 'safari17'], logLevel: 'warning', jsx: 'automatic', jsxImportSource: 'preact', entryPoints: ['src/ui/app.tsx'], outdir: 'dist/ui', format: 'esm', splitting: true, minify: true }),
])
for (const name of ['index.html', 'style.css', 'logo.svg', 'app.webmanifest', 'sw.js']) fs.copyFileSync(`src/ui/${name}`, `dist/ui/${name}`)
fs.copyFileSync('node_modules/@xterm/xterm/css/xterm.css', 'dist/ui/xterm.css')
fs.copyFileSync('src/icon.png', 'dist/icon.png')
fs.copyFileSync('src/icon.png', 'dist/ui/icon.png')
