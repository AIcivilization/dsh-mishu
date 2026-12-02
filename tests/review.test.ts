import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyVerdict } from '../src/core/fold.ts'
import { bi, encode } from '../src/core/i18n.ts'
import { holdRule, setStatusByUser, snoozeByUser } from '../src/core/matters.ts'
import { notifyTick, saveNotifySettings, type Channel, type Message } from '../src/core/notify.ts'
import { buildReview, periodsEndingOn, periodSpan, recordSync, reviewText, spanLabel } from '../src/core/review.ts'
import { MishuStore } from '../src/core/store.ts'
import { buildBoard } from '../src/core/board.ts'

/** Tuesday 2026-12-01 09:00 in Shanghai (tests run in that zone). */
const NOW = Date.parse('2026-12-01T09:00:00+08:00')
const TODAY = '2026-12-01'
const DAY = 86_400_000
const at = (day: string, hhmm = '10:00') => Date.parse(`${day}T${hhmm}:00+08:00`)

test('periods: weeks start on Monday, months and quarters on their first day, offsets go back', () => {
  assert.deepEqual(periodSpan('week', TODAY, 0), { period: 'week', offset: 0, from: '2026-11-30', until: '2026-12-07' })
  assert.deepEqual(periodSpan('week', TODAY, 1), { period: 'week', offset: 1, from: '2026-11-23', until: '2026-11-30' })
  assert.deepEqual(periodSpan('week', '2026-11-29', 0).from, '2026-11-23', 'Sunday belongs to the week that began on Monday')
  assert.deepEqual(periodSpan('month', TODAY, 1), { period: 'month', offset: 1, from: '2026-11-01', until: '2026-12-01' })
  assert.deepEqual(periodSpan('quarter', TODAY, 0), { period: 'quarter', offset: 0, from: '2026-10-01', until: '2027-01-01' })
  assert.deepEqual(periodSpan('quarter', TODAY, 4), { period: 'quarter', offset: 4, from: '2025-10-01', until: '2026-01-01' })
  assert.equal(spanLabel(periodSpan('week', TODAY, 0), TODAY, 'zh'), '本周（11月30日–12月6日）')
  assert.equal(spanLabel(periodSpan('week', TODAY, 1), TODAY, 'en'), 'Last week (Nov 23 – Nov 29)')
  assert.equal(spanLabel(periodSpan('month', TODAY, 2), TODAY, 'zh'), '2026年10月')
  assert.equal(spanLabel(periodSpan('quarter', TODAY, 1), TODAY, 'zh'), '上季度（2026年第3季度）')
  assert.equal(spanLabel(periodSpan('quarter', TODAY, 0), TODAY, 'en'), 'This quarter (Q4 2026)')
  assert.deepEqual(periodsEndingOn('2026-11-30'), ['week'])
  assert.deepEqual(periodsEndingOn('2026-12-01'), ['month'])
  assert.deepEqual(periodsEndingOn('2027-01-01'), ['month', 'quarter'])
  assert.deepEqual(periodsEndingOn('2026-12-02'), [])
})

test('a source that is down leaves one line when it fails and one when it is back', () => {
  const store = MishuStore.open(':memory:')
  const error = bi('连不上', 'unreachable')
  recordSync(store, 'mail.1', bi('邮箱 工作', 'mailbox work'), error, at('2026-11-24', '08:00'))
  recordSync(store, 'mail.1', bi('邮箱 工作', 'mailbox work'), error, at('2026-11-24', '08:05'))
  recordSync(store, 'mail.1', bi('邮箱 工作', 'mailbox work'), undefined, at('2026-11-24', '11:00'))
  recordSync(store, 'mail.1', bi('邮箱 工作', 'mailbox work'), undefined, at('2026-11-24', '11:05'))
  recordSync(store, 'github', bi('GitHub 通知', 'GitHub notifications'), error, at('2026-11-28', '09:00'))
  assert.deepEqual(store.logSince(0).map(l => l.type), ['sync-down', 'sync-up', 'sync-down'])
  const review = buildReview(store, { now: NOW, lang: 'zh', period: 'week', offset: 1 })
  assert.deepEqual(review.mistakes.outages.map(o => [o.label, o.to === null, o.error]), [['GitHub 通知', true, '连不上'], ['邮箱 工作', false, '连不上']])
})

function notebook() {
  const store = MishuStore.open(':memory:')
  const t = (zh: string) => encode(bi(zh, zh))
  // Last week (11-23 … 11-29).
  const feedback = store.insertMatter({ key: 'gh:fb:1', source: 'github', kind: 'issue', title: t('demo-app #12 崩溃'), url: 'https://github.com/example-org/demo-app/issues/12', status: 'open', reason: 'feedback-new', activityAt: at('2026-11-23') }, at('2026-11-23'))
  const merged = store.insertMatter({ key: 'gh:pr:3', source: 'github', kind: 'pr', title: t('换掉旧的解析器'), status: 'done', reason: 'merged' }, at('2026-11-24'))
  store.bumpRule('merged', 'fired')
  const ci = store.insertMatter({ key: 'gh:ci:1', source: 'github', kind: 'ci', title: t('CI 通过'), status: 'done', reason: 'recovered' }, at('2026-11-24'))
  store.bumpRule('recovered', 'fired')
  const bill = store.insertMatter({ key: 'manual:1', source: 'manual', kind: 'bill', title: t('交电费'), status: 'open', reason: 'manual', dueDay: '2026-11-25' }, at('2026-11-23'))
  const news = [1, 2, 3].map(i => store.insertMatter({ key: `mail:n${i}`, source: 'mail', kind: 'mail', title: t(`周报 ${i}`), status: 'open', reason: 'mail-newsletter' }, at('2026-11-25')))
  for (const n of news) setStatusByUser(store, n.id, 'dismissed', at('2026-11-26'))
  setStatusByUser(store, merged.id, 'open', at('2026-11-27'))
  snoozeByUser(store, bill.id, '2026-11-27', at('2026-11-25'))
  snoozeByUser(store, bill.id, '2026-11-29', at('2026-11-27'))
  store.log(at('2026-11-28', '09:00'), 'notify', { kind: 'brief', count: 2, results: [{ channel: 'desktop', ok: true }, { channel: 'feishu', ok: false, why: bi('飞书说机器人被移除了', 'the bot was removed') }] })
  store.log(at('2026-11-28', '20:00'), 'mail-send-failed', { account: 1, draft: 'd1', why: bi('收件人地址不对', 'bad recipient') })
  // The week before (11-16 … 11-22).
  store.insertMatter({ key: 'gh:old', source: 'github', kind: 'issue', title: t('旧的'), status: 'open', reason: 'mentioned', activityAt: at('2026-11-16') }, at('2026-11-16'))
  return { store, feedback, merged, ci, bill }
}

test('the review counts what came in, what you did, what it closed, and what is still open', () => {
  const { store } = notebook()
  const review = buildReview(store, { now: NOW, lang: 'zh', period: 'week', offset: 1 })
  assert.equal(review.label, '上周（11月23日–11月29日）')
  assert.deepEqual(review.totals, { arrived: 7, handled: 3, closedForYou: 1, closedElsewhere: 0, stillOpen: 3 })
  assert.deepEqual(review.previous, { arrived: 1, handled: 0, closedForYou: 0, closedElsewhere: 0, stillOpen: 1 })
  assert.deepEqual(review.handledBy.map(c => [c.label, c.count]), [['知道就行', 3]])
  assert.deepEqual(review.closedReasons.map(c => [c.label, c.count]), [['已恢复', 1]])
  assert.deepEqual(review.sources.map(s => [s.label, s.arrived, s.closed]), [['GitHub', 3, 1], ['邮件', 3, 3], ['交代的事', 1, 0]])
  assert.equal(review.headline, '上周：新来 7 件，你处理了 3 件，替你关掉 1 件，关错 1 件，出过 2 次差错，还拖着 3 件。')
})

test('still dragging: people waiting longest, overdue, put off again and again, open longest', () => {
  const { store } = notebook()
  const review = buildReview(store, { now: NOW, lang: 'zh', period: 'week', offset: 1 })
  const groups = Object.fromEntries(review.lingering.map(g => [g.key, g.items.map(i => `${i.name} ${i.why}`)]))
  assert.deepEqual(groups.waiting, ['旧的 等了 14 天', 'demo-app #12 等了 7 天'])
  assert.deepEqual(groups.overdue, ['交电费 过期 6 天'])
  assert.equal(groups.snoozed, undefined, 'already listed as overdue: each item once')
})

test('what it got wrong: rules you undid, reminders that did not arrive, mail that did not go', () => {
  const { store } = notebook()
  const review = buildReview(store, { now: NOW, lang: 'zh', period: 'week', offset: 1 })
  assert.deepEqual(review.mistakes.reopened.map(r => [r.name, r.ruleLabel, r.why]), [['换掉旧的解析器', '已合并', '现在还开着']])
  assert.deepEqual(review.mistakes.rules.map(r => [r.reason, r.fired, r.corrected, r.correctedNow, r.held]), [['merged', 1, 1, 1, false]])
  assert.deepEqual(review.mistakes.failures.map(f => [f.label, f.count, f.detail, f.fix]), [
    ['定时邮件没发出去', 1, '收件人地址不对', 'mail'],
    ['飞书提醒没送到', 1, '飞书说机器人被移除了', 'notify'],
  ])
  assert.equal(review.mistakes.total, 3)
  assert.deepEqual(review.quiet.map(q => [q.label, q.count]), [['群发邮件', 3]], 'three newsletters, all dismissed, none kept')
  const text = reviewText(review, 'zh')
  assert.match(text, /关错：#\d+ 换掉旧的解析器（规则「已合并」关的，你又打开了）/)
  assert.doesNotMatch(text, /token|password/i)
  const empty = buildReview(store, { now: NOW, lang: 'en', period: 'week', offset: 3 })
  assert.equal(empty.mistakes.total, 0)
  assert.equal(empty.earliest, true, 'nothing older: no earlier period to go to')
})

test('"ask me first": a held rule hands what it would close to you, on every source; release lets it close again', () => {
  const { store } = notebook()
  holdRule(store, 'mail-newsletter', true, NOW)
  const verdict = {
    matterKey: 'mail:n9', kind: 'mail', title: bi('周报 9', 'Weekly 9'), url: null, status: 'done' as const, reason: 'mail-newsletter', note: null,
    explain: { what: bi('群发', 'bulk'), why: bi('群发邮件', 'bulk mail'), fix: bi('', '') },
  }
  const held = applyVerdict(store, 'mail', { ...verdict, activityAt: NOW }, NOW, { opened: 0, closed: 0 })
  assert.equal(held.status, 'open')
  assert.match(held.note ?? '', /先问你/)
  const review = buildReview(store, { now: NOW, lang: 'zh', period: 'week', offset: 0 })
  assert.equal(review.mistakes.rules.find(r => r.reason === 'mail-newsletter')?.held, true)

  holdRule(store, 'mail-newsletter', false, NOW + 1)
  const closed = applyVerdict(store, 'mail', { ...verdict, matterKey: 'mail:n10', activityAt: NOW }, NOW, { opened: 0, closed: 0 })
  assert.equal(closed.status, 'done')
  assert.deepEqual(store.logSince(NOW).map(l => l.type).filter(t => t.startsWith('rule-')), ['rule-hold', 'rule-release'])
})

test('the look back goes out once when a period ends, at the brief time, one line per period', async () => {
  const { store } = notebook()
  const sent: Message[] = []
  const channel: Channel = { id: 'desktop', status: async () => ({ available: true }), send: async (m) => { sent.push(m) } }
  saveNotifySettings(store, { timeZone: 'Asia/Shanghai', brief: { enabled: false, time: '09:00' }, urgent: false }, NOW)
  const tick = (now: number) => notifyTick({ store, now, lang: 'zh', channels: [channel], board: () => buildBoard(store, { now, lang: 'zh', github: { enabled: true, markRead: 'shadow' } }) })
  await tick(at('2026-11-30', '08:00'))
  await tick(at('2026-11-30', '08:59'))
  assert.equal(sent.length, 0, 'not before the brief time')
  await tick(at('2026-11-30', '09:00'))
  await tick(at('2026-11-30', '10:00'))
  assert.deepEqual(sent.map(m => m.title), ['小秘书 · 上周回顾'])
  assert.match(sent[0]!.text, /^小秘书 · 上周回顾\n上周：新来 7 件/)
  await tick(at('2026-12-01', '09:30'))
  assert.deepEqual(sent.map(m => m.title), ['小秘书 · 上周回顾', '小秘书 · 上月回顾'])
  saveNotifySettings(store, { review: { week: false, month: true, quarter: true } }, NOW)
  await tick(at('2026-12-07', '09:30'))
  assert.equal(sent.length, 2, 'turned off: no weekly look back')
  void DAY
})
