import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  MAX_COORD, MAX_PINNED, MAX_TILT, emptyLayout, sanitizeLayout,
} from '../src/core/notes/layout.ts'
import {
  BIG, HUB, INDEX, MAX_CARD, MIN_CARD, TILE, ZOOM, buried, cardSize, clampPan, dayKey,
  fitCam, freeSpot, hash, indexTilt, overHole, panLimit, spotFree, computeStreak, toneOf, zoomAt,
} from '../src/client/noteWall.ts'

// Two units live here, and they fail in different ways:
//
//   layout.ts   — what the host accepts back from the page. The page sends
//                 numbers the user produced by dragging, so this is the fence.
//                 A bad layout may only put cards back in the middle; it must
//                 never make the notebook unreadable.
//   noteWall.ts — the geometry itself. If a card overlaps the centre the
//                 capture box gets buried, and that is invisible in a unit
//                 test that only checks "it returns three spots".

// ── layout: the fence ───────────────────────────────────────

test('an empty or hostile value becomes an empty layout, never a throw', () => {
  for (const value of [undefined, null, 42, 'nope', [], true, { pinned: 'x', spots: 7 }]) {
    assert.deepEqual(sanitizeLayout(value), emptyLayout())
  }
})

test('a layout that says it is fine is kept as it was written', () => {
  const layout = { pinned: ['a', 'b'], spots: { a: { x: 10, y: -20, r: 3 }, b: { x: 400, y: 120, r: -1.5 } } }
  assert.deepEqual(sanitizeLayout(layout), layout)
})

test('coords and tilt are clamped, so one wild drag cannot push a card out of reach', () => {
  const out = sanitizeLayout({ pinned: ['a', 'b'], spots: { a: { x: 9e9, y: -9e9, r: 400 }, b: { x: 1.4, y: 1.6, r: -0.04 } } })
  assert.equal(out.spots.a?.x, MAX_COORD)
  assert.equal(out.spots.a?.y, -MAX_COORD)
  assert.equal(out.spots.a?.r, MAX_TILT)
  // Rounded to whole pixels, tilt to one decimal: past that the numbers are noise.
  assert.equal(out.spots.b?.x, 1)
  assert.equal(out.spots.b?.y, 2)
  assert.equal(out.spots.b?.r, 0)
})

test('a spot for an id that is not pinned is dropped, in both directions', () => {
  const out = sanitizeLayout({
    pinned: ['a'],
    spots: { a: { x: 1, y: 2, r: 0 }, ghost: { x: 3, y: 4, r: 0 } },
  })
  assert.deepEqual(out.pinned, ['a'])
  assert.deepEqual(Object.keys(out.spots), ['a'])
  // ...and a pinned id with no spot simply has no spot: the page then places it.
  assert.deepEqual(sanitizeLayout({ pinned: ['a', 'b'], spots: {} }).pinned, ['a', 'b'])
})

test('non-numeric or missing coords drop the spot rather than defaulting to the middle', () => {
  const out = sanitizeLayout({
    pinned: ['a', 'b', 'c'],
    spots: { a: { x: '5', y: 5, r: 0 }, b: { y: 5, r: 0 }, c: { x: 5, y: Number.NaN, r: 0 } },
  })
  // Falling back to (0,0) would silently stack every broken card in the centre.
  assert.deepEqual(out.spots, {})
})

test('duplicates, empty ids and long ids are refused; the list stays ordered', () => {
  const long = 'x'.repeat(65)
  const out = sanitizeLayout({ pinned: ['b', 'b', '', '   ', long, 'a', null, 7], spots: { a: { x: 0, y: 0, r: 0 } } })
  assert.deepEqual(out.pinned, ['b', 'a'])
})

test('the list of pinned notes has a ceiling', () => {
  const ids = Array.from({ length: MAX_PINNED + 20 }, (_, i) => `n${i}`)
  assert.equal(sanitizeLayout({ pinned: ids, spots: {} }).pinned.length, MAX_PINNED)
})

// ── geometry: the index strip ───────────────────────────────
//
// 索引条排成一行是 CSS 的 flex 干的（它不跟相机走，也就不用算世界坐标），
// 所以这里只管两件几何上的事：牌子有多大，以及往上叠的时候错开多少度。

test('an index tile is a slab, not a shrunken note', () => {
  // 一块牌子要能横着写下三四个字：140 宽、48 高，够一行类别加一行标题。
  assert.ok(TILE.w >= 120 && TILE.w <= 180, `tile is ${TILE.w} wide`)
  assert.ok(TILE.h >= 40 && TILE.h <= 64, `tile is ${TILE.h} tall`)
  // 它比大卡小得多 —— 混起来就成了一张缩小的便签，读不了还占地方。
  assert.ok(TILE.w < BIG.w / 2)
  assert.ok(TILE.h < BIG.h / 5)
})

test('the strip clears the capture box instead of sitting on it', () => {
  // 索引条在写字区正下方：上沿要落在写字区下沿之外，否则两条玻璃叠在一起。
  const stripTop = INDEX.dy - INDEX.h / 2
  assert.ok(stripTop >= HUB.dy + HUB.h / 2, `strip top ${stripTop} rides over the box`)
  // 中间留一条缝，不是贴死的。
  assert.ok(stripTop - (HUB.dy + HUB.h / 2) >= 8)
})

test('tilt is a jitter, not a rotation: small, stable, and not all equal', () => {
  const many = Array.from({ length: 40 }, (_, i) => `n${i}`)
  for (const id of many) assert.ok(Math.abs(indexTilt(id)) <= 2, `tilt ${indexTilt(id)} is too far`)
  // 同一个 id 每次一样，所以重排、换档、重开都不会让牌子抖一下。
  for (const id of many) assert.equal(indexTilt(id), indexTilt(id))
  assert.ok(new Set(many.map(indexTilt)).size > 1, 'a row of perfectly square slabs is not a stack of cards')
  // 空 id、怪 id 都不许给出 NaN —— NaN 进到 transform 里，整条索引就不见了。
  for (const id of ['', ' ', '😀', 'a'.repeat(200)]) assert.ok(Number.isFinite(indexTilt(id)))
})

test('a dropped card is never placed on the desk', () => {
  const hole = { x: 0, y: 0, r: 0 }
  assert.equal(overHole(hole), true)
  // Tried from inside the box: it must be pushed out, not left where it landed.
  const spot = freeSpot(hole, [])
  assert.equal(overHole(spot), false)
})

test('a dropped card goes around what is already there', () => {
  const taken = [
    { x: 0, y: 300, r: 0, big: true },
    { x: 480, y: -260, r: 0, big: true },
  ]
  const spot = freeSpot({ x: 0, y: 0, r: 0 }, taken)
  for (const other of taken) {
    const clash = Math.abs(spot.x - other.x) < BIG.w
      && Math.abs(spot.y - other.y) < BIG.h
    assert.equal(clash, false, `landed on top of the card at ${other.x},${other.y}`)
  }
  assert.equal(overHole({ ...spot, big: true }), false)
})

test('a card is judged at its own size, not at the big card width', () => {
  // 同一对位置：按牌子的尺寸放得下，按大卡就撞上了。放到墙的外圈，免得
  // 先被「不许压住中间写字区」那条挡下来，测不到尺寸这一条。
  const a = { x: 900, y: 0, r: 0, big: false }
  const b = { x: 900, y: TILE.h + 8, r: 0, big: false }
  assert.equal(spotFree(b, [a], 4), true)
  assert.equal(spotFree({ ...b, big: true }, [a], 4), false)
})

test('a pinned card keeps other cards off it', () => {
  const pinned = { x: 900, y: 0, r: 0, big: true }
  assert.equal(spotFree({ x: 960, y: 60, r: 0, big: false }, [pinned], 4), false)
})

test('a card that is only half under the glass is left alone; one that is buried is moved', () => {
  // 用户把大卡拉大、边缘伸到那一行上面，是他自己摆的样子：读的时候不该搬走。
  const edge = { x: 0, y: HUB.dy + HUB.h / 2 + 8, r: 0, big: true }
  assert.equal(buried(edge), false)
  // 整张都埋进写字区，那就是「看不见了」，读回来要挪开。
  assert.equal(buried({ x: 0, y: HUB.dy, r: 0, big: true }), true)
  // 藏在索引条底下也算「埋住了」：那条玻璃也不透。横向躲到条子外头就没事。
  assert.equal(buried({ x: INDEX.w, y: INDEX.dy, r: 0, big: true }), false)
})

test('a card remembers the size it was dragged to, within limits', () => {
  assert.deepEqual(cardSize({ big: true }), BIG)
  assert.deepEqual(cardSize({ big: false }), TILE)
  // 牌子不跟着 resize 走：它是界面件，大小由索引条决定。
  assert.deepEqual(cardSize({ big: false, w: 500, h: 500 }), TILE)
  assert.deepEqual(cardSize({ big: true, w: 480, h: 420 }), { w: 480, h: 420 })
  // 拖过头就贴到边界上，不会出现一张占满整屏的卡。
  assert.deepEqual(cardSize({ big: true, w: 5000, h: 5000 }), MAX_CARD)
  assert.deepEqual(cardSize({ big: true, w: 10, h: 10 }), MIN_CARD)
})

test('when the wall is full, a card is still returned instead of throwing', () => {
  const taken = Array.from({ length: 400 }, (_, i) => ({ x: (i % 20) * 40, y: Math.floor(i / 20) * 40, r: 0 }))
  const spot = freeSpot({ x: 5000, y: 5000, r: 0 }, taken)
  assert.ok(Number.isFinite(spot.x) && Number.isFinite(spot.y))
})

// ── geometry: the camera ────────────────────────────────────

test('the camera fits the wall into the window, and never zooms in past 1', () => {
  const wide = fitCam([], { w: 1600, h: 900 })
  assert.ok(wide.s <= 1)
  assert.equal(wide.x, 800)
  assert.equal(wide.y, 450)
  // A wall spread far out needs a smaller camera.
  const spread = fitCam([{ x: 4000, y: 3000, r: 0, big: true }], { w: 1000, h: 700 })
  assert.ok(spread.s < wide.s)
  // A tiny window clamps instead of shrinking to nothing.
  assert.ok(fitCam([{ x: 9000, y: 9000, r: 0, big: true }], { w: 200, h: 150 }).s >= 0.3)
})

test('the camera frames the desk even when nothing is pinned', () => {
  const cam = fitCam([], { w: 1000, h: 700 })
  // 台面（写字区 + 那一行）要整个框进去，否则一进来就是「尾巴被切掉一截」。
  const top = cam.y + (HUB.dy - HUB.h / 2) * cam.s
  const bottom = cam.y + (INDEX.dy + INDEX.h / 2) * cam.s
  assert.ok(top > 0, `desk top at ${top} is under the toolbar`)
  assert.ok(bottom < 700, `desk bottom at ${bottom} runs off the stage`)
})

test('zooming keeps the point under the cursor still', () => {
  const cam = { x: 100, y: 50, s: 1 }
  const at = { x: 300, y: 200 }
  const next = zoomAt(cam, at, 1.5, ZOOM)
  assert.equal(next.s, 1.5)
  const before = ((at.x - cam.x) / cam.s)
  const after = ((at.x - next.x) / next.s)
  assert.ok(Math.abs(before - after) < 1e-9)
})

test('zoom stops at the limits instead of running away', () => {
  assert.equal(zoomAt({ x: 0, y: 0, s: 1 }, { x: 0, y: 0 }, 100, ZOOM).s, ZOOM.max)
  assert.equal(zoomAt({ x: 0, y: 0, s: 1 }, { x: 0, y: 0 }, 0.001, ZOOM).s, ZOOM.min)
})

test('the same id always jitters the same way', () => {
  assert.equal(hash('2026-11-22T07-00-00-ab12'), hash('2026-11-22T07-00-00-ab12'))
  assert.notEqual(hash('a'), hash('b'))
  assert.ok(hash('') >= 0)
})

test('the streak counts back from today, and forgives a day not yet written', () => {
  const at = (daysAgo: number): number => Date.now() - daysAgo * 86_400_000
  const days = new Set([dayKey(at(0)), dayKey(at(1)), dayKey(at(2))])
  assert.equal(computeStreak(days), 3)
  assert.equal(computeStreak(new Set([dayKey(at(1)), dayKey(at(2))])), 2)
  assert.equal(computeStreak(new Set([dayKey(at(2)), dayKey(at(3))])), 0)
  assert.equal(computeStreak(new Set()), 0)
})

test('every category gets a tone, and an unknown one is still drawable', () => {
  const tones = ['工作', '想法', '待办', '参考', '生活', '未分类'].map(toneOf)
  assert.equal(new Set(tones).size, 6)
  assert.equal(toneOf('不认识的类别'), toneOf('未分类'))
})


// ── geometry: panning the desk ───────────────────────────────

test('panning within the limit is not touched', () => {
  const home = { x: 500, y: 350, s: 1 }
  const cam = { x: home.x + 40, y: home.y - 20, s: 1 }
  assert.deepEqual(clampPan(cam, home, { w: 1000, h: 700 }, true), cam)
  assert.deepEqual(clampPan(cam, home, { w: 1000, h: 700 }, false), cam)
})

test('dragging past the limit still moves, just less and less — never stuck', () => {
  const home = { x: 500, y: 350, s: 1 }
  const limit = panLimit({ w: 1000, h: 700 })
  const far = clampPan({ x: home.x + limit.x + 50, y: home.y, s: 1 }, home, { w: 1000, h: 700 }, true)
  const farther = clampPan({ x: home.x + limit.x + 400, y: home.y, s: 1 }, home, { w: 1000, h: 700 }, true)
  assert.ok(far.x > home.x + limit.x * 0.9, 'barely past the limit should barely be resisted')
  assert.ok(far.x < home.x + limit.x + 50, 'elastic pan must give some resistance')
  assert.ok(farther.x > far.x, 'dragging further still moves it further, just less per pixel')
})

test('releasing past the limit snaps back to the hard boundary, not the stretched position', () => {
  const home = { x: 500, y: 350, s: 1 }
  const limit = panLimit({ w: 1000, h: 700 })
  const out = clampPan({ x: home.x + limit.x + 300, y: home.y - limit.y - 300, s: 1 }, home, { w: 1000, h: 700 }, false)
  assert.equal(out.x, home.x + limit.x)
  assert.equal(out.y, home.y - limit.y)
})

test('the limit grows with the viewport, so a bigger window can wander further', () => {
  const small = panLimit({ w: 800, h: 600 })
  const large = panLimit({ w: 1600, h: 1200 })
  assert.ok(large.x > small.x && large.y > small.y)
})
