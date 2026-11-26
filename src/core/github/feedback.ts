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
 * "Who spoke last" is then read a little closer, because it misleads in a
 * few common ways:
 *
 *   - they said "thanks, that fixed it"  → still open, but not pushed: the
 *     card suggests closing it on GitHub
 *   - your last word is a question       → out of sight for 14 days; if they
 *     have not answered by then, it comes back suggesting you close it
 *   - your last word is "I'll take a look" → out of sight for 3 days; then
 *     it comes back, pushed, as something you said you would do
 *   - you labelled it "needs info" (or the like) instead of answering, or it
 *     is assigned to someone else → it is not your turn: closed
 *
 * PRs count their reviews and the comments on lines of code too, not only
 * the conversation. Private vulnerability reports (which never show up in
 * the issue list) are read every half hour and always pushed.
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
import { dayOf, formatMoment } from '../time.ts'
import type { AdvisoryItem, CommentInfo, DiscussionItem, DiscussionPost, GitHubClient, GraphActor, IssueListItem } from './client.ts'
import type { Verdict } from './rules.ts'

/** Reasons this source gives; the urgent ones push a reminder right away. */
export const FEEDBACK_REASONS = [
  'feedback-new', 'feedback-reply', 'feedback-waiting', 'feedback-answered',
  'feedback-thanked', 'feedback-asked', 'feedback-promised', 'feedback-their-turn', 'feedback-assigned',
  'feedback-security', 'feedback-security-handled',
] as const
export const FEEDBACK_URGENT = ['feedback-new', 'feedback-reply', 'feedback-promised', 'feedback-security'] as const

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
/** Private vulnerability reports change rarely: one look per repo every half hour. */
const ADVISORY_EVERY = 30 * 60_000
/** You asked them something: how long to wait for their answer before bringing it back. */
const ASKED_DAYS = 14
/** You said you would look: how long before it comes back as something you owe. */
const PROMISED_DAYS = 3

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
  /** When each repo's private vulnerability reports were last read. */
  advisoriesAt?: Record<string, number>
  /** Repos whose reports this token may not read (not an admin there): not asked again until the list is refreshed. */
  advisoriesOff?: string[]
}

function readState(store: MishuStore): FeedbackState {
  const state = store.get<FeedbackState>(STATE_KEY)
  return state === undefined
    ? { cursors: {}, discussions: {}, advisoriesAt: {} }
    : { ...state, cursors: { ...state.cursors }, discussions: { ...state.discussions }, advisoriesAt: { ...state.advisoriesAt } }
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
  /** What they said, for reading intent: quotes, code and links taken out. */
  intent: string
  /** A comment; `false` when nobody has answered the opening post yet. */
  comment: boolean
}

const isBot = (user: { login: string; type: string } | null): boolean =>
  user === null || user.type === 'Bot' || user.login.endsWith('[bot]')

/**
 * The words someone meant, for reading their intent: quoted text (the other
 * side's question), code and links (a `?` in a URL is not a question) out.
 */
function intentOf(text: string | null | undefined): string {
  if (text === null || text === undefined) return ''
  return text
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .split('\n').filter(line => !/^\s*>/.test(line)).join('\n')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1000)
}

/** Thanks and "solved", in a short message with no question and no "but". */
const THANKS = /(谢谢|感谢|多谢|解决了|已解决|好了|可以了|搞定|没问题了|修好了|正常了)|\b(thanks|thank you|thx|solved|resolved|works now|working now|it works|that worked|that did it|all good|fixed it|perfect)\b/i
const NOT_THANKS = /(但|但是|不过|还是|仍然|依然|没解决|没好|不行|不能|报错|失败)|\b(but|still|however|not working|doesn'?t work|does not work|didn'?t work|did not work|no luck|error|fails?|broken)\b|[?？]/i
/** "I'll take a look": a promise about the future, not an answer already given. */
const PROMISE = /((晚点|稍后|回头|明天|这两天|周末|下周|有空|空了)再?(看|查|修|处理|跟进|研究|回复)|我(来|会|去)(看|查|修|处理|跟进|研究|排查)|(正在|在)(看|查|修|处理|排查)|下个版本(修|改|加|处理))|\b(i'?ll|i will|we'?ll|we will)\s+(take a look|have a look|look into|look|check|fix|investigate|get to|get back|follow up|dig into)\b|\blet me (check|look|see|try|investigate)\b|\b(working on|looking into)\s+(it|this|a fix)\b|\bon my (list|radar)\b|\bin the next (release|version)\b/i
/** Labels that say the next move is the reporter's. */
const THEIR_TURN = /(waiting|awaiting) (for |on )?(reporter|author|response|reply|feedback|info|user|op)|needs? (more )?info|more info needed|needs? repro|cannot reproduce|can'?t reproduce|^stale$/

export const isThanks = (intent: string): boolean => intent.length <= 200 && THANKS.test(intent) && !NOT_THANKS.test(intent)
export const isQuestion = (intent: string): boolean => /[?？]/.test(intent)
export const isPromise = (intent: string): boolean => PROMISE.test(intent)

const labelNames = (item: IssueListItem): string[] =>
  (item.labels ?? []).map(l => (typeof l === 'string' ? l : l.name).toLowerCase().replace(/[_:/-]+/g, ' ').replace(/\s+/g, ' ').trim())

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
    return { login: c.user!.login, at: Date.parse(c.created_at), url: c.html_url, excerpt: excerpt(c.body), intent: intentOf(c.body), comment: true }
  }
  if (isBot(item.user)) return undefined
  return { login: item.user!.login, at: Date.parse(item.created_at), url: item.html_url, excerpt: excerpt(item.body), intent: intentOf(item.body), comment: false }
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
  /** Your own account, for "assigned to someone else"; unknown: that rule is skipped. */
  me?: string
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
  const link = { label: bi(type === 'discussion' ? '打开讨论' : `打开 ${zhNoun}`, `Open the ${enNoun}`), url: item.html_url }

  // Assigned, and not to you: whoever has it answers.
  const assignees = (item.assignees ?? []).map(a => a.login)
  if (options.me !== undefined && assignees.length > 0 && !assignees.some(a => a.toLowerCase() === options.me!.toLowerCase())) {
    return {
      ...base, status: 'done', reason: 'feedback-assigned', activityAt: word.at,
      note: bi(`指派给了 ${assignees.join('、')}`, `assigned to ${assignees.join(', ')}`),
      explain: {
        what,
        why: bi(`这个 ${zhNoun} 指派给了 ${assignees.join('、')}，由他们来回。指派给你、或者取消指派之后，有人再写，这件事会自己回来。`, `It is assigned to ${assignees.join(', ')}, so they answer. If it is assigned to you or unassigned, the next word brings it back by itself.`),
        fix: null,
        link,
      },
    }
  }

  if (mine(word.login)) {
    // You opened it and nobody else has written yet: not feedback at all.
    if (!word.comment) return undefined
    // You asked them something: out of sight while they answer, back if they never do.
    if (isQuestion(word.intent)) {
      const back = dayOf(word.at + ASKED_DAYS * 86_400_000)
      return {
        ...base, status: 'open', reason: 'feedback-asked', activityAt: word.at, snoozeUntil: back,
        note: bi(`${word.login} 问了对方，${back} 前没回再提醒`, `${word.login} asked them; back on ${back} if they stay silent`),
        explain: {
          what,
          why: bi(
            `最后一句是 ${word.login}（${when}）的提问${word.excerpt === '' ? '' : `：「${word.excerpt}」`}，轮到对方回答。对方回了，会马上提醒你；到 ${back} 还没回，这件事回到"要你处理"。`,
            `The last word is ${word.login}'s question (${when})${word.excerpt === '' ? '' : `: "${word.excerpt}"`}, so it is their turn. When they answer you are told at once; if they are still silent on ${back}, it comes back to your list.`,
          ),
          fix: bi(`对方 ${ASKED_DAYS} 天都没回答，多半不会再回了：可以留一句"有新情况再打开"，把它关掉。`, `No answer for ${ASKED_DAYS} days usually means none is coming: you could close it with a note to reopen if anything changes.`),
          link,
        },
      }
    }
    // You said you would look: out of sight for a few days, then back as something you owe.
    if (isPromise(word.intent)) {
      const back = dayOf(word.at + PROMISED_DAYS * 86_400_000)
      return {
        ...base, status: 'open', reason: 'feedback-promised', activityAt: word.at, snoozeUntil: back,
        note: bi(`${word.login} 说过要处理，${back} 提醒`, `${word.login} said they would look; reminder on ${back}`),
        explain: {
          what,
          why: bi(
            `${word.login} 在 ${when} 说${word.excerpt === '' ? '过要处理' : `：「${word.excerpt}」`}。这是答应了对方的事，所以没有收掉，${back} 会回来提醒你。`,
            `${word.login} wrote on ${when}${word.excerpt === '' ? ' that they would look' : `: "${word.excerpt}"`}. That is a promise to them, so it is kept, and it comes back on ${back}.`,
          ),
          fix: bi(`看完给对方一个答复（结论、修复，或者"暂时不改"），这件事就会自己关掉。`, `Get back to them with the outcome (a fix, an answer, or "not for now") and this closes itself.`),
          link,
        },
      }
    }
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

  // You labelled it "needs info" instead of answering: the next move is theirs.
  const their = labelNames(item).find(name => THEIR_TURN.test(name))
  if (their !== undefined && !word.comment) {
    return {
      ...base, status: 'done', reason: 'feedback-their-turn', activityAt: word.at,
      note: bi(`标了「${their}」，等对方`, `labelled "${their}", their turn`),
      explain: {
        what,
        why: bi(`这个 ${zhNoun} 打了「${their}」标签：等对方补充，轮到对方。对方再写，这件事会自己回来。`, `It carries the "${their}" label: waiting for them to add something. When they write, it comes back by itself.`),
        fix: null,
        link,
      },
    }
  }

  // "Thanks, that fixed it": nothing to answer, but the issue is still open.
  if (word.comment && isThanks(word.intent)) {
    return {
      ...base, status: 'open', reason: 'feedback-thanked', activityAt: word.at,
      note: bi(`${word.login} 说已经解决了`, `${word.login} says it is solved`),
      explain: {
        what,
        why: bi(
          `${word.login} 在 ${when} 说${word.excerpt === '' ? '已经解决了' : `：「${word.excerpt}」`}。不用回复，所以没有推送提醒；只是这个 ${zhNoun} 还开着。`,
          `${word.login} wrote on ${when}${word.excerpt === '' ? ' that it is solved' : `: "${word.excerpt}"`}. Nothing to answer, so no reminder was pushed; the ${enNoun} is just still open.`,
        ),
        fix: bi(`去 GitHub 上把它关掉；要是还有下文，点"忽略"就行。`, `Close it on GitHub; if there is more to it, dismiss this card.`),
        link,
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
    // Admin rights may have changed with the list: ask about vulnerability reports again.
    state.advisoriesOff = []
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

const FEEDBACK_KEY = /^gh:(?:issue|pr|discussion|advisory):(.+)#[\w-]+$/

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
 * Everything said on an issue or PR, oldest first. A PR is also spoken on in
 * its reviews and on lines of its code, which GitHub keeps in lists of their
 * own; if those cannot be read, the conversation alone still counts.
 */
async function threadOf(gh: GitHubClient, repo: string, item: IssueListItem): Promise<CommentInfo[]> {
  const comments = await gh.latestComments(repo, item.number, item.comments)
  if (!isPull(item)) return comments
  const [reviews, onCode] = await Promise.all([
    gh.pullReviews(repo, item.number).catch(() => [] as CommentInfo[]),
    gh.pullReviewComments(repo, item.number).catch(() => [] as CommentInfo[]),
  ])
  return [...comments, ...reviews, ...onCode].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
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
    state.advisoriesAt = {}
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
    await lookAtAdvisories({ store, gh, repo, state, now, report })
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
        const comments = item.state === 'open' ? await threadOf(gh, repo, item) : []
        return judgeFeedback({ repo, item, word: lastWord(item, comments), mine, me: who.login, primed: cursor.primed, now })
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

const SEVERITY: Record<string, Bi> = {
  critical: bi('严重', 'critical'), high: bi('高', 'high'), medium: bi('中', 'medium'), low: bi('低', 'low'),
}

/**
 * A private vulnerability report waiting for triage: always on your list and
 * always pushed, first look or not, because nothing else will tell you. The
 * card names it, its severity and who reported it; the report itself stays
 * on GitHub.
 */
export function judgeAdvisory(repo: string, advisory: AdvisoryItem, now: number): Verdict & { activityAt: number } {
  const reporter = advisory.author?.login
  const severity = advisory.severity === null || advisory.severity === undefined ? undefined : SEVERITY[advisory.severity] ?? bi(advisory.severity, advisory.severity)
  const at = Date.parse(advisory.created_at)
  const when = formatMoment(at, now)
  return {
    matterKey: `gh:advisory:${repo}#${advisory.ghsa_id}`,
    kind: 'advisory',
    title: `${repo} ${advisory.summary}`,
    url: advisory.html_url,
    status: 'open',
    reason: 'feedback-security',
    activityAt: Date.parse(advisory.updated_at),
    note: bi(`私下的漏洞报告${severity === undefined ? '' : `（${severity.zh}）`}`, `private vulnerability report${severity === undefined ? '' : ` (${severity.en})`}`),
    explain: {
      what: bi(
        `${repo} 收到一份私下的漏洞报告「${advisory.summary}」${reporter === undefined ? '' : `，${reporter} 在 ${when} 报的`}${severity === undefined ? '' : `，严重程度：${severity.zh}`}。`,
        `${repo} received a private vulnerability report, "${advisory.summary}"${reporter === undefined ? '' : `, from ${reporter} on ${when}`}${severity === undefined ? '' : `, severity ${severity.en}`}.`,
      ),
      why: bi(
        '私下报告只有仓库管理员看得到，不出现在 issue 列表里，也不一定有通知，最容易漏掉。它在等你分诊。',
        'Only the repo\'s admins can see a private report: it is not in the issue list and may not send a notification, so it is the easiest thing to miss. It is waiting for your triage.',
      ),
      fix: bi(
        '打开报告，确认是不是真的问题：是就接受（变成草稿安全公告，可以私下修好再公开），不是就说明原因后关掉。接受或关掉之后，这件事会自己收起。',
        'Open the report and check it: accept it if it is real (it becomes a draft advisory you can fix privately before publishing), or close it with a reason. Either way this card closes by itself.',
      ),
      link: { label: bi('打开报告', 'Open the report'), url: advisory.html_url },
    },
  }
}

/**
 * One repo's private vulnerability reports, at most every half hour. A repo
 * whose reports this token may not read is left out until the repo list is
 * refreshed; a report that left triage (accepted or closed) closes its card.
 */
async function lookAtAdvisories(options: {
  store: MishuStore
  gh: GitHubClient
  repo: string
  state: FeedbackState
  now: number
  report: FeedbackReport
}): Promise<void> {
  const { store, gh, repo, state, now, report } = options
  if ((state.advisoriesOff ?? []).includes(repo)) return
  const lookedAt = state.advisoriesAt ?? (state.advisoriesAt = {})
  if (lookedAt[repo] !== undefined && now - lookedAt[repo]! < ADVISORY_EVERY) return
  let items: AdvisoryItem[] | undefined
  try {
    items = await gh.triageAdvisories(repo)
  } catch (error) {
    report.errors.push({ repo: `${repo} (security)`, error: describe(error) })
    return
  }
  lookedAt[repo] = now
  if (items === undefined) {
    state.advisoriesOff = [...state.advisoriesOff ?? [], repo]
    return
  }
  store.transaction(() => {
    const counts = { opened: 0, closed: 0 }
    const waiting = new Set<string>()
    for (const advisory of items) {
      const verdict = judgeAdvisory(repo, advisory, now)
      waiting.add(verdict.matterKey)
      applyVerdict(store, 'github', verdict, now, counts)
    }
    const prefix = `gh:advisory:${repo}#`
    for (const m of store.mattersOfSource('github')) {
      if (m.status !== 'open' || !m.key.startsWith(prefix) || waiting.has(m.key)) continue
      store.updateMatter(m.id, { status: 'done', reason: 'feedback-security-handled', closedBy: 'source', closedAt: now }, now)
      counts.closed++
    }
    report.opened += counts.opened
    report.closed += counts.closed
  })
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
