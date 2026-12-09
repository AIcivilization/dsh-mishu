import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildDetail } from '../src/core/board.ts'
import type { MailFetcher, MailMessage } from '../src/core/mail/account.ts'
import { parseHeaders, toMailMessage } from '../src/core/mail/imap.ts'
import { judgeMail } from '../src/core/mail/rules.ts'
import { bulkSignals, judgeSender, knownCorrespondents, ruleFor, saveCorrespondents, senderRules, setSenderRule } from '../src/core/mail/senders.ts'
import { syncMail } from '../src/core/mail/sync.ts'
import { MishuStore } from '../src/core/store.ts'
import { triage } from '../src/core/triage.ts'
import { buildReplyPrompt, cleanDraft } from '../src/dsh/mail-ai.ts'
import { ACCOUNT, CONTRACT, MAIL_NOW } from './fixtures/synthetic-mail.ts'

const me = { name: 'Me', address: 'me@example.com' }
const promoFrom = { name: 'Chip Maker', address: 'news@chips.example' }

function message(partial: Partial<MailMessage>): MailMessage {
  return {
    id: `mail:1:${partial.uid ?? 1}`, uid: 1, messageId: `<p${partial.uid ?? 1}@chips.example>`, threadRoot: `<p${partial.uid ?? 1}@chips.example>`,
    subject: 'New launch event', date: MAIL_NOW - 3_600_000, from: promoFrom, to: [me], cc: [],
    listId: null, listUnsubscribe: null, autoSubmitted: null, precedence: null, hasCalendar: false,
    ...partial,
  }
}

const fetcherOf = (messages: MailMessage[]): MailFetcher => ({ unread: async () => messages })

test('sending-service marks in the headers are found without any body', () => {
  const headers = parseHeaders([
    'Feedback-ID: 1:campaign:esp',
    'X-Mailer: SendCloud mailer',
    'Return-Path: <bounce+abc123def@mail.esp.example>',
  ].join('\r\n'))
  const found = bulkSignals(headers, promoFrom, null)
  assert.ok(found.includes('Feedback-ID'))
  assert.ok(found.some(s => s.startsWith('X-Mailer')))
  assert.ok(found.some(s => s.startsWith('Return-Path')))

  const person = parseHeaders('Return-Path: <alice@example.org>\r\nX-Mailer: Apple Mail (2.3)')
  assert.deepEqual(bulkSignals(person, { name: 'Alice', address: 'alice@example.org' }, null), [], 'a person writing from a mail app is not bulk mail')
  const subdomain = parseHeaders('Return-Path: <alice@mx.example.org>')
  assert.deepEqual(bulkSignals(subdomain, { name: 'Alice', address: 'alice@example.org' }, null), [], 'a bounce to the same organisation is not a service')
  const replyElsewhere = bulkSignals(new Map(), promoFrom, { name: '', address: 'reply@crm.example' })
  assert.equal(replyElsewhere.length, 1, 'a Reply-To at another organisation is a mark')
})

test('the IMAP fetch turns those headers into signals on the message', () => {
  const m = toMailMessage({
    uid: 7,
    envelope: { subject: 'Hello', messageId: '<x@chips.example>', from: [promoFrom], to: [me], replyTo: [{ address: 'news@chips.example' }] },
    headers: Buffer.from('Feedback-ID: 9:chips\r\n'),
  }, 1)
  assert.deepEqual(m.bulkSignals, ['Feedback-ID'])
  assert.equal(m.replyTo?.address, 'news@chips.example')
})

test('promotion without an unsubscribe header no longer passes for a person', () => {
  const marked = judgeMail(message({ bulkSignals: ['Feedback-ID'] }), ACCOUNT)
  assert.equal(marked.reason, 'mail-promo')
  assert.equal(marked.status, 'done')
  assert.match(marked.explain.why.zh, /群发服务的痕迹（Feedback-ID）/)

  const blind = judgeMail(message({ to: [{ name: '', address: 'list@chips.example' }] }), ACCOUNT)
  assert.equal(blind.reason, 'mail-promo', 'you in neither To nor Cc: a blind copy of a mass mailing')

  // Someone you write to is never promotion, whatever their mail software leaves behind.
  const friends = new Set(['news@chips.example'])
  assert.equal(judgeMail(message({ bulkSignals: ['Feedback-ID'] }), ACCOUNT, { correspondents: friends }).reason, 'mail-known')
  assert.equal(judgeMail(message({ to: [{ name: '', address: 'team@chips.example' }] }), ACCOUNT, { correspondents: friends }).reason, 'mail-known')
})

test('mail from someone you have written to comes first; a stranger is told apart', () => {
  const known = judgeMail(CONTRACT, ACCOUNT, { correspondents: new Set(['alice@example.org']) })
  assert.equal(known.reason, 'mail-known')
  assert.equal(known.status, 'open')
  const stranger = judgeMail(CONTRACT, ACCOUNT, { correspondents: new Set(['someone@else.example']) })
  assert.equal(stranger.reason, 'mail-to-you')
  assert.match(stranger.explain.why.zh, /之前没给这个地址写过信/)
  assert.doesNotMatch(judgeMail(CONTRACT, ACCOUNT).explain.why.zh, /写过信/, 'before the Sent folder is read, nothing is claimed')

  const store = MishuStore.open(':memory:')
  let n = 0
  const t = (reason: string) => triage({ ...store.insertMatter({ key: `k-${reason}-${n++}`, source: 'mail', kind: 'mail', title: 'x', note: null, explain: null, url: null, status: 'open', reason, closedBy: null, activityAt: MAIL_NOW }, MAIL_NOW) }, '2026-10-21', MAIL_NOW)
  assert.deepEqual([t('mail-known').urgency, t('mail-known').action], ['today', 'reply'])
  assert.equal(t('mail-to-you').urgency, 'week')
  assert.equal(t('mail-promo').action, 'fyi')
})

test('what you say about a sender wins over every guess, by address or whole domain', () => {
  const store = MishuStore.open(':memory:')
  setSenderRule(store, 'news@chips.example', 'important', MAIL_NOW)
  setSenderRule(store, '@ads.example', 'promo', MAIL_NOW)
  const senders = senderRules(store)
  assert.equal(ruleFor(senders, 'NEWS@chips.example')?.verdict, 'important')
  assert.equal(ruleFor(senders, 'deals@ads.example')?.verdict, 'promo')
  assert.equal(ruleFor(senders, 'other@chips.example'), undefined)

  assert.equal(judgeMail(message({ bulkSignals: ['Feedback-ID'] }), ACCOUNT, { senders }).reason, 'mail-important')
  assert.equal(judgeMail(message({ from: { name: '', address: 'deals@ads.example' } }), ACCOUNT, { senders }).reason, 'mail-promo-rule')
  // A bill from a promoted sender is still closed: you said so.
  assert.equal(judgeMail(message({ from: { name: '', address: 'deals@ads.example' }, subject: 'Your invoice' }), ACCOUNT, { senders }).reason, 'mail-promo-rule')
})

test('marking a sender re-sorts its cards at once, and the card shows what you said', async () => {
  const store = MishuStore.open(':memory:')
  const mail = message({ uid: 3 })
  await syncMail({ store, account: ACCOUNT, fetcher: fetcherOf([mail]), password: 'p', now: MAIL_NOW })
  const card = store.openMatters()[0]!
  assert.equal(card.reason, 'mail-to-you')
  assert.equal(buildDetail(store, card.id, { now: MAIL_NOW, lang: 'zh', markRead: 'shadow' })!.sender?.address, 'news@chips.example')

  const result = judgeSender(store, 'news@chips.example', true, 'promo', MAIL_NOW + 1000)
  assert.deepEqual(result, { pattern: '@chips.example', changed: 1 })
  const closed = store.matterById(card.id)!
  assert.equal(closed.status, 'done')
  assert.equal(closed.reason, 'mail-promo-rule')
  assert.equal(closed.closedBy, 'rule')
  assert.deepEqual(buildDetail(store, card.id, { now: MAIL_NOW, lang: 'zh', markRead: 'shadow' })!.sender?.said, { pattern: '@chips.example', verdict: 'promo' })

  // The next sync agrees with what you said.
  await syncMail({ store, account: ACCOUNT, fetcher: fetcherOf([mail]), password: 'p', now: MAIL_NOW + 2000 })
  assert.equal(store.matterById(card.id)!.status, 'done')

  // Changing your mind brings the card back.
  const back = judgeSender(store, 'news@chips.example', false, 'important', MAIL_NOW + 3000)
  assert.equal(back.changed, 1)
  assert.equal(store.matterById(card.id)!.status, 'open')
  assert.equal(store.matterById(card.id)!.reason, 'mail-important')
  assert.deepEqual(senderRules(store).map(r => r.pattern), ['news@chips.example'], 'the domain rule gave way to the address')

  // Undo forgets both.
  judgeSender(store, 'news@chips.example', false, null, MAIL_NOW + 4000)
  assert.deepEqual(senderRules(store), [])

  // What you closed yourself stays closed whatever you say about the sender.
  store.updateMatter(card.id, { status: 'done', overrideAt: MAIL_NOW + 5000, closedBy: 'user', closedAt: MAIL_NOW + 5000 }, MAIL_NOW + 5000)
  assert.equal(judgeSender(store, 'news@chips.example', false, 'important', MAIL_NOW + 6000).changed, 0)
})

test('whom you wrote to is kept per account, lower-cased and deduplicated', () => {
  const store = MishuStore.open(':memory:')
  assert.equal(knownCorrespondents(store, 1), undefined)
  saveCorrespondents(store, 1, ['Alice@Example.org', 'alice@example.org', 'not-an-address'], MAIL_NOW)
  const known = knownCorrespondents(store, 1)!
  assert.deepEqual([...known.addresses], ['alice@example.org'])
  assert.equal(knownCorrespondents(store, 2), undefined)
})

test('a sync with correspondents read uses them', async () => {
  const store = MishuStore.open(':memory:')
  saveCorrespondents(store, ACCOUNT.id, ['alice@example.org'], MAIL_NOW)
  await syncMail({ store, account: ACCOUNT, fetcher: fetcherOf([CONTRACT]), password: 'p', now: MAIL_NOW })
  assert.equal(store.openMatters()[0]!.reason, 'mail-known')
})

test('the reply prompt carries your points and forbids invented facts and names', () => {
  const prompt = buildReplyPrompt({
    points: '同意，下周三前给报价', tone: 'brief', mode: 'reply', me: 'me@example.com',
    original: { subject: 'Contract draft', from: { name: 'Alice Example', address: 'alice@example.org' }, text: 'Could you send a quote?', date: MAIL_NOW },
  })
  assert.match(prompt, /同意，下周三前给报价/)
  assert.match(prompt, /Could you send a quote\?/)
  assert.match(prompt, /Alice Example <alice@example.org>/)
  assert.match(prompt, /一律不要编/)
  assert.match(prompt, /不要编造署名/)
  assert.match(prompt, /尽量简短/)
  assert.match(prompt, /用原邮件的语言写/)

  const fresh = buildReplyPrompt({ points: 'ask for the invoice', tone: 'normal', mode: 'new', me: 'me@example.com', subject: 'Invoice' })
  assert.doesNotMatch(fresh, /原邮件/)
  assert.match(fresh, /邮件主题：Invoice/)
  assert.match(fresh, /用要点所用的语言写/)

  const long = buildReplyPrompt({ points: 'x', tone: 'normal', mode: 'reply', me: 'me@example.com', original: { subject: 's', from: null, text: 'a'.repeat(20_000), date: 0 } })
  assert.ok(long.length < 8000, 'the original is cut short')
})

test('a model answer becomes a clean body', () => {
  assert.equal(cleanDraft('```\nHi Alice,\n\nAgreed.\n```'), 'Hi Alice,\n\nAgreed.')
  assert.equal(cleanDraft('主题：回复合同\n\n你好，同意。'), '你好，同意。')
  assert.equal(cleanDraft('  Hi,\nthanks.  '), 'Hi,\nthanks.')
})
