import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HUB, INDEX, MID, buried, freeSpot, overHole, spotFree, type Slot } from '../src/client/noteWall.ts'

// 桌面上的中卡片：从写字台往外绕着找空位。这里只验几何 ——
// 一张接一张贴上去，既不压写字台（和它下面那一行），也不压已经贴着的卡。

const mid = (spot: { x: number; y: number }): Slot => ({ x: spot.x, y: spot.y, r: 0, big: true, w: MID.w, h: MID.h })

const overlaps = (a: Slot, b: Slot): boolean =>
  Math.abs(a.x - b.x) < MID.w && Math.abs(a.y - b.y) < MID.h

test('a mid card is a sticky note, not a full card', () => {
  assert.deepEqual(MID, { w: 232, h: 186 })
})

test('the desk row sits under the capture desk with a gap', () => {
  assert.ok(INDEX.dy - INDEX.h / 2 >= HUB.dy + HUB.h / 2 + 8)
})

test('cards pinned one after another never land on the desk or on each other', () => {
  const taken: Slot[] = []
  for (let i = 0; i < 40; i += 1) {
    const at = freeSpot({ x: 0, y: 0, r: 0 }, taken, MID)
    const slot = mid(at)
    assert.equal(overHole(slot), false, `card ${i} covers the desk`)
    for (const other of taken) assert.ok(!overlaps(slot, other), `card ${i} lands on ${other.x},${other.y}`)
    taken.push(slot)
  }
})

test('the first cards stay close to the desk instead of flying off', () => {
  const at = freeSpot({ x: 0, y: 0, r: 0 }, [], MID)
  assert.ok(Math.hypot(at.x, at.y) < 600, `first card is ${Math.round(Math.hypot(at.x, at.y))} away`)
})

test('a card dropped on the desk is pushed off it; one dropped elsewhere fits as it is', () => {
  const pushed = freeSpot({ x: 0, y: 40, r: 0 }, [], MID)
  assert.equal(overHole(mid(pushed)), false)
  assert.equal(spotFree(mid({ x: 700, y: 0 }), [], 12), true)
})

test('a spot buried under the desk counts as never placed', () => {
  assert.equal(buried(mid({ x: 100, y: 20 })), true)
  assert.equal(buried(mid({ x: 600, y: 20 })), false)
})
