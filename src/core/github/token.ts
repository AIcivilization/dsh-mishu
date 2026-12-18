/**
 * Where the GitHub token comes from, in this order:
 *
 *   1. the environment variable named in the config (GITHUB_TOKEN)
 *   2. a token you pasted on the settings page, or a "Sign in with GitHub"
 *      grant, kept in the system keychain
 *   3. the GitHub CLI (`gh auth token`), which keeps its own in the keychain
 *
 * A token is never written to the notebook or a file.
 *
 * "Sign in with GitHub" uses an OAuth app whose access tokens expire after
 * eight hours. GitHub hands back a refresh token with them; it is kept with
 * the access token and spent for a new pair shortly before the access token
 * runs out, so you do not have to sign in again every morning.
 */

import { findProgram, runProgram } from '../exec.ts'
import { bi, MishuError, type Bi } from '../i18n.ts'
import type { SecretStore } from '../secrets.ts'
import { GitHubClient, GitHubError, type FetchLike } from './client.ts'

/** The keychain entry for a token pasted on the settings page or a GitHub sign-in. */
export const GITHUB_SECRET = 'github'

/** The OAuth App behind "Sign in with GitHub" (device flow, "DSH 小秘书"); public, not a secret. */
export const GITHUB_CLIENT_ID = 'Ov23liejlNOyARQKgy5x'

/** Opens GitHub's "new classic token" page with the two scopes ticked. */
export const NEW_TOKEN_URL = 'https://github.com/settings/tokens/new?scopes=notifications,repo&description=DSH%20mishu'

const TOKEN_URL = 'https://github.com/login/oauth/access_token'

/** Renew a little before GitHub says the token is dead, so no look starts on an expired one. */
const REFRESH_MARGIN_MS = 5 * 60_000

/** A POST with a form body; the OAuth endpoints take one. */
export type PostLike = (url: string, init: { method: 'POST'; headers: Record<string, string>; body: string }) => Promise<{ status: number; text(): Promise<string> }>

/** POST a form to an OAuth endpoint and read its JSON answer. */
export async function postForm(post: PostLike | undefined, url: string, fields: Record<string, string>): Promise<Record<string, unknown>> {
  const send = post ?? (globalThis.fetch as unknown as PostLike)
  const response = await send(url, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'dsh-mishu' },
    body: new URLSearchParams(fields).toString(),
  })
  const text = await response.text()
  try {
    return JSON.parse(text) as Record<string, unknown>
  } catch {
    return { error: `http_${response.status}`, error_description: text.slice(0, 200) }
  }
}

/**
 * What is kept for a sign-in that can renew itself: the access token GitHub
 * gave, the refresh token that outlives it, and when each runs out. A pasted
 * token has nothing to renew with and is still kept as the bare token string.
 */
export interface GithubGrant {
  accessToken: string
  refreshToken?: string
  /** Epoch ms; undefined when GitHub did not say the token expires. */
  expiresAt?: number
  /** Epoch ms; undefined when unknown. */
  refreshExpiresAt?: number
}

export type TokenSource = 'env' | 'keychain' | 'gh'

export type TokenResult = { token: string; from: TokenSource } | { error: Bi }

export interface ResolveTokenOptions {
  envName: string
  useGhCli: boolean
  secrets?: SecretStore
  /** For tests: a fixed path, or `null` for "not installed". */
  ghPath?: string | null
  /** The OAuth app used to renew a signed-in grant; the built-in one by default. */
  clientId?: string
  /** For tests: replays GitHub's token endpoint. */
  post?: PostLike
  now?: () => number
}

/** Read what the keychain holds: a bare token (pasted, or saved before grants), or a grant. */
function parseStored(raw: string): GithubGrant {
  if (!raw.startsWith('{')) return { accessToken: raw }
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return { accessToken: raw }
  }
  const v = (value ?? {}) as Record<string, unknown>
  if (typeof v.access_token !== 'string' || v.access_token === '') return { accessToken: raw }
  return {
    accessToken: v.access_token,
    ...typeof v.refresh_token === 'string' && v.refresh_token !== '' ? { refreshToken: v.refresh_token } : {},
    ...typeof v.expires_at === 'number' && Number.isFinite(v.expires_at) ? { expiresAt: v.expires_at } : {},
    ...typeof v.refresh_expires_at === 'number' && Number.isFinite(v.refresh_expires_at) ? { refreshExpiresAt: v.refresh_expires_at } : {},
  }
}

/** A pasted token stays a bare string, as it always was; a grant becomes one line of JSON. */
function serializeGrant(grant: GithubGrant): string {
  if (grant.refreshToken === undefined && grant.expiresAt === undefined && grant.refreshExpiresAt === undefined) return grant.accessToken
  return JSON.stringify({
    v: 1,
    access_token: grant.accessToken,
    ...grant.refreshToken === undefined ? {} : { refresh_token: grant.refreshToken },
    ...grant.expiresAt === undefined ? {} : { expires_at: grant.expiresAt },
    ...grant.refreshExpiresAt === undefined ? {} : { refresh_expires_at: grant.refreshExpiresAt },
  })
}

export async function resolveGithubToken(options: ResolveTokenOptions): Promise<TokenResult> {
  const { envName, useGhCli, secrets } = options
  const fromEnv = envName === '' ? undefined : process.env[envName]?.trim()
  if (fromEnv) return { token: fromEnv, from: 'env' }
  const stored = await secrets?.get(GITHUB_SECRET).catch(() => undefined)
  if (stored) {
    const grant = parseStored(stored)
    const now = (options.now ?? Date.now)()
    if (grant.expiresAt !== undefined && now >= grant.expiresAt - REFRESH_MARGIN_MS) {
      return renewGrant(secrets!, grant, options)
    }
    return { token: grant.accessToken, from: 'keychain' }
  }

  const none = bi(
    envName === '' ? '没有 GitHub token' : `没有 GitHub token（环境变量 ${envName} 是空的，钥匙串里也没有存）`,
    envName === '' ? 'no GitHub token' : `no GitHub token (environment variable ${envName} is empty and none is saved in the keychain)`,
  )
  const paste = bi('在小秘书的设置页填一个 token', 'paste a token on the secretary\'s settings page')
  if (!useGhCli) return { error: bi(`${none.zh}。${paste.zh}。`, `${none.en}. ${cap(paste.en)}.`) }

  const gh = options.ghPath === undefined ? findProgram('gh') : options.ghPath ?? undefined
  if (gh === undefined) {
    return {
      error: bi(
        `${none.zh}，这台电脑上也没找到 GitHub CLI（gh）。${paste.zh}，或者装上 gh 后运行 gh auth login。`,
        `${none.en}, and the GitHub CLI (gh) is not installed on this computer. ${cap(paste.en)}, or install gh and run gh auth login.`,
      ),
    }
  }
  const r = await runProgram(gh, ['auth', 'token'], undefined, 5000)
  const token = r.stdout.trim()
  if (r.code === 0 && token !== '') return { token, from: 'gh' }
  const why = (r.stderr.trim() || r.failure || `exit ${r.code}`).split('\n')[0]!.slice(0, 200)
  return {
    error: bi(
      `${none.zh}，gh 也没给出 token（${why}）。运行 gh auth login 登录，或者${paste.zh}。`,
      `${none.en}, and gh gave no token (${why}). Run gh auth login, or ${paste.en}.`,
    ),
  }
}

function cap(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/**
 * Renewals in flight, keyed by the refresh token they spend. GitHub rotates a
 * refresh token on every use and the old one dies at once, so two looks that
 * notice the expiry together must share one request, not race each other.
 */
const renewing = new Map<string, Promise<TokenResult>>()

async function renewGrant(secrets: SecretStore, grant: GithubGrant, options: ResolveTokenOptions): Promise<TokenResult> {
  const now = (options.now ?? Date.now)()
  const refreshToken = grant.refreshToken
  if (refreshToken === undefined || (grant.refreshExpiresAt !== undefined && now >= grant.refreshExpiresAt)) {
    await secrets.delete(GITHUB_SECRET).catch(() => undefined)
    return { error: SIGN_IN_AGAIN }
  }
  const running = renewing.get(refreshToken)
  if (running !== undefined) return running
  const task = refreshGrant(secrets, grant, refreshToken, options).finally(() => { renewing.delete(refreshToken) })
  renewing.set(refreshToken, task)
  return task
}

/** Spend the refresh token for a fresh access + refresh pair and keep both. */
async function refreshGrant(secrets: SecretStore, grant: GithubGrant, refreshToken: string, options: ResolveTokenOptions): Promise<TokenResult> {
  const now = (options.now ?? Date.now)()
  const clientId = options.clientId ?? GITHUB_CLIENT_ID
  if (clientId === '') return { error: SIGN_IN_AGAIN }
  let answer: Record<string, unknown>
  try {
    // No client_secret: GitHub requires one only for tokens not born of the device flow.
    answer = await postForm(options.post, TOKEN_URL, { client_id: clientId, grant_type: 'refresh_token', refresh_token: refreshToken })
  } catch (error) {
    return {
      error: bi(
        `GitHub 登录续期失败（连不上 GitHub）：${(error as Error).message}`,
        `Could not renew the GitHub sign-in (could not reach GitHub): ${(error as Error).message}`,
      ),
    }
  }
  if (typeof answer.access_token === 'string' && answer.access_token !== '') {
    const seconds = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
    const expiresIn = seconds(answer.expires_in)
    const refreshExpiresIn = seconds(answer.refresh_token_expires_in)
    // GitHub rotates the refresh token: the answer carries the only one that still works.
    const renewed: GithubGrant = {
      accessToken: answer.access_token,
      refreshToken: typeof answer.refresh_token === 'string' && answer.refresh_token !== '' ? answer.refresh_token : refreshToken,
      ...expiresIn === undefined ? {} : { expiresAt: now + expiresIn * 1000 },
      ...refreshExpiresIn !== undefined ? { refreshExpiresAt: now + refreshExpiresIn * 1000 } : grant.refreshExpiresAt === undefined ? {} : { refreshExpiresAt: grant.refreshExpiresAt },
    }
    try {
      await secrets.set(GITHUB_SECRET, serializeGrant(renewed))
    } catch {
      // The token in hand still works for this look; the next renewal will find the old pair and ask for a new sign-in.
    }
    return { token: renewed.accessToken, from: 'keychain' }
  }
  const code = String(answer.error ?? '')
  if (code === 'bad_refresh_token' || code === 'invalid_grant' || code === 'expired_token') {
    await secrets.delete(GITHUB_SECRET).catch(() => undefined)
    return { error: SIGN_IN_AGAIN }
  }
  const what = String(answer.error_description ?? answer.error ?? 'unknown error')
  return { error: bi(`GitHub 登录续期失败：${what}`, `Could not renew the GitHub sign-in: ${what}`) }
}

const SIGN_IN_AGAIN = bi(
  'GitHub 登录已过期，续期也失效了。请在小秘书的设置页重新用 GitHub 登录一次。',
  'The GitHub sign-in has expired and can no longer be renewed. Sign in with GitHub again on the secretary\'s settings page.',
)

/**
 * Check a pasted token with GitHub, then keep it in the keychain. It must
 * read notifications, which only classic tokens with the `notifications`
 * scope can (fine-grained tokens cannot reach that API).
 */
export async function saveGithubToken(secrets: SecretStore, raw: string, fetch?: FetchLike): Promise<{ login: string }> {
  return saveGithubGrant(secrets, { accessToken: raw.trim() }, fetch === undefined ? {} : { fetch })
}

/**
 * Check a grant (the access token, plus the refresh token and lifetimes
 * GitHub returned with it) and keep it. Used by "Sign in with GitHub" and by
 * pasting a token; a grant without a refresh token is stored as the bare
 * token string.
 */
export async function saveGithubGrant(secrets: SecretStore, input: GithubGrant, options: { fetch?: FetchLike } = {}): Promise<{ login: string }> {
  const token = input.accessToken.trim()
  if (!/^[\w-]{20,255}$/.test(token)) {
    throw new MishuError(bi('这不像 GitHub token：应该是一串没有空格的字母数字，classic token 以 ghp_ 开头', 'That does not look like a GitHub token: it should be letters and digits without spaces; classic tokens start with ghp_'))
  }
  const refreshToken = input.refreshToken?.trim()
  if (refreshToken !== undefined && !/^[\w-]{20,255}$/.test(refreshToken)) {
    throw new MishuError(bi('GitHub 返回的续期凭证格式不对，请重新登录一次。', 'GitHub returned a refresh token in an unexpected form; sign in again.'))
  }
  const status = await secrets.status()
  if (!status.available) throw new MishuError(bi(`没法保存：${status.why.zh}`, `Cannot save it: ${status.why.en}`))
  const gh = new GitHubClient({ token, ...options.fetch === undefined ? {} : { fetch: options.fetch } })
  let login: string
  try {
    login = (await gh.user()).login
  } catch (error) {
    if (error instanceof GitHubError && error.status === 401) throw new MishuError(bi('GitHub 不认这个 token（可能填错了、过期了或被撤销了）', 'GitHub does not accept this token (mistyped, expired or revoked)'))
    throw error
  }
  if (!await gh.canReadNotifications()) {
    throw new MishuError(bi(
      `这个 token 属于 ${login}，但读不了通知。GitHub 的通知接口只认 classic token：生成时勾选 notifications（要看私有仓库再勾 repo）。`,
      `This token belongs to ${login} but cannot read notifications. GitHub's notifications API only takes classic tokens: tick notifications when you create it (and repo for private repositories).`,
    ))
  }
  await secrets.set(GITHUB_SECRET, serializeGrant({
    accessToken: token,
    ...refreshToken === undefined ? {} : { refreshToken },
    ...input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt },
    ...input.refreshExpiresAt === undefined ? {} : { refreshExpiresAt: input.refreshExpiresAt },
  }))
  return { login }
}

export async function deleteGithubToken(secrets: SecretStore): Promise<void> {
  await secrets.delete(GITHUB_SECRET)
}
