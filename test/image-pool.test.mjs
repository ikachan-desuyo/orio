import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ImagePool } from '../src/ui/image-pool.mts'

const tick = () => new Promise((resolve) => setImmediate(resolve))

/** 手で終わらせられる読み込み */
function loader() {
  const calls = new Map()
  const load = (key) => (signal) => new Promise((resolve, reject) => {
    calls.set(key, { resolve: () => resolve(`blob:${key}`), reject, signal })
  })
  return { calls, load }
}

function holder() {
  const log = []
  return { log, show: (url) => log.push(`show ${url}`), hide: () => log.push('hide'), fail: () => log.push('fail') }
}

function setup(options = {}) {
  const revoked = []
  const pool = new ImagePool({ max: 3, concurrency: 2, revoke: (url) => revoked.push(url), ...options })
  return { pool, revoked, ...loader() }
}

test('同時に読み込む数を制限し、後から頼まれたものを先に読む', async () => {
  const { pool, calls, load } = setup()
  for (const key of ['a', 'b', 'c', 'd']) pool.show(key, holder(), load(key))
  assert.deepEqual([...calls.keys()], ['a', 'b'])
  assert.deepEqual(pool.stats, { loaded: 0, waiting: 2, running: 2 })
  calls.get('a').resolve()
  await tick()
  assert.deepEqual([...calls.keys()], ['a', 'b', 'd'])
})

test('始まる前に画面外へ出たものは読み込まない。始まったものは結果を持つ', async () => {
  const { pool, calls, load } = setup({ concurrency: 1 })
  const a = holder(), b = holder()
  pool.show('a', a, load('a'))
  pool.show('b', b, load('b'))
  pool.hidden('b', b)
  pool.hidden('a', a)
  calls.get('a').resolve()
  await tick()
  assert.deepEqual([...calls.keys()], ['a'])
  assert.ok(pool.has('a'))
  assert.deepEqual(a.log, [])
  assert.deepEqual(pool.stats, { loaded: 1, waiting: 0, running: 0 })
})

test('読み込み済みの画像は、別の場所からもすぐ表示し、読み直さない', async () => {
  const { pool, calls, load } = setup()
  const a = holder()
  pool.show('a', a, load('a'))
  calls.get('a').resolve()
  await tick()
  assert.deepEqual(a.log, ['show blob:a'])
  calls.clear()
  const again = holder()
  pool.show('a', again, load('a'))
  pool.show('a', a, load('a'))
  assert.deepEqual(again.log, ['show blob:a'])
  assert.deepEqual(a.log, ['show blob:a'])
  assert.equal(calls.size, 0)
})

test('上限を超えたら、見えていないものを古い順に手放して解放する。見えているものは守る', async () => {
  const { pool, calls, load, revoked } = setup({ max: 2, concurrency: 5 })
  const holders = Object.fromEntries(['a', 'b', 'c', 'd'].map((key) => [key, holder()]))
  for (const key of ['a', 'b', 'c']) pool.show(key, holders[key], load(key))
  for (const key of ['a', 'b', 'c']) calls.get(key).resolve()
  await tick()
  // すべて見えている間は、上限を超えても手放さない
  assert.deepEqual(revoked, [])
  assert.equal(pool.stats.loaded, 3)
  pool.hidden('b', holders.b)
  assert.deepEqual(revoked, ['blob:b'])
  assert.deepEqual(holders.b.log, ['show blob:b', 'hide'])
  assert.equal(pool.has('b'), false)
  pool.hidden('a', holders.a)
  pool.hidden('c', holders.c)
  pool.show('d', holders.d, load('d'))
  calls.get('d').resolve()
  await tick()
  // a と c は見えていないので、古い a を手放す
  assert.deepEqual(revoked, ['blob:b', 'blob:a'])
  assert.deepEqual(holders.a.log, ['show blob:a', 'hide'])
  assert.ok(pool.has('c'))
  assert.ok(pool.has('d'))
  // 再び見えたら読み直す
  calls.clear()
  pool.show('a', holders.a, load('a'))
  assert.ok(calls.has('a'))
})

test('外した場所の待ちは取り消し、終わった結果が要らなければ解放する', async () => {
  const { pool, calls, load, revoked } = setup({ concurrency: 1 })
  const a = holder(), b = holder()
  pool.show('a', a, load('a'))
  pool.show('b', b, load('b'))
  pool.detach('b', b)
  pool.clear()
  assert.equal(calls.get('a').signal.aborted, true)
  calls.get('a').resolve()
  await tick()
  assert.deepEqual(revoked, ['blob:a'])
  assert.deepEqual(a.log, [])
  assert.equal(calls.has('b'), false)
  assert.deepEqual(pool.stats, { loaded: 0, waiting: 0, running: 0 })
})

test('読み込みに失敗したら知らせ、次に見えたときに読み直す', async () => {
  const { pool, calls, load } = setup()
  const a = holder()
  pool.show('a', a, load('a'))
  calls.get('a').reject(new Error('no'))
  await tick()
  assert.deepEqual(a.log, ['fail'])
  calls.clear()
  pool.show('a', a, load('a'))
  assert.ok(calls.has('a'))
})
