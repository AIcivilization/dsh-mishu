// 墙面摆位的后台那一半。
//
// 页面发上来的是用户拖出来的数字，而且是**可以存下来的**数字 —— 这条路由要
// 同时干两件事：把一份坏布局夹回能用的范围（坏数据最多让卡片回中间，不能让
// 记事本打不开），以及在读的时候把已经不在了的便签从墙上剔掉（删掉的便签
// 留下的坐标，谁也不该再看到）。两件事都只有在这里才能测。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { noteHandlers, type NoteApiDeps } from '../src/dsh/notes-api.ts'
import { captureNote, purgeNote, setNoteStatus } from '../src/core/notes/note.ts'
import { MishuStore } from '../src/core/store.ts'
import type { Lang } from '../src/core/i18n.ts'
import { at } from './helpers.ts'


const NOW = at('2026-11-15')

function api(db: MishuStore) {
  const deps: NoteApiDeps = {
    store: () => db,
    organize: () => { throw new Error('no model in these tests') },
    hasModel: () => false,
    organiseAllowed: () => false,
    now: () => NOW,
    fixedLang: () => undefined,
    detectLang: (value): Lang => (value === 'en' ? 'en' : 'zh'),
    counts: target => target.noteCounts(),
  }
  const routes = noteHandlers(deps)
  const call = routes['/note-layout']
  assert.ok(call !== undefined, 'the wall has nowhere to keep its positions')
  return async (body: Record<string, unknown>) => call(body)
}

const spot = (x: number, y: number, r = 0) => ({ x, y, r })


test('a wall that was never arranged comes back empty, not as an error', async () => {
  const layout = api(MishuStore.open(':memory:'))
  const reply = await layout({ lang: 'zh' })
  assert.deepEqual(reply.layout, { pinned: [], spots: {} })
})

test('what the page drags out is what the next read gives back', async () => {
  const db = MishuStore.open(':memory:')
  const layout = api(db)
  const id = captureNote(db, { text: '买猫粮' }, NOW).note.id
  await layout({ lang: 'zh', set: true, layout: { pinned: [id], spots: { [id]: spot(120, -80, 4.5) } } })

  const reply = await layout({ lang: 'zh' })
  assert.deepEqual(reply.layout, { pinned: [id], spots: { [id]: spot(120, -80, 4.5) } })
})

test('a position survives a restart: it lives in the kv table, not in memory', async () => {
  const db = MishuStore.open(':memory:')
  const id = captureNote(db, { text: '买猫粮' }, NOW).note.id
  await api(db)({ lang: 'zh', set: true, layout: { pinned: [id], spots: { [id]: spot(60, 40) } } })
  // 同一个文件、新开一次 —— 摆位要是只活在闭包里，这一下就没了。
  assert.deepEqual(db.get('notes.layout'), { pinned: [id], spots: { [id]: spot(60, 40) } })
})

test('a hostile layout is clamped, never refused: cards go back to the middle instead', async () => {
  const db = MishuStore.open(':memory:')
  const id = captureNote(db, { text: '买猫粮' }, NOW).note.id
  const layout = api(db)
  const reply = await layout({
    lang: 'zh',
    set: true,
    layout: { pinned: [id, id, 42, ''], spots: { [id]: { x: 9e9, y: -9e9, r: 900 }, ghost: spot(10, 10) } },
  })
  const kept = reply.layout as { pinned: unknown[]; spots: Record<string, { x: number; y: number; r: number }> }
  assert.deepEqual(kept.pinned, [id], 'duplicates and non-strings dropped')
  assert.deepEqual(kept.spots[id], { x: 20_000, y: -20_000, r: 8 }, 'coords clamped, tilt clamped')
  assert.equal(kept.spots.ghost, undefined, 'a spot for something not pinned is not a place on the wall')
})

test('junk where the layout should be does not throw, it reads as an empty wall', async () => {
  const db = MishuStore.open(':memory:')
  db.set('notes.layout', 'not a layout at all')
  assert.deepEqual((await api(db)({ lang: 'zh' })).layout, { pinned: [], spots: {} })
})

test('a deleted note leaves the wall: its coordinates are dropped on the way out', async () => {
  const db = MishuStore.open(':memory:')
  const layout = api(db)
  const stay = captureNote(db, { text: '买猫粮' }, NOW).note.id
  const gone = captureNote(db, { text: '交水费' }, NOW).note.id
  await layout({
    lang: 'zh',
    set: true,
    layout: { pinned: [stay, gone], spots: { [stay]: spot(100, 0), [gone]: spot(-100, 0) } },
  })

  purgeNote(db, gone, NOW)

  const reply = await layout({ lang: 'zh' })
  assert.deepEqual(reply.layout, { pinned: [stay], spots: { [stay]: spot(100, 0) } })
  // 而且顺手写回去了：不是每次都靠读的时候过滤，留下的那个孤坐标不该一直待在库里。
  assert.deepEqual(db.get('notes.layout'), { pinned: [stay], spots: { [stay]: spot(100, 0) } })
})

test('an archived note keeps its place: only a purge takes a card off the wall', async () => {
  const db = MishuStore.open(':memory:')
  const layout = api(db)
  const id = captureNote(db, { text: '买猫粮' }, NOW).note.id
  await layout({ lang: 'zh', set: true, layout: { pinned: [id], spots: { [id]: spot(50, 50, 2) } } })
  // 归档只是换了档，便签还在，摆位也还该在。
  setNoteStatus(db, id, 'archived', NOW)
  assert.deepEqual((await layout({ lang: 'zh' })).layout, { pinned: [id], spots: { [id]: spot(50, 50, 2) } })
})
