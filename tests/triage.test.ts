import assert from 'node:assert/strict'
import { test } from 'node:test'
import { REASON_LABELS } from '../src/core/brief.ts'
import { CLOSING_REASONS } from '../src/core/github/rules.ts'
import type { Matter } from '../src/core/store.ts'
import { ACTIONS, compareTriaged, triage, type Action, type Urgency } from '../src/core/triage.ts'

const NOW = Date.parse('2026-12-01T09:00:00+08:00')
const TODAY = '2026-12-01'
const DAY = 86_400_000

const matter = (over: Partial<Matter>): Matter => ({
  id: 1, key: 'k', source: 'github', kind: 'issue', title: 't', note: null, url: null, status: 'open', reason: 'unclassified',
  closedBy: null, dueDay: null, remindDay: null, seriesId: null, createdAt: NOW, updatedAt: NOW, closedAt: null,
  activityAt: NOW, overrideAt: null, snoozeUntil: null, explain: null, ...over,
})

const of = (over: Partial<Matter>): [Action, Urgency, string] => {
  const t = triage(matter(over), TODAY, NOW)
  return [t.action, t.urgency, t.why.zh]
}

test('every reason that can stand on "to handle" has a kind of action and a level', () => {
  // Reasons that only ever close an item never need one.
  const closing = new Set<string>([
    ...CLOSING_REASONS, 'read-on-github', 'feedback-answered', 'feedback-merged', 'feedback-unwatched', 'feedback-their-turn', 'feedback-assigned',
    'feedback-security-handled', 'done-by-you', 'dismissed-by-you', 'read-in-mail', 'account-removed', 'watch-removed',
    'manual-rolled', 'note-changed',
  ])
  const unplaced = Object.keys(REASON_LABELS).filter(reason => !closing.has(reason)).filter((reason) => {
    // The fallback is "look · later"; a reason that lands there must mean it.
    const t = triage(matter({ reason }), TODAY, NOW)
    return t.action === 'look' && t.urgency === 'later' && !['unclassified', 'check-failed', 'feedback-asked', 'watch-new', 'watch-changed', 'mail-cc', 'mail-github'].includes(reason)
  })
  assert.deepEqual(unplaced, [], 'a new reason needs a place in triage.ts')
})

test('people waiting, vulnerability reports, due today and promises come due are today', () => {
  assert.deepEqual(of({ reason: 'feedback-new' }), ['reply', 'today', '有人在等你，今天刚来'])
  assert.deepEqual(of({ reason: 'feedback-waiting', activityAt: NOW - 3 * DAY }), ['reply', 'today', '有人在等你，已经等了 3 天'])
  assert.deepEqual(of({ reason: 'review-requested', activityAt: NOW - DAY }), ['reply', 'today', '有人在等你，已经等了 1 天'])
  assert.deepEqual(of({ reason: 'feedback-security' }), ['fix', 'today', '私下的漏洞报告，最优先'])
  assert.deepEqual(of({ reason: 'feedback-promised' }), ['do', 'today', '你答应过要看，日子到了'])
  assert.deepEqual(of({ reason: 'mail-invite', source: 'mail' }), ['reply', 'today', '会议邀请，要给个答复'])
  assert.deepEqual(of({ reason: 'manual', source: 'manual', dueDay: '2026-11-28' }), ['do', 'today', '已经过期 3 天'])
  assert.deepEqual(of({ reason: 'manual', source: 'manual', dueDay: TODAY }), ['do', 'today', '今天到期'])
  assert.deepEqual(of({ reason: 'manual', source: 'manual', dueDay: '2026-11-24' }), ['do', 'today', '已经过期 7 天'])
})

test('broken builds, bills within days and glances worth taking are this week; the rest no rush', () => {
  assert.deepEqual(of({ reason: 'ci-failing' }), ['fix', 'week', '坏了不会自己好，这周修掉'])
  assert.deepEqual(of({ reason: 'manual', source: 'manual', dueDay: '2026-12-03' }), ['do', 'week', '2 天后到期'])
  assert.deepEqual(of({ reason: 'manual', source: 'manual', dueDay: '2026-12-20' }), ['do', 'later', '19 天后到期'])
  assert.deepEqual(of({ reason: 'mail-bill', source: 'mail' }), ['do', 'week', '账单，这周处理'])
  assert.deepEqual(of({ reason: 'mail-to-you', source: 'mail' }), ['reply', 'week', '真人写给你的信'])
  assert.deepEqual(of({ reason: 'feedback-thanked' }), ['look', 'week', '对方说解决了，去关掉'])
  assert.deepEqual(of({ reason: 'feedback-asked' }), ['look', 'later', '对方一直没回，可以考虑关掉'])
  assert.deepEqual(of({ reason: 'fork-upstream-schedule' }), ['fyi', 'later', '知道就行，不用做什么'])
  assert.deepEqual(of({ reason: 'mail-newsletter', source: 'mail' }), ['fyi', 'later', '知道就行，不用做什么'])
  assert.deepEqual(of({ reason: 'something-new-and-unknown' }), ['look', 'later', '有空看一眼'], 'unknown reasons still land somewhere')
})

test('overdue more than a week drops to this week and asks whether it was done', () => {
  assert.deepEqual(of({ reason: 'manual', source: 'manual', dueDay: '2026-11-23' }), ['do', 'week', '过期 8 天了，办了就标一下'])
  assert.deepEqual(of({ reason: 'manual', source: 'manual', dueDay: '2026-10-18' }), ['do', 'week', '过期 44 天了，办了就标一下'])
})

test('the order: level, then kind of action, then the earliest due and the longest wait', () => {
  const items = [
    matter({ id: 1, reason: 'fork-upstream-schedule' }),
    matter({ id: 2, reason: 'ci-failing' }),
    matter({ id: 3, reason: 'feedback-new', activityAt: NOW - DAY }),
    matter({ id: 4, reason: 'feedback-reply', activityAt: NOW - 5 * DAY }),
    matter({ id: 5, reason: 'manual', source: 'manual', dueDay: TODAY }),
  ].map(m => ({ m, t: triage(m, TODAY, NOW) })).sort(compareTriaged)
  assert.deepEqual(items.map(x => x.m.id), [4, 3, 5, 2, 1], 'the longest-waiting person first, then what is due today, then this week, then the rest')
  assert.deepEqual([...ACTIONS], ['reply', 'fix', 'do', 'look', 'fyi'])
})
