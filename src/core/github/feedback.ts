/**
 * Feedback on your own repos: someone opened an issue, asked something in a
 * PR, or answered in a thread, and is now waiting on you.
 *
 * Notifications alone were not enough for this. GitHub only sends them for
 * repos you watch, a new issue arrives with the plain reason "subscribed"
 * (so it is not urgent and waits for the daily brief), and the notification
 * sync runs every quarter hour. Feedback could sit for days. This source reads
 * your repos' own issue lists every few minutes instead, and decides from who
 * spoke last — never from notification text:
 *
 *   - the last human word is someone else's  → open; a reminder goes out
 *   - the last human word is yours (or a teammate's you listed) → closed, "you replied"
 *   - the issue or PR is closed               → closed
 *
 * Bots do not count as speaking: a CI comment is not someone waiting on you.
 *
 * Only the repos you ticked on the settings page are read; nothing else, and
 * a repo created later is not read until you tick it. Unticking a repo takes
 * its open feedback off your list.
 *
 * The first look at a repo only writes down what is already waiting (open
 * issues of the last 30 days whose last word is not yours) as "still waiting
 * for you", without a push; only what happens after that is news.
 *
 * Discussions are read the same way, through GraphQL (REST has no API for
 * repository discussions). A discussion also counts as handled when it has
 * an accepted answer and nobody has written since.
 *
 * Feedback matters share keys with the notification sync (`gh:issue:…`,
 * `gh:pr:…`), so one issue is one card whichever path saw it first. A
 * discussion notification carries no number, so it is matched to its card
 * by repo and title (`discussionMatterKey`).
 */

import { applyVerdict, mapLimit } from '../fold.ts'
import { bi, decode, MishuError, type Bi } from '../i18n.ts'
import type { MishuStore } from '../store.ts'
import { formatMoment } from '../time.ts'
import type { CommentInfo, DiscussionItem, DiscussionPost, GitHubClient, GraphActor, IssueListItem } from './client.ts'
import type { Verdict } from './rules.ts'

/** Reasons this source gives; the urgent ones push a reminder right away. */
export const FEEDBACK_REASONS = ['feedback-new', 'feedback-reply', 'feedback-waiting', 'feedback-answered'] as const
export const FEEDBACK_URGENT = ['feedback-new', 'feedback-reply'] as const

/** A card feedback is judging right now (not one it merged away or stopped watching). */
export function isFeedbackReason(reason: string | null | undefined): boolean {
  return typeof reason === 'string' && (FEEDBACK_REASONS as readonly string[]).includes(reason)
}

export interface FeedbackSettings {
  enabled: boolean
  /** Minutes between looks. */
  intervalMinutes: number
  /** `owner/name` of the repos you ticked; only these are read. Empty: none. */
  repos: string[]
  /** Count PRs opened by others as feedback too. */
  pulls: boolean
  /** Read GitHub Discussions too (through GraphQL). */
  discussions: boolean
  /** Other accounts whose reply counts as answered (co-maintainers). */
  team: string[]
}

export const DEFAULT_FEEDBACK: FeedbackSettings = { enabled: true, intervalMinutes: 5, repos: [], pulls: true, discussions: true, team: [] }

export const FEEDBACK_MIN_INTERVAL = 2
export const FEEDBACK_MAX_INTERVAL = 60
/** More than this many repos is better served by explicit choices. */
export const FEEDBACK_MAX_REPOS = 30

const SETTINGS_KEY = 'feedback.settings'
const STATE_KEY = 'feedback.state'
export const FEEDBACK_REPORT_KEY = 'feedback.last'

/** How far back the first look searches for feedback still waiting. */
const LOOKBACK_MS = 30 * 86_400_000
/** How long the list of your repos (and who you are) is trusted before asking again. */
const REPO_LIST_TTL = 6 * 3_600_000
/** Discussions read per look: the most recently updated ones. */
const DISCUSSIONS_PER_LOOK = 25

export interface FeedbackReport {
  at: number
  /** The account the token belongs to: "you". */
  login?: string
  /** Repos looked at. */
  repos: string[]
  /** Issues, PRs and discussions that changed since the last look. */
  checked: number
  opened: number
  closed: number
  /** Feedback cards open right now. */
  waiting: number
  apiCalls: number
  /** Repos that could not be read, with why. */
  errors: Array<{ repo: string; error: string }>
  /** Nothing could be read at all. */
  error?: Bi
}

interface RepoCursor {
  /** GitHub's own `updated_at` of the newest item seen; the next look asks from here. */
  since?: string
  /** First look done: from now on, changes are news. */
  primed: boolean
  /** Items already handled at exactly `since` (GitHub's `since` is inclusive). */
  seen: Record<string, string>
}

/** Discussions have no `since`: each look reads the newest few and compares `updatedAt`. */
interface DiscussionCursor {
  primed: boolean
  seen: Record<string, string>
}

interface FeedbackState {
  login?: string
  repoList?: {
    at: number
    repos: string[]
    /** Repos with issues turned off: only their discussions are read. */
    issuesOff?: string[]
    /** Repos with Discussions turned off: not asked again until the list is refreshed. */
    discussionsOff?: string[]
  }
  cursors: Record<string, RepoCursor>
  discussions?: Record<string, DiscussionCursor>
}

function readState(store: MishuStore): FeedbackState {
  const state = store.get<FeedbackState>(STATE_KEY)
  return state === undefined ? { cursors: {}, discussions: {} } : { ...state, cursors: { ...state.cursors }, discussions: { ...state.discussions } }
}

// ── settings ───────────────────────────────────────────────────────────────

const REPO_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]*)\/[A-Za-z0-9._-]+$/
const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]*)(?:\[bot\])?$/

const split = (value: unknown): string[] =>
  Array.isArray(value) ? value.map(String) : typeof value === 'string' ? value.split(/[\s,，、;；]+/) : []

/** "owner/name", a github.com address, or a clone URL; checked, de-duplicated. */
export function parseRepos(value: unknown): string[] {
  const out: string[] = []
  for (const raw of split(value)) {
    const repo = raw.trim().replace(/^https?:\/\/(www\.)?github\.com\//i, '').replace(/\.git$/i, '').replace(/\/+$/, '')
    if (repo === '') continue
    if (!REPO_RE.test(repo)) throw new MishuError(bi(`仓库要写成 owner/name：${raw.trim()}`, `write repos as owner/name: ${raw.trim()}`))
    if (!out.some(r => r.toLowerCase() === repo.toLowerCase())) out.push(repo)
  }
  if (out.length > FEEDBACK_MAX_REPOS) {
    throw new MishuError(bi(`最多盯 ${FEEDBACK_MAX_REPOS} 个仓库`, `at most ${FEEDBACK_MAX_REPOS} repos`))
  }
  return out
}

/** GitHub accounts, with or without the leading @. */
export function parseLogins(value: unknown): string[] {
  const out: string[] = []
  for (const raw of split(value)) {
    const login = raw.trim().replace(/^@/, '')
    if (login === '') continue
    if (!LOGIN_RE.test(login)) throw new MishuError(bi(`不像 GitHub 账号：${raw.trim()}`, `not a GitHub account: ${raw.trim()}`))
    if (!out.some(l => l.toLowerCase() === login.toLowerCase())) out.push(login)
  }
  return out.slice(0, 20)
}

export function feedbackSettings(store: MishuStore, defaults: FeedbackSettings = DEFAULT_FEEDBACK): FeedbackSettings {
  const saved = store.get<Partial<FeedbackSettings>>(SETTINGS_KEY) ?? {}
  return {
    enabled: saved.enabled ?? defaults.enabled,
    intervalMinutes: saved.intervalMinutes ?? defaults.intervalMinutes,
    repos: saved.repos ?? defaults.repos,
    pulls: saved.pulls ?? defaults.pulls,
    discussions: saved.discussions ?? defaults.discussions ?? true,
    team: saved.team ?? defaults.team,
  }
}

export type FeedbackInput = Partial<Record<keyof FeedbackSettings, unknown>>

/** Check what the page sent and keep it; throws a sentence a person can act on. */
export function saveFeedbackSettings(store: MishuStore, input: FeedbackInput, now: number, defaults: FeedbackSettings = DEFAULT_FEEDBACK): FeedbackSettings {
  const before = feedbackSettings(store, defaults)
  const saved: Partial<FeedbackSettings> = { ...store.get<Partial<FeedbackSettings>>(SETTINGS_KEY) ?? {} }
  if (input.enabled !== undefined) saved.enabled = input.enabled === true
  if (input.pulls !== undefined) saved.pulls = input.pulls === true
  if (input.discussions !== undefined) saved.discussions = input.discussions === true
  if (input.intervalMinutes !== undefined) {
    const minutes = Number(input.intervalMinutes)
    if (!Number.isInteger(minutes) || minutes < FEEDBACK_MIN_INTERVAL || minutes > FEEDBACK_MAX_INTERVAL) {
      throw new MishuError(bi(
        `多久看一次要是 ${FEEDBACK_MIN_INTERVAL} 到 ${FEEDBACK_MAX_INTERVAL} 分钟的整数`,
        `check every ${FEEDBACK_MIN_INTERVAL} to ${FEEDBACK_MAX_INTERVAL} minutes (a whole number)`,
      ))
    }
    saved.intervalMinutes = minutes
  }
  if (input.repos !== undefined) saved.repos = parseRepos(input.repos)
  if (input.team !== undefined) saved.team = parseLogins(input.team)
  store.set(SETTINGS_KEY, saved)
  const next = feedbackSettings(store, defaults)
  if (before.repos.join('\n') !== next.repos.join('\n')) {
    // Another set of repos: the next look rebuilds the list instead of trusting the old one.
    const state = readState(store)
    delete state.repoList
    store.set(STATE_KEY, state)
  }
  // Counts only: repo and account names stay out of the log.
  store.log(now, 'feedback-settings', { enabled: next.enabled, intervalMinutes: next.intervalMinutes, repos: next.repos.length, pulls: next.pulls, discussions: next.discussions, team: next.team.length })
  return next
}

/** Whether a look is due now. */
export function feedbackDue(store: MishuStore, now: number, settings: FeedbackSettings): boolean {
  if (!settings.enabled) return false
  const last = store.get<FeedbackReport>(FEEDBACK_REPORT_KEY)
  // A few seconds of slack, so a one-minute clock does not skip a beat.
  return last === undefined || now - last.at >= settings.intervalMinutes * 60_000 - 5_000
}

/** Feedback cards open right now. */
export function waitingFeedback(store: MishuStore): number {
  return store.openMatters().filter(m => isFeedbackReason(m.reason)).length
}

// ── judging ────────────────────────────────────────────────────────────────

/** The last thing a person (not a bot) said in a thread. */
export interface LastWord {
  login: string
  at: number
  url: string
  /** First line or two, at most 160 characters. */
  excerpt: string
  /** A comment; `false` when nobody has answered the opening post yet. */
  comment: boolean
}

const isBot = (user: { login: string; type: string } | null): boolean =>
  user === null || user.type === 'Bot' || user.login.endsWith('[bot]')

/** Plain words only: no HTML, no Markdown markers, no heading or quote prefixes. */
function excerpt(text: string | null | undefined): string {
  if (text === null || text === undefined) return ''
  const plain = text.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<[^>]+>/g, ' ').replace(/[*_`~]+/g, '').replace(/^\s*[#>]+\s*/gm, '').replace(/\s+/g, ' ').trim()
  return plain.length > 160 ? `${plain.slice(0, 159)}…` : plain
}

export const isPull = (item: IssueListItem): boolean => item.pull_request !== undefined && item.pull_request !== null

export type FeedbackType = 'issue' | 'pr' | 'discussion'

const NOUNS: Record<FeedbackType, Bi> = { issue: bi('issue', 'issue'), pr: bi('PR', 'PR'), discussion: bi('讨论', 'discussion') }
const TITLES: Record<FeedbackType, string> = { issue: 'Issue', pr: 'PR', discussion: 'Discussion' }

const userOf = (actor: GraphActor | null): { login: string; type: string } | null =>
  actor === null ? null : { login: actor.login, type: actor.__typename }

const commentOf = (post: DiscussionPost): CommentInfo =>
  ({ body: post.bodyText, html_url: post.url, created_at: post.createdAt, user: userOf(post.author) })

/**
 * A discussion in the shape the issue rules read: the opening post, and its
 * comments and replies flattened into one thread, oldest first.
 */
export function discussionThread(d: DiscussionItem): { item: IssueListItem; comments: CommentInfo[] } {
  const comments = d.comments.nodes.flatMap(c => [commentOf(c), ...c.replies.nodes.map(commentOf)])
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
  return {
    item: {
      number: d.number,
      title: d.title,
      body: d.bodyText,
      html_url: d.url,
      state: d.closed ? 'closed' : 'open',
      user: userOf(d.author),
      comments: d.comments.totalCount,
      created_at: d.createdAt,
      updated_at: d.updatedAt,
      closed_at: d.closedAt,
    },
    comments,
  }
}

/** Who spoke last: the newest human comment, else the person who opened it. */
export function lastWord(item: IssueListItem, comments: readonly CommentInfo[]): LastWord | undefined {
  for (let i = comments.length - 1; i >= 0; i--) {
    const c = comments[i]!
    if (isBot(c.user)) continue
    return { login: c.user!.login, at: Date.parse(c.created_at), url: c.html_url, excerpt: excerpt(c.body), comment: true }
  }
  if (isBot(item.user)) return undefined
  return { login: item.user!.login, at: Date.parse(item.created_at), url: item.html_url, excerpt: excerpt(item.body), comment: false }
}

/**
 * One issue or PR of your repo, judged from its state and who spoke last.
 * `undefined` when there is nothing to say (you opened it and nobody else
 * has written, or only bots have).
 */
export function judgeFeedback(options: {
  repo: string
  item: IssueListItem
  word: LastWord | undefined
  /** Defaults to issue or PR, from the item. */
  type?: FeedbackType
  /** A discussion's accepted answer, when it has one. */
  answer?: { at: number; login: string }
  /** Whether an account is you (or a teammate). */
  mine: (login: string) => boolean
  /** False on the first look at a repo: what is waiting is listed, not pushed. */
  primed: boolean
  now: number
}): (Verdict & { activityAt: number }) | undefined {
  const { repo, item, word, mine, primed, now, answer } = options
  const type: FeedbackType = options.type ?? (isPull(item) ? 'pr' : 'issue')
  const zhNoun = NOUNS[type].zh
  const enNoun = NOUNS[type].en
  const author = item.user?.login
  const base = {
    matterKey: `gh:${type}:${repo}#${item.number}`,
    kind: type,
    title: `${repo}#${item.number} ${item.title}`,
    url: item.html_url,
  }
  const what = bi(
    `${repo} 的 ${zhNoun} #${item.number}「${item.title}」${author === undefined ? '' : `，${author} 提的`}`,
    `${TITLES[type]} #${item.number} "${item.title}" in ${repo}${author === undefined ? '' : ` by ${author}`}`,
  )

  if (item.state === 'closed') {
    const closedAt = Date.parse(item.closed_at ?? item.updated_at)
    const when = formatMoment(closedAt, now)
    return {
      ...base, status: 'done', reason: 'closed', activityAt: closedAt,
      note: bi('已关闭', 'closed'),
      explain: {
        what,
        why: bi(`这个 ${zhNoun} 已在 ${when} 关闭，反馈处理完了。`, `The ${enNoun} was closed on ${when}; the feedback is handled.`),
        fix: null,
        link: { label: bi(type === 'discussion' ? '打开讨论' : `打开 ${zhNoun}`, `Open the ${enNoun}`), url: item.html_url },
      },
    }
  }

  // An accepted answer settles a discussion, unless someone else has written since.
  if (answer !== undefined && (word === undefined || mine(word.login) || word.at <= answer.at)) {
    const answeredAt = formatMoment(answer.at, now)
    return {
      ...base, status: 'done', reason: 'feedback-answered', activityAt: Math.max(answer.at, word?.at ?? 0),
      note: bi(`已有采纳的回答（${answer.login}）`, `answered (${answer.login})`),
      explain: {
        what,
        why: bi(
          `${answer.login} 在 ${answeredAt} 的回答已被采纳，之后没有人再提问。有人再写，这件事会自己回来。`,
          `${answer.login}'s answer from ${answeredAt} was accepted, and nobody has written since. If someone does, this comes back by itself.`,
        ),
        fix: null,
        link: { label: bi('打开讨论', `Open the ${enNoun}`), url: item.html_url },
      },
    }
  }

  if (word === undefined) return undefined
  const when = formatMoment(word.at, now)

  if (mine(word.login)) {
    // You opened it and nobody else has written yet: not feedback at all.
    if (!word.comment) return undefined
    return {
      ...base, status: 'done', reason: 'feedback-answered', activityAt: word.at,
      note: bi(`${word.login} 在 ${when} 回复了`, `${word.login} replied on ${when}`),
      explain: {
        what,
        why: bi(
          `最后一句是 ${word.login}（${when}）说的，现在轮到对方。对方再回复时，这件事会自己回到"要你处理"。`,
          `The last word is ${word.login}'s (${when}), so it is the other side's turn. When they answer, this comes back to your list by itself.`,
        ),
        fix: null,
        link: { label: bi('看回复', 'See the reply'), url: word.url },
      },
    }
  }

  const reason = !primed ? 'feedback-waiting' : word.comment ? 'feedback-reply' : 'feedback-new'
  const quoted = word.excerpt === ''
  const why = word.comment
    ? bi(
        `${word.login} 在 ${when} 回复${quoted ? '' : `：「${word.excerpt}」`}。最后这句不是你说的，对方在等你回。`,
        `${word.login} wrote on ${when}${quoted ? '' : `: "${word.excerpt}"`}. The last word is not yours; they are waiting on you.`,
      )
    : bi(
        `${word.login} 在 ${when} 提了这个 ${zhNoun}${quoted ? '' : `：「${word.excerpt}」`}，还没有人回复。`,
        `${word.login} opened it on ${when}${quoted ? '' : `: "${word.excerpt}"`}, and nobody has answered yet.`,
      )
  const note = reason === 'feedback-new'
    ? bi(`${word.login} 提了新反馈`, `new feedback from ${word.login}`)
    : reason === 'feedback-reply'
      ? bi(`${word.login} 回复了，在等你`, `${word.login} replied and is waiting on you`)
      : bi(`${word.login} ${when} 留言后一直在等你回复`, `${word.login} has been waiting since ${when}`)
  return {
    ...base, status: 'open', reason, activityAt: word.at, note,
    explain: {
      what,
      why,
      fix: bi(
        `打开回复对方；你回复了（或者关掉这个 ${zhNoun}），这件事会自动关掉。不打算处理就点"忽略"。`,
        `Open it and answer. Once you reply (or close the ${enNoun}), this closes itself. Dismiss it if you will not act on it.`,
      ),
      link: { label: bi('去回复', 'Reply'), url: word.url },
    },
  }
}

// ── one look ───────────────────────────────────────────────────────────────

function describe(error: unknown): string {
  return error instanceof MishuError ? error.text.en : (error as Error).message
}

/**
 * Who you are, and what the repos you ticked have turned on (issues,
 * Discussions); asked again every few hours, or when your choice changed.
 */
async function resolveRepos(gh: GitHubClient, state: FeedbackState, settings: FeedbackSettings, now: number): Promise<{ login: string; repos: string[] }> {
  const stale = state.repoList === undefined || now - state.repoList.at > REPO_LIST_TTL
    || state.repoList.repos.join('\n') !== settings.repos.join('\n')
  const login = state.login === undefined || stale ? (await gh.user()).login : state.login
  state.login = login
  if (stale) {
    // A repo that cannot be read here is still tried below, and reported there.
    const info = await mapLimit(settings.repos, 4, async (name) => {
      try {
        return await gh.repo(name)
      } catch {
        return undefined
      }
    })
    state.repoList = {
      at: now,
      repos: settings.repos,
      issuesOff: settings.repos.filter((_, i) => info[i]?.has_issues === false),
      discussionsOff: settings.repos.filter((_, i) => info[i] !== undefined && info[i]!.has_discussions !== true),
    }
  }
  return { login, repos: state.repoList!.repos }
}

/** One repo on the settings page's list. */
export interface FeedbackRepoChoice {
  fullName: string
  private: boolean
  fork: boolean
  archived: boolean
  issues: boolean
  discussions: boolean
  pushedAt: string | null
  /** Ticked: feedback reads it. */
  checked: boolean
  /** Ticked earlier, but no longer reachable with this token. */
  missing: boolean
}

/**
 * Every repo you can reach, for the settings page to tick: ticked ones first
 * (including ones this token no longer reaches, so they can be unticked),
 * then the rest, most recently pushed first.
 */
export async function feedbackRepoChoices(gh: GitHubClient, settings: FeedbackSettings): Promise<FeedbackRepoChoice[]> {
  const ticked = new Set(settings.repos.map(r => r.toLowerCase()))
  const rows: FeedbackRepoChoice[] = (await gh.accessibleRepos()).filter(r => r.disabled !== true).map(r => ({
    fullName: r.full_name,
    private: r.private === true,
    fork: r.fork,
    archived: r.archived,
    issues: r.has_issues,
    discussions: r.has_discussions === true,
    pushedAt: r.pushed_at ?? null,
    checked: ticked.has(r.full_name.toLowerCase()),
    missing: false,
  }))
  const reachable = new Set(rows.map(r => r.fullName.toLowerCase()))
  const missing: FeedbackRepoChoice[] = settings.repos.filter(r => !reachable.has(r.toLowerCase())).map(fullName => ({
    fullName, private: false, fork: false, archived: false, issues: true, discussions: false, pushedAt: null, checked: true, missing: true,
  }))
  return [...missing, ...rows.filter(r => r.checked), ...rows.filter(r => !r.checked)]
}

const FEEDBACK_KEY = /^gh:(?:issue|pr|discussion):(.+)#\d+$/

/** Open feedback from repos you unticked leaves your list. */
function closeUnwatched(store: MishuStore, repos: readonly string[], now: number): number {
  const watched = new Set(repos.map(r => r.toLowerCase()))
  let closed = 0
  for (const m of store.mattersOfSource('github')) {
    if (m.status !== 'open' || !isFeedbackReason(m.reason)) continue
    const repo = FEEDBACK_KEY.exec(m.key)?.[1]
    if (repo === undefined || watched.has(repo.toLowerCase())) continue
    store.updateMatter(m.id, { status: 'done', reason: 'feedback-unwatched', closedBy: 'source', closedAt: now }, now)
    closed++
  }
  return closed
}

/**
 * The discussion card a notification is about. A discussion notification
 * has no number, only the repo and the title, so it is matched on those.
 */
export function discussionMatterKey(store: MishuStore, repo: string, title: string): string | undefined {
  const prefix = `gh:discussion:${repo}#`
  return store.mattersOfSource('github').find(m => m.key.startsWith(prefix) && decode(m.title, 'en').replace(/^\S+#\d+ /, '') === title)?.key
}

/** A card the notification sync made for this discussion before feedback saw it: folded into the feedback card. */
function foldThreadCard(store: MishuStore, repo: string, title: string, now: number): void {
  const plain = `${repo} · ${title}`
  for (const m of store.mattersOfSource('github')) {
    if (m.status === 'open' && m.key.startsWith('gh:thread:') && m.title === plain) {
      store.updateMatter(m.id, { status: 'done', reason: 'feedback-merged', closedBy: 'source', closedAt: now }, now)
    }
  }
}

/**
 * One look at every repo: what changed since last time, who spoke last, and
 * the cards that follow. A repo that cannot be read is reported and skipped;
 * the others still go ahead.
 */
export async function syncFeedback(options: {
  store: MishuStore
  gh: GitHubClient
  now: number
  settings: FeedbackSettings
}): Promise<FeedbackReport> {
  const { store, gh, now, settings } = options
  const callsBefore = gh.calls
  const state = readState(store)
  const report: FeedbackReport = { at: now, repos: [], checked: 0, opened: 0, closed: 0, waiting: 0, apiCalls: 0, errors: [] }
  const finish = (): FeedbackReport => {
    report.apiCalls = gh.calls - callsBefore
    report.waiting = waitingFeedback(store)
    store.set(STATE_KEY, state)
    store.set(FEEDBACK_REPORT_KEY, report)
    return report
  }

  // Repos you unticked: their open feedback leaves the list.
  report.closed += closeUnwatched(store, settings.repos, now)
  if (settings.repos.length === 0) {
    // Nothing ticked: nothing to read, and nothing to ask GitHub.
    state.cursors = {}
    state.discussions = {}
    delete state.repoList
    return finish()
  }

  let who: { login: string; repos: string[] }
  try {
    who = await resolveRepos(gh, state, settings, now)
  } catch (error) {
    const message = describe(error)
    report.error = bi(`读不到你的 GitHub 账号或仓库列表：${message}`, `could not read your GitHub account or repo list: ${message}`)
    return finish()
  }
  report.login = who.login
  report.repos = who.repos
  const team = new Set([who.login, ...settings.team].map(l => l.toLowerCase()))
  const mine = (login: string) => team.has(login.toLowerCase())

  // Repos no longer watched: forget where we were in them.
  for (const repo of Object.keys(state.cursors)) if (!who.repos.includes(repo)) delete state.cursors[repo]

  const discussionCursors = state.discussions ?? (state.discussions = {})
  for (const repo of Object.keys(discussionCursors)) if (!who.repos.includes(repo)) delete discussionCursors[repo]
  const issuesOff = new Set(state.repoList?.issuesOff ?? [])

  for (const repo of who.repos) {
    if (settings.discussions && !(state.repoList?.discussionsOff ?? []).includes(repo)) {
      await lookAtDiscussions({ store, gh, repo, state, cursors: discussionCursors, mine, now, report })
    }
    if (issuesOff.has(repo)) continue
    const cursor: RepoCursor = state.cursors[repo] ?? { primed: false, seen: {} }
    try {
      const items = await gh.repoIssues(repo, cursor.since === undefined
        ? { since: new Date(now - LOOKBACK_MS).toISOString(), state: 'open' }
        : { since: cursor.since, state: 'all' })
      const fresh = items.filter(item => cursor.seen[String(item.number)] !== item.updated_at && (settings.pulls || !isPull(item)))
      report.checked += fresh.length
      const verdicts = await mapLimit(fresh, 4, async (item) => {
        const comments = item.state === 'open' ? await gh.latestComments(repo, item.number, item.comments) : []
        return judgeFeedback({ repo, item, word: lastWord(item, comments), mine, primed: cursor.primed, now })
      })

      store.transaction(() => {
        const counts = { opened: 0, closed: 0 }
        for (const verdict of verdicts) {
          if (verdict === undefined) continue
          const existing = store.matterByKey(verdict.matterKey)
          // Closed or answered, and not on your list: not news.
          if (verdict.status === 'done' && existing?.status !== 'open') continue
          applyVerdict(store, 'github', verdict, now, counts)
        }
        report.opened += counts.opened
        report.closed += counts.closed
      })

      let newest = cursor.since
      for (const item of items) if (newest === undefined || Date.parse(item.updated_at) > Date.parse(newest)) newest = item.updated_at
      const seen: Record<string, string> = {}
      for (const [n, updated] of Object.entries(cursor.seen)) if (updated === newest) seen[n] = updated
      for (const item of items) if (item.updated_at === newest) seen[String(item.number)] = item.updated_at
      // Nothing there yet: start from now (a minute early, for clock drift), so the next look is already news.
      const since = newest ?? new Date(now - 60_000).toISOString()
      state.cursors[repo] = { since, primed: true, seen }
    } catch (error) {
      report.errors.push({ repo, error: describe(error) })
      // The cursor stays where it was: the next look asks for the same changes again.
    }
  }
  return finish()
}

/**
 * One repo's discussions: the newest few, each judged again only when its
 * `updatedAt` moved. Errors are reported under "owner/name (discussions)",
 * so a token without access to Discussions does not stop the issues.
 */
async function lookAtDiscussions(options: {
  store: MishuStore
  gh: GitHubClient
  repo: string
  state: FeedbackState
  cursors: Record<string, DiscussionCursor>
  mine: (login: string) => boolean
  now: number
  report: FeedbackReport
}): Promise<void> {
  const { store, gh, repo, state, cursors, mine, now, report } = options
  const cursor = cursors[repo] ?? { primed: false, seen: {} }
  let answer: { enabled: boolean; items: DiscussionItem[] }
  try {
    answer = await gh.discussions(repo, DISCUSSIONS_PER_LOOK)
  } catch (error) {
    report.errors.push({ repo: `${repo} (discussions)`, error: describe(error) })
    return
  }
  if (!answer.enabled) {
    // Off for this repo: not asked again until the repo list is refreshed.
    if (state.repoList !== undefined) state.repoList.discussionsOff = [...state.repoList.discussionsOff ?? [], repo]
    delete cursors[repo]
    return
  }
  const fresh = answer.items.filter(d => cursor.seen[String(d.number)] !== d.updatedAt)
    // The first look only counts the last 30 days, like issues.
    .filter(d => cursor.primed || now - Date.parse(d.updatedAt) <= LOOKBACK_MS)
  report.checked += fresh.length
  store.transaction(() => {
    const counts = { opened: 0, closed: 0 }
    for (const d of fresh) {
      const { item, comments } = discussionThread(d)
      if (!cursor.primed && item.state === 'closed') continue
      const accepted = d.isAnswered === true && d.answer !== null
        ? { at: Date.parse(d.answer.createdAt), login: d.answer.author?.login ?? '?' }
        : undefined
      const verdict = judgeFeedback({ repo, item, word: lastWord(item, comments), type: 'discussion', ...accepted === undefined ? {} : { answer: accepted }, mine, primed: cursor.primed, now })
      if (verdict === undefined) continue
      const existing = store.matterByKey(verdict.matterKey)
      if (verdict.status === 'done' && existing?.status !== 'open') continue
      applyVerdict(store, 'github', verdict, now, counts)
      foldThreadCard(store, repo, d.title, now)
    }
    report.opened += counts.opened
    report.closed += counts.closed
  })
  // Only what is still in the newest few is worth remembering; anything that comes back has a newer updatedAt anyway.
  cursors[repo] = { primed: true, seen: Object.fromEntries(answer.items.map(d => [String(d.number), d.updatedAt])) }
}

/** One line for the settings page. */
export function describeFeedback(report: FeedbackReport | undefined, lang: 'zh' | 'en', now: number): string {
  if (report === undefined) return lang === 'zh' ? '还没看过' : 'not checked yet'
  if (report.error !== undefined) return report.error[lang]
  if (report.repos.length === 0) return lang === 'zh' ? '还没勾选仓库，现在什么都不看' : 'no repos ticked, so nothing is read'
  const when = formatMoment(report.at, now)
  const failed = report.errors.length === 0 ? '' : lang === 'zh'
    ? `；${report.errors.length} 个仓库读不到（${report.errors.slice(0, 3).map(e => e.repo).join('、')}）`
    : `; ${report.errors.length} repo(s) unreadable (${report.errors.slice(0, 3).map(e => e.repo).join(', ')})`
  return lang === 'zh'
    ? `${when} 看过 ${report.repos.length} 个仓库，${report.waiting} 件反馈在等你回复${failed}`
    : `checked ${report.repos.length} repo(s) at ${when}; ${report.waiting} waiting on you${failed}`
}
