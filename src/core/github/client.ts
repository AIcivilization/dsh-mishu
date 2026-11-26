/**
 * The few GitHub REST calls the secretary needs, over plain `fetch`.
 *
 * Every call is a GET except `markThreadRead`, which only runs when you have
 * turned on marking read for a rule. `fetch` is injectable so tests replay
 * recorded responses and never touch the network.
 */

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{
  status: number
  headers: { get(name: string): string | null }
  text(): Promise<string>
}>

export class GitHubError extends Error {
  readonly status: number
  readonly url: string

  constructor(status: number, url: string, message: string) {
    super(`GitHub ${status}: ${message} (${url})`)
    this.status = status
    this.url = url
  }
}

export interface Notification {
  id: string
  unread: boolean
  reason: string
  updated_at: string
  last_read_at: string | null
  subject: { title: string; url: string | null; latest_comment_url: string | null; type: string }
  repository: { full_name: string; html_url: string; fork: boolean }
}

export interface RepoInfo {
  full_name: string
  fork: boolean
  default_branch: string
  html_url: string
  parent?: { full_name: string; default_branch: string; owner: { login: string } }
  owner: { login: string }
  archived?: boolean
  has_issues?: boolean
  has_discussions?: boolean
}

export interface PullInfo {
  state: 'open' | 'closed'
  merged: boolean
  merged_at: string | null
  html_url: string
  number: number
  closed_at?: string | null
  draft?: boolean
  user?: { login: string } | null
  changed_files?: number
  additions?: number
  deletions?: number
}

export interface IssueInfo {
  state: 'open' | 'closed'
  state_reason?: string | null
  html_url: string
  number: number
  closed_at?: string | null
  user?: { login: string } | null
}

export interface JobInfo {
  name: string
  conclusion: string | null
  html_url: string
  steps?: Array<{ name: string; conclusion: string | null; number: number }>
}

export interface WorkflowRun {
  id: number
  name: string
  head_branch: string | null
  status: string
  conclusion: string | null
  created_at: string
  html_url: string
  event: string
}

export interface CommitInfo {
  html_url: string
  sha: string
}

export interface CommentInfo {
  body: string
  html_url: string
  created_at: string
  user: { login: string; type: string } | null
}

/** A private vulnerability report (a repository security advisory awaiting triage). */
export interface AdvisoryItem {
  ghsa_id: string
  summary: string
  html_url: string
  state: string
  severity?: string | null
  created_at: string
  updated_at: string
  author?: { login: string } | null
}

/** What a review says when it has no words of its own. */
const REVIEW_STATES: Record<string, string> = {
  APPROVED: 'Approved these changes',
  CHANGES_REQUESTED: 'Requested changes',
  COMMENTED: 'Reviewed',
  DISMISSED: 'Review dismissed',
}

/** One repo as `/user/repos` lists it: enough to decide whether to watch its feedback. */
export interface RepoListItem {
  full_name: string
  fork: boolean
  archived: boolean
  disabled?: boolean
  has_issues: boolean
  /** Whether Discussions is turned on for the repo. */
  has_discussions?: boolean
  private?: boolean
  pushed_at?: string | null
  html_url: string
}

/**
 * One issue (or PR — GitHub lists both here) as `/repos/{repo}/issues` lists
 * it. `comments` is the count, so the last page of comments can be asked for
 * directly.
 */
export interface IssueListItem {
  number: number
  title: string
  body?: string | null
  html_url: string
  state: 'open' | 'closed'
  state_reason?: string | null
  user: { login: string; type: string } | null
  comments: number
  created_at: string
  updated_at: string
  closed_at?: string | null
  pull_request?: unknown
  /** Labels as GitHub lists them (objects with a name; plain strings in some answers). */
  labels?: Array<{ name: string } | string>
  assignees?: Array<{ login: string }> | null
}

/** Who wrote a discussion, comment or reply; `null` for a deleted account. */
export interface GraphActor { login: string; __typename: string }

export interface DiscussionPost {
  createdAt: string
  url: string
  bodyText: string
  author: GraphActor | null
}

export interface DiscussionComment extends DiscussionPost {
  /** The newest few replies in this comment's thread. */
  replies: { nodes: DiscussionPost[] }
}

/** One discussion as the feedback query reads it. */
export interface DiscussionItem {
  number: number
  title: string
  bodyText: string
  url: string
  createdAt: string
  updatedAt: string
  closed: boolean
  closedAt: string | null
  isAnswered: boolean | null
  answer: { createdAt: string; author: GraphActor | null } | null
  author: GraphActor | null
  /** The newest few top-level comments, each with its newest replies. */
  comments: { totalCount: number; nodes: DiscussionComment[] }
}

/**
 * A repo's most recently updated discussions, each with its newest comments
 * and replies. Read-only; the numbers keep one look at about two points of
 * GitHub's GraphQL budget (5000 an hour).
 */
const DISCUSSIONS_QUERY = `query($owner: String!, $name: String!, $first: Int!) {
  repository(owner: $owner, name: $name) {
    hasDiscussionsEnabled
    discussions(first: $first, orderBy: {field: UPDATED_AT, direction: DESC}) {
      nodes {
        number title bodyText url createdAt updatedAt closed closedAt isAnswered
        author { login __typename }
        answer { createdAt author { login __typename } }
        comments(last: 5) {
          totalCount
          nodes {
            createdAt url bodyText author { login __typename }
            replies(last: 3) { nodes { createdAt url bodyText author { login __typename } } }
          }
        }
      }
    }
  }
}`

const API = 'https://api.github.com'

function nextLink(link: string | null): string | undefined {
  if (link === null) return undefined
  for (const part of link.split(',')) {
    const match = /<([^>]+)>;\s*rel="next"/.exec(part)
    if (match !== null) return match[1]
  }
  return undefined
}

export class GitHubClient {
  private readonly token: string
  private readonly fetch: FetchLike
  /** Every request made, for the sync report ("used N API calls"). */
  calls = 0

  constructor(options: { token: string; fetch?: FetchLike }) {
    this.token = options.token
    this.fetch = options.fetch ?? (globalThis.fetch as unknown as FetchLike)
  }

  private async raw(method: string, url: string, payload?: unknown): Promise<{ status: number; body: unknown; link: string | null }> {
    this.calls++
    const headers: Record<string, string> = {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${this.token}`,
      'x-github-api-version': '2022-11-28',
      'user-agent': 'dsh-mishu',
    }
    if (payload !== undefined) headers['content-type'] = 'application/json'
    const response = await this.fetch(url, { method, headers, ...payload === undefined ? {} : { body: JSON.stringify(payload) } })
    const text = await response.text()
    let body: unknown
    try {
      body = text === '' ? undefined : JSON.parse(text)
    } catch {
      body = text
    }
    return { status: response.status, body, link: response.headers.get('link') }
  }

  private async get<T>(pathOrUrl: string): Promise<T> {
    const url = pathOrUrl.startsWith('http') ? pathOrUrl : `${API}${pathOrUrl}`
    const { status, body } = await this.raw('GET', url)
    if (status < 200 || status >= 300) throw new GitHubError(status, url, (body as { message?: string } | undefined)?.message ?? 'request failed')
    return body as T
  }

  /** GET that answers `undefined` on 404 instead of throwing. */
  private async find<T>(path: string): Promise<T | undefined> {
    const url = `${API}${path}`
    const { status, body } = await this.raw('GET', url)
    if (status === 404) return undefined
    if (status < 200 || status >= 300) throw new GitHubError(status, url, (body as { message?: string } | undefined)?.message ?? 'request failed')
    return body as T
  }

  /** All unread notification threads (GET never marks anything read). */
  async notifications(): Promise<Notification[]> {
    const all: Notification[] = []
    let url: string | undefined = `${API}/notifications?per_page=50`
    while (url !== undefined) {
      const { status, body, link } = await this.raw('GET', url)
      if (status < 200 || status >= 300) throw new GitHubError(status, url, (body as { message?: string } | undefined)?.message ?? 'request failed')
      all.push(...body as Notification[])
      url = nextLink(link)
    }
    return all
  }

  /** Every page of a list, up to `maxPages`. */
  private async pages<T>(first: string, maxPages: number): Promise<T[]> {
    const all: T[] = []
    let url: string | undefined = first
    let page = 0
    while (url !== undefined && page < maxPages) {
      const { status, body, link } = await this.raw('GET', url)
      if (status < 200 || status >= 300) throw new GitHubError(status, url, (body as { message?: string } | undefined)?.message ?? 'request failed')
      all.push(...body as T[])
      url = nextLink(link)
      page++
    }
    return all
  }

  /** Who the token belongs to, for the settings page's connection test. */
  user(): Promise<{ login: string }> {
    return this.get('/user')
  }

  /** Whether this token may read notifications (fine-grained tokens get 403). */
  async canReadNotifications(): Promise<boolean> {
    const url = `${API}/notifications?per_page=1`
    const { status, body } = await this.raw('GET', url)
    if (status >= 200 && status < 300) return true
    if (status === 403 || status === 404) return false
    throw new GitHubError(status, url, (body as { message?: string } | undefined)?.message ?? 'request failed')
  }

  repo(fullName: string): Promise<RepoInfo> {
    return this.get(`/repos/${fullName}`)
  }

  /**
   * Every repo you can reach: your own, ones you collaborate on, and your
   * organisations', most recently pushed first. Forks and archived ones are
   * included; the caller decides.
   */
  accessibleRepos(maxPages = 5): Promise<RepoListItem[]> {
    return this.pages(`${API}/user/repos?affiliation=owner,collaborator,organization_member&sort=pushed&per_page=100`, maxPages)
  }

  /**
   * Issues and PRs of a repo updated at or after `since`, newest first.
   * GET only: listing never marks anything read or touches the repo.
   */
  repoIssues(fullName: string, options: { since?: string; state: 'open' | 'all' }, maxPages = 3): Promise<IssueListItem[]> {
    const since = options.since === undefined ? '' : `&since=${encodeURIComponent(options.since)}`
    return this.pages(`${API}/repos/${fullName}/issues?state=${options.state}&sort=updated&direction=desc&per_page=100${since}`, maxPages)
  }

  /**
   * The newest comments on one issue or PR (its last page of up to 100),
   * oldest first, as GitHub returns them. `count` is the issue's comment count.
   */
  async latestComments(fullName: string, number: number, count: number): Promise<CommentInfo[]> {
    if (count <= 0) return []
    const page = Math.max(1, Math.ceil(count / 100))
    const body = await this.get<CommentInfo[]>(`/repos/${fullName}/issues/${number}/comments?per_page=100&page=${page}`)
    return body
  }

  /**
   * A PR's submitted reviews, as comments: a review is someone speaking on the
   * PR even when it carries no words ("Approved these changes").
   */
  async pullReviews(fullName: string, number: number): Promise<CommentInfo[]> {
    const reviews = await this.get<Array<{ body: string | null; html_url: string; state: string; submitted_at?: string | null; user: { login: string; type: string } | null }>>(
      `/repos/${fullName}/pulls/${number}/reviews?per_page=100`,
    )
    return reviews
      .filter(r => r.state !== 'PENDING' && typeof r.submitted_at === 'string')
      .map(r => ({ body: r.body !== null && r.body.trim() !== '' ? r.body : REVIEW_STATES[r.state] ?? 'Reviewed', html_url: r.html_url, created_at: r.submitted_at!, user: r.user }))
  }

  /** The newest comments on lines of a PR's code (a separate list from the conversation). */
  async pullReviewComments(fullName: string, number: number): Promise<CommentInfo[]> {
    const comments = await this.get<CommentInfo[]>(`/repos/${fullName}/pulls/${number}/comments?per_page=50&sort=created&direction=desc`)
    return comments.slice().reverse()
  }

  /**
   * Private vulnerability reports waiting for triage. `undefined` when this
   * token may not read them here (only admins and security managers can):
   * that is not an error, there is simply nothing this account could act on.
   */
  async triageAdvisories(fullName: string): Promise<AdvisoryItem[] | undefined> {
    const url = `${API}/repos/${fullName}/security-advisories?state=triage&per_page=100`
    const { status, body } = await this.raw('GET', url)
    if (status === 403 || status === 404) return undefined
    if (status < 200 || status >= 300) throw new GitHubError(status, url, (body as { message?: string } | undefined)?.message ?? 'request failed')
    return Array.isArray(body) ? body as AdvisoryItem[] : []
  }

  /**
   * A GraphQL read. GitHub answers 200 with `errors` for most problems (a
   * missing scope, a repo it cannot see); those are thrown like REST errors.
   */
  async graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const url = `${API}/graphql`
    const { status, body } = await this.raw('POST', url, { query, variables })
    const answer = (body ?? {}) as { data?: T; errors?: Array<{ type?: string; message?: string }>; message?: string }
    if (status < 200 || status >= 300) throw new GitHubError(status, url, answer.message ?? 'request failed')
    if (answer.errors !== undefined && answer.errors.length > 0) {
      const first = answer.errors[0]!
      const code = first.type === 'NOT_FOUND' ? 404 : first.type === 'INSUFFICIENT_SCOPES' || first.type === 'FORBIDDEN' ? 403 : 400
      throw new GitHubError(code, url, first.message ?? first.type ?? 'GraphQL error')
    }
    if (answer.data === undefined) throw new GitHubError(status, url, 'empty GraphQL answer')
    return answer.data
  }

  /** The repo's most recently updated discussions; `enabled: false` when Discussions is off there. */
  async discussions(fullName: string, first = 25): Promise<{ enabled: boolean; items: DiscussionItem[] }> {
    const [owner, name] = fullName.split('/') as [string, string]
    const data = await this.graphql<{ repository: { hasDiscussionsEnabled: boolean; discussions: { nodes: Array<DiscussionItem | null> } } | null }>(
      DISCUSSIONS_QUERY, { owner, name, first },
    )
    if (data.repository === null) throw new GitHubError(404, `${API}/graphql`, `repository ${fullName} not found`)
    return {
      enabled: data.repository.hasDiscussionsEnabled,
      items: data.repository.discussions.nodes.filter((d): d is DiscussionItem => d !== null),
    }
  }

  pull(apiUrl: string): Promise<PullInfo> {
    return this.get(apiUrl)
  }

  issue(apiUrl: string): Promise<IssueInfo> {
    return this.get(apiUrl)
  }

  commit(apiUrl: string): Promise<CommitInfo> {
    return this.get(apiUrl)
  }

  /** The most recent workflow runs of a repo (one page, newest first). */
  async runs(fullName: string, perPage = 100): Promise<WorkflowRun[]> {
    const body = await this.get<{ workflow_runs: WorkflowRun[] }>(`/repos/${fullName}/actions/runs?per_page=${perPage}`)
    return body.workflow_runs
  }

  run(fullName: string, id: number): Promise<WorkflowRun> {
    return this.get(`/repos/${fullName}/actions/runs/${id}`)
  }

  comment(apiUrl: string): Promise<CommentInfo> {
    return this.get(apiUrl)
  }

  /** Jobs of one run, to say which step failed. */
  async jobs(fullName: string, runId: number): Promise<JobInfo[]> {
    const body = await this.get<{ jobs: JobInfo[] }>(`/repos/${fullName}/actions/runs/${runId}/jobs?per_page=50`)
    return body.jobs
  }

  /** Commits the fork has that its parent does not. */
  async aheadOfParent(repo: RepoInfo): Promise<number> {
    if (repo.parent === undefined) return 0
    const base = `${repo.parent.owner.login}:${repo.parent.default_branch}`
    const body = await this.get<{ ahead_by: number }>(
      `/repos/${repo.full_name}/compare/${encodeURIComponent(base)}...${encodeURIComponent(repo.default_branch)}`,
    )
    return body.ahead_by
  }

  async branchExists(fullName: string, branch: string): Promise<boolean> {
    return (await this.find(`/repos/${fullName}/branches/${encodeURIComponent(branch)}`)) !== undefined
  }

  async tagExists(fullName: string, tag: string): Promise<boolean> {
    return (await this.find(`/repos/${fullName}/git/ref/tags/${encodeURIComponent(tag)}`)) !== undefined
  }

  /** Mark one thread read on GitHub. The only write; reversible on github.com. */
  async markThreadRead(threadId: string): Promise<void> {
    const url = `${API}/notifications/threads/${threadId}`
    const { status, body } = await this.raw('PATCH', url)
    if (status !== 205 && status !== 304 && (status < 200 || status >= 300)) {
      throw new GitHubError(status, url, (body as { message?: string } | undefined)?.message ?? 'mark read failed')
    }
  }
}
