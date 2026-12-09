/**
 * Who a message is from, as far as sorting it goes — without reading a body.
 *
 * Three things, each kept on this computer:
 *
 *   1. **Marks of a bulk-sending service** in the headers. Plenty of marketing
 *      mail (most Chinese senders among it) carries no List-Unsubscribe, so
 *      the older rule took it for a person. Sending services leave other
 *      traces: a Feedback-ID, their own X- headers, a bounce address.
 *   2. **Whom you have written to**, from the To and Cc of your Sent folder.
 *      A person you have mailed before is a correspondent; a sender you never
 *      wrote to who also shows bulk marks is promotion.
 *   3. **What you said about a sender** ("always promotion", "always
 *      important"), by address or by whole domain. Once you have said it, the
 *      rules stop guessing about that sender.
 */

import { bi, encode, type Bi } from '../i18n.ts'
import type { Matter, MishuStore } from '../store.ts'
import type { MailAddress } from './account.ts'

/** Headers fetched only to look for a sending service; never shown, never stored. */
export const BULK_HEADERS = [
  'feedback-id', 'x-mailgun-sid', 'x-mailgun-variables', 'x-sg-eid', 'x-sendgrid-eid', 'x-campaign', 'x-campaign-id', 'x-campaignid',
  'x-mc-user', 'x-mailchimp-campaign', 'x-ses-outgoing', 'x-csa-complaints', 'x-sfmc-stack', 'x-mkto-trackingid', 'x-hs-cid',
  'x-pm-message-id', 'x-sib-id', 'x-mailer', 'return-path', 'x-edm', 'x-marketing',
]

/** Known bulk-mail software named in X-Mailer. */
const BULK_MAILER = /(mailchimp|sendgrid|mailgun|marketo|salesforce|exacttarget|hubspot|braze|sendinblue|brevo|sendcloud|directmail|mailjet|klaviyo|campaign|newsletter|edm|群发|营销)/i
/** A bounce-handling return path: "bounce" or "bnc" in it, or a per-message (VERP) address. */
const BOUNCE_PATH = /bounce|\bbnc|[=+][^@]{8,}@/i

/** What in these headers says a sending service sent the message, in a few words each. */
export function bulkSignals(headers: ReadonlyMap<string, string>, from: MailAddress | null, replyTo: MailAddress | null): string[] {
  const found: string[] = []
  const has = (name: string) => (headers.get(name) ?? '') !== ''
  if (has('feedback-id')) found.push('Feedback-ID')
  const service = BULK_HEADERS.filter(name => name.startsWith('x-') && name !== 'x-mailer' && has(name))
  if (service.length > 0) found.push(service.map(name => name.replace(/(^|-)([a-z])/g, (_, dash: string, c: string) => dash + c.toUpperCase())).join(' / '))
  const mailer = headers.get('x-mailer') ?? ''
  if (BULK_MAILER.test(mailer)) found.push(`X-Mailer: ${mailer.slice(0, 40)}`)
  const returnPath = (headers.get('return-path') ?? '').replace(/[<>]/g, '').trim().toLowerCase()
  const fromDomain = domainOf(from?.address ?? '')
  const returnDomain = domainOf(returnPath)
  // A person's mail bounces back to themselves; a sending service's goes to its own bounce handler.
  const servicePath = returnPath !== '' && returnPath !== (from?.address ?? '') &&
    (BOUNCE_PATH.test(returnPath) || (returnDomain !== '' && fromDomain !== '' && !sameOrg(returnDomain, fromDomain)))
  if (servicePath) found.push(`Return-Path ${returnPath.slice(0, 50)}`)
  const replyDomain = domainOf(replyTo?.address ?? '')
  if (replyDomain !== '' && fromDomain !== '' && replyDomain !== fromDomain && !sameOrg(replyDomain, fromDomain)) found.push(`Reply-To ${replyTo!.address}`)
  return found
}

export function domainOf(address: string): string {
  const at = address.lastIndexOf('@')
  return at < 0 ? '' : address.slice(at + 1).toLowerCase()
}

/** "mail.example.com" and "example.com" belong together; so do two subdomains of one name. */
function sameOrg(a: string, b: string): boolean {
  const root = (d: string) => d.split('.').slice(-2).join('.')
  return root(a) === root(b)
}

// ── what you said about a sender ────────────────────────────

export type SenderVerdict = 'promo' | 'important'

export interface SenderRule {
  /** A lower-case address, or "@domain" for every address there. */
  pattern: string
  verdict: SenderVerdict
  at: number
}

const RULES_KEY = 'mail.senders'

export function senderRules(store: MishuStore): SenderRule[] {
  return store.get<SenderRule[]>(RULES_KEY) ?? []
}

/** The pattern for an address: itself, or its whole domain. */
export function senderPattern(address: string, wholeDomain: boolean): string {
  const clean = address.trim().toLowerCase()
  return wholeDomain ? `@${domainOf(clean)}` : clean
}

/** Say something about a sender, or take it back with `verdict === null`. */
export function setSenderRule(store: MishuStore, pattern: string, verdict: SenderVerdict | null, now: number): SenderRule[] {
  const clean = pattern.trim().toLowerCase()
  if (clean === '' || clean === '@') return senderRules(store)
  const rest = senderRules(store).filter(rule => rule.pattern !== clean)
  const next = verdict === null ? rest : [...rest, { pattern: clean, verdict, at: now }]
  next.sort((a, b) => a.pattern.localeCompare(b.pattern))
  store.set(RULES_KEY, next)
  store.log(now, verdict === null ? 'mail-sender-forget' : 'mail-sender-rule', { verdict })
  return next
}

/** What you said about this address: the address itself first, then its domain. */
export function ruleFor(rules: readonly SenderRule[], address: string): SenderRule | undefined {
  const clean = address.toLowerCase()
  return rules.find(rule => rule.pattern === clean) ?? rules.find(rule => rule.pattern === `@${domainOf(clean)}`)
}

// ── whom you have written to ────────────────────────────────

/** Sent folder looked at again after this long. */
export const CORRESPONDENTS_TTL = 24 * 3_600_000

interface Correspondents {
  at: number
  addresses: string[]
}

const correspondentsKey = (accountId: number) => `mail.correspondents.${accountId}`

/** Everyone this account has written to, or `undefined` when the Sent folder was never read. */
export function knownCorrespondents(store: MishuStore, accountId: number): { at: number; addresses: ReadonlySet<string> } | undefined {
  const value = store.get<Correspondents>(correspondentsKey(accountId))
  return value === undefined ? undefined : { at: value.at, addresses: new Set(value.addresses) }
}

export function saveCorrespondents(store: MishuStore, accountId: number, addresses: readonly string[], now: number): void {
  const unique = [...new Set(addresses.map(a => a.trim().toLowerCase()).filter(a => a.includes('@')))].sort()
  store.set(correspondentsKey(accountId), { at: now, addresses: unique })
}

export function forgetCorrespondents(store: MishuStore, accountId: number): void {
  store.unset(correspondentsKey(accountId))
}

// ── applying it now ─────────────────────────────────────────

/** The sender of a mail matter: the address its newest message came from. */
export function senderOfMatter(store: MishuStore, matter: Pick<Matter, 'key' | 'source'>): string | undefined {
  if (matter.source !== 'mail') return undefined
  const newest = [...store.messagesOfMatter(matter.key)].sort((a, b) => b.updatedAt - a.updatedAt)[0]
  const address = newest?.title.split(' · ')[0]?.trim().toLowerCase() ?? ''
  return address.includes('@') ? address : undefined
}

function matches(pattern: string, address: string): boolean {
  return pattern.startsWith('@') ? `@${domainOf(address)}` === pattern : pattern === address
}

/**
 * Say what a sender is, and re-sort that sender's cards at once instead of at
 * the next sync: promotion closes the open ones; important brings back the
 * ones a rule closed. What you closed or reopened yourself is left as it is.
 */
export function judgeSender(store: MishuStore, address: string, wholeDomain: boolean, verdict: SenderVerdict | null, now: number): { pattern: string; changed: number } {
  const pattern = senderPattern(address, wholeDomain)
  // Taking back a whole-domain rule also takes back the address's own, and the other way round.
  if (verdict === null) {
    setSenderRule(store, senderPattern(address, false), null, now)
    setSenderRule(store, senderPattern(address, true), null, now)
    return { pattern, changed: 0 }
  }
  setSenderRule(store, pattern, verdict, now)
  if (!wholeDomain) setSenderRule(store, senderPattern(address, true), null, now)
  let changed = 0
  store.transaction(() => {
    for (const m of store.mattersOfSource('mail')) {
      const from = senderOfMatter(store, m)
      if (from === undefined || !matches(pattern, from)) continue
      const userHeld = m.overrideAt !== null
      if (verdict === 'promo' && m.status === 'open' && !userHeld) {
        const why = bi(`你说过 ${pattern} 来的信都算推广，不用看。`, `You said mail from ${pattern} is always promotion.`)
        store.updateMatter(m.id, { status: 'done', closedBy: 'rule', closedAt: now, reason: 'mail-promo-rule', note: encode(why), explain: rewhy(m.explain, why, null) }, now)
        store.bumpRule('mail-promo-rule', 'fired')
        changed++
      } else if (verdict === 'important' && m.status !== 'open' && m.closedBy === 'rule' && m.closedAt !== null && now - m.closedAt < 14 * 86_400_000) {
        const why = bi(`你说过 ${pattern} 来的信都算重要。`, `You said mail from ${pattern} always matters.`)
        const fix = bi('打开看看，需要回复就回复；办完后点"办完了"。', 'Open it and reply if it needs one; then mark it done.')
        store.updateMatter(m.id, { status: 'open', closedBy: null, closedAt: null, reason: 'mail-important', note: encode(why), explain: rewhy(m.explain, why, fix) }, now)
        changed++
      }
    }
  })
  return { pattern, changed }
}

/** A stored explanation with a new "why" (and "what to do"), the rest kept. */
function rewhy(stored: string | null, why: Bi, fix: Bi | null): string | null {
  if (stored === null) return null
  try {
    const value = JSON.parse(stored) as Record<string, unknown>
    return JSON.stringify({ ...value, why, fix })
  } catch {
    return stored
  }
}
