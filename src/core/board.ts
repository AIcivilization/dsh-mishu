/**
 * The workbench data: a summary and three status buckets.
 *
 *   要你处理 / To handle     what needs you today
 *   我记着   / I'm keeping   snoozed items and things not due for a reminder yet
 *   替你办了 / Done for you  what was closed in the last 7 days, grouped by reason
 *
 * Built here from the notebook as plain data, in one language, so the page
 * only lays it out and every number can be tested without a browser.
 */

import { reasonLabel, sortOpen } from './brief.ts'
import type { GithubSyncReport, MarkReadMode } from './github/sync.ts'
import { decode, type Lang } from './i18n.ts'
import { manualExplain, storedExplain, type CardExplain } from './explain.ts'
import { isActive } from './matters.ts'
import { mailReportKey, type MailSyncReport } from './mail/sync.ts'
import { domainOf, ruleFor, senderOfMatter, senderRules, type SenderVerdict } from './mail/senders.ts'
import { watchReportKey, type WatchReport } from './watch/source.ts'
import { CATEGORY_LABELS, describeRepeat, occurrence, remindDay, type Category } from './recur.ts'
import type { Matter, MishuStore } from './store.ts'
import { addDays, dayOf, dayStart, daysBetween, formatMoment, relativeDay, weekday } from './time.ts'
import { ACTION_LABELS, ACTIONS, compareTriaged, moreUrgent, triage, URGENCIES, type Action, type Triage, type Urgency } from './triage.ts'

export type CardAction = 'open' | 'done' | 'snooze' | 'dismiss' | 'unsnooze' | 'reopen' | 'stop'

export interface BoardCard {
  /** Matter id, or series id for a series card. */
  id: number
  target: 'matter' | 'series'
  source: 'github' | 'mail' | 'manual' | 'watch'
  title: string
  /** One short line: when it is due, or why it is here. */
  meta: string
  note: string | null
  url: string | null
  tone: 'danger' | 'warn' | 'normal'
  actions: CardAction[]
  /** What this is, why it is here (or why it was closed), what to do. */
  explain: CardExplain | null
  /** On "to handle": what it asks of you, how soon, and why that soon. */
  action?: Action
  urgency?: Urgency
  why?: string
}

/** One thing named in the digest: short enough to read at a glance, no owner repeated. */
export interface DigestItem {
  id: number
  name: string
  detail: string | null
  urgency: Urgency
}

/** One kind of action in the digest, with the sorts of things in it and the first few. */
export interface DigestRow {
  action: Action
  label: string
  /** The most urgent level in this row. */
  urgency: Urgency
  count: number
  /** "GitHub · CI 还在失败 2", "交代的事 · 账单 1". */
  kinds: Array<{ label: string; count: number }>
  items: DigestItem[]
}

/** The top of the board: one line of counts, then one row per kind of action. */
export interface Digest {
  headline: string
  counts: Record<Urgency, number>
  rows: DigestRow[]
  /** Put off, or waiting for the other side: out of sight until their day. */
  waiting: number
}

export interface DoneGroup {
  reason: string
  label: string
  items: BoardCard[]
}

export interface BoardData {
  lang: Lang
  at: number
  summary: string
  digest: Digest
  metrics: { handle: number; overdue: number; dueSoon: number; closedToday: number; shadow: number }
  sources: {
    github: { state: 'off' | 'never' | 'ok' | 'error'; text: string }
    manual: { series: number }
    mail: Array<{ id: number; label: string; state: 'never' | 'ok' | 'error'; text: string }>
    watch: Array<{ id: number; label: string; state: 'never' | 'ok' | 'error'; text: string }>
  }
  markRead: MarkReadMode
  /** Whether the header shows the DSH plugin update action. */
  toolbar: { updateButton: boolean }
  columns: { handle: BoardCard[]; remember: BoardCard[]; done: { total: number; groups: DoneGroup[] } }
}

export interface BoardOptions {
  now: number
  lang: Lang
  github: { enabled: boolean; markRead: MarkReadMode }
  /** How far back "done for you" looks. */
  doneDays?: number
  /** Mail accounts, for their status line. */
  mailAccounts?: Array<{ id: number; label: string }>
  /** Things you watch yourself, for their status line. */
  watches?: Array<{ id: number; label: string }>
  /** Whether the header shows "update DSH plugins"; on unless turned off. */
  updateButton?: boolean
}

const zhOr = (lang: Lang, zh: string, en: string) => (lang === 'zh' ? zh : en)

/**
 * How the digest names one thing. GitHub: the repo without its owner and the
 * number ("demo-app #12"), with what is left of the title as detail (the repo
 * taken out, so it is never said twice). Others: the title itself.
 */
export function digestName(m: Matter, lang: Lang): { name: string; detail: string | null } {
  const title = decode(m.title, lang)
  if (m.source !== 'github') {
    return { name: shortTitle(title, 22), detail: null }
  }
  const repo = githubRepo(m.url)
  if (repo === undefined) return { name: shortTitle(title, 22), detail: null }
  const short = repo.split('/')[1]!
  const number = /\/(?:issues|pull|discussions)\/(\d+)/.exec(m.url ?? '')?.[1]
  const rest = title.split(repo).join('').replace(/^#\d+\s*/, '').replace(/^\s*·\s*/, '').replace(/\s+/g, ' ').trim()
  return { name: number === undefined ? short : `${short} #${number}`, detail: rest === '' ? null : shortTitle(rest, 24) }
}

/** "GitHub · CI 还在失败", "交代的事 · 账单", "邮件 · 账单". */
function kindLabel(m: Matter, lang: Lang): string {
  if (m.source === 'manual') {
    const category = CATEGORY_LABELS[m.kind as Category]
    return `${zhOr(lang, '交代的事', 'Told me')} · ${category === undefined ? m.kind : category[lang]}`
  }
  const where = m.source === 'mail' ? zhOr(lang, '邮件', 'Mail') : m.source === 'watch' ? zhOr(lang, '关注', 'Watching') : 'GitHub'
  return `${where} · ${reasonLabel(m.reason, lang)}`
}

/** The digest: what each kind of action holds, most urgent kinds first within the fixed order. */
function buildDigest(triaged: Array<{ m: Matter; t: Triage }>, waiting: number, closedToday: number, lang: Lang): Digest {
  const counts: Record<Urgency, number> = { today: 0, week: 0, later: 0 }
  for (const { t } of triaged) counts[t.urgency]++
  const rows: DigestRow[] = []
  for (const action of ACTIONS) {
    const mine = triaged.filter(x => x.t.action === action)
    if (mine.length === 0) continue
    const kinds = new Map<string, number>()
    for (const { m } of mine) kinds.set(kindLabel(m, lang), (kinds.get(kindLabel(m, lang)) ?? 0) + 1)
    rows.push({
      action,
      label: ACTION_LABELS[action][lang],
      urgency: mine.map(x => x.t.urgency).reduce(moreUrgent),
      count: mine.length,
      kinds: [...kinds.entries()].map(([label, count]) => ({ label, count })),
      // Something you told it has no detail of its own: its why ("overdue 2 days") says the most.
      items: mine.slice(0, 3).map(({ m, t }) => {
        const named = digestName(m, lang)
        return { id: m.id, name: named.name, detail: named.detail ?? (m.source === 'manual' ? t.why[lang] : null), urgency: t.urgency }
      }),
    })
  }
  // Rows by how urgent they are, keeping the fixed order of actions among equals.
  rows.sort((a, b) => URGENCIES.indexOf(a.urgency) - URGENCIES.indexOf(b.urgency) || ACTIONS.indexOf(a.action) - ACTIONS.indexOf(b.action))
  const parts = [
    counts.today > 0 ? zhOr(lang, `今天 ${counts.today} 件急事`, `${counts.today} for today`) : zhOr(lang, '今天没有急事', 'nothing urgent today'),
    ...counts.week > 0 ? [zhOr(lang, `这周 ${counts.week} 件`, `${counts.week} this week`)] : [],
    ...counts.later > 0 ? [zhOr(lang, `不急 ${counts.later} 件`, `${counts.later} no rush`)] : [],
    ...closedToday > 0 ? [zhOr(lang, `今天替你关掉 ${closedToday} 件`, `closed ${closedToday} for you today`)] : [],
  ]
  const headline = triaged.length === 0 && closedToday === 0
    ? zhOr(lang, '现在没有要你处理的事', 'Nothing needs you right now')
    : parts.join(' · ').replace(/^./, c => c.toUpperCase())
  return { headline, counts, rows, waiting }
}

function githubRepo(url: string | null): string | undefined {
  if (url === null) return undefined
  try {
    const parts = new URL(url).pathname.split('/').filter(Boolean)
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : undefined
  } catch {
    return undefined
  }
}

function shortTitle(title: string, max = 34): string {
  const chars = Array.from(title)
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : title
}

function dueText(due: string, today: string, lang: Lang): string {
  const overdue = -daysBetween(today, due)
  if (overdue > 0) return zhOr(lang, `${due.slice(5)} 到期 · 已过 ${overdue} 天`, `due ${due.slice(5)} · ${overdue} days overdue`)
  return zhOr(lang, `${due.slice(5)}（${weekday(due, lang)}）到期 · ${relativeDay(due, today, lang)}`, `due ${due.slice(5)} (${weekday(due, lang)}) · ${relativeDay(due, today, lang)}`)
}

function matterCard(store: MishuStore, m: Matter, today: string, now: number, lang: Lang, column: 'handle' | 'remember' | 'done'): BoardCard {
  const manual = m.source === 'manual'
  const title = decode(m.title, lang)
  const note = decode(m.note, lang)
  let meta: string
  let tone: BoardCard['tone'] = 'normal'
  if (column === 'remember' && m.snoozeUntil !== null) {
    meta = zhOr(lang, `稍后 · ${m.snoozeUntil.slice(5)} 再提醒`, `snoozed · back ${m.snoozeUntil.slice(5)}`)
  } else if (column === 'done') {
    meta = reasonLabel(m.reason, lang)
  } else if (manual && m.dueDay !== null) {
    meta = dueText(m.dueDay, today, lang)
    if (daysBetween(today, m.dueDay) < 0) tone = 'danger'
    else if (daysBetween(today, m.dueDay) <= 1) tone = 'warn'
  } else {
    const label = CATEGORY_LABELS[m.kind as Category]
    const where = m.source === 'mail' ? zhOr(lang, '邮件', 'Mail') : m.source === 'watch' ? zhOr(lang, '关注', 'Watching') : 'GitHub'
    meta = manual && label !== undefined ? label[lang] : `${where} · ${reasonLabel(m.reason, lang)}`
  }
  const actions: CardAction[] = column === 'handle'
    ? [...m.url === null ? [] : ['open' as const], 'done', 'snooze', 'dismiss']
    : column === 'remember'
      ? ['unsnooze', 'done']
      : [...m.url === null ? [] : ['open' as const], 'reopen']
  const explain = manual ? manualExplain(store, m, today, now, lang) : storedExplain(m, lang) ?? null
  if (explain !== null && column === 'done' && !manual && m.closedBy === 'user' && m.closedAt !== null) {
    const at = formatMoment(m.closedAt, now)
    explain.why = zhOr(lang, `你在 ${at} ${m.status === 'done' ? '标了完成' : '标了忽略'}。之前的情况：${explain.why}`, `You ${m.status === 'done' ? 'marked it done' : 'dismissed it'} at ${at}. Before that: ${explain.why}`)
    explain.fix = null
  }
  if (explain !== null && column === 'remember' && !manual && m.snoozeUntil !== null) {
    explain.why += zhOr(lang, `你说了"明天再说"，${m.snoozeUntil} 会回到"要你处理"。`, ` You put it off; it comes back on ${m.snoozeUntil}.`)
  }
  // The open button says what it opens ("Turn off Actions", "Open the failing log").
  const source: BoardCard['source'] = manual ? 'manual' : m.source === 'mail' ? 'mail' : m.source === 'watch' ? 'watch' : 'github'
  return { id: m.id, target: 'matter', source, title, meta, note: note === '' ? null : note, url: explain?.link?.url ?? m.url, tone, actions, explain }
}

export function buildBoard(store: MishuStore, options: BoardOptions): BoardData {
  const { now, lang } = options
  const today = dayOf(now)
  const open = sortOpen(store.openMatters())
  // To handle, in the order that matters: how soon, what kind of action, who waited longest.
  const triaged = open.filter(m => isActive(m, today)).map(m => ({ m, t: triage(m, today, now) })).sort(compareTriaged)
  const handle = triaged.map(x => x.m)
  const snoozed = open.filter(m => !isActive(m, today)).sort((a, b) => (a.snoozeUntil ?? '').localeCompare(b.snoozeUntil ?? ''))

  // Every active series whose next occurrence is not on the list yet.
  const seriesCards: Array<{ due: string; card: BoardCard }> = []
  for (const series of store.activeSeries()) {
    const due = occurrence(series, series.nextK)
    if (due === undefined) continue
    const remind = remindDay(due, series.leadDays)
    const repeat = series.repeat === 'none' ? '' : ` · ${describeRepeat(series, lang)}`
    seriesCards.push({
      due,
      card: {
        id: series.id, target: 'series', source: 'manual', title: series.title,
        meta: zhOr(lang, `${due} 到期 · ${remind.slice(5)} 提醒${repeat}`, `due ${due} · reminder ${remind.slice(5)}${repeat}`),
        note: series.note, url: null, tone: 'normal', actions: ['stop'],
        explain: {
          what: zhOr(lang, `你交代的${CATEGORY_LABELS[series.category][lang]}：${series.title}`, `Something you told me (${CATEGORY_LABELS[series.category][lang]}): ${series.title}`),
          why: zhOr(lang, `${due} 到期，还没到提醒的时候；${remind} 起会出现在"要你处理"。`, `Due ${due}; not time to remind you yet. It moves to "To handle" on ${remind}.`),
          fix: null,
        },
      },
    })
  }
  seriesCards.sort((a, b) => a.due.localeCompare(b.due))

  const doneSince = now - (options.doneDays ?? 7) * 86_400_000
  const closed = store.closedSince(doneSince)
  const groups = new Map<string, Matter[]>()
  for (const m of closed) {
    const key = m.closedBy === 'user' ? 'done-by-you' : (m.reason ?? '')
    if (m.status === 'dismissed') continue
    const list = groups.get(key) ?? []
    list.push(m)
    groups.set(key, list)
  }
  const doneGroups: DoneGroup[] = [...groups.entries()]
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .map(([reason, items]) => ({ reason, label: reasonLabel(reason, lang), items: items.map(m => matterCard(store, m, today, now, lang, 'done')) }))

  const overdue = handle.filter(m => m.dueDay !== null && daysBetween(today, m.dueDay) < 0).length
  const soonLimit = addDays(today, 7)
  const dueSoon = handle.filter(m => m.dueDay !== null && m.dueDay >= today && m.dueDay <= soonLimit).length
    + seriesCards.filter(s => s.due >= today && s.due <= soonLimit).length
  const closedToday = closed.filter(m => m.closedBy !== 'user' && (m.closedAt ?? 0) >= dayStart(today)).length
  const shadow = options.github.enabled && options.github.markRead === 'shadow' ? store.wouldMarkReadCount('github') : 0

  const last = store.get<GithubSyncReport>('github.lastSync')
  const mail: BoardData['sources']['mail'] = (options.mailAccounts ?? []).map((account) => {
    const report = store.get<MailSyncReport>(mailReportKey(account.id))
    if (report === undefined) return { id: account.id, label: account.label, state: 'never', text: zhOr(lang, `${account.label} 还没收过`, `${account.label} not checked yet`) }
    if (report.error !== undefined) return { id: account.id, label: account.label, state: 'error', text: zhOr(lang, `${account.label}：${report.error.zh}`, `${account.label}: ${report.error.en}`) }
    return { id: account.id, label: account.label, state: 'ok', text: zhOr(lang, `${account.label} ${formatMoment(report.at, now)} 收信`, `${account.label} checked ${formatMoment(report.at, now)}`) }
  })
  const watch: BoardData['sources']['watch'] = (options.watches ?? []).map((source) => {
    const report = store.get<WatchReport>(watchReportKey(source.id))
    if (report === undefined) return { id: source.id, label: source.label, state: 'never', text: zhOr(lang, `${source.label} 还没看过`, `${source.label} not checked yet`) }
    if (report.error !== undefined) return { id: source.id, label: source.label, state: 'error', text: zhOr(lang, `${source.label}：${report.error.zh}`, `${source.label}: ${report.error.en}`) }
    return { id: source.id, label: source.label, state: 'ok', text: zhOr(lang, `${source.label} ${formatMoment(report.at, now)} 看过`, `${source.label} checked ${formatMoment(report.at, now)}`) }
  })
  const github: BoardData['sources']['github'] = !options.github.enabled
    ? { state: 'off', text: zhOr(lang, 'GitHub 未开启', 'GitHub off') }
    : last === undefined
      ? { state: 'never', text: zhOr(lang, 'GitHub 还没同步', 'GitHub not synced yet') }
      : last.error !== undefined
        ? { state: 'error', text: zhOr(lang, `GitHub 同步失败：${last.error.zh}`, `GitHub sync failed: ${last.error.en}`) }
        : { state: 'ok', text: zhOr(lang, `GitHub ${formatMoment(last.at, now)} 同步`, `GitHub synced ${formatMoment(last.at, now)}`) }

  const digest = buildDigest(triaged, snoozed.length, closedToday, lang)
  // One sentence for the brief and notifications: the counts, then what is due today by name.
  const todays = triaged.filter(x => x.t.urgency === 'today').slice(0, 3)
    .map(({ m, t }) => { const n = digestName(m, lang); return zhOr(lang, `${n.name}（${t.why.zh}）`, `${n.name} (${t.why.en})`) })
  const parts: string[] = [zhOr(lang, `${digest.headline}。`, `${digest.headline}.`)]
  if (todays.length > 0) parts.push(zhOr(lang, `先办：${todays.join('、')}。`, `First: ${todays.join('; ')}.`))
  if (github.state === 'error') parts.push(zhOr(lang, 'GitHub 这次没同步成。', 'The last GitHub sync failed.'))
  for (const box of mail.filter(b => b.state === 'error')) parts.push(zhOr(lang, `邮箱「${box.label}」这次没收成。`, `Mail "${box.label}" could not be checked.`))
  for (const box of watch.filter(b => b.state === 'error')) parts.push(zhOr(lang, `关注「${box.label}」这次没读成。`, `Watch "${box.label}" could not be read.`))

  return {
    lang,
    at: now,
    summary: parts.join(lang === 'zh' ? '' : ' '),
    digest,
    metrics: { handle: handle.length, overdue, dueSoon, closedToday, shadow },
    sources: { github, manual: { series: store.activeSeries().length }, mail, watch },
    markRead: options.github.markRead,
    toolbar: { updateButton: options.updateButton ?? true },
    columns: {
      handle: triaged.map(({ m, t }) => ({ ...matterCard(store, m, today, now, lang, 'handle'), action: t.action, urgency: t.urgency, why: t.why[lang] })),
      remember: [...snoozed.map(m => matterCard(store, m, today, now, lang, 'remember')), ...seriesCards.map(s => s.card)],
      done: { total: doneGroups.reduce((n, g) => n + g.items.length, 0), groups: doneGroups },
    },
  }
}

export interface MatterDetail {
  id: number
  title: string
  status: 'open' | 'done' | 'dismissed'
  reason: string
  explain: CardExplain | null
  /** What the secretary did about it, in order. */
  did: string[]
  /** The notifications folded into this item, newest first. */
  messages: Array<{ title: string; at: string; why: string | null }>
  /** For mail: who sent it, and what you said about that sender, if anything. */
  sender?: { address: string; domain: string; said: { pattern: string; verdict: SenderVerdict } | null }
}

/** Everything behind one card: the explanation, what was done, and the notifications it came from. */
export function buildDetail(store: MishuStore, id: number, options: { now: number; lang: Lang; markRead: MarkReadMode }): MatterDetail | undefined {
  const { now, lang } = options
  const m = store.matterById(id)
  if (m === undefined) return undefined
  const today = dayOf(now)
  const messages = store.messagesOfMatter(m.key)
  const did: string[] = []
  const at = (ms: number | null) => (ms === null ? '' : formatMoment(ms, now))
  if (m.status !== 'open') {
    if (m.closedBy === 'rule') did.push(zhOr(lang, `${at(m.closedAt)} 小秘书按上面的理由，在自己的清单里把它关掉了。`, `At ${at(m.closedAt)} the secretary closed it on its own list, for the reason above.`))
    else if (m.closedBy === 'source') did.push(zhOr(lang, `${at(m.closedAt)} 这些通知已经在 GitHub（或邮件）里被看过，小秘书跟着关掉了。`, `At ${at(m.closedAt)} these notifications had been read on GitHub (or by email), so the secretary closed it too.`))
    else did.push(zhOr(lang, `你在 ${at(m.closedAt)} ${m.status === 'done' ? '标了完成' : '标了忽略'}。`, `You ${m.status === 'done' ? 'marked it done' : 'dismissed it'} at ${at(m.closedAt)}.`))
  } else if (m.overrideAt !== null) {
    did.push(zhOr(lang, `你在 ${at(m.overrideAt)} 改过它的状态。`, `You changed it at ${at(m.overrideAt)}.`))
  }
  if (m.source === 'github') {
    const marked = messages.filter(x => x.markedReadAt !== null)
    const would = messages.filter(x => x.unread && x.wouldMarkRead).length
    if (marked.length > 0) did.push(zhOr(lang, `已在 GitHub 上把其中 ${marked.length} 条通知标成已读。`, `Marked ${marked.length} of its notifications read on GitHub.`))
    else if (would > 0 && options.markRead === 'shadow') did.push(zhOr(lang, `GitHub 上没有改动。影子模式：打开自动标已读后，会把其中 ${would} 条通知标成已读。`, `Nothing changed on GitHub. Shadow mode: once marking read is on, ${would} of its notifications would be marked read.`))
    else did.push(zhOr(lang, 'GitHub 上没有改动。', 'Nothing changed on GitHub.'))
  }
  return {
    id: m.id,
    title: decode(m.title, lang),
    status: m.status,
    reason: reasonLabel(m.reason, lang),
    explain: m.source === 'manual' ? manualExplain(store, m, today, now, lang) : storedExplain(m, lang) ?? null,
    did,
    messages: messages.map(x => ({ title: x.title, at: formatMoment(x.updatedAt, now), why: x.why })),
    ...senderView(store, m),
  }
}

function senderView(store: MishuStore, m: Matter): Pick<MatterDetail, 'sender'> {
  const address = senderOfMatter(store, m)
  if (address === undefined) return {}
  const said = ruleFor(senderRules(store), address)
  return { sender: { address, domain: domainOf(address), said: said === undefined ? null : { pattern: said.pattern, verdict: said.verdict } } }
}
