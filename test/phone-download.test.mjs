import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { CodexAdapter, contentDisposition, Hub, Painter, PhoneServer } from '../dist/core.mjs'

const temp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'orio-dl-')))
const hubs = []
after(async () => {
  for (const hub of hubs) hub.close()
  await fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
})

function setup(name) {
  const root = path.join(temp, name)
  const folder = path.join(root, 'work')
  const other = path.join(root, 'other')
  fs.mkdirSync(folder, { recursive: true })
  fs.mkdirSync(other, { recursive: true })
  const hub = new Hub(path.join(root, 'data'), {
    codex: new CodexAdapter(() => ({ file: process.execPath, args: [path.resolve('test/fake-codex.mjs')] }), 300),
  }, () => 'x', new Painter(path.join(root, 'draw'), { comfy: 'http://127.0.0.1:9', webui: 'http://127.0.0.1:9' }, []))
  hubs.push(hub)
  hub.openFolder(folder)
  return { hub, root, folder, other }
}

async function pair(server, at, name) {
  const { code } = server.startPairing()
  const paired = await fetch(`${at}/api/pair`, {
    method: 'POST',
    headers: { 'X-Orio': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, name }),
  })
  assert.equal(paired.status, 200)
  return paired.headers.get('set-cookie').split(';')[0]
}

test('Content-Disposition の生成: 日本語・記号・ヘッダーインジェクション対策', () => {
  assert.equal(contentDisposition('report.pdf'), 'attachment; filename="report.pdf"; filename*=UTF-8\'\'report.pdf')
  assert.equal(
    contentDisposition('メモ.txt'),
    `attachment; filename="download.txt"; filename*=UTF-8''${encodeURIComponent('メモ.txt')}`,
  )
  const jp = contentDisposition('議事録 (2026) #1.pdf')
  assert.match(jp, /^attachment; filename="[^"\r\n;]+"; filename\*=UTF-8''/)
  assert.ok(jp.includes(encodeURIComponent('議事録 (2026) #1.pdf').replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)))
  const injected = contentDisposition('evil\r\nX-Injected: 1"a;b\\c.html')
  assert.ok(!/[\r\n]/.test(injected))
  assert.match(injected, /^attachment; filename="[^"\r\n\\;]+"; filename\*=UTF-8''/)
  assert.equal(contentDisposition('../dir/a.txt'), 'attachment; filename="a.txt"; filename*=UTF-8\'\'a.txt')
  assert.equal(contentDisposition('..'), 'attachment; filename="download"; filename*=UTF-8\'\'download')
})

test('スマホ: テキスト・バイナリ・HTML/SVG・日本語ファイル名・大容量ファイルをダウンロードできる', async () => {
  const { hub, root, folder } = setup('ok')
  const server = new PhoneServer(path.join(root, 'data'), hub, path.resolve('dist/ui'), 18791)
  server.publicOrigin = 'https://pc.example.ts.net:8443'
  await server.start()
  try {
    const at = 'http://127.0.0.1:18791'
    const Cookie = await pair(server, at, 'iPhone')

    const textData = Buffer.from('こんにちは、Orio!\n2行目\n', 'utf8')
    const binData = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff, 0xfe, 0x01, 0x02, 0x7f, 0x80, 0xde, 0xad, 0xbe, 0xef])
    const htmlData = Buffer.from('<!doctype html><script>alert(1)</script>', 'utf8')
    const svgData = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>', 'utf8')
    const jpData = Buffer.from('日本語ファイルの中身とバイナリ\x00\x01\x02', 'utf8')
    const largeData = crypto.randomBytes(2_500_000)

    fs.writeFileSync(path.join(folder, 'note.txt'), textData)
    fs.writeFileSync(path.join(folder, 'sample.pdf'), binData)
    fs.writeFileSync(path.join(folder, 'page.html'), htmlData)
    fs.writeFileSync(path.join(folder, 'vector.svg'), svgData)
    fs.writeFileSync(path.join(folder, 'empty.bin'), Buffer.alloc(0))
    fs.mkdirSync(path.join(folder, '資料'), { recursive: true })
    fs.writeFileSync(path.join(folder, '資料', '仕様書 (最終版) #1.pdf'), jpData)
    fs.writeFileSync(path.join(folder, 'large.bin'), largeData)

    // ビューアーでは表示できないバイナリ・大容量ファイルであることを確認
    assert.equal((await hub.readFile(folder, 'sample.pdf')).kind, 'none')
    assert.equal((await hub.readFile(folder, 'large.bin')).kind, 'none')

    const download = async (rel) => {
      const prep = await fetch(`${at}/api/download`, {
        method: 'POST',
        headers: { 'X-Orio': '1', Cookie, 'Content-Type': 'application/json', Origin: server.publicOrigin },
        body: JSON.stringify({ folder, path: rel }),
      })
      assert.equal(prep.status, 200, rel)
      const json = await prep.json()
      assert.equal(json.ok, true, rel)
      assert.ok(json.value.token)
      const res = await fetch(`${at}/api/download?token=${encodeURIComponent(json.value.token)}`, { headers: { Cookie } })
      assert.equal(res.status, 200, rel)
      const body = Buffer.from(await res.arrayBuffer())
      assert.equal(res.headers.get('content-type'), 'application/octet-stream')
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
      assert.equal(res.headers.get('cache-control'), 'no-store')
      assert.match(res.headers.get('content-security-policy') ?? '', /sandbox/)
      assert.equal(res.headers.get('content-length'), String(body.length))
      return { res, body, meta: json.value }
    }

    const rText = await download('note.txt')
    assert.deepEqual(rText.body, textData)
    assert.equal(rText.res.headers.get('content-disposition'), contentDisposition('note.txt'))

    const rBin = await download('sample.pdf')
    assert.deepEqual(rBin.body, binData)
    assert.equal(rBin.res.headers.get('content-disposition'), contentDisposition('sample.pdf'))

    const rHtml = await download('page.html')
    assert.deepEqual(rHtml.body, htmlData)
    assert.match(rHtml.res.headers.get('content-disposition') ?? '', /^attachment;/)

    const rSvg = await download('vector.svg')
    assert.deepEqual(rSvg.body, svgData)
    assert.match(rSvg.res.headers.get('content-disposition') ?? '', /^attachment;/)

    const rEmpty = await download('empty.bin')
    assert.equal(rEmpty.body.length, 0)

    const rJp = await download('資料/仕様書 (最終版) #1.pdf')
    assert.deepEqual(rJp.body, jpData)
    assert.equal(rJp.meta.name, '仕様書 (最終版) #1.pdf')
    assert.equal(rJp.res.headers.get('content-disposition'), contentDisposition('仕様書 (最終版) #1.pdf'))

    const rLarge = await download('large.bin')
    assert.equal(rLarge.body.length, largeData.length)
    assert.equal(
      crypto.createHash('sha256').update(rLarge.body).digest('hex'),
      crypto.createHash('sha256').update(largeData).digest('hex'),
    )
  } finally {
    await server.stop()
  }
})

test('スマホ: ダウンロードの認証・CSRF・パス検証・トークン制限が厳密に働く', async () => {
  const { hub, root, folder, other } = setup('security')
  fs.writeFileSync(path.join(folder, 'ok.txt'), 'safe')
  fs.writeFileSync(path.join(folder, 'big.bin'), Buffer.alloc(1024))
  fs.mkdirSync(path.join(folder, 'sub'), { recursive: true })
  fs.writeFileSync(path.join(other, 'secret.txt'), 'top-secret')
  // フォルダー外へ抜けるジャンクション（Windowsでも管理者権限不要で作れる）
  fs.symlinkSync(other, path.join(folder, 'escape-dir'), 'junction')
  let hasFileSymlink = false
  try {
    fs.symlinkSync(path.join(other, 'secret.txt'), path.join(folder, 'escape-file.txt'), 'file')
    hasFileSymlink = true
  } catch { /* Windowsでシンボリックリンク権限が無い環境ではジャンクションで検証する */ }

  const server = new PhoneServer(path.join(root, 'data'), hub, path.resolve('dist/ui'), 18792)
  server.publicOrigin = 'https://pc.example.ts.net:8443'
  await server.start()
  try {
    const at = 'http://127.0.0.1:18792'
    const post = (body, headers = {}) => fetch(`${at}/api/download`, {
      method: 'POST',
      headers: { 'X-Orio': '1', 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })

    // 未認証は POST / GET とも 401
    assert.equal((await post({ folder, path: 'ok.txt' })).status, 401)
    assert.equal((await fetch(`${at}/api/download?token=abc`)).status, 401)

    const cookieA = await pair(server, at, 'iPhone-A')
    const cookieB = await pair(server, at, 'Android-B')

    // CSRF 対策（X-Orio 欠如・不正な Origin）
    assert.equal((await post({ folder, path: 'ok.txt' }, { Cookie: cookieA, 'X-Orio': '' })).status, 403)
    assert.equal((await post({ folder, path: 'ok.txt' }, { Cookie: cookieA, Origin: 'https://evil.example' })).status, 403)

    // /api/call からは resolveDownload を直接呼べない
    const direct = await (await fetch(`${at}/api/call`, {
      method: 'POST',
      headers: { 'X-Orio': '1', Cookie: cookieA, 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'resolveDownload', args: [folder, 'ok.txt'] }),
    })).json()
    assert.equal(direct.ok, false)

    // 未登録フォルダー
    const rOther = await post({ folder: other, path: 'secret.txt' }, { Cookie: cookieA })
    assert.equal(rOther.status, 403)
    assert.equal((await rOther.json()).ok, false)

    // パストラバーサル・フォルダー外絶対パス・フォルダー外シンボリックリンク/ジャンクション
    const badOutside = [
      '../other/secret.txt',
      'sub/../../other/secret.txt',
      '..\\other\\secret.txt',
      path.join(other, 'secret.txt'),
      '\\\\host\\share\\secret.txt',
      'escape-dir/secret.txt',
      ...(hasFileSymlink ? ['escape-file.txt'] : []),
    ]
    for (const rel of badOutside) {
      const res = await post({ folder, path: rel }, { Cookie: cookieA })
      assert.equal(res.status, 403, `should reject outside: ${rel}`)
      assert.equal((await res.json()).ok, false)
    }

    // ディレクトリ・不正な指定
    for (const rel of ['sub', '.', 'sub/', '', 'a\0b.txt', path.join(folder, 'ok.txt')]) {
      const res = await post({ folder, path: rel }, { Cookie: cookieA })
      assert.equal(res.status, 400, `should reject invalid/dir: ${rel}`)
      assert.equal((await res.json()).ok, false)
    }

    // 存在しないファイル
    const rMissing = await post({ folder, path: 'missing.txt' }, { Cookie: cookieA })
    assert.equal(rMissing.status, 404)
    assert.equal((await rMissing.json()).ok, false)

    // サイズ上限超過
    server.maxDownload = 100
    const rTooBig = await post({ folder, path: 'big.bin' }, { Cookie: cookieA })
    assert.equal(rTooBig.status, 413)
    assert.equal((await rTooBig.json()).ok, false)
    server.maxDownload = 500_000_000

    // ワンタイムトークン: 未認証・別端末・再利用を拒否
    const issue = async (cookie, rel = 'ok.txt') => {
      const res = await post({ folder, path: rel }, { Cookie: cookie })
      assert.equal(res.status, 200)
      return (await res.json()).value.token
    }
    const token1 = await issue(cookieA)
    // 未認証は 401
    assert.equal((await fetch(`${at}/api/download?token=${encodeURIComponent(token1)}`)).status, 401)
    // 別端末（cookieB）は 403
    assert.equal((await fetch(`${at}/api/download?token=${encodeURIComponent(token1)}`, { headers: { Cookie: cookieB } })).status, 403)
    // 本人（cookieA）の1回目は成功
    const first = await fetch(`${at}/api/download?token=${encodeURIComponent(token1)}`, { headers: { Cookie: cookieA } })
    assert.equal(first.status, 200)
    assert.equal(await first.text(), 'safe')
    // 同じトークンの再利用は 403
    assert.equal((await fetch(`${at}/api/download?token=${encodeURIComponent(token1)}`, { headers: { Cookie: cookieA } })).status, 403)
    // トークン無し・未知のトークンは 403
    assert.equal((await fetch(`${at}/api/download`, { headers: { Cookie: cookieA } })).status, 403)
    assert.equal((await fetch(`${at}/api/download?token=unknown`, { headers: { Cookie: cookieA } })).status, 403)

    // 有効期限切れは 403
    server.downloadTtlMs = 25
    const expired = await issue(cookieA)
    await new Promise((resolve) => setTimeout(resolve, 60))
    assert.equal((await fetch(`${at}/api/download?token=${encodeURIComponent(expired)}`, { headers: { Cookie: cookieA } })).status, 403)
    server.downloadTtlMs = 60_000

    // トークン発行後にファイルが削除された場合は 404
    fs.writeFileSync(path.join(folder, 'temp.txt'), 'bye')
    const tokenDeleted = await issue(cookieA, 'temp.txt')
    fs.unlinkSync(path.join(folder, 'temp.txt'))
    assert.equal((await fetch(`${at}/api/download?token=${encodeURIComponent(tokenDeleted)}`, { headers: { Cookie: cookieA } })).status, 404)

    // 登録解除された端末は POST も発行済みトークンの GET も 401
    const tokenBeforeForget = await issue(cookieA)
    const deviceA = server.devices.find((d) => d.name === 'iPhone-A')
    server.forget(deviceA.id)
    assert.equal((await post({ folder, path: 'ok.txt' }, { Cookie: cookieA })).status, 401)
    assert.equal((await fetch(`${at}/api/download?token=${encodeURIComponent(tokenBeforeForget)}`, { headers: { Cookie: cookieA } })).status, 401)

    // フォルダーを recent から外した場合、発行済みトークンでも 403
    const tokenBeforeUnopen = await issue(cookieB)
    hub.forgetFolder(folder)
    assert.equal((await fetch(`${at}/api/download?token=${encodeURIComponent(tokenBeforeUnopen)}`, { headers: { Cookie: cookieB } })).status, 403)
  } finally {
    await server.stop()
  }
})
