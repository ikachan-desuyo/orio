import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileImageMime, resolveMarkdownImage } from '../src/file-images.mts'

const folder = String.raw`C:\work\Orio`

test('Markdown画像の相対パスと作業フォルダー内の絶対パスを解決する', () => {
  for (const [href, expected] of [
    ['generated_images/foo.png', 'generated_images/foo.png'],
    [String.raw`.\assets\a.JPG`, 'assets/a.JPG'],
    ['./assets/画%20像%28%29%23%25.webp', 'assets/画 像()#%.webp'],
    ['assets%2F%2E%2Fpreview.GIF', 'assets/preview.GIF'],
    [String.raw`c:\WORK\orio\assets\a.ico`, 'assets/a.ico'],
    ['/c:/work/orio/assets/a.bmp', 'assets/a.bmp'],
    ['file:///C:/work/Orio/assets/a%20b.png', 'assets/a b.png'],
    ['file://localhost/C:/work/Orio/assets/a.png', 'assets/a.png'],
    ['C:/work/Orio%2Fassets/a.png', 'assets/a.png'],
  ]) assert.equal(resolveMarkdownImage(folder, href), expected, href)
  assert.equal(resolveMarkdownImage('C:\\', 'file:///C:/assets/a.png'), 'assets/a.png')
  assert.equal(resolveMarkdownImage('/work/orio', 'file:///work/orio/assets/a.png'), 'assets/a.png')
  assert.equal(resolveMarkdownImage(String.raw`\\server\share\work`, String.raw`\\server\share\work\a.png`), 'a.png')
})

test('Markdown画像から外部URL、フォルダー外、画像以外のファイルを除く', () => {
  for (const href of [
    '../a.png', 'assets/../a.png', 'assets/%2E%2E%5Ca.png', 'assets/..%20/a.png', '%2E%2E/a.png',
    'file:///C:/work/Orio/%2e%2e/a.png', 'file:///C:/work/a.png', 'C:/work/orio-other/a.png',
    '/work/Orio/a.png', 'D:/work/Orio/a.png', 'C:assets/a.png', 'file://server/a.png',
    String.raw`\\server\share\a.png`, String.raw`\\?\C:\work\Orio\a.png`,
    'https://example.com/a.png', 'http://localhost/a.png', '//example.com/a.png', 'https%3A%2F%2Fexample.com/a.png',
    'data:image/png;base64,xxxx.png', 'blob:https://example.com/a.png', 'javascript:alert.png',
    'file:///C:/work/Orio/a.png#fragment', 'assets/a%00.png', 'assets/a%.png', 'assets/a.png:stream.png',
    'assets/a.txt', 'assets/a.svg', 'assets/a.png.txt', 'assets/.png', '',
  ]) assert.equal(resolveMarkdownImage(folder, href), null, href)
  assert.equal(resolveMarkdownImage('', 'a.png'), null)
  assert.equal(resolveMarkdownImage('/work/orio', '/work/Orio/a.png'), null)
})

test('画像を読み込む拡張子とMIME型を対応させる', () => {
  for (const [extension, mime] of Object.entries({
    PNG: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
    webp: 'image/webp', bmp: 'image/bmp', ico: 'image/x-icon',
  })) assert.equal(fileImageMime(`assets/a.${extension}`), mime)
  for (const name of ['assets.jpg/a', 'a.txt', '.png']) assert.equal(fileImageMime(name), undefined, name)
})
