import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveMarkdownLink } from '../src/file-links.mts'

const folder = String.raw`C:\work\Orio`

test('作業フォルダー内の file URL を相対リンクにし、クリックでも同じファイルと行を解決する', () => {
  for (const [source, href, path, line] of [
    ['file:///C:/work/orio/docs/index.html', './docs/index.html', 'docs/index.html'],
    ['FILE://localhost/c:/WORK/ORIO/src/ui/app.tsx#L10-L20', './src/ui/app.tsx#L10-L20', 'src/ui/app.tsx', 10],
    ['file:///C:/work/orio/src/ui/app.tsx:10:2', './src/ui/app.tsx#L10', 'src/ui/app.tsx', 10],
    ['file:///C:/work/orio/src/ui/app.tsx%3A10', './src/ui/app.tsx#L10', 'src/ui/app.tsx', 10],
    ['file:///C:/work/orio/%E8%B3%87%E6%96%99%20%23100%25.md#L20', './%E8%B3%87%E6%96%99%20%23100%25.md#L20', '資料 #100%.md', 20],
    ['file:///C:/work/orio/%23L10.txt', './%23L10.txt', '#L10.txt'],
  ]) {
    const link = resolveMarkdownLink(folder, source)
    assert.deepEqual(link, { kind: 'file', href, path, line }, source)
    assert.deepEqual(resolveMarkdownLink(folder, link.href), link, source)
  }
  assert.equal(resolveMarkdownLink('/work/orio', 'file:///work/orio/readme.md')?.path, 'readme.md')
  assert.equal(resolveMarkdownLink('/', 'file:///tmp/readme.md')?.path, 'tmp/readme.md')
})

test('フォルダー外、遠隔の file URL、不正なパスや危険なスキームを拒む', () => {
  for (const href of [
    'file:///C:/work/other/a.txt', 'file:///C:/work/orio-backup/a.txt', 'file:///D:/work/orio/a.txt',
    'file:///C:/work/orio/../a.txt', 'file:///C:/work/orio/src/%2e%2e%5c%2e%2e/a.txt',
    'file:///C:/work/orio/src/%2e%2e%20/a.txt', 'file:///C:/work/orio/src/a.txt%3Astream',
    'file:///C:/work/orio/a%00.txt', 'file:///C:/work/orio/a%zz.txt', 'file:///C:/work/orio/a.txt?q=1',
    'file://other/C:/work/orio/a.txt', 'file:src/a.txt', 'file:////other/work/orio/a.txt',
    '../outside.txt', '//example.com/file.txt', 'javascript:alert(1)', 'JaVaScRiPt:10',
    'javascript%3Aalert(1)', 'java\tscript:alert(1)', 'data:text/html,unsafe', 'vbscript:10',
  ]) assert.equal(resolveMarkdownLink(folder, href), null, href)
  assert.equal(resolveMarkdownLink('', 'file:///C:/work/orio/a.txt'), null)
  assert.equal(resolveMarkdownLink('/work/orio', 'file:///work/Orio/readme.md'), null)
})

test('HTTP(S)、ページ内アンカー、既存の相対パスや絶対パスを扱う', () => {
  for (const href of ['https://example.com/a%20b?a=1&b=2#L10', 'HTTP://example.com/']) {
    assert.deepEqual(resolveMarkdownLink(folder, href), { kind: 'external', href })
  }
  assert.deepEqual(resolveMarkdownLink(folder, '#anchor'), { kind: 'anchor', href: '#anchor' })
  for (const [href, path, line] of [
    ['src/ui/app.tsx', 'src/ui/app.tsx'], ['./src/a%20b.ts:10', 'src/a b.ts', 10],
    ['src/ui/app.tsx#L10-L20', 'src/ui/app.tsx', 10], ['src/../a.ts', 'a.ts'],
  ]) assert.deepEqual(resolveMarkdownLink(folder, href), { kind: 'file', href, path, line })
  assert.deepEqual(resolveMarkdownLink(folder, 'README.md:10'), { kind: 'file', href: './README.md#L10', path: 'README.md', line: 10 })
  assert.deepEqual(resolveMarkdownLink(folder, '/C:/work/orio/src/ui/app.tsx#L10'), {
    kind: 'file', href: './src/ui/app.tsx#L10', path: 'src/ui/app.tsx', line: 10,
  })
})
