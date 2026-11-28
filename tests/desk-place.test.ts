import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DESK_CARD, MAX_CARD, MIN_CARD, clampOnDesk, deskSize, placeOnDesk, type DeskRect } from '../src/client/noteWall.ts'

// 桌面：输入框下方那块，点出来的大卡片可以随手拖。这里只验几何 ——
// 新卡不许压在别的卡上，拖动不许拖出左、上、右三边，大小不许越过上下限。

const overlaps = (a: DeskRect, b: DeskRect): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

test('the first card goes to the top-left corner', () => {
  assert.deepEqual(placeOnDesk(DESK_CARD, [], 1040), { x: 0, y: 0 })
})

test('new cards line up to the right, then wrap to the next row', () => {
  const taken: DeskRect[] = []
  const spots = []
  for (let i = 0; i < 4; i += 1) {
    const at = placeOnDesk(DESK_CARD, taken, 1040)
    taken.push({ ...at, ...DESK_CARD })
    spots.push(at)
  }
  assert.deepEqual(spots, [
    { x: 0, y: 0 },
    { x: DESK_CARD.w + 16, y: 0 },
    { x: (DESK_CARD.w + 16) * 2, y: 0 },
    { x: 0, y: DESK_CARD.h + 16 },
  ])
})

test('a placed card never overlaps another one, however the desk is filled', () => {
  const taken: DeskRect[] = [{ x: 140, y: 60, w: 400, h: 320 }, { x: 700, y: 10, w: 260, h: 500 }]
  for (let i = 0; i < 30; i += 1) {
    const size = { w: 220 + (i * 37) % 300, h: 132 + (i * 53) % 260 }
    const at = placeOnDesk(size, taken, 1040)
    const rect = { ...at, ...size }
    assert.ok(rect.x >= 0 && rect.y >= 0)
    assert.ok(rect.x === 0 || rect.x + rect.w <= 1040, `card ${i} sticks out on the right`)
    for (const other of taken) assert.ok(!overlaps(rect, other), `card ${i} overlaps ${JSON.stringify(other)}`)
    taken.push(rect)
  }
})

test('dragging stops at the left, top and right edges but not at the bottom', () => {
  const card = { w: 300, h: 230 }
  assert.deepEqual(clampOnDesk({ x: -50, y: -80, ...card }, 1000), { x: 0, y: 0, ...card })
  assert.deepEqual(clampOnDesk({ x: 900, y: 5000, ...card }, 1000), { x: 700, y: 5000, ...card })
})

test('card size stays within the limits and never wider than the desk', () => {
  assert.deepEqual(deskSize({}, 1040), DESK_CARD)
  assert.deepEqual(deskSize({ w: 10, h: 10 }, 1040), MIN_CARD)
  assert.deepEqual(deskSize({ w: 5000, h: 5000 }, 2000), MAX_CARD)
  assert.equal(deskSize({ w: 600 }, 400).w, 400)
  assert.equal(deskSize({}, 260).w, 260)
})
