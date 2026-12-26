import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findTerminalLinks } from '../src/ui/terminal-links.mts'

const folder = String.raw`C:\work\orio`
const targets = (text) => findTerminalLinks(text, folder).map((x) => [x.text, x.target])

test('URL を見つけ、後ろの句読点や対になっていない閉じかっこを外す', () => {
  assert.deepEqual(targets('see https://example.com/a?b=1.'), [['https://example.com/a?b=1', { kind: 'url', url: 'https://example.com/a?b=1' }]])
  assert.deepEqual(targets('(http://example.com/x)'), [['http://example.com/x', { kind: 'url', url: 'http://example.com/x' }]])
  assert.deepEqual(targets('https://en.wikipedia.org/wiki/A_(b)'), [['https://en.wikipedia.org/wiki/A_(b)', { kind: 'url', url: 'https://en.wikipedia.org/wiki/A_(b)' }]])
  assert.deepEqual(targets('開く：https://example.com/。'), [['https://example.com/', { kind: 'url', url: 'https://example.com/' }]])
  const [link] = findTerminalLinks('x https://a.test/y z', folder)
  assert.equal(link.start, 2)
  assert.equal(link.end, 18)
})

test('危険なスキームや URL の中の文字はファイルとしても開かない', () => {
  assert.deepEqual(targets('javascript:alert(1) file:///C:/work/orio/a.ts vscode://x/y.ts'), [])
  assert.deepEqual(targets('https://example.com/src/main.ts'), [['https://example.com/src/main.ts', { kind: 'url', url: 'https://example.com/src/main.ts' }]])
})

test('相対パスと Windows の絶対パスを作業フォルダー内のファイルにする', () => {
  assert.deepEqual(targets('error in src/ui/app.tsx'), [['src/ui/app.tsx', { kind: 'file', path: 'src/ui/app.tsx' }]])
  assert.deepEqual(targets('./README.md.'), [['./README.md', { kind: 'file', path: 'README.md' }]])
  assert.deepEqual(targets(String.raw`at C:\work\orio\src\main.ts:12`), [[String.raw`C:\work\orio\src\main.ts:12`, { kind: 'file', path: 'src/main.ts', line: 12 }]])
  assert.deepEqual(targets(String.raw`c:\WORK\Orio\src\main.ts`), [[String.raw`c:\WORK\Orio\src\main.ts`, { kind: 'file', path: 'src/main.ts' }]])
  assert.deepEqual(targets(String.raw`src\core\hub.ts`), [[String.raw`src\core\hub.ts`, { kind: 'file', path: 'src/core/hub.ts' }]])
  assert.deepEqual(targets('package.json を見る'), [['package.json', { kind: 'file', path: 'package.json' }]])
})

test('行と列の番号を読む', () => {
  assert.deepEqual(targets('src/a.ts:42'), [['src/a.ts:42', { kind: 'file', path: 'src/a.ts', line: 42 }]])
  assert.deepEqual(targets('src/a.ts:42:10: error'), [['src/a.ts:42:10', { kind: 'file', path: 'src/a.ts', line: 42, column: 10 }]])
  assert.deepEqual(targets('src/a.ts(42,10): error TS2322'), [['src/a.ts(42,10)', { kind: 'file', path: 'src/a.ts', line: 42, column: 10 }]])
  assert.deepEqual(targets('(src/a.ts:7)'), [['src/a.ts:7', { kind: 'file', path: 'src/a.ts', line: 7 }]])
  assert.deepEqual(targets('src/a.ts: oops'), [['src/a.ts', { kind: 'file', path: 'src/a.ts' }]])
  assert.deepEqual(targets('src/a.ts:0'), [['src/a.ts:0', { kind: 'file', path: 'src/a.ts' }]])
})

test('作業フォルダーの外や、ファイルらしくない言葉は開かない', () => {
  assert.deepEqual(targets(String.raw`C:\Windows\System32\drivers\etc\hosts ..\other\x.ts ../x.ts C:\work\orio-other\a.ts`), [])
  assert.deepEqual(targets('version 1.2.3 done 42 hello'), [])
  assert.deepEqual(targets('/src/a.ts'), [])
  assert.deepEqual(findTerminalLinks('src/a.ts https://x.test', ''), [{ start: 9, end: 23, text: 'https://x.test', target: { kind: 'url', url: 'https://x.test' } }])
})

test('全角文字の後ろでも位置がずれない', () => {
  const [link] = findTerminalLinks('「src/日本語.md」を見て', folder)
  assert.deepEqual(link, { start: 1, end: 11, text: 'src/日本語.md', target: { kind: 'file', path: 'src/日本語.md' } })
})
