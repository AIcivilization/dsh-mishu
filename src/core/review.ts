/**
 * Looking back: a week, a month or a quarter — what came in, what you and
 * the secretary did with it, what is still dragging, and what the secretary
 * got wrong.
 *
 * Everything is counted from the notebook by fixed rules, so the same period
 * reads the same every time; "+AI" can turn it into prose afterwards.
 *
 * Where the numbers come from:
 *   - matters: when each arrived and when and by whom it was closed. A matter
 *     keeps only its latest state, so something a rule closed and you later
 *     closed yourself counts once, as yours.
 *   - the log: what you closed and what it was before, rules you corrected,
 *     snoozes, reminders that did not arrive, scheduled mail that failed,
 *     sources that could not be reached (a "down" and an "up" line each).
 *   - rule stats: how often each rule closed something and how often you undid it.
 * Titles never go to the log; the page takes them from the matters.
 */

import { digestName } from './board.ts'
import { reasonLabel } from './brief.ts'
import { bi, type Bi, type Lang } from './i18n.ts'
import { DEFAULT_DEMOTION, heldRules, isActive } from './matters.ts'
import type { Matter, MishuStore } from './store.ts'
import { addDays, addMonths, dayOf, dayStart, daysBetween, MONTHS_EN, parseDay } from './time.ts'
import { ACTION_LABELS, ACTIONS, triage, type Action } from './triage.ts'

export type Period = 'week' | 'month' | 'quarter'
export const PERIODS: readonly Period[] = ['week', 'month', 'quarter']

const DAY = 86_400_000
const zhOr = (lang: Lang, zh: string, en: string) => (lang === 'zh' ? zh : en)

// ── periods ─────────────────────────────────────────────

export interface Span {
  period: Period
  /** 0 = the one you are in, 1 = the one before, … */
  offset: number
  /** First day. */
  from: string
  /** The day after the last one. */
  until: string
}

/** Calendar weeks start on Monday; months and quarters on their first day. */
export function periodSpan(period: Period, today: string, offset: number): Span {
  const { y, m, d } = parseDay(today)!
  if (period === 'week') {
    const weekday = (new Date(y, m - 1, d).getDay() + 6) % 7
    const from = addDays(today, -weekday - 7 * offset)
    return { period, offset, from, until: addDays(from, 7) }
  }
  const months = period === 'month' ? 1 : 3
  const firstMonth = period === 'month' ? m : Math.floor((m - 1) / 3) * 3 + 1
  const first = `${y}-${String(firstMonth).padStart(2, '0')}-01`
  const from = addMonths(first, -months * offset)
  return { period, offset, from, until: addMonths(from, months) }
}

/** "本周（12月1日–12月7日）", "2026年11月", "Q4 2026". */
export function spanLabel(span: Span, today: string, lang: Lang): string {
  const first = parseDay(span.from)!
  const last = parseDay(addDays(span.until, -1))!
  const thisYear = parseDay(today)!.y
  if (span.period === 'week') {
    const zhDay = (p: typeof first) => `${p.y === thisYear ? '' : `${p.y}年`}${p.m}月${p.d}日`
    const enDay = (p: typeof first) => `${MONTHS_EN[p.m - 1]} ${p.d}${p.y === thisYear ? '' : ` ${p.y}`}`
    const range = zhOr(lang, `${zhDay(first)}–${zhDay(last)}`, `${enDay(first)} – ${enDay(last)}`)
    if (span.offset === 0) return zhOr(lang, `本周（${range}）`, `This week (${range})`)
    if (span.offset === 1) return zhOr(lang, `上周（${range}）`, `Last week (${range})`)
    return range
  }
  if (span.period === 'month') {
    const name = zhOr(lang, `${first.y}年${first.m}月`, `${MONTHS_EN[first.m - 1]} ${first.y}`)
    if (span.offset === 0) return zhOr(lang, `本月（${name}）`, `This month (${name})`)
    if (span.offset === 1) return zhOr(lang, `上月（${name}）`, `Last month (${name})`)
    return name
  }
  const q = Math.floor((first.m - 1) / 3) + 1
  const name = zhOr(lang, `${first.y}年第${q}季度`, `Q${q} ${first.y}`)
  if (span.offset === 0) return zhOr(lang, `本季度（${name}）`, `This quarter (${name})`)
  if (span.offset === 1) return zhOr(lang, `上季度（${name}）`, `Last quarter (${name})`)
  return name
}

// ── sources that could not be reached ───────────────────

interface Outage {
  since: number
  label: Bi | string
  error: Bi
}

const outageKey = (key: string) => `sync.down.${key}`

/**
 * After every look at a source: the first failure writes a "down" line, the
 * first success after that an "up" line. A source that is down for a day
 * leaves two lines, not hundreds.
 */
export function recordSync(store: MishuStore, key: string, label: Bi | string, error: Bi | undefined, now: number): void {
  const down = store.get<Outage>(outageKey(key))
  if (error !== undefined) {
    if (down !== undefined) return
    store.set(outageKey(key), { since: now, label, error } satisfies Outage)
    store.log(now, 'sync-down', { key, label, error })
    return
  }
  if (down === undefined) return
  store.unset(outageKey(key))
  store.log(now, 'sync-up', { key, label: down.label, since: down.since })
}

// ── the review ──────────────────────────────────────────

export interface ReviewItem {
  id: number
  name: string
  detail: string | null
  /** Why it is listed ("等了 9 天"). */
  why: string
  url: string | null
}

export interface ReviewCount {
  key: string
  label: string
  count: number
}

export interface ReviewTotals {
  /** New things that came in. */
  arrived: number
  /** You marked done or dismissed. */
  handled: number
  /** A rule closed them for you. */
  closedForYou: number
  /** The source closed them: read elsewhere, merged, account removed… */
  closedElsewhere: number
  /** Of what arrived in the period, still open now. */
  stillOpen: number
}

export interface ReviewMistake {
  key: string
  label: string
  count: number
  /** The latest time it happened. */
  last: number
  /** What it said the last time. */
  detail: string | null
  /** Where to go to fix it. */
  fix: 'notify' | 'mail' | 'sources' | 'notes' | null
}

export interface ReviewRule {
  reason: string
  label: string
  fired: number
  corrected: number
  /** Corrected in this period. */
  correctedNow: number
  /** Too many corrections: it hands its items to you on its own. */
  demoted: boolean
  /** You told it to ask you first. */
  held: boolean
}

export interface ReviewData {
  lang: Lang
  at: number
  period: Period
  offset: number
  label: string
  from: string
  /** Last day, inclusive. */
  to: string
  /** The period you are in, not over yet. */
  current: boolean
  /** Nothing in the notebook is older than this period. */
  earliest: boolean
  /** One line: what the push notification says too. */
  headline: string
  totals: ReviewTotals
  /** The period before, for comparison; null when the notebook did not exist yet. */
  previous: ReviewTotals | null
  /** What you handled, by kind of action. */
  handledBy: ReviewCount[]
  /** What it closed for you, by why. */
  closedReasons: ReviewCount[]
  /** By where it came from. */
  sources: Array<{ source: string; label: string; arrived: number; closed: number; open: number }>
  /** Still open now, and taking long. */
  lingering: Array<{ key: 'waiting' | 'overdue' | 'snoozed' | 'oldest'; label: string; items: ReviewItem[] }>
  mistakes: {
    total: number
    /** Things a rule closed that you opened again. */
    reopened: Array<ReviewItem & { at: number; rule: string; ruleLabel: string }>
    /** Every rule that was ever corrected, worst first. */
    rules: ReviewRule[]
    /** Things that should have happened and did not. */
    failures: ReviewMistake[]
    /** Sources that could not be reached during the period. */
    outages: Array<{ label: string; from: number; to: number | null; error: string }>
    /** Open now because a rule could not check them. */
    unsure: number
  }
  /** Kinds of thing you always closed without acting: maybe not worth telling you. */
  quiet: ReviewCount[]
}

const SOURCE_LABELS: Record<string, Bi> = {
  github: bi('GitHub', 'GitHub'),
  mail: bi('邮件', 'Mail'),
  manual: bi('交代的事', 'Told me'),
  watch: bi('关注的网页', 'Watched pages'),
}

const pickText = (text: Bi | string | undefined | null, lang: Lang): string =>
  text === undefined || text === null ? '' : typeof text === 'string' ? text : text[lang]

interface LogLine { at: number; type: string; data: unknown }
const dataOf = (line: LogLine) => (line.data ?? {}) as Record<string, unknown>

function totalsOf(matters: Matter[], logs: LogLine[], start: number, end: number): ReviewTotals {
  const inside = (at: number | null) => at !== null && at >= start && at < end
  const arrived = matters.filter(m => inside(m.createdAt))
  const handledIds = new Set(logs.filter(l => inside(l.at) && (l.type === 'user-done' || l.type === 'user-dismissed')).map(l => Number(dataOf(l).id)))
  return {
    arrived: arrived.length,
    handled: handledIds.size,
    closedForYou: matters.filter(m => m.status !== 'open' && m.closedBy === 'rule' && inside(m.closedAt)).length,
    closedElsewhere: matters.filter(m => m.status !== 'open' && m.closedBy === 'source' && inside(m.closedAt)).length,
    stillOpen: arrived.filter(m => m.status === 'open').length,
  }
}

function item(m: Matter, why: string, lang: Lang): ReviewItem {
  const named = digestName(m, lang)
  return { id: m.id, name: named.name, detail: named.detail, why, url: m.url }
}

export function buildReview(store: MishuStore, options: { now: number; lang: Lang; period: Period; offset: number }): ReviewData {
  const { now, lang, period } = options
  const offset = Math.max(0, Math.floor(options.offset))
  const today = dayOf(now)
  const span = periodSpan(period, today, offset)
  const start = dayStart(span.from)
  const end = Math.min(dayStart(span.until), now + 1)
  const matters = store.allMatters()
  const logs = store.logSince(0)
  const inside = (at: number) => at >= start && at < end
  const periodLogs = logs.filter(l => inside(l.at))
  const firstAt = Math.min(...matters.map(m => m.createdAt), ...logs.map(l => l.at), now)

  const totals = totalsOf(matters, logs, start, end)
  const before = periodSpan(period, today, offset + 1)
  const beforeStart = dayStart(before.from)
  const previous = firstAt >= start ? null : totalsOf(matters, logs, beforeStart, start)

  // What you handled, by the kind of action it was before you closed it.
  const handledReason = new Map<number, string>()
  for (const l of periodLogs) {
    if (l.type !== 'user-done' && l.type !== 'user-dismissed') continue
    const d = dataOf(l)
    handledReason.set(Number(d.id), typeof d.reason === 'string' ? d.reason : 'unclassified')
  }
  const byAction = new Map<Action, number>()
  for (const [id, reason] of handledReason) {
    const m = matters.find(x => x.id === id)
    const action = triage({ ...(m ?? fakeMatter(id)), reason, status: 'open' }, today, now).action
    byAction.set(action, (byAction.get(action) ?? 0) + 1)
  }
  const handledBy = ACTIONS.filter(a => byAction.has(a)).map(a => ({ key: a, label: ACTION_LABELS[a][lang], count: byAction.get(a)! }))

  const ruleClosed = matters.filter(m => m.status !== 'open' && m.closedBy === 'rule' && m.closedAt !== null && inside(m.closedAt))
  const reasons = new Map<string, number>()
  for (const m of ruleClosed) reasons.set(m.reason ?? '', (reasons.get(m.reason ?? '') ?? 0) + 1)
  const closedReasons = [...reasons.entries()].sort((a, b) => b[1] - a[1]).map(([key, count]) => ({ key, label: reasonLabel(key, lang) || key, count }))

  const sources = Object.keys(SOURCE_LABELS).map((source) => {
    const mine = matters.filter(m => m.source === source)
    return {
      source,
      label: SOURCE_LABELS[source]![lang],
      arrived: mine.filter(m => inside(m.createdAt)).length,
      closed: mine.filter(m => m.status !== 'open' && m.closedAt !== null && inside(m.closedAt)).length,
      open: mine.filter(m => inside(m.createdAt) && m.status === 'open').length,
    }
  }).filter(s => s.arrived + s.closed > 0)

  // ── still dragging (now), among what existed by the end of the period
  const open = matters.filter(m => m.createdAt < end && isActive(m, today))
  const listed = new Set<number>()
  const take = (list: Matter[], why: (m: Matter) => string): ReviewItem[] =>
    list.filter(m => !listed.has(m.id)).slice(0, 5).map((m) => { listed.add(m.id); return item(m, why(m), lang) })
  const days = (from: number) => Math.max(0, Math.floor((now - from) / DAY))
  const waiting = take(
    open.filter(m => triage(m, today, now).action === 'reply' && m.activityAt !== null && days(m.activityAt) >= 2)
      .sort((a, b) => a.activityAt! - b.activityAt!),
    m => zhOr(lang, `等了 ${days(m.activityAt!)} 天`, `waiting ${days(m.activityAt!)} days`),
  )
  const overdue = take(
    open.filter(m => m.source === 'manual' && m.dueDay !== null && m.dueDay < today).sort((a, b) => a.dueDay!.localeCompare(b.dueDay!)),
    m => zhOr(lang, `过期 ${daysBetween(m.dueDay!, today)} 天`, `${daysBetween(m.dueDay!, today)} days overdue`),
  )
  const snoozes = new Map<number, number>()
  for (const l of logs) if (l.type === 'user-snooze') snoozes.set(Number(dataOf(l).id), (snoozes.get(Number(dataOf(l).id)) ?? 0) + 1)
  const snoozedOpen = matters.filter(m => m.status === 'open' && m.createdAt < end && (snoozes.get(m.id) ?? 0) >= 2)
    .sort((a, b) => snoozes.get(b.id)! - snoozes.get(a.id)!)
  const snoozed = take(snoozedOpen, m => zhOr(lang, `推迟了 ${snoozes.get(m.id)} 次`, `put off ${snoozes.get(m.id)} times`))
  const oldest = take(
    open.filter(m => days(m.createdAt) >= 14).sort((a, b) => a.createdAt - b.createdAt),
    m => zhOr(lang, `开着 ${days(m.createdAt)} 天了`, `open ${days(m.createdAt)} days`),
  )
  const lingering = ([
    { key: 'waiting', label: zhOr(lang, '等你回复最久的', 'Waiting on you longest'), items: waiting },
    { key: 'overdue', label: zhOr(lang, '过期最久的', 'Overdue longest'), items: overdue },
    { key: 'snoozed', label: zhOr(lang, '推迟过好几次的', 'Put off again and again'), items: snoozed },
    { key: 'oldest', label: zhOr(lang, '开着最久的', 'Open longest'), items: oldest },
  ] as ReviewData['lingering']).filter(g => g.items.length > 0)

  // ── what the secretary got wrong
  const reopened = periodLogs
    .filter(l => l.type === 'user-open' && typeof dataOf(l).corrected === 'string')
    .map((l) => {
      const d = dataOf(l)
      const m = matters.find(x => x.id === Number(d.id))
      const rule = String(d.corrected)
      const base = m === undefined
        ? { id: Number(d.id), name: `#${String(d.id)}`, detail: null, why: '', url: null }
        : item(m, m.status === 'open' ? zhOr(lang, '现在还开着', 'still open') : zhOr(lang, '后来你处理掉了', 'you closed it later'), lang)
      return { ...base, at: l.at, rule, ruleLabel: reasonLabel(rule, lang) || rule }
    })
    .reverse()

  const held = new Set(heldRules(store))
  const correctedNow = new Map<string, number>()
  for (const r of reopened) correctedNow.set(r.rule, (correctedNow.get(r.rule) ?? 0) + 1)
  const rules = store.ruleStats()
    .filter(s => s.corrected > 0 || held.has(s.reason))
    .map(s => ({
      reason: s.reason,
      label: reasonLabel(s.reason, lang) || s.reason,
      fired: s.fired,
      corrected: s.corrected,
      correctedNow: correctedNow.get(s.reason) ?? 0,
      demoted: s.fired >= DEFAULT_DEMOTION.minFired && s.corrected / s.fired > DEFAULT_DEMOTION.maxErrorRate,
      held: held.has(s.reason),
    }))
    .sort((a, b) => b.correctedNow - a.correctedNow || b.corrected / Math.max(1, b.fired) - a.corrected / Math.max(1, a.fired))
  for (const reason of held) {
    if (!rules.some(r => r.reason === reason)) {
      rules.push({ reason, label: reasonLabel(reason, lang) || reason, fired: 0, corrected: 0, correctedNow: 0, demoted: false, held: true })
    }
  }

  const failures: ReviewMistake[] = []
  const addFailure = (key: string, label: string, at: number, detail: string | null, fix: ReviewMistake['fix']) => {
    const found = failures.find(f => f.key === key)
    if (found === undefined) failures.push({ key, label, count: 1, last: at, detail, fix })
    else {
      found.count++
      if (at >= found.last) { found.last = at; found.detail = detail ?? found.detail }
    }
  }
  const CHANNELS: Record<string, Bi> = { desktop: bi('电脑通知', 'desktop notification'), feishu: bi('飞书', 'Feishu') }
  for (const l of periodLogs) {
    const d = dataOf(l)
    if (l.type === 'notify' && d.kind !== 'test' && Array.isArray(d.results)) {
      for (const r of d.results as Array<{ channel: string; ok: boolean; why?: Bi }>) {
        if (r.ok) continue
        const channel = pickText(CHANNELS[r.channel] ?? r.channel, lang)
        addFailure(`notify-${r.channel}`, zhOr(lang, `${channel}提醒没送到`, `${channel} reminders did not arrive`), l.at, r.why === undefined ? null : pickText(r.why, lang), 'notify')
      }
    }
    if (l.type === 'mail-send-failed') addFailure('mail-send', zhOr(lang, '定时邮件没发出去', 'scheduled mail did not go out'), l.at, pickText(d.why as Bi | undefined, lang) || null, 'mail')
    if (l.type === 'note-organise-failed') addFailure('note-organise', zhOr(lang, '随手贴没整理成', 'notes AI could not organise'), l.at, typeof d.why === 'string' ? d.why : pickText(d.why as Bi | undefined, lang) || null, 'notes')
    if (l.type === 'github-mark-read-failed') addFailure('github-mark-read', zhOr(lang, 'GitHub 上没标成已读', 'could not mark read on GitHub'), l.at, null, null)
  }
  failures.sort((a, b) => b.last - a.last)

  // Outages: every "down" and its "up", kept when they touch the period.
  const outages: ReviewData['mistakes']['outages'] = []
  const downs = logs.filter(l => l.type === 'sync-down')
  for (const down of downs) {
    const d = dataOf(down)
    const up = logs.find(l => l.type === 'sync-up' && l.at >= down.at && dataOf(l).key === d.key)
    const to = up?.at ?? null
    if (down.at >= end || (to !== null && to < start)) continue
    outages.push({ label: pickText(d.label as Bi | string, lang), from: down.at, to, error: pickText(d.error as Bi, lang) })
  }
  outages.sort((a, b) => b.from - a.from)

  const unsure = matters.filter(m => m.status === 'open' && m.reason === 'check-failed').length

  // Kinds you closed every time without acting: three or more, none kept.
  const quietCounts = new Map<string, { closed: number; kept: number }>()
  for (const l of periodLogs) {
    const d = dataOf(l)
    const reason = typeof d.reason === 'string' ? d.reason : undefined
    if (reason === undefined || reason === 'manual' || reason === 'reopened') continue
    const entry = quietCounts.get(reason) ?? { closed: 0, kept: 0 }
    if (l.type === 'user-dismissed' || l.type === 'user-done') entry.closed++
    if (l.type === 'user-open') entry.kept++
    quietCounts.set(reason, entry)
  }
  const quiet = [...quietCounts.entries()]
    .filter(([reason, c]) => c.closed >= 3 && c.kept === 0 && ['look', 'fyi'].includes(triage({ ...fakeMatter(0), reason }, today, now).action))
    .sort((a, b) => b[1].closed - a[1].closed)
    .map(([key, c]) => ({ key, label: reasonLabel(key, lang) || key, count: c.closed }))

  const failureCount = failures.reduce((n, f) => n + f.count, 0)
  const lingeringCount = lingering.reduce((n, g) => n + g.items.length, 0)
  const label = spanLabel(span, today, lang)
  const mistakesTotal = reopened.length + failureCount + outages.length
  const headline = reviewHeadline({ label, current: offset === 0, totals, mistakes: mistakesTotal, reopened: reopened.length, lingering: lingeringCount }, lang)

  return {
    lang,
    at: now,
    period,
    offset,
    label,
    from: span.from,
    to: addDays(span.until, -1),
    current: offset === 0,
    earliest: firstAt >= start,
    headline,
    totals,
    previous,
    handledBy,
    closedReasons,
    sources,
    lingering,
    mistakes: { total: mistakesTotal, reopened, rules, failures, outages, unsure },
    quiet,
  }
}

function fakeMatter(id: number): Matter {
  return {
    id, key: '', source: 'github', kind: '', title: '', note: null, url: null, status: 'open', reason: null, closedBy: null,
    dueDay: null, remindDay: null, seriesId: null, createdAt: 0, updatedAt: 0, closedAt: null, activityAt: null,
    overrideAt: null, snoozeUntil: null, explain: null,
  }
}

/** "上周新来 40 件，你处理了 23 件，替你关掉 140 件，关错 1 件，还拖着 3 件。" */
export function reviewHeadline(r: { label: string; current: boolean; totals: ReviewTotals; mistakes: number; reopened: number; lingering: number }, lang: Lang): string {
  const name = r.label.replace(/（.*）|\s*\(.*\)/, '')
  const t = r.totals
  if (lang === 'zh') {
    const parts = [
      `新来 ${t.arrived} 件`,
      `你处理了 ${t.handled} 件`,
      ...t.closedForYou > 0 ? [`替你关掉 ${t.closedForYou} 件`] : [],
      ...r.reopened > 0 ? [`关错 ${r.reopened} 件`] : [],
      ...r.mistakes - r.reopened > 0 ? [`出过 ${r.mistakes - r.reopened} 次差错`] : [],
      ...r.lingering > 0 ? [`还拖着 ${r.lingering} 件`] : [],
    ]
    return `${name}${r.current ? '到现在' : ''}：${parts.join('，')}。`
  }
  const parts = [
    `${t.arrived} came in`,
    `you handled ${t.handled}`,
    ...t.closedForYou > 0 ? [`${t.closedForYou} closed for you`] : [],
    ...r.reopened > 0 ? [`${r.reopened} closed by mistake`] : [],
    ...r.mistakes - r.reopened > 0 ? [`${r.mistakes - r.reopened} other slip${r.mistakes - r.reopened === 1 ? '' : 's'}`] : [],
    ...r.lingering > 0 ? [`${r.lingering} still dragging`] : [],
  ]
  return `${name}${r.current ? ' so far' : ''}: ${parts.join(', ')}.`
}

/** The review as plain text, for "+AI" and for a chat channel. */
export function reviewText(r: ReviewData, lang: Lang): string {
  const zh = lang === 'zh'
  const out: string[] = [r.headline]
  const t = r.totals
  out.push('', zh ? '【这段时间】' : '[This period]')
  out.push(zh
    ? `新来 ${t.arrived} 件；你处理了 ${t.handled} 件；小秘书替你关掉 ${t.closedForYou} 件；在别处处理掉 ${t.closedElsewhere} 件；这段时间来的到现在还开着 ${t.stillOpen} 件。`
    : `${t.arrived} came in; you handled ${t.handled}; the secretary closed ${t.closedForYou}; ${t.closedElsewhere} were closed elsewhere; ${t.stillOpen} of them are still open.`)
  if (r.previous !== null) {
    const p = r.previous
    out.push(zh
      ? `上一段：新来 ${p.arrived}，你处理 ${p.handled}，替你关掉 ${p.closedForYou}。`
      : `The period before: ${p.arrived} came in, you handled ${p.handled}, ${p.closedForYou} closed for you.`)
  }
  if (r.handledBy.length > 0) out.push((zh ? '你处理的：' : 'What you handled: ') + r.handledBy.map(c => `${c.label} ${c.count}`).join(zh ? '，' : ', '))
  if (r.closedReasons.length > 0) out.push((zh ? '替你关掉的：' : 'Closed for you: ') + r.closedReasons.slice(0, 6).map(c => `${c.label} ${c.count}`).join(zh ? '，' : ', '))
  if (r.lingering.length > 0) {
    out.push('', zh ? '【到现在还拖着的】' : '[Still dragging]')
    for (const g of r.lingering) {
      out.push(`${g.label}${zh ? '：' : ':'}`)
      for (const i of g.items) out.push(`  • #${i.id} ${i.name}${i.detail === null ? '' : ` ${i.detail}`}（${i.why}）`)
    }
  }
  out.push('', zh ? '【小秘书做错的】' : '[What the secretary got wrong]')
  if (r.mistakes.total === 0 && r.mistakes.unsure === 0) out.push(zh ? '这段时间没有记下差错。' : 'Nothing went wrong that it noticed.')
  for (const x of r.mistakes.reopened) out.push(zh ? `  • 关错：#${x.id} ${x.name}（规则「${x.ruleLabel}」关的，你又打开了）` : `  • Closed by mistake: #${x.id} ${x.name} (rule "${x.ruleLabel}"; you reopened it)`)
  for (const f of r.mistakes.failures) out.push(`  • ${f.label} ×${f.count}${f.detail === null ? '' : `（${f.detail}）`}`)
  for (const o of r.mistakes.outages) out.push(zh ? `  • ${o.label} 连不上：${o.error}` : `  • ${o.label} unreachable: ${o.error}`)
  if (r.mistakes.unsure > 0) out.push(zh ? `  • 有 ${r.mistakes.unsure} 件规则没查清楚，交给你看了` : `  • ${r.mistakes.unsure} items the rules could not check were handed to you`)
  const shaky = r.mistakes.rules.filter(x => x.corrected > 0)
  if (shaky.length > 0) {
    out.push(zh ? '被你纠正过的规则：' : 'Rules you corrected:')
    for (const x of shaky) out.push(`  • ${x.label}${zh ? `：关过 ${x.fired} 件，被你打开 ${x.corrected} 件` : `: closed ${x.fired}, you reopened ${x.corrected}`}${x.held ? (zh ? '（你让它先问你）' : ' (asks you first)') : x.demoted ? (zh ? '（已自动降级）' : ' (demoted)') : ''}`)
  }
  if (r.quiet.length > 0) {
    out.push('', zh ? '【你每次都直接关掉的】' : '[You always closed these without acting]')
    out.push(r.quiet.map(q => `${q.label} ${q.count}`).join(zh ? '，' : ', '))
  }
  return out.join('\n')
}

/** Which periods end at the start of `day` (Monday ends a week, the 1st a month, …). */
export function periodsEndingOn(day: string): Period[] {
  const { d, m } = parseDay(day)!
  const ended: Period[] = []
  if (periodSpan('week', day, 0).from === day) ended.push('week')
  if (d === 1) ended.push('month')
  if (d === 1 && (m - 1) % 3 === 0) ended.push('quarter')
  return ended
}

