import assert from 'node:assert/strict'
import { test } from 'node:test'
import { REASON_LABELS } from '../src/core/brief.ts'
import { GitHubClient, type AdvisoryItem, type CommentInfo, type DiscussionItem, type DiscussionPost, type FetchLike, type IssueListItem, type Notification } from '../src/core/github/client.ts'
import {
  DEFAULT_FEEDBACK, describeFeedback, discussionThread, feedbackRepoChoices, FEEDBACK_REASONS, FEEDBACK_REPORT_KEY, feedbackDue, feedbackSettings, judgeFeedback, lastWord,
  isPromise, isQuestion, isThanks,
  parseLogins, parseRepos, saveFeedbackSettings, syncFeedback, type FeedbackReport, type FeedbackSettings,
} from '../src/core/github/feedback.ts'
import { syncGithub } from '../src/core/github/sync.ts'
import type { MishuError } from '../src/core/i18n.ts'
import { notifyTick, urgentMatters, URGENT_REASONS, type Channel, type Message } from '../src/core/notify.ts'
import { MishuStore } from '../src/core/store.ts'
import { dayOf } from '../src/core/time.ts'
import { at } from './helpers.ts'

const NOW = at('2026-10-21', 9)
const MIN = 60_000
const HOUR = 60 * MIN
const urgentReasons: readonly string[] = URGENT_REASONS
const iso = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z')

interface World {
  login: string
  repos: Array<{ full_name: string; fork?: boolean; archived?: boolean; private?: boolean; has_issues?: boolean; has_discussions?: boolean }>
  issues: Record<string, IssueListItem[]>
  comments: Record<string, CommentInfo[]>
  /** Repos with Discussions on, and what is in them. */
  discussions?: Record<string, DiscussionItem[]>
  notifications?: Notification[]
  /** A PR's reviews and comments on its code, by "owner/name#number". */
  reviews?: Record<string, Array<{ body: string | null; html_url: string; state: string; submitted_at: string; user: { login: string; type: string } }>>
  reviewComments?: Record<string, CommentInfo[]>
  /** Private vulnerability reports by repo; 'forbidden' plays a repo you are not an admin of. */
  advisories?: Record<string, AdvisoryItem[] | 'forbidden'>
}

/** A tiny GitHub: just the calls feedback (and the notification sync) make. */
function fakeGithub(world: World) {
  const requests: string[] = []
  const fetch: FetchLike = async (url, init) => {
    requests.push(`${init.method} ${url}`)
    const u = new URL(url)
    const reply = (status: number, body: unknown) => ({ status, headers: { get: () => null }, text: async () => JSON.stringify(body) })
    if (u.pathname === '/user') return reply(200, { login: world.login })
    if (u.pathname === '/user/repos') {
      return reply(200, world.repos.map(r => ({ fork: false, archived: false, private: false, has_issues: true, has_discussions: false, pushed_at: iso(NOW), html_url: `https://github.com/${r.full_name}`, ...r })))
    }
    if (u.pathname === '/notifications') return reply(200, world.notifications ?? [])
    if (u.pathname === '/graphql') {
      assert.equal(init.method, 'POST')
      const { query, variables } = JSON.parse(init.body ?? '{}') as { query: string; variables: { owner: string; name: string; first: number } }
      assert.ok(!/mutation/.test(query), 'feedback only ever reads')
      const repo = `${variables.owner}/${variables.name}`
      const list = world.discussions?.[repo]
      if (list === undefined && world.issues[repo] === undefined) {
        return reply(200, { data: { repository: null }, errors: [{ type: 'NOT_FOUND', message: `Could not resolve to a Repository with the name '${repo}'.` }] })
      }
      const nodes = [...list ?? []].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, variables.first)
      return reply(200, { data: { repository: { hasDiscussionsEnabled: list !== undefined, discussions: { nodes } } } })
    }
    let m = /^\/repos\/([^/]+\/[^/]+)\/issues$/.exec(u.pathname)
    if (m !== null) {
      const list = world.issues[m[1]!]
      if (list === undefined) return reply(404, { message: 'Not Found' })
      const since = u.searchParams.get('since')
      const state = u.searchParams.get('state')
      return reply(200, list
        .filter(i => (since === null || Date.parse(i.updated_at) >= Date.parse(since)) && (state === 'all' || i.state === state))
        .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at)))
    }
    m = /^\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/comments$/.exec(u.pathname)
    if (m !== null) return reply(200, world.comments[`${m[1]}#${m[2]}`] ?? [])
    m = /^\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)\/reviews$/.exec(u.pathname)
    if (m !== null) return reply(200, world.reviews?.[`${m[1]}#${m[2]}`] ?? [])
    m = /^\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)\/comments$/.exec(u.pathname)
    if (m !== null) {
      assert.equal(u.searchParams.get('direction'), 'desc', 'the newest comments on code are asked for')
      return reply(200, [...world.reviewComments?.[`${m[1]}#${m[2]}`] ?? []].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)))
    }
    m = /^\/repos\/([^/]+\/[^/]+)\/security-advisories$/.exec(u.pathname)
    if (m !== null) {
      const list = world.advisories?.[m[1]!]
      if (list === 'forbidden') return reply(403, { message: 'Resource not accessible by integration' })
      if (list === undefined) return reply(404, { message: 'Not Found' })
      return reply(200, list.filter(a => a.state === u.searchParams.get('state')))
    }
    m = /^\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)$/.exec(u.pathname)
    if (m !== null) {
      const item = world.issues[m[1]!]?.find(i => i.number === Number(m![2]))
      return item === undefined ? reply(404, { message: 'Not Found' }) : reply(200, item)
    }
    m = /^\/repos\/([^/]+\/[^/]+)$/.exec(u.pathname)
    if (m !== null) {
      const name = m[1]!
      const listed = world.repos.find(r => r.full_name === name)
      if (listed === undefined && world.issues[name] === undefined) return reply(404, { message: 'Not Found' })
      return reply(200, {
        full_name: name, fork: false, archived: false, default_branch: 'main', html_url: `https://github.com/${name}`, owner: { login: name.split('/')[0] },
        has_issues: true, has_discussions: world.discussions?.[name] !== undefined, ...listed,
      })
    }
    return reply(404, { message: 'Not Found' })
  }
  return { gh: () => new GitHubClient({ token: 't', fetch }), requests }
}

function issue(number: number, over: Partial<IssueListItem> = {}): IssueListItem {
  return {
    number,
    title: `问题 ${number}`,
    body: '装上以后打不开，点了没反应',
    html_url: `https://github.com/me/app/issues/${number}`,
    state: 'open',
    user: { login: 'user1', type: 'User' },
    comments: 0,
    created_at: iso(NOW - 2 * 86_400_000),
    updated_at: iso(NOW - 2 * 86_400_000),
    ...over,
  }
}

function comment(login: string, ms: number, body: string, type = 'User'): CommentInfo {
  return { body, html_url: `https://github.com/me/app/issues/x#c${ms}`, created_at: iso(ms), user: { login, type } }
}

const settings = (over: Partial<FeedbackSettings> = {}): FeedbackSettings => ({ ...DEFAULT_FEEDBACK, ...over })
/** Only me/app ticked. */
const app = settings({ repos: ['me/app'] })

const actor = (login: string, typename = 'User') => ({ login, __typename: typename })
function post(login: string, ms: number, text: string, typename = 'User'): DiscussionPost {
  return { createdAt: iso(ms), url: `https://github.com/me/app/discussions/x#c${ms}`, bodyText: text, author: actor(login, typename) }
}
function discussion(number: number, over: Partial<DiscussionItem> = {}): DiscussionItem {
  return {
    number,
    title: `怎么配置 ${number}`,
    bodyText: '设置页里找不到 token 在哪填',
    url: `https://github.com/me/app/discussions/${number}`,
    createdAt: iso(NOW - 86_400_000),
    updatedAt: iso(NOW - 86_400_000),
    closed: false,
    closedAt: null,
    isAnswered: false,
    answer: null,
    author: actor('asker'),
    comments: { totalCount: 0, nodes: [] },
    ...over,
  }
}
/** Put comments (each with replies) on a discussion and move its updatedAt to the newest. */
function withComments(d: DiscussionItem, comments: Array<{ c: DiscussionPost; replies?: DiscussionPost[] }>): void {
  d.comments = { totalCount: comments.length, nodes: comments.map(({ c, replies }) => ({ ...c, replies: { nodes: replies ?? [] } })) }
  const times = comments.flatMap(({ c, replies }) => [c, ...replies ?? []]).map(p => Date.parse(p.createdAt))
  d.updatedAt = iso(Math.max(Date.parse(d.createdAt), ...times))
}

function recorder() {
  const sent: Message[] = []
  const channel: Channel = { id: 'desktop', status: async () => ({ available: true }), send: async (m) => { sent.push(m) } }
  return { sent, channel }
}

test('repos and accounts are read however you paste them', () => {
  assert.deepEqual(parseRepos('me/app\nhttps://github.com/me/site.git, me/app  Org/Tool'), ['me/app', 'me/site', 'Org/Tool'])
  assert.deepEqual(parseRepos(''), [])
  assert.throws(() => parseRepos('just-a-name'), (e: MishuError) => e.text.zh.includes('owner/name'))
  assert.throws(() => parseRepos(Array.from({ length: 31 }, (_, i) => `me/r${i}`)), (e: MishuError) => e.text.zh.includes('30'))
  assert.deepEqual(parseLogins('@alice bob、alice'), ['alice', 'bob'])
  assert.throws(() => parseLogins('not/a/login'), (e: MishuError) => e.text.en.includes('GitHub account'))
})

test('feedback settings: config defaults, then what you saved on the page', () => {
  const store = MishuStore.open(':memory:')
  const defaults = settings({ intervalMinutes: 10 })
  assert.equal(feedbackSettings(store, defaults).intervalMinutes, 10)
  assert.throws(() => saveFeedbackSettings(store, { intervalMinutes: 1 }, NOW, defaults), (e: MishuError) => e.text.zh.includes('2 到 60'))
  const saved = saveFeedbackSettings(store, { intervalMinutes: 3, repos: 'me/app', team: '@alice', pulls: false, discussions: false }, NOW, defaults)
  assert.deepEqual(saved, { enabled: true, intervalMinutes: 3, repos: ['me/app'], pulls: false, discussions: false, team: ['alice'] })
  assert.equal(feedbackDue(store, NOW, saved), true, 'never looked: due')
  store.set(FEEDBACK_REPORT_KEY, { at: NOW } as FeedbackReport)
  assert.equal(feedbackDue(store, NOW + 2 * MIN, saved), false)
  assert.equal(feedbackDue(store, NOW + 3 * MIN, saved), true)
  assert.equal(feedbackDue(store, NOW + 3 * MIN, { ...saved, enabled: false }), false)
})

test('who spoke last decides: someone else waits on you, your reply closes it, bots do not count', () => {
  const mine = (login: string) => login === 'me'
  const base = { repo: 'me/app', mine, primed: true, now: NOW }

  const fresh = issue(1)
  const v1 = judgeFeedback({ ...base, item: fresh, word: lastWord(fresh, []) })
  assert.equal(v1?.status, 'open')
  assert.equal(v1?.reason, 'feedback-new')
  assert.equal(v1?.matterKey, 'gh:issue:me/app#1', 'same key as the notification sync: one issue, one card')
  assert.ok(v1?.explain.why.zh.includes('打不开'), 'the card quotes what they wrote')

  const withBot = issue(1, { comments: 1 })
  const botOnly = [comment('ci-bot[bot]', NOW, 'Thanks for your issue!', 'Bot')]
  assert.equal(judgeFeedback({ ...base, item: withBot, word: lastWord(withBot, botOnly) })?.reason, 'feedback-new', 'a bot answer is not an answer')

  const answered = [comment('user1', NOW - 60 * MIN, '还是不行'), comment('me', NOW - 30 * MIN, '试试 0.9.2')]
  const v2 = judgeFeedback({ ...base, item: issue(1, { comments: 2 }), word: lastWord(issue(1), answered) })
  assert.equal(v2?.status, 'done')
  assert.equal(v2?.reason, 'feedback-answered')

  const again = [...answered, comment('user1', NOW - 5 * MIN, '0.9.2 也打不开')]
  const v3 = judgeFeedback({ ...base, item: issue(1, { comments: 3 }), word: lastWord(issue(1), again) })
  assert.equal(v3?.reason, 'feedback-reply')
  assert.equal(v3?.activityAt, NOW - 5 * MIN)

  const teammate = (login: string) => ['me', 'alice'].includes(login)
  const byAlice = [comment('alice', NOW, '是配置的问题，把 port 改成 8080 就好')]
  assert.equal(judgeFeedback({ ...base, mine: teammate, item: issue(1, { comments: 1 }), word: lastWord(issue(1), byAlice) })?.reason, 'feedback-answered')

  const own = issue(2, { user: { login: 'me', type: 'User' } })
  assert.equal(judgeFeedback({ ...base, item: own, word: lastWord(own, []) }), undefined, 'your own issue with no one else in it is not feedback')

  const closed = issue(1, { state: 'closed', closed_at: iso(NOW) })
  assert.equal(judgeFeedback({ ...base, item: closed, word: undefined })?.reason, 'closed')

  const unprimed = judgeFeedback({ ...base, primed: false, item: fresh, word: lastWord(fresh, []) })
  assert.equal(unprimed?.reason, 'feedback-waiting', 'what was already waiting on the first look is listed, not pushed')

  for (const reason of FEEDBACK_REASONS) assert.ok(REASON_LABELS[reason] !== undefined, `${reason} needs a label`)
})

test('a new issue is on the board and pushed within one look; answering closes it, a new reply brings it back', async () => {
  const store = MishuStore.open(':memory:')
  const world: World = {
    login: 'me',
    repos: [{ full_name: 'me/app' }, { full_name: 'me/fork', fork: true }, { full_name: 'me/old', archived: true }],
    issues: {
      'me/app': [
        issue(1),
        issue(2, { user: { login: 'me', type: 'User' } }),
        issue(3, { comments: 1, updated_at: iso(NOW - 86_400_000) }),
      ],
    },
    comments: { 'me/app#3': [comment('me', NOW - 86_400_000, '已修复')] },
  }
  const github = fakeGithub(world)
  const { sent, channel } = recorder()
  const tick = (now: number) => notifyTick({ store, now, lang: 'zh', channels: [channel], board: () => { throw new Error('no brief expected') } })
  await tick(NOW) // reminders were already on: the first look only learns what is there

  // First look: only the ticked repo is read; #1 is already waiting, but that is not news.
  const first = await syncFeedback({ store, gh: github.gh(), now: NOW, settings: app })
  assert.deepEqual(first.repos, ['me/app'])
  assert.ok(!github.requests.some(r => r.includes('/repos/me/fork/') || r.includes('/repos/me/old/')))
  assert.ok(github.requests.some(r => r.includes('/repos/me/app/issues?state=open')), 'the first look only lists open issues')
  const open1 = store.openMatters()
  assert.deepEqual(open1.map(m => [m.key, m.reason]), [['gh:issue:me/app#1', 'feedback-waiting']])
  assert.equal(first.waiting, 1)
  await tick(NOW + MIN)
  assert.equal(sent.length, 0, 'the first look does not push what was already waiting')

  // Someone opens #4: the next look puts it on the board as urgent, and the reminder goes out.
  world.issues['me/app']!.push(issue(4, { title: '闪退', body: '一打开就闪退', user: { login: 'user3', type: 'User' }, created_at: iso(NOW + 2 * MIN), updated_at: iso(NOW + 2 * MIN) }))
  const second = await syncFeedback({ store, gh: github.gh(), now: NOW + 5 * MIN, settings: app })
  assert.equal(second.opened, 1)
  assert.ok(github.requests.some(r => r.includes('/repos/me/app/issues?state=all')), 'after the first look, closed ones are asked for too')
  const four = store.matterByKey('gh:issue:me/app#4')!
  assert.equal(four.reason, 'feedback-new')
  assert.deepEqual(urgentMatters(store, dayOf(NOW)).map(m => m.key), ['gh:issue:me/app#4'])
  await tick(NOW + 5 * MIN)
  assert.equal(sent.length, 1)
  assert.ok(sent[0]!.text.includes('闪退') && sent[0]!.text.includes('仓库有新反馈'))

  // Looking again with nothing new asks for nothing more and sends nothing.
  const quiet = await syncFeedback({ store, gh: github.gh(), now: NOW + 10 * MIN, settings: app })
  assert.equal(quiet.checked, 0, 'the same updated_at is not looked at twice')
  await tick(NOW + 10 * MIN)
  assert.equal(sent.length, 1)

  // You answer: the card closes by itself.
  const four4 = world.issues['me/app']!.find(i => i.number === 4)!
  world.comments['me/app#4'] = [comment('me', NOW + 12 * MIN, '已经修好了，升级到 0.9.3 就行')]
  Object.assign(four4, { comments: 1, updated_at: iso(NOW + 12 * MIN) })
  await syncFeedback({ store, gh: github.gh(), now: NOW + 15 * MIN, settings: app })
  assert.equal(store.matterByKey('gh:issue:me/app#4')!.status, 'done')
  assert.equal(store.matterByKey('gh:issue:me/app#4')!.reason, 'feedback-answered')

  // A notification about the same issue must not reopen it as plain "activity".
  world.notifications = [{
    id: 'n4', unread: true, reason: 'subscribed', updated_at: iso(NOW + 16 * MIN), last_read_at: null,
    subject: { title: '闪退', url: 'https://api.github.com/repos/me/app/issues/4', latest_comment_url: null, type: 'Issue' },
    repository: { full_name: 'me/app', html_url: 'https://github.com/me/app', fork: false },
  }]
  await syncGithub({ store, gh: github.gh(), now: NOW + 16 * MIN, markRead: 'shadow', markReadReasons: [] })
  assert.equal(store.matterByKey('gh:issue:me/app#4')!.status, 'done', 'you replied: a notice does not undo that')
  // And open feedback is not closed just because no notification points at it.
  world.notifications = []
  await syncGithub({ store, gh: github.gh(), now: NOW + 17 * MIN, markRead: 'shadow', markReadReasons: [] })
  assert.equal(store.matterByKey('gh:issue:me/app#1')!.status, 'open')

  // They write again: back on the list, and pushed again.
  world.comments['me/app#4']!.push(comment('user3', NOW + 20 * MIN, '更新后还是闪退'))
  Object.assign(four4, { comments: 2, updated_at: iso(NOW + 20 * MIN) })
  await syncFeedback({ store, gh: github.gh(), now: NOW + 25 * MIN, settings: app })
  assert.equal(store.matterByKey('gh:issue:me/app#4')!.reason, 'feedback-reply')
  await tick(NOW + 25 * MIN)
  assert.equal(sent.length, 2)
  assert.ok(sent[1]!.text.includes('反馈有新回复'))

  // Closing the issue closes the card.
  Object.assign(four4, { state: 'closed', closed_at: iso(NOW + 30 * MIN), updated_at: iso(NOW + 30 * MIN) })
  const last = await syncFeedback({ store, gh: github.gh(), now: NOW + 35 * MIN, settings: app })
  assert.equal(store.matterByKey('gh:issue:me/app#4')!.reason, 'closed')
  assert.equal(last.waiting, 1, 'only #1 is still waiting')
  assert.ok(describeFeedback(last, 'zh', NOW + 35 * MIN).includes('1 件反馈在等你回复'))
})

test('one unreadable repo is reported; the others are still read', async () => {
  const store = MishuStore.open(':memory:')
  const github = fakeGithub({ login: 'me', repos: [], issues: { 'me/app': [issue(1)] }, comments: {} })
  const report = await syncFeedback({ store, gh: github.gh(), now: NOW, settings: settings({ repos: ['me/app', 'other/gone'] }) })
  assert.deepEqual(report.repos, ['me/app', 'other/gone'])
  assert.deepEqual(report.errors.map(e => e.repo), ['other/gone (discussions)', 'other/gone'])
  assert.ok(report.errors[0]!.error.includes('Could not resolve'))
  assert.ok(!github.requests.some(r => r.includes('/user/repos')), 'repos you listed are used as they are')
  assert.equal(store.openMatters().length, 1)
})

test('PRs from others count as feedback unless you turn that off', async () => {
  const pr = issue(7, { pull_request: { url: 'x' }, html_url: 'https://github.com/me/app/pull/7', user: { login: 'contrib', type: 'User' } })
  const on = MishuStore.open(':memory:')
  await syncFeedback({ store: on, gh: fakeGithub({ login: 'me', repos: [{ full_name: 'me/app' }], issues: { 'me/app': [pr] }, comments: {} }).gh(), now: NOW, settings: app })
  assert.equal(on.openMatters()[0]?.key, 'gh:pr:me/app#7')
  const off = MishuStore.open(':memory:')
  await syncFeedback({ store: off, gh: fakeGithub({ login: 'me', repos: [{ full_name: 'me/app' }], issues: { 'me/app': [pr] }, comments: {} }).gh(), now: NOW, settings: settings({ repos: ['me/app'], pulls: false }) })
  assert.equal(off.openMatters().length, 0)
})

test('a discussion reads like a thread: opening post, then comments and replies by time', () => {
  const d = discussion(5)
  withComments(d, [
    { c: post('helper', NOW - 50 * MIN, '在 ① 里'), replies: [post('asker', NOW - 10 * MIN, '还是找不到')] },
    { c: post('me', NOW - 30 * MIN, '截个图？') },
  ])
  const { item, comments } = discussionThread(d)
  assert.equal(item.state, 'open')
  assert.equal(item.user?.login, 'asker')
  assert.deepEqual(comments.map(c => c.user?.login), ['helper', 'me', 'asker'], 'a reply inside an older comment can be the last word')
  const v = judgeFeedback({ repo: 'me/app', item, word: lastWord(item, comments), type: 'discussion', mine: l => l === 'me', primed: true, now: NOW })
  assert.equal(v?.matterKey, 'gh:discussion:me/app#5')
  assert.equal(v?.kind, 'discussion')
  assert.equal(v?.reason, 'feedback-reply')
  assert.ok(v?.explain.what.zh.includes('讨论 #5'))
})

test('an accepted answer settles a discussion until someone writes after it', () => {
  const mine = (l: string) => l === 'me'
  const base = { repo: 'me/app', type: 'discussion' as const, mine, primed: true, now: NOW }
  const d = discussion(6)
  withComments(d, [{ c: post('helper', NOW - 20 * MIN, '在 ① 里填') }])
  const { item, comments } = discussionThread(d)
  const answer = { at: NOW - 20 * MIN, login: 'helper' }
  assert.equal(judgeFeedback({ ...base, item, word: lastWord(item, comments), answer })?.reason, 'feedback-answered')
  assert.equal(judgeFeedback({ ...base, item, word: lastWord(item, comments) })?.reason, 'feedback-reply', 'without the accepted answer, helper had the last word and it is not yours')
  const later = discussion(6)
  withComments(later, [{ c: post('helper', NOW - 20 * MIN, '在 ① 里填'), replies: [post('asker', NOW - 5 * MIN, '那 token 要什么权限？')] }])
  const t2 = discussionThread(later)
  assert.equal(judgeFeedback({ ...base, item: t2.item, word: lastWord(t2.item, t2.comments), answer })?.reason, 'feedback-reply', 'a new question after the answer is news')
})

test('discussions: new ones pushed, your reply closes them, a discussion notification joins the same card', async () => {
  const store = MishuStore.open(':memory:')
  const old = discussion(1, { createdAt: iso(NOW - 3 * 86_400_000), updatedAt: iso(NOW - 3 * 86_400_000) })
  const stale = discussion(2, { createdAt: iso(NOW - 90 * 86_400_000), updatedAt: iso(NOW - 90 * 86_400_000) })
  const world: World = {
    login: 'me',
    repos: [{ full_name: 'me/app', has_discussions: true }, { full_name: 'me/site', has_discussions: false }],
    issues: { 'me/app': [], 'me/site': [] },
    comments: {},
    discussions: { 'me/app': [old, stale] },
  }
  const github = fakeGithub(world)
  const both = settings({ repos: ['me/app', 'me/site'] })
  const { sent, channel } = recorder()
  const tick = (now: number) => notifyTick({ store, now, lang: 'zh', channels: [channel], board: () => { throw new Error('no brief expected') } })
  await tick(NOW)

  // First look: only the last 30 days, listed and not pushed; a repo with Discussions off is never asked.
  await syncFeedback({ store, gh: github.gh(), now: NOW, settings: both })
  assert.deepEqual(store.openMatters().map(m => [m.key, m.reason]), [['gh:discussion:me/app#1', 'feedback-waiting']])
  assert.equal(github.requests.filter(r => r === 'POST https://api.github.com/graphql').length, 1, 'me/site has Discussions off')
  await tick(NOW + MIN)
  assert.equal(sent.length, 0)

  // The notification sync saw the new discussion first and made its own card.
  const fresh = discussion(3, { title: '能不能支持企业微信', bodyText: '想要企业微信提醒', author: actor('asker2'), createdAt: iso(NOW + 2 * MIN), updatedAt: iso(NOW + 2 * MIN) })
  world.discussions!['me/app']!.push(fresh)
  world.notifications = [{
    id: 'd3', unread: true, reason: 'subscribed', updated_at: iso(NOW + 2 * MIN), last_read_at: null,
    subject: { title: '能不能支持企业微信', url: null, latest_comment_url: null, type: 'Discussion' },
    repository: { full_name: 'me/app', html_url: 'https://github.com/me/app', fork: false },
  }]
  await syncGithub({ store, gh: github.gh(), now: NOW + 3 * MIN, markRead: 'shadow', markReadReasons: [] })
  assert.equal(store.openMatters().filter(m => m.key.startsWith('gh:thread:')).length, 1)

  // Feedback sees it: one card, urgent, and the notification's card folds into it.
  const look = await syncFeedback({ store, gh: github.gh(), now: NOW + 5 * MIN, settings: both })
  assert.equal(look.opened, 1)
  assert.equal(store.matterByKey('gh:discussion:me/app#3')?.reason, 'feedback-new')
  assert.equal(store.openMatters().filter(m => m.key.startsWith('gh:thread:')).length, 0, 'no second card for the same discussion')
  await tick(NOW + 5 * MIN)
  assert.equal(sent.length, 1)
  assert.ok(sent[0]!.text.includes('企业微信'))

  // The next notification sync finds the discussion card by title and leaves it alone.
  await syncGithub({ store, gh: github.gh(), now: NOW + 6 * MIN, markRead: 'shadow', markReadReasons: [] })
  assert.equal(store.matterByKey('gh:discussion:me/app#3')?.reason, 'feedback-new')
  assert.equal(store.openMatters().filter(m => m.key.startsWith('gh:thread:')).length, 0)

  // You answer in a reply: closed. The bot that thanks them does not reopen it.
  withComments(fresh, [{ c: post('me', NOW + 8 * MIN, '在计划里了'), replies: [post('welcome', NOW + 9 * MIN, 'Thanks!', 'Bot')] }])
  await syncFeedback({ store, gh: github.gh(), now: NOW + 10 * MIN, settings: both })
  assert.equal(store.matterByKey('gh:discussion:me/app#3')?.reason, 'feedback-answered')

  // Nothing new: no card changes, nothing sent.
  const quiet = await syncFeedback({ store, gh: github.gh(), now: NOW + 15 * MIN, settings: both })
  assert.equal(quiet.checked, 0)
  await tick(NOW + 15 * MIN)
  assert.equal(sent.length, 1)

  // Closing a discussion closes its card; turning Discussions off stops asking.
  Object.assign(old, { closed: true, closedAt: iso(NOW + 16 * MIN), updatedAt: iso(NOW + 16 * MIN) })
  await syncFeedback({ store, gh: github.gh(), now: NOW + 20 * MIN, settings: both })
  assert.equal(store.matterByKey('gh:discussion:me/app#1')?.reason, 'closed')
  const before = github.requests.length
  await syncFeedback({ store, gh: github.gh(), now: NOW + 25 * MIN, settings: settings({ repos: ['me/app', 'me/site'], discussions: false }) })
  assert.ok(!github.requests.slice(before).some(r => r.endsWith('/graphql')))
})

test('only ticked repos are read: nothing ticked asks GitHub nothing, unticking takes the repo off the list', async () => {
  const store = MishuStore.open(':memory:')
  const world: World = { login: 'me', repos: [{ full_name: 'me/app' }, { full_name: 'me/new' }], issues: { 'me/app': [issue(1)], 'me/new': [issue(9)] }, comments: {} }
  const github = fakeGithub(world)

  const none = await syncFeedback({ store, gh: github.gh(), now: NOW, settings: settings() })
  assert.equal(github.requests.length, 0, 'nothing ticked: not one request')
  assert.deepEqual(none.repos, [])
  assert.equal(describeFeedback(none, 'zh', NOW), '还没勾选仓库，现在什么都不看')

  await syncFeedback({ store, gh: github.gh(), now: NOW, settings: app })
  assert.ok(!github.requests.some(r => r.includes('/repos/me/new')), 'a repo you did not tick is never read, even a new one')
  assert.ok(!github.requests.some(r => r.includes('/user/repos')), 'the look itself does not list your repos')
  assert.equal(store.matterByKey('gh:issue:me/app#1')?.status, 'open')

  const before = github.requests.length
  const off = await syncFeedback({ store, gh: github.gh(), now: NOW + 5 * MIN, settings: settings() })
  assert.equal(github.requests.length, before)
  assert.equal(off.closed, 1)
  assert.equal(store.matterByKey('gh:issue:me/app#1')?.reason, 'feedback-unwatched')
  assert.ok(REASON_LABELS['feedback-unwatched'] !== undefined && REASON_LABELS['feedback-merged'] !== undefined)

  // Ticking it again is a fresh first look: what waits is listed again, without a push.
  await syncFeedback({ store, gh: github.gh(), now: NOW + 10 * MIN, settings: app })
  assert.equal(store.matterByKey('gh:issue:me/app#1')?.reason, 'feedback-waiting')
})

test('the list to tick from: every reachable repo, ticked ones first, ones no longer reachable kept so they can be unticked', async () => {
  const world: World = {
    login: 'me',
    repos: [{ full_name: 'me/site' }, { full_name: 'me/app', has_discussions: true }, { full_name: 'me/fork', fork: true }, { full_name: 'org/tool', private: true }],
    issues: {}, comments: {},
  }
  const github = fakeGithub(world)
  const rows = await feedbackRepoChoices(github.gh(), settings({ repos: ['me/app', 'gone/x'] }))
  assert.ok(github.requests.some(r => r.includes('/user/repos?affiliation=owner,collaborator,organization_member')), 'organisation repos are listed too')
  assert.deepEqual(rows.map(r => [r.fullName, r.checked, r.missing]), [
    ['gone/x', true, true], ['me/app', true, false], ['me/site', false, false], ['me/fork', false, false], ['org/tool', false, false],
  ])
  assert.equal(rows.find(r => r.fullName === 'me/app')?.discussions, true)
  assert.equal(rows.find(r => r.fullName === 'me/fork')?.fork, true)
  assert.equal(rows.find(r => r.fullName === 'org/tool')?.private, true)
})

test('who spoke last, read closer: thanks, questions, promises, "needs info" labels and assignees', () => {
  const mine = (login: string) => login === 'me'
  const base = { repo: 'me/app', mine, me: 'me', primed: true, now: NOW }
  const judge = (body: string, login = 'user1', over: Partial<IssueListItem> = {}) => {
    const item = issue(1, { comments: 1, ...over })
    return judgeFeedback({ ...base, item, word: lastWord(item, [comment(login, NOW - HOUR, body)]) })
  }

  // They say it is solved: still open (the issue is), but nothing to answer, so nothing is pushed.
  const thanked = judge('谢谢，升级以后好了')
  assert.equal(thanked?.status, 'open')
  assert.equal(thanked?.reason, 'feedback-thanked')
  assert.ok(!urgentReasons.includes('feedback-thanked'))
  assert.equal(judge('Thanks, but it still crashes on Windows')?.reason, 'feedback-reply', 'thanks with a "but" is not solved')
  assert.equal(judge('谢谢！不过还有个问题：能不能加个开关？')?.reason, 'feedback-reply')

  // Your question: out of sight until they answer, back after 14 days if they never do.
  const asked = judge('能贴一下完整的报错和版本号吗？', 'me')
  assert.equal(asked?.reason, 'feedback-asked')
  assert.equal(asked?.status, 'open')
  assert.equal(asked?.snoozeUntil, dayOf(NOW - HOUR + 14 * 86_400_000))
  assert.equal(judge('> 能支持 Windows 吗？\n已经支持了，0.9.3 起就有。', 'me')?.reason, 'feedback-answered', 'a question you quote is not your question')
  assert.equal(judge('修好了，见 https://example.com/release?tag=0.9.3', 'me')?.reason, 'feedback-answered', 'a ? in a link is not a question')

  // Your promise: out of sight for three days, then back as something you owe (and pushed).
  const promised = judge("Thanks for the report, I'll take a look this weekend.", 'me')
  assert.equal(promised?.reason, 'feedback-promised')
  assert.equal(promised?.snoozeUntil, dayOf(NOW - HOUR + 3 * 86_400_000))
  assert.ok(urgentReasons.includes('feedback-promised'))
  assert.equal(judge('收到，我来查一下', 'me')?.reason, 'feedback-promised')
  assert.equal(judge('我看了一下，是配置的问题，改成 8080 就好', 'me')?.reason, 'feedback-answered', 'an answer already given is not a promise')

  // A "needs info" label instead of an answer: their move.
  const labelled = issue(2, { labels: [{ name: 'status: waiting-for-reporter' }] })
  assert.equal(judgeFeedback({ ...base, item: labelled, word: lastWord(labelled, []) })?.reason, 'feedback-their-turn')
  const labelledThenAnswered = issue(3, { comments: 1, labels: ['needs-info'] })
  assert.equal(judgeFeedback({ ...base, item: labelledThenAnswered, word: lastWord(labelledThenAnswered, [comment('user1', NOW, '日志在这里')]) })?.reason, 'feedback-reply', 'once they write, it is yours again')

  // Assigned to someone else: theirs. Assigned to you: still yours.
  assert.equal(judge('还是打不开', 'user1', { assignees: [{ login: 'alice' }] })?.reason, 'feedback-assigned')
  assert.equal(judge('还是打不开', 'user1', { assignees: [{ login: 'me' }] })?.reason, 'feedback-reply')

  assert.equal(isThanks('works now, thank you!'), true)
  assert.equal(isQuestion('Which version?'), true)
  assert.equal(isPromise('let me check'), true)
  for (const reason of ['feedback-thanked', 'feedback-asked', 'feedback-promised', 'feedback-their-turn', 'feedback-assigned', 'feedback-security', 'feedback-security-handled']) {
    assert.ok(REASON_LABELS[reason] !== undefined, reason)
    assert.ok((FEEDBACK_REASONS as readonly string[]).includes(reason), reason)
  }
})

test("a PR counts its reviews and comments on its code: a new line comment waits on you, your approval answers it", async () => {
  const pr = issue(7, { title: '加个 Windows 构建', pull_request: { url: 'x' }, comments: 1, html_url: 'https://github.com/me/app/pull/7', updated_at: iso(NOW + 2 * MIN) })
  const world: World = {
    login: 'me', repos: [{ full_name: 'me/app' }],
    issues: { 'me/app': [pr] },
    comments: { 'me/app#7': [comment('me', NOW - 2 * HOUR, '可以，先跑一下 CI')] },
    reviewComments: { 'me/app#7': [comment('contrib', NOW + MIN, '这一行在 Windows 上会找不到路径，要不要换成 path.join？')] },
  }
  const store = MishuStore.open(':memory:')
  const github = fakeGithub(world)
  const app = settings({ repos: ['me/app'] })
  await syncFeedback({ store, gh: github.gh(), now: NOW + 3 * MIN, settings: app })
  const card = store.matterByKey('gh:pr:me/app#7')!
  assert.equal(card.reason, 'feedback-waiting', 'the comment on code, not your earlier word, is the last one')
  assert.ok(github.requests.some(r => r.includes('/pulls/7/reviews')) && github.requests.some(r => r.includes('/pulls/7/comments')))

  world.reviews = { 'me/app#7': [{ body: null, html_url: 'https://github.com/me/app/pull/7#r1', state: 'APPROVED', submitted_at: iso(NOW + 4 * MIN), user: { login: 'me', type: 'User' } }] }
  Object.assign(pr, { updated_at: iso(NOW + 4 * MIN) })
  await syncFeedback({ store, gh: github.gh(), now: NOW + 10 * MIN, settings: app })
  assert.equal(store.matterByKey('gh:pr:me/app#7')!.reason, 'feedback-answered', 'your approval is your answer')
})

test('private vulnerability reports: always listed and pushed, read every half hour, closed once triaged; no access is not an error', async () => {
  const report: AdvisoryItem = {
    ghsa_id: 'GHSA-xxxx-yyyy-zzzz', summary: 'Path traversal in the attachment folder', html_url: 'https://github.com/me/app/security/advisories/GHSA-xxxx-yyyy-zzzz',
    state: 'triage', severity: 'high', created_at: iso(NOW - 86_400_000), updated_at: iso(NOW - 86_400_000), author: { login: 'researcher' },
  }
  const world: World = { login: 'me', repos: [{ full_name: 'me/app' }, { full_name: 'org/tool' }], issues: { 'me/app': [], 'org/tool': [] }, comments: {}, advisories: { 'me/app': [report], 'org/tool': 'forbidden' } }
  const store = MishuStore.open(':memory:')
  const github = fakeGithub(world)
  const app = settings({ repos: ['me/app', 'org/tool'] })

  const first = await syncFeedback({ store, gh: github.gh(), now: NOW, settings: app })
  const card = store.matterByKey('gh:advisory:me/app#GHSA-xxxx-yyyy-zzzz')!
  assert.equal(card.status, 'open')
  assert.equal(card.reason, 'feedback-security', 'even on the first look: nothing else will tell you')
  assert.ok(urgentMatters(store, dayOf(NOW)).some(m => m.id === card.id), 'pushed')
  assert.match(JSON.parse(card.explain!).what.zh, /私下的漏洞报告「Path traversal in the attachment folder」，researcher 在 .+ 报的，严重程度：高/)
  assert.deepEqual(first.errors, [], 'a repo you may not read reports of is not an error')

  const asked = () => github.requests.filter(r => r.includes('/security-advisories')).length
  const before = asked()
  await syncFeedback({ store, gh: github.gh(), now: NOW + 10 * MIN, settings: app })
  assert.equal(asked(), before, 'not asked again within half an hour, and never again for the forbidden repo')

  report.state = 'draft'
  await syncFeedback({ store, gh: github.gh(), now: NOW + 31 * MIN, settings: app })
  assert.equal(asked(), before + 1, 'only the repo it may read is asked')
  assert.equal(store.matterByKey('gh:advisory:me/app#GHSA-xxxx-yyyy-zzzz')!.status, 'done')
  assert.equal(store.matterByKey('gh:advisory:me/app#GHSA-xxxx-yyyy-zzzz')!.reason, 'feedback-security-handled')
})

test('"I will look" comes back three days later as something you owe, and is pushed then', async () => {
  const item = issue(9, { comments: 1, updated_at: iso(NOW) })
  const world: World = { login: 'me', repos: [{ full_name: 'me/app' }], issues: { 'me/app': [item] }, comments: { 'me/app#9': [comment('me', NOW, '收到，这两天我来查一下')] } }
  const store = MishuStore.open(':memory:')
  await syncFeedback({ store, gh: fakeGithub(world).gh(), now: NOW + MIN, settings: settings({ repos: ['me/app'] }) })
  const card = store.matterByKey('gh:issue:me/app#9')!
  assert.equal(card.reason, 'feedback-promised')
  assert.equal(card.snoozeUntil, dayOf(NOW + 3 * 86_400_000))
  assert.ok(!urgentMatters(store, dayOf(NOW)).some(m => m.id === card.id), 'out of sight for now')
  assert.ok(urgentMatters(store, dayOf(NOW + 3 * 86_400_000)).some(m => m.id === card.id), 'back, and pushed, on day three')
})
