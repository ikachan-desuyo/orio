import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  collectDrawImages,
  createDrawGallery,
  DRAW_THUMB_PAGE,
  drawGalleryView,
  showMoreDrawImages,
  switchDrawFolder,
  updateDrawImages,
} from '../src/ui/draw-gallery.mts'

const entry = (name, dir = false) => ({ name, path: `generated_images/${name}`, dir })

function generatedEntries(count, prefix = '20261229-100') {
  return Array.from({ length: count }, (_, i) => entry(`${prefix}${String(i + 1).padStart(3, '0')}.png`))
}

test('24枚以下は初期状態ですべて表示され、残り件数は0になる', () => {
  const empty = updateDrawImages(createDrawGallery('A'), 'A', [])
  assert.deepEqual(drawGalleryView(empty), { visible: [], remaining: 0, total: 0 })

  const exact = updateDrawImages(createDrawGallery('A'), 'A', generatedEntries(DRAW_THUMB_PAGE))
  const view = drawGalleryView(exact)
  assert.equal(view.visible.length, DRAW_THUMB_PAGE)
  assert.equal(view.remaining, 0)
  assert.equal(view.total, DRAW_THUMB_PAGE)
  assert.equal(view.visible[0], 'generated_images/20261229-100024.png')
  assert.equal(view.visible.at(-1), 'generated_images/20261229-100001.png')
  assert.equal(showMoreDrawImages(exact), exact)
})

test('25枚以上は24枚から段階的に全件までさかのぼれ、上限到達後は増えない', () => {
  const entries = generatedEntries(70)
  let state = updateDrawImages(createDrawGallery('A'), 'A', entries)
  assert.deepEqual(
    { visible: drawGalleryView(state).visible.length, remaining: drawGalleryView(state).remaining },
    { visible: 24, remaining: 46 },
  )

  state = showMoreDrawImages(state)
  assert.deepEqual(
    { visible: drawGalleryView(state).visible.length, remaining: drawGalleryView(state).remaining },
    { visible: 48, remaining: 22 },
  )

  state = showMoreDrawImages(state)
  const finalView = drawGalleryView(state)
  assert.deepEqual({ visible: finalView.visible.length, remaining: finalView.remaining, total: finalView.total }, { visible: 70, remaining: 0, total: 70 })
  assert.equal(finalView.visible[0], 'generated_images/20261229-100070.png')
  assert.equal(finalView.visible.at(-1), 'generated_images/20261229-100001.png')
  assert.equal(new Set(finalView.visible).size, 70)

  // 全件表示済みならそれ以上増えない
  assert.equal(showMoreDrawImages(state), state)
})

test('25枚ちょうどの境界では初期24枚・残り1枚から1回の追加で全件表示になる', () => {
  let state = updateDrawImages(createDrawGallery('A'), 'A', generatedEntries(25))
  assert.equal(drawGalleryView(state).visible.length, 24)
  assert.equal(drawGalleryView(state).remaining, 1)

  state = showMoreDrawImages(state)
  assert.equal(drawGalleryView(state).visible.length, 25)
  assert.equal(drawGalleryView(state).remaining, 0)
})

test('同じフォルダーで新しい画像が増えたときは開いている表示枚数を保ち先頭に出る', () => {
  const initial = generatedEntries(60)
  let state = updateDrawImages(createDrawGallery('A'), 'A', initial)
  state = showMoreDrawImages(state)
  assert.equal(drawGalleryView(state).visible.length, 48)

  const added = [...initial, entry('20261229-235959.png')]
  state = updateDrawImages(state, 'A', added)
  const view = drawGalleryView(state)
  assert.equal(state.limit, 48)
  assert.equal(view.visible.length, 48)
  assert.equal(view.visible[0], 'generated_images/20261229-235959.png')
  assert.equal(view.remaining, 13)
})

test('フォルダーを切り替えると表示枚数が初期値24にリセットされる', () => {
  let state = updateDrawImages(createDrawGallery('A'), 'A', generatedEntries(60))
  state = showMoreDrawImages(state)
  assert.equal(state.limit, 48)
  assert.equal(switchDrawFolder(state, 'A'), state)

  state = switchDrawFolder(state, 'B')
  assert.deepEqual(state, { folder: 'B', images: [], limit: DRAW_THUMB_PAGE })

  state = updateDrawImages(state, 'B', generatedEntries(50, '20261230-090'))
  assert.equal(state.limit, DRAW_THUMB_PAGE)
  assert.equal(drawGalleryView(state).visible.length, DRAW_THUMB_PAGE)
  assert.equal(drawGalleryView(state).remaining, 26)

  // switchDrawFolder を挟まず別フォルダーの一覧が届いた場合も初期値へ戻す
  const jumped = updateDrawImages(showMoreDrawImages(state), 'C', generatedEntries(40))
  assert.equal(jumped.folder, 'C')
  assert.equal(jumped.limit, DRAW_THUMB_PAGE)
  assert.equal(drawGalleryView(jumped).visible.length, DRAW_THUMB_PAGE)
})

test('画像拡張子フィルタと新しい順ソートが同秒連番を含めて正しく動く', () => {
  const entries = [
    entry('sub', true),
    entry('memo.txt'),
    entry('vector.svg'),
    entry('20261229-230209.png'),
    entry('20261229-230209-2.png'),
    entry('20261229-230209-10.png'),
    entry('20261229-230210.PNG'),
    entry('20261228-100000.webp'),
    entry('20261227-080000.jpg'),
  ]
  assert.deepEqual(collectDrawImages(entries), [
    'generated_images/20261229-230210.PNG',
    'generated_images/20261229-230209-10.png',
    'generated_images/20261229-230209-2.png',
    'generated_images/20261229-230209.png',
    'generated_images/20261228-100000.webp',
    'generated_images/20261227-080000.jpg',
  ])
})
