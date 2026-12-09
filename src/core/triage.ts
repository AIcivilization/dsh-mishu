/**
 * What an item asks of you, and how soon: the board's sorting, the top
 * digest and the brief all read it from here.
 *
 * Five kinds of action, by what you would do (the source is a label, not a
 * category — "someone is waiting" is the same job on GitHub or in mail):
 *
 *   reply  someone is waiting on you: feedback on your repos, a review
 *          requested, a mention, an assignment, a person's mail, an invite
 *   fix    something is broken: CI failing, a private vulnerability report
 *   do     something to get done: what you told it (bills, renewals,
 *          documents), what you said you would look at, a bill by mail
 *   look   worth a glance: "they say it is solved", your PR moved, a page
 *          you watch changed, something the rules do not know yet
 *   fyi    just so you know: a fork running upstream schedules, newsletters,
 *          automated mail, sign-in codes
 *
 * Three levels of urgency, by fixed rules so the answer is the same every
 * time and can always say why:
 *
 *   today  a person is waiting, a vulnerability report, due today or
 *          overdue up to a week, a promise of yours that came due, a meeting invite
 *   week   broken builds, bills within three days, overdue over a week
 *          (probably done, never marked), glances worth taking
 *   later  everything that only informs
 *
 * Nothing here calls a model: the same board gives the same answer.
 */

import { bi, type Bi, type Lang } from './i18n.ts'
import type { Matter } from './store.ts'
import { daysBetween } from './time.ts'

export type Action = 'reply' | 'fix' | 'do' | 'look' | 'fyi'
export type Urgency = 'today' | 'week' | 'later'

export const ACTIONS: readonly Action[] = ['reply', 'fix', 'do', 'look', 'fyi']
export const URGENCIES: readonly Urgency[] = ['today', 'week', 'later']

export const ACTION_LABELS: Record<Action, Bi> = {
  reply: bi('有人等你回', 'Waiting on you'),
  fix: bi('要你修', 'To fix'),
  do: bi('要你办', 'To do'),
  look: bi('要你看一眼', 'To glance at'),
  fyi: bi('知道就行', 'Just so you know'),
}

export const URGENCY_LABELS: Record<Urgency, Bi> = {
  today: bi('今天', 'Today'),
  week: bi('这周', 'This week'),
  later: bi('不急', 'No rush'),
}

const ACTION_OF: Record<string, Action> = {
  'review-requested': 'reply', mentioned: 'reply', assigned: 'reply',
  'feedback-new': 'reply', 'feedback-reply': 'reply', 'feedback-waiting': 'reply',
  'mail-to-you': 'reply', 'mail-invite': 'reply', 'mail-known': 'reply', 'mail-important': 'reply',
  'ci-failing': 'fix', 'feedback-security': 'fix',
  manual: 'do', 'feedback-promised': 'do', 'mail-bill': 'do',
  'feedback-thanked': 'look', 'feedback-asked': 'look', 'your-pr': 'look', 'pr-activity': 'look', 'issue-activity': 'look',
  'commit-comment': 'look', 'watch-new': 'look', 'watch-changed': 'look', 'watch-keyword': 'look',
  'mail-cc': 'look', 'mail-github': 'look', reopened: 'look', unclassified: 'look', 'check-failed': 'look',
  'fork-upstream-schedule': 'fyi', 'mail-newsletter': 'fyi', 'mail-automated': 'fyi', 'mail-code': 'fyi', 'mail-promo': 'fyi', 'mail-promo-rule': 'fyi',
}

/** Glances worth taking this week rather than whenever. */
const LOOK_THIS_WEEK = new Set(['feedback-thanked', 'your-pr', 'pr-activity', 'issue-activity', 'commit-comment', 'watch-keyword', 'reopened'])

export interface Triage {
  action: Action
  urgency: Urgency
  /** Why it sits at this level, in a few words ("已经等了 2 天"). */
  why: Bi
}

const DAY = 86_400_000

/** Days overdue after which a reminder drops from "today" to "this week" (explain.ts says the same). */
const LONG_OVERDUE = 7

/** "today" / "2 days", from when the other side last spoke. */
function waited(m: Matter, now: number): Bi {
  const days = m.activityAt === null ? 0 : Math.floor((now - m.activityAt) / DAY)
  return days <= 0 ? bi('今天刚来', 'arrived today') : bi(`已经等了 ${days} 天`, `waiting ${days} day${days === 1 ? '' : 's'}`)
}

/** What an open item asks of you and how soon, with the reason in a few words. */
export function triage(m: Matter, today: string, now: number): Triage {
  const reason = m.reason ?? 'unclassified'
  const action = ACTION_OF[reason] ?? 'look'

  if (reason === 'feedback-security') return { action, urgency: 'today', why: bi('私下的漏洞报告，最优先', 'private vulnerability report: first') }

  if (action === 'reply') {
    if (reason === 'mail-to-you') return { action, urgency: 'week', why: bi('真人写给你的信', 'a person wrote to you') }
    if (reason === 'mail-known') return { action, urgency: 'today', why: bi('你写过信的人来信了', 'someone you write to') }
    if (reason === 'mail-important') return { action, urgency: 'today', why: bi('你说过这个发件人重要', 'a sender you marked important') }
    if (reason === 'mail-invite') return { action, urgency: 'today', why: bi('会议邀请，要给个答复', 'a meeting invite to answer') }
    const wait = waited(m, now)
    return { action, urgency: 'today', why: bi(`有人在等你，${wait.zh}`, `someone is waiting, ${wait.en}`) }
  }

  if (action === 'do') {
    if (reason === 'feedback-promised') return { action, urgency: 'today', why: bi('你答应过要看，日子到了', 'you said you would look; it is time') }
    if (reason === 'mail-bill') return { action, urgency: 'week', why: bi('账单，这周处理', 'a bill to settle this week') }
    if (m.dueDay === null) return { action, urgency: 'week', why: bi('你交代的事', 'something you told me') }
    const days = daysBetween(today, m.dueDay)
    // Long overdue: shouting "today" every day for weeks only teaches you to stop looking.
    if (days < -LONG_OVERDUE) return { action, urgency: 'week', why: bi(`过期 ${-days} 天了，办了就标一下`, `${-days} days overdue: mark it if done`) }
    if (days < 0) return { action, urgency: 'today', why: bi(`已经过期 ${-days} 天`, `${-days} day${days === -1 ? '' : 's'} overdue`) }
    if (days === 0) return { action, urgency: 'today', why: bi('今天到期', 'due today') }
    if (days <= 3) return { action, urgency: 'week', why: bi(`${days} 天后到期`, `due in ${days} day${days === 1 ? '' : 's'}`) }
    return { action, urgency: 'later', why: bi(`${days} 天后到期`, `due in ${days} days`) }
  }

  if (action === 'fix') return { action, urgency: 'week', why: bi('坏了不会自己好，这周修掉', 'broken until fixed: this week') }

  if (action === 'look') {
    if (reason === 'feedback-thanked') return { action, urgency: 'week', why: bi('对方说解决了，去关掉', 'they say it is solved: close it') }
    if (reason === 'feedback-asked') return { action, urgency: 'later', why: bi('对方一直没回，可以考虑关掉', 'no answer for a long time: consider closing') }
    if (LOOK_THIS_WEEK.has(reason)) return { action, urgency: 'week', why: bi('有新动态，看一眼', 'something moved: take a look') }
    return { action, urgency: 'later', why: bi('有空看一眼', 'when you have a moment') }
  }

  return { action, urgency: 'later', why: bi('知道就行，不用做什么', 'nothing to do') }
}

const rank = (u: Urgency) => URGENCIES.indexOf(u)
const order = (a: Action) => ACTIONS.indexOf(a)

/**
 * Most urgent first; within a level, by kind of action; within that, the
 * longest-waiting reply and the earliest due day first.
 */
export function compareTriaged(a: { m: Matter; t: Triage }, b: { m: Matter; t: Triage }): number {
  return rank(a.t.urgency) - rank(b.t.urgency)
    || order(a.t.action) - order(b.t.action)
    || (a.m.dueDay ?? '9999').localeCompare(b.m.dueDay ?? '9999')
    || (a.m.activityAt ?? Infinity) - (b.m.activityAt ?? Infinity)
    || a.m.id - b.m.id
}

/** The higher of two urgencies. */
export function moreUrgent(a: Urgency, b: Urgency): Urgency {
  return rank(a) <= rank(b) ? a : b
}

export const actionLabel = (action: Action, lang: Lang): string => ACTION_LABELS[action][lang]
export const urgencyLabel = (urgency: Urgency, lang: Lang): string => URGENCY_LABELS[urgency][lang]
