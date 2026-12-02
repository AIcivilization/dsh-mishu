/**
 * What you do to a matter by hand, and what the secretary learns from it.
 *
 * Reopening something a rule closed counts as a correction against that
 * rule. A rule whose corrections pass the threshold is demoted: its
 * conclusions stop closing matters and are shown to you instead.
 */

import type { Verdict } from './github/rules.ts'
import { bi } from './i18n.ts'
import type { Matter, MatterStatus, MishuStore } from './store.ts'

export interface DemotionPolicy {
  /** Rule closures needed before its error rate is trusted. */
  minFired: number
  /** Corrections / closures above which the rule is demoted. */
  maxErrorRate: number
}

export const DEFAULT_DEMOTION: DemotionPolicy = { minFired: 10, maxErrorRate: 0.2 }

const HELD_KEY = 'rules.held'

/** Rules you told it to hand to you instead of closing ("ask me first from now on"). */
export function heldRules(store: MishuStore): string[] {
  return store.get<string[]>(HELD_KEY) ?? []
}

/** "Ask me first" for one rule, or back to letting it close things. */
export function holdRule(store: MishuStore, reason: string, hold: boolean, now: number): string[] {
  const held = new Set(heldRules(store))
  if (hold) held.add(reason)
  else held.delete(reason)
  const next = [...held].sort()
  store.set(HELD_KEY, next)
  store.log(now, hold ? 'rule-hold' : 'rule-release', { reason })
  return next
}

export function isDemoted(store: MishuStore, reason: string, policy: DemotionPolicy = DEFAULT_DEMOTION): boolean {
  if (heldRules(store).includes(reason)) return true
  const stats = store.ruleStats().find(s => s.reason === reason)
  if (stats === undefined || stats.fired < policy.minFired) return false
  return stats.corrected / stats.fired > policy.maxErrorRate
}

/**
 * A closing verdict from a rule that is demoted or held stays open and says
 * why, so you decide instead of the rule. Every source goes through this.
 */
export function holdBack(store: MishuStore, v: Verdict, policy?: DemotionPolicy): Verdict {
  if (v.status !== 'done' || !isDemoted(store, v.reason, policy)) return v
  const held = heldRules(store).includes(v.reason)
  const why = held
    ? bi(`「${v.reason}」这条规则你让它先问你，所以交给你看`, `you asked the "${v.reason}" rule to ask you first, so this is handed to you`)
    : bi(`「${v.reason}」这条规则被你纠正得多，已降级，先交给你看`, `the "${v.reason}" rule was corrected often and is demoted, so this is handed to you`)
  return {
    ...v,
    status: 'open',
    note: v.note === null ? why : bi(`${v.note.zh}（${why.zh}）`, `${v.note.en} (${why.en})`),
    explain: {
      ...v.explain,
      why: bi(`${v.explain.why.zh}（${why.zh}。）`, `${v.explain.why.en} (${why.en}.)`),
      fix: held
        ? bi('规则认为它已经结束，但你让这条规则先问你：确实结束了就点"办完了"。', 'The rule says it is over, but you asked this rule to ask you first: mark it done if it really is.')
        : bi('规则认为它已经结束，但这条规则最近错得多：打开确认一下，确实结束了就点"办完了"。', 'The rule says it is over, but this rule has been wrong often lately: check, and mark it done if it really is.'),
    },
  }
}

export interface UserChange {
  matter: Matter
  previous: Matter
  /** Set when this undid a rule's or the source's conclusion. */
  corrected?: string
}

/** Mark done, dismiss or reopen a matter by hand. */
export function setStatusByUser(store: MishuStore, id: number, status: MatterStatus, now: number): UserChange | undefined {
  const previous = store.matterById(id)
  if (previous === undefined) return undefined
  if (previous.status === status) return { matter: previous, previous }
  const reopening = status === 'open'
  const corrected = reopening && previous.closedBy !== 'user' && previous.closedBy !== null ? previous.reason ?? undefined : undefined
  const matter = store.transaction(() => {
    if (corrected !== undefined) store.bumpRule(corrected, 'corrected')
    store.log(now, `user-${status}`, { id, key: previous.key, from: previous.status, reason: previous.reason, ...corrected === undefined ? {} : { corrected } })
    return store.updateMatter(id, {
      status,
      closedBy: reopening ? null : 'user',
      closedAt: reopening ? null : now,
      reason: reopening ? 'reopened' : status === 'done' ? 'done-by-you' : 'dismissed-by-you',
      overrideAt: now,
      snoozeUntil: null,
    }, now)
  })
  return { matter, previous, ...corrected === undefined ? {} : { corrected } }
}

/**
 * "Remind me again on `until`": the matter stays open but leaves the to-do
 * list until that day. `until === null` brings it back now. Newer activity at
 * the source also brings it back.
 */
export function snoozeByUser(store: MishuStore, id: number, until: string | null, now: number): Matter | undefined {
  const matter = store.matterById(id)
  if (matter === undefined || matter.status !== 'open') return undefined
  store.log(now, until === null ? 'user-unsnooze' : 'user-snooze', { id, key: matter.key, until })
  return store.updateMatter(id, { snoozeUntil: until, overrideAt: now }, now)
}

/** Open and not snoozed past `today`: what is on your list right now. */
export function isActive(matter: Matter, today: string): boolean {
  return matter.status === 'open' && (matter.snoozeUntil === null || matter.snoozeUntil <= today)
}
