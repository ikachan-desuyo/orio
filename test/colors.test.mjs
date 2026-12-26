import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'orio-colors-'))
after(() => fs.rmSync(temp, { recursive: true, force: true }))
const outfile = path.join(temp, 'colors.mjs')
await build({
  stdin: { contents: `export { highlighters, languageOf } from './src/ui/colors.ts'; export { highlightTree } from '@lezer/highlight'; export { EditorState } from '@codemirror/state'; export { ensureSyntaxTree } from '@codemirror/language'`, resolveDir: '.' },
  bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'warning',
})
const { highlighters, languageOf, highlightTree, EditorState, ensureSyntaxTree } = await import(pathToFileURL(outfile))
/** 画面と同じく、先に置いた決まりを優先して、文字ごとの色を出す */
const rules = highlighters.map((x) => Object.fromEntries(x.module.rules.flatMap((r) => [...r.matchAll(/\.(\S+) \{([^}]*)\}/g)].map((m) => [m[1], /(?:^|[\s;])color: ([^;]+)/.exec(m[2])?.[1]]))))
async function paint(name, text) {
  const state = EditorState.create({ doc: text, extensions: [(await languageOf(name)) ?? []] })
  const found = {}
  highlightTree(ensureSyntaxTree(state, text.length, 5000), highlighters, (from, to, classes) => {
    const all = classes.split(' ')
    found[text.slice(from, to).trim()] ??= rules.map((r) => all.map((c) => r[c]).find(Boolean)).find(Boolean)
  })
  return found
}
const BLUE = '#569cd6', PURPLE = '#c586c0', ORANGE = '#ce9178', YELLOW = '#dcdcaa', TEAL = '#4ec9b0', SKY = '#9cdcfe', GREEN = '#6a9955', NUMBER = '#b5cea8', GOLD = '#d7ba7d', GRAY = '#808080'
const cases = {
  'a.ts': ["import x from 'y'\nconst n: Foo = run(12) // c\nif (n) await z", { import: PURPLE, from: PURPLE, const: BLUE, n: SKY, Foo: TEAL, run: YELLOW, 12: NUMBER, "'y'": ORANGE, '// c': GREEN, if: PURPLE, await: PURPLE }],
  'a.tsx': ['const a = <div class="x"><Item /></div>', { div: BLUE, Item: TEAL, class: SKY, '"x"': ORANGE }],
  'a.css': ['@media print { .box a { color: red; width: calc(1px) !important; top: 2em } }', { '@media': PURPLE, box: GOLD, a: GOLD, color: SKY, red: ORANGE, calc: YELLOW, '!important': BLUE, em: NUMBER }],
  'a.html': ['<p id="x">t</p><style>.b{color:red}</style><script>if (1) f()</script>', { '<': GRAY, p: BLUE, id: SKY, '"x"': ORANGE, b: GOLD, red: ORANGE, if: PURPLE, f: YELLOW }],
  'a.py': ['from os import path\n@deco\nclass A(Base):\n  def f(self, x: int):\n    return None # c', { from: PURPLE, import: PURPLE, class: BLUE, A: TEAL, Base: TEAL, deco: YELLOW, int: TEAL, def: BLUE, f: YELLOW, return: PURPLE, None: BLUE, '# c': GREEN }],
  'a.json': ['{"k": "v", "n": 1, "t": true}', { '"k"': SKY, '"v"': ORANGE, 1: NUMBER, true: BLUE }],
  'a.yml': ['key: value\nn: 1 # c', { key: BLUE, value: ORANGE, 1: NUMBER, '# c': GREEN }],
  'a.md': ['# Title\n\n`code` **b**\n\n```js\nif (1) f()\n```', { Title: BLUE, code: ORANGE, b: BLUE }],
  'a.cs': ['using X;\npublic class A { int f() { return 1; } }', { using: PURPLE, public: BLUE, class: BLUE, A: TEAL, int: BLUE, return: PURPLE, 1: NUMBER }],
  'a.sh': ['if true; then echo "x"; fi # c', { if: PURPLE, then: PURPLE, fi: PURPLE, '"x"': ORANGE, '# c': GREEN }],
  'a.java': ['import a.B;\nclass A { int f() { return 1; } }', { import: BLUE, class: BLUE, A: TEAL, int: TEAL, return: PURPLE }],
  'a.cpp': ['#include <x>\nint main() { return 0; }', { '#include': PURPLE, int: BLUE, main: YELLOW, return: PURPLE }],
  'a.bat': ['@echo off\nrem note\nif exist "%~dp0x" goto end\nset A=%PATH%\n:end', { echo: BLUE, 'rem note': GREEN, if: PURPLE, goto: PURPLE, set: BLUE, '%PATH%': SKY }],
  'a.csproj': ['<A b="c"/>', { A: BLUE, b: SKY, '"c"': ORANGE }],
  '.gitignore': ['# c\ndist', { '# c': GREEN }],
}
test('文字の色は、言語ごとにVS Codeに合わせる', async (t) => {
  for (const [name, [text, wanted]] of Object.entries(cases)) await t.test(name, async () => {
    const got = await paint(name, text)
    assert.deepEqual(Object.fromEntries(Object.keys(wanted).map((x) => [x, got[x]])), wanted)
  })
})
test('知らない拡張子は色分けしない', async () => assert.equal(await languageOf('a.unknown'), null))
