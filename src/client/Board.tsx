/**
 * The secretary workspace: a focused queue, with one status and one source
 * filter at a time. The host owns the matter rules; this page only lays them
 * out and sends explicit actions back to the host.
 *
 * Content (titles, explanations, the summary sentence) comes from the host
 * already in one language; this component only lays it out. Every change
 * goes through the host and the page shows the board the host answers with,
 * never a local guess.
 */

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { mishuApi, pluginUpdateApi, restartApi, type BoardCard, type BoardData, type CardAction, type Digest, type MatterDetail, type NewItem, type PluginUpdateReport } from './api.ts'
import { AskAI, type OpenChat } from './AskAI.tsx'
import { cardText } from './cardText.ts'
import { CopyButton } from './Copy.tsx'
import { MishuMail } from './Mail.tsx'
import { MishuNotes } from './Notes.tsx'
import { MishuReview } from './Review.tsx'
import { MishuSettings } from './Settings.tsx'
import { TEXT, uiLang, type UiLang } from './text.ts'

type Column = 'handle' | 'remember' | 'done'
type Source = 'all' | BoardCard['source']

const SOURCE_KEY = 'dsh-mishu.source'
/** The shadow-mode notice is read once; after "got it" it stays out of the way. */
const SHADOW_KEY = 'dsh-mishu.shadow-seen'

function loadShadowSeen(): boolean {
  try { return localStorage.getItem(SHADOW_KEY) === '1' } catch { return false }
}

const REFRESH_MS = 60_000
function loadSource(): Source {
  try {
    const value = localStorage.getItem(SOURCE_KEY)
    if (value === 'github' || value === 'mail' || value === 'manual' || value === 'watch') return value
  } catch {
    // storage blocked: show everything
  }
  return 'all'
}

export function MishuBoard({ locale, openChat }: { locale: () => string; openChat: OpenChat }) {
  const [board, setBoard] = useState<BoardData | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [tab, setTab] = useState<'board' | 'notes' | 'mail' | 'review' | 'settings'>('board')
  // 跳进「设置」时想直接展开哪一张卡：目前只用于从随手贴跳「让 AI 整理」那一张。
  // 从导航条自己点进设置的，不该继承上一次跳转留下的目标，所以那两处要清掉它。
  const [settingsFold, setSettingsFold] = useState<string | undefined>()
  const [status, setStatus] = useState<Column>('handle')
  const [openCard, setOpenCard] = useState<string | undefined>()
  const [adding, setAdding] = useState(false)
  const [shadowSeen, setShadowSeen] = useState(loadShadowSeen)
  const [source, setSourceState] = useState<Source>(loadSource)
  const setSource = (next: Source) => {
    setSourceState(next)
    try { localStorage.setItem(SOURCE_KEY, next) } catch { /* this visit only */ }
  }
  const lang: UiLang = board?.lang ?? uiLang(locale())
  const t = TEXT[lang]

  const take = useCallback((result: { ok: true; board: BoardData } | { ok: false; message: string }) => {
    if (result.ok) {
      setBoard(result.board)
      setError(undefined)
    } else {
      setError(result.message)
    }
  }, [])

  const load = useCallback(() => mishuApi.board(locale()).then(take), [locale, take])

  useEffect(() => {
    void load()
    const timer = setInterval(() => { void load() }, REFRESH_MS)
    const onFocus = () => { void load() }
    window.addEventListener('focus', onFocus)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', onFocus)
    }
  }, [load])

  const act = async (card: BoardCard, action: CardAction) => {
    if (action === 'open') {
      if (card.url !== null) window.open(card.url, '_blank', 'noopener')
      return
    }
    setBusy(true)
    take(await mishuApi.action(locale(), card.target, card.id, action))
    setBusy(false)
  }

  const sync = async () => {
    setSyncing(true)
    take(await mishuApi.sync(locale()))
    setSyncing(false)
  }

  const label: Record<CardAction, string> = {
    open: t.open, done: t.markDone, snooze: t.snooze, dismiss: t.dismiss, unsnooze: t.unsnooze, reopen: t.reopen, stop: t.stop,
  }

  /**
   * One card open at a time: opening a card folds the one that was open.
   * Nothing is open to begin with, so the board starts as a list of titles.
   */
  const cardKey = (item: BoardCard) => `${item.target}-${item.id}`
  const toggleCard = (item: BoardCard) => {
    const key = cardKey(item)
    setOpenCard(current => (current === key ? undefined : key))
  }

  /** From the digest: show "to handle", every source, and bring that kind of action into view. */
  const pick = (action: string) => {
    setStatus('handle')
    setSource('all')
    setOpenCard(undefined)
    requestAnimationFrame(() => document.getElementById(`mishu-group-${action}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
  }

  /** "To handle" in groups by kind of action, in the order the cards already come (most urgent first). */
  const groupByAction = (items: BoardCard[]) => {
    const groups: Array<{ action: string; label: string; items: BoardCard[] }> = []
    for (const item of items) {
      const action = item.action ?? 'look'
      let group = groups.find(g => g.action === action)
      if (group === undefined) {
        group = { action, label: board?.digest.rows.find(r => r.action === action)?.label ?? t.actionLabels[action as keyof typeof t.actionLabels] ?? action, items: [] }
        groups.push(group)
      }
      group.items.push(item)
    }
    return groups
  }

  const card = (item: BoardCard, column: Column) => (
    <Card
      key={cardKey(item)}
      item={item}
      column={column}
      lang={lang}
      locale={locale}
      busy={busy}
      label={label}
      openChat={openChat}
      open={openCard === cardKey(item)}
      onToggle={() => toggleCard(item)}
      onAct={(action) => { void act(item, action) }}
      onBoard={setBoard}
    />
  )

  if (board === undefined) {
    return (
      <div className="mishu-page">
        <div className="mishu-head"><div className="mishu-title"><h1>{t.title}</h1></div></div>
        {error === undefined ? <p className="mishu-empty">{t.loading}</p> : <div className="mishu-error">{t.failed}{error}</div>}
      </div>
    )
  }

  const { metrics } = board
  const keep = (card: BoardCard) => source === 'all' || card.source === source
  const columns = {
    handle: board.columns.handle.filter(keep),
    remember: board.columns.remember.filter(keep),
    done: (() => {
      const groups = board.columns.done.groups.map(g => ({ ...g, items: g.items.filter(keep) })).filter(g => g.items.length > 0)
      return { total: groups.reduce((n, g) => n + g.items.length, 0), groups }
    })(),
  }
  const everything = [...board.columns.handle, ...board.columns.remember, ...board.columns.done.groups.flatMap(g => g.items)]
  const count = (s: Source) => everything.filter(c => s === 'all' || c.source === s).length
  const sources: Array<{ id: Source; label: string }> = [
    { id: 'all', label: t.all },
    { id: 'github', label: t.sourceGithub },
    { id: 'mail', label: t.sourceMail },
    { id: 'watch', label: t.sourceWatch },
    { id: 'manual', label: t.sourceManual },
  ]
  const sourceRows = [
    { key: 'github', state: board.sources.github.state, text: board.sources.github.text, topic: { kind: 'github-error' as const } },
    ...board.sources.mail.map(m => ({ key: `mail-${m.id}`, state: m.state, text: m.text, topic: { kind: 'mail-error' as const, accountId: m.id } })),
    ...board.sources.watch.map(w => ({ key: `watch-${w.id}`, state: w.state, text: w.text, topic: { kind: 'watch-error' as const, watchId: w.id } })),
  ]
  const activeSourceRows = sourceRows.filter(row => row.state !== 'off')
  const sourceProblems = activeSourceRows.filter(row => row.state === 'never' || row.state === 'error').length
  const sourceSummary = activeSourceRows.length === 0
    ? t.sourcesNone
    : sourceProblems > 0 ? t.sourcesNeedCheck(sourceProblems) : t.sourcesOkay(activeSourceRows.length)
  const sourceStatus = activeSourceRows.length === 0 ? 'off'
    : activeSourceRows.some(row => row.state === 'error') ? 'error'
      : sourceProblems > 0 ? 'warn' : 'ok'
  const statusTabs: Array<{ id: Column; label: string; count: number }> = [
    { id: 'handle', label: t.handle, count: columns.handle.length },
    { id: 'remember', label: t.remember, count: columns.remember.length },
    { id: 'done', label: t.done, count: columns.done.total },
  ]
  const isFirstRun = everything.length === 0 && sourceRows.every(row => row.state === 'off' || row.state === 'never') && source === 'all'
  return (
    <div className="mishu-page" data-mishu-board="">
      <div className="mishu-head">
        <div className="mishu-title">
          <div className="mishu-brand"><h1>{t.title}</h1></div>
          <nav className="mishu-main-nav" aria-label={t.mainNavigation}>
            <div className="mishu-tabs" role="group">
              <button type="button" aria-pressed={tab === 'board'} className={tab === 'board' ? 'active' : ''} onClick={() => setTab('board')}>{t.tabBoard}</button>
              <button type="button" aria-pressed={tab === 'mail'} className={tab === 'mail' ? 'active' : ''} onClick={() => setTab('mail')}>{t.tabMail}</button>
              <button type="button" aria-pressed={tab === 'notes'} className={tab === 'notes' ? 'active' : ''} onClick={() => setTab('notes')}>{t.tabNotes}</button>
              <button type="button" aria-pressed={tab === 'review'} className={tab === 'review' ? 'active' : ''} onClick={() => setTab('review')}>{t.tabReview}</button>
            </div>
            <button type="button" className={`mishu-settings-nav${tab === 'settings' ? ' active' : ''}`} aria-pressed={tab === 'settings'} onClick={() => { setSettingsFold(undefined); setTab('settings') }}>
              <SettingsIcon />{t.tabSettings}
            </button>
          </nav>
          <DshActions lang={lang} locale={locale} showUpdate={board?.toolbar.updateButton ?? true} />
        </div>
      </div>
      {tab === 'settings' ? <MishuSettings lang={lang} locale={locale} openChat={openChat} onSaved={() => { void load() }} openFold={settingsFold} /> : null}
      {tab === 'mail' ? <MishuMail lang={lang} locale={locale} /> : null}
      {tab === 'notes' ? <MishuNotes lang={lang} locale={locale} openChat={openChat} openSettings={() => { setSettingsFold('general'); setTab('settings') }} /> : null}
      {tab === 'review' ? <MishuReview lang={lang} locale={locale} openChat={openChat} go={(where) => {
        if (where === 'mail' || where === 'notes') { setTab(where); return }
        setSettingsFold(where === 'notify' ? 'when' : 'sources')
        setTab('settings')
      }} /> : null}
      {tab === 'settings' || tab === 'mail' || tab === 'notes' || tab === 'review' ? null : <>
      {error === undefined ? null : <div className="mishu-error">{t.failed}{error}</div>}
      <div className="mishu-workspace-intro">
        <DigestView digest={board.digest} lang={lang} onPick={pick}
          askAI={<AskAI topic={{ kind: 'summary' }} lang={lang} locale={locale} openChat={openChat} compact />} />
        <div className="mishu-workspace-tools">
          <details className="mishu-source-health">
            <summary><i className={`mishu-dot ${sourceStatus}`} />{sourceSummary}<span className="mishu-source-health-label">{t.sourceStatus}</span></summary>
            <div className="mishu-source-health-list">
              {sourceRows.map(row => (
                <div key={row.key} className="mishu-source-row">
                  <span><i className={`mishu-dot ${row.state}`} />{row.text}</span>
                  {row.state === 'error' ? <AskAI topic={row.topic} lang={lang} locale={locale} openChat={openChat} compact /> : null}
                </div>
              ))}
              {activeSourceRows.length === 0 ? <p className="mishu-hint">{t.sourcesSetupHint}</p> : null}
            </div>
          </details>
          <button type="button" className="mishu-btn" disabled={syncing} onClick={() => { void sync() }}>{syncing ? t.syncing : t.sync}</button>
        </div>
      </div>

      <div className="mishu-board-toolbar">
        <div className="mishu-status-tabs" role="group" aria-label={t.statusNavigation}>
          {statusTabs.map(s => (
            <button key={s.id} type="button" aria-pressed={status === s.id} className={status === s.id ? 'active' : ''} onClick={() => { setStatus(s.id); setOpenCard(undefined) }}>
              {s.label}<span>{s.count}</span>
            </button>
          ))}
        </div>
        <label className="mishu-source-filter">{t.filterSource}
          <select value={source} onChange={event => { setSource(event.target.value as Source); setOpenCard(undefined) }}>
            {sources.map(s => <option key={s.id} value={s.id}>{s.label} · {count(s.id)}</option>)}
          </select>
        </label>
        <QuickAdd
          lang={lang}
          locale={locale}
          open={adding}
          onOpenChange={setAdding}
          onCaptured={() => { void load() }}
          onAdded={next => { setBoard(next); setStatus('remember'); setSource('all') }}
        />
      </div>

      {metrics.shadow > 0 && !shadowSeen ? (
        <div className="mishu-banner">{t.shadow(metrics.shadow)}
          <button type="button" className="mishu-btn mishu-btn-quiet" onClick={() => { setShadowSeen(true); try { localStorage.setItem(SHADOW_KEY, '1') } catch { /* this visit only */ } }}>{t.gotIt}</button>
        </div>
      ) : null}

      <section className="mishu-worklist" role="region" aria-label={statusTabs.find(s => s.id === status)?.label}>
        {status === 'done' ? (
          columns.done.groups.length === 0 ? <div className="mishu-empty-state"><strong>{t.emptyDone}</strong></div> : <>
            {columns.done.groups.map(group => (
            <details key={group.reason} className="mishu-group">
              <summary>{group.label}<span>{group.items.length}</span></summary>
              {group.items.map(item => card(item, 'done'))}
            </details>
            ))}
            <p className="mishu-hint">{t.doneHint}</p>
          </>
        ) : status === 'handle' ? (
          columns.handle.length > 0 ? groupByAction(columns.handle).map(group => (
            <div key={group.action} id={`mishu-group-${group.action}`} className="mishu-handle-group">
              <h3>{group.label}<span>{group.items.length}</span></h3>
              {group.items.map(item => card(item, 'handle'))}
            </div>
          )) : isFirstRun ? (
            <div className="mishu-welcome">
              <div className="mishu-welcome-mark" aria-hidden="true">✦</div>
              <h2>{t.welcomeTitle}</h2>
              <p>{t.welcomeBody}</p>
              <div className="mishu-actions">
                <button type="button" className="mishu-btn primary" onClick={() => setTab('settings')}>{t.connectSource}</button>
                <button type="button" className="mishu-btn" onClick={() => { setAdding(true); document.querySelector('.mishu-board-toolbar')?.scrollIntoView({ behavior: 'smooth', block: 'center' }) }}>{t.add}</button>
              </div>
            </div>
          ) : <div className="mishu-empty-state"><strong>{source === 'all' ? t.emptyHandle : t.emptySource}</strong><p>{t.emptyQueueHint}</p></div>
        ) : (
          columns.remember.length > 0 ? columns.remember.map(item => card(item, 'remember')) : <div className="mishu-empty-state"><strong>{source === 'all' ? t.emptyRemember : t.emptySource}</strong></div>
        )}
      </section>
      </>}
    </div>
  )
}

interface CardProps {
  item: BoardCard
  column: Column
  lang: UiLang
  locale: () => string
  busy: boolean
  label: Record<CardAction, string>
  openChat: OpenChat
  /** Which card is unfolded is the board's business: one at a time, all folded to begin with. */
  open: boolean
  onToggle: () => void
  onAct: (action: CardAction) => void
  /** A change made inside the card (a sender rule) hands back the new board. */
  onBoard: (board: BoardData) => void
}

/**
 * One card, folded by default: the row shows the title and a caret, nothing
 * else. Clicking the row unfolds it — the board folds whichever card was open
 * before, so only one card is ever unfolded. Unfolded, "to handle" and
 * "keeping" say what this is, where the problem is and what to do; "done for
 * you" stays short and tells the full story underneath.
 */
function Card({ item, column, lang, locale, busy, label, openChat, open, onToggle, onAct, onBoard }: CardProps) {
  const t = TEXT[lang]
  const [detail, setDetail] = useState<MatterDetail | { error: string } | undefined>()
  const explain = item.explain
  const compact = column === 'done'

  // The story behind a card is fetched when it is first unfolded, and kept for
  // the rest of the visit so folding and unfolding does not fetch it again.
  useEffect(() => {
    if (!open || item.target !== 'matter' || detail !== undefined) return
    let alive = true
    void mishuApi.detail(locale(), item.id).then(r => {
      if (alive) setDetail(r.ok ? r.detail : { error: r.message })
    })
    return () => { alive = false }
  }, [open, item.target, item.id, detail, locale])

  const row = (name: string, text: string | null | undefined, className = '') =>
    text === null || text === undefined || text === '' ? null : (
      <div className={`mishu-row-explain ${className}`}><span className="mishu-row-label">{name}</span><span>{text}</span></div>
    )

  return (
    <div className={`mishu-card ${open ? 'open' : ''} ${item.tone === 'normal' ? '' : item.tone}`}>
      <div
        className="mishu-card-head"
        role="button"
        tabIndex={0}
        aria-expanded={open}
        title={open ? t.hide : compact ? t.explainDone : t.detail}
        onClick={onToggle}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          onToggle()
        }}
      >
        <span className="mishu-caret" aria-hidden="true" />
        {item.urgency === undefined ? null : <span className={`mishu-urgency ${item.urgency}`}>{t.urgency[item.urgency]}</span>}
        <span className="mishu-card-title">{item.title}</span>
        {item.why === undefined ? null : <span className="mishu-card-why">{item.why}</span>}
      </div>
      {open ? (
        <div className="mishu-card-body">
          <div className="mishu-card-top">
            <div className="mishu-card-meta">{item.meta}</div>
            <CopyButton lang={lang} text={() => cardText(item, detail !== undefined && !('error' in detail) ? detail : undefined, column, lang)} />
          </div>
          {!compact && explain !== null ? (
            <div className="mishu-explain">
              {row(t.what, explain.what)}
              {row(column === 'remember' ? t.whyKeep : t.why, explain.why)}
              {row(t.fix, explain.fix, 'mishu-fix')}
            </div>
          ) : null}
          {!compact && explain === null && item.note !== null ? <div className="mishu-card-note">{item.note}</div> : null}
          {item.target === 'matter' ? (
            <div className="mishu-detail">
              {detail === undefined ? <div className="mishu-empty">{t.loading}</div> : 'error' in detail ? <div className="mishu-danger">{detail.error}</div> : (
                <>
                  {compact && detail.explain !== null ? (
                    <>
                      {row(t.what, detail.explain.what)}
                      {row(t.whyDone, detail.explain.why)}
                    </>
                  ) : null}
                  {detail.did.length > 0 ? (
                    <div className="mishu-row-explain">
                      <span className="mishu-row-label">{t.did}</span>
                      <span>{detail.did.map((line, i) => <div key={i}>{line}</div>)}</span>
                    </div>
                  ) : null}
                  {detail.sender === undefined ? null : (
                    <SenderRow lang={lang} locale={locale} id={item.id} sender={detail.sender} onBoard={(next) => { onBoard(next); setDetail(undefined) }} />
                  )}
                  {detail.messages.length > 0 ? (
                    <div className="mishu-messages">
                      <div className="mishu-row-label">{t.messages(detail.messages.length)}</div>
                      <ul>{detail.messages.map((m, i) => <li key={i}><span>{m.at}</span> {m.title}</li>)}</ul>
                    </div>
                  ) : null}
                </>
              )}
            </div>
          ) : null}
          <div className="mishu-actions">
            {orderActions(item.actions).map((action, index) => (
              <button
                key={action}
                type="button"
                className={`mishu-btn ${index === 0 ? 'primary' : ''}`}
                disabled={busy && action !== 'open'}
                onClick={() => onAct(action)}
              >
                {action === 'open' && explain?.link !== undefined ? explain.link.label : label[action]}
              </button>
            ))}
            <AskAI topic={item.target === 'series' ? { kind: 'series', id: item.id } : { kind: 'matter', id: item.id }} lang={lang} locale={locale} openChat={openChat} compact />
          </div>
        </div>
      ) : null}
    </div>
  )
}

/**
 * "Always promotion" / "always important" for a mail card's sender — said
 * once, by address or by its whole domain, and the rules stop guessing.
 */
function SenderRow({ lang, locale, id, sender, onBoard }: {
  lang: UiLang; locale: () => string; id: number
  sender: NonNullable<MatterDetail['sender']>; onBoard: (board: BoardData) => void
}) {
  const t = TEXT[lang]
  const [wholeDomain, setWholeDomain] = useState(false)
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<string | undefined>()
  const judge = async (verdict: 'promo' | 'important' | null) => {
    setBusy(true)
    const result = await mishuApi.judgeSender(locale(), id, verdict, wholeDomain)
    setBusy(false)
    if (!result.ok) { setSaid(result.message); return }
    setSaid(verdict === null ? t.senderForgot : t.senderSaid(result.pattern, verdict, result.changed))
    onBoard(result.board)
  }
  return (
    <div className="mishu-row-explain mishu-sender">
      <span className="mishu-row-label">{t.sender}</span>
      <span>
        <span className="mishu-sender-who">{sender.address}</span>
        {sender.said !== null ? (
          <span className="mishu-sender-tools">
            <span className="mishu-hint-inline">{t.senderCurrent(sender.said.pattern, sender.said.verdict)}</span>
            <button type="button" className="mishu-btn mishu-btn-quiet" disabled={busy} onClick={() => { void judge(null) }}>{t.senderForget}</button>
          </span>
        ) : (
          <span className="mishu-sender-tools">
            <button type="button" className="mishu-btn" disabled={busy} onClick={() => { void judge('promo') }}>{t.senderPromo}</button>
            <button type="button" className="mishu-btn" disabled={busy} onClick={() => { void judge('important') }}>{t.senderImportant}</button>
            <label className="mishu-sender-domain">
              <input type="checkbox" checked={wholeDomain} onChange={(event) => setWholeDomain(event.target.checked)} />
              {t.senderWholeDomain(sender.domain)}
            </label>
          </span>
        )}
        {said === undefined ? null : <div className="mishu-hint">{said}</div>}
      </span>
    </div>
  )
}

/**
 * What you will most likely press comes first: "done" on a to-do, then the
 * link that shows the problem, then "later" and "dismiss". The host lists the
 * link first because it is what the card is about; the button order is ours.
 */
function orderActions(actions: CardAction[]): CardAction[] {
  const rank: Record<CardAction, number> = { done: 0, unsnooze: 1, reopen: 1, open: 2, snooze: 3, dismiss: 4, stop: 5 }
  return [...actions].sort((a, b) => rank[a] - rank[b])
}

/**
 * The one way in from the board: one line, saved the same way as a note
 * (so it is never lost), and a real day in it puts it on the board. The full
 * form stays one click away for repeats and categories.
 */
function QuickAdd({ lang, locale, open, onOpenChange, onCaptured, onAdded }: {
  lang: UiLang; locale: () => string; open: boolean; onOpenChange: (open: boolean) => void
  onCaptured: () => void; onAdded: (board: BoardData) => void
}) {
  const t = TEXT[lang]
  const [text, setText] = useState('')
  const [saving, setSaving] = useState(false)
  const [said, setSaid] = useState<{ ok: boolean; text: string } | undefined>()
  const [full, setFull] = useState(false)

  if (!open) {
    return <button type="button" className="mishu-btn mishu-add-toggle" onClick={() => { setSaid(undefined); onOpenChange(true) }}>+ {t.add}</button>
  }
  if (full) {
    return <AddForm lang={lang} locale={locale} open onOpenChange={(next) => { setFull(false); if (!next) onOpenChange(false) }} onAdded={onAdded} />
  }
  const save = async () => {
    if (text.trim() === '' || saving) return
    setSaving(true)
    const result = await mishuApi.capture(locale(), text)
    setSaving(false)
    if (!result.ok) {
      setSaid({ ok: false, text: result.message })
      return
    }
    setText('')
    setSaid({ ok: true, text: result.reminder !== null ? t.quickOnBoard(result.reminder.due) : t.quickNoDate })
    onCaptured()
  }
  return (
    <div className="mishu-add">
      <div className="mishu-quick-row">
        <input
          className="mishu-quick-input"
          value={text}
          autoFocus
          placeholder={t.quickPlaceholder}
          onChange={event => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); void save() }
            if (event.key === 'Escape') onOpenChange(false)
          }}
        />
        <button type="button" className="mishu-btn primary" disabled={saving || text.trim() === ''} onClick={() => { void save() }}>{saving ? t.saving : t.save}</button>
        <button type="button" className="mishu-btn" onClick={() => onOpenChange(false)}>{t.cancel}</button>
      </div>
      {said === undefined ? null : <div className={`mishu-preview ${said.ok ? '' : 'mishu-danger'}`}>{said.text}</div>}
      <p className="mishu-hint">{t.quickHint} <button type="button" className="mishu-link" onClick={() => setFull(true)}>{t.quickFull}</button></p>
    </div>
  )
}

const EMPTY: NewItem = { title: '', due: '', repeat: 'none', category: 'other', note: '' }

/** "Tell me something": a small form with a live preview of what was understood. */
function AddForm({ lang, locale, open, onOpenChange, onAdded }: {
  lang: UiLang; locale: () => string; open: boolean; onOpenChange: (open: boolean) => void; onAdded: (board: BoardData) => void
}) {
  const t = TEXT[lang]
  const [item, setItem] = useState<NewItem>(EMPTY)
  const [preview, setPreview] = useState<{ ok: boolean; text: string } | undefined>()
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open || item.title.trim() === '' || item.due === '') {
      setPreview(undefined)
      return
    }
    const timer = setTimeout(() => {
      void mishuApi.preview(locale(), item).then(r => setPreview(r.ok ? { ok: true, text: r.text } : { ok: false, text: r.message }))
    }, 250)
    return () => clearTimeout(timer)
  }, [open, item, locale])

  if (!open) {
    return <button type="button" className="mishu-btn mishu-add-toggle" onClick={() => onOpenChange(true)}>+ {t.add}</button>
  }

  const set = (key: keyof NewItem) => (event: { target: { value: string } }) => setItem({ ...item, [key]: event.target.value })
  const save = async () => {
    setSaving(true)
    const result = await mishuApi.add(locale(), item)
    setSaving(false)
    if (result.ok) {
      onAdded(result.board)
      setItem(EMPTY)
      onOpenChange(false)
    } else {
      setPreview({ ok: false, text: result.message })
    }
  }

  return (
    <div className="mishu-add">
      <label className="mishu-field">{t.addTitle}<input value={item.title} placeholder={t.addTitlePlaceholder} onChange={set('title')} /></label>
      <div className="mishu-row">
        <label className="mishu-field">{t.addDue}<input type="date" value={item.due} onChange={set('due')} /></label>
        <label className="mishu-field">{t.addRepeat}
          <select value={item.repeat} onChange={set('repeat')}>
            {Object.entries(t.repeats).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
          </select>
        </label>
      </div>
      <div className="mishu-row">
        <label className="mishu-field">{t.addCategory}
          <select value={item.category} onChange={set('category')}>
            {Object.entries(t.categories).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
          </select>
        </label>
        <label className="mishu-field">{t.addNote}<input value={item.note} onChange={set('note')} /></label>
      </div>
      <div className={`mishu-preview ${preview?.ok === false ? 'mishu-danger' : ''}`}>{preview?.text ?? t.previewHint}</div>
      <div className="mishu-actions">
        <button type="button" className="mishu-btn primary" disabled={saving || preview?.ok !== true} onClick={() => { void save() }}>{t.save}</button>
        <button type="button" className="mishu-btn" onClick={() => { onOpenChange(false); setItem(EMPTY) }}>{t.cancel}</button>
      </div>
      <p className="mishu-hint">{t.chatHint}</p>
    </div>
  )
}

function SettingsIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 8.2a3.8 3.8 0 1 0 0 7.6 3.8 3.8 0 0 0 0-7.6Z" />
      <path d="m19.4 13.5 1.1.9-1.3 2.3-1.4-.5a7.9 7.9 0 0 1-1.5.9l-.3 1.5h-2.7l-.4-1.5a7.9 7.9 0 0 1-1.6-.9l-1.4.5-1.3-2.3 1.1-.9a7.1 7.1 0 0 1 0-1.8l-1.1-.9 1.3-2.3 1.4.5a7.9 7.9 0 0 1 1.6-.9l.4-1.5h2.7l.3 1.5a7.9 7.9 0 0 1 1.5.9l1.4-.5 1.3 2.3-1.1.9a7.1 7.1 0 0 1 0 1.8Z" transform="translate(-1.5 -1.5) scale(1.08)" />
    </svg>
  )
}

type ActionStatus = { ok: boolean; text: string } | undefined

/**
 * Host maintenance stays in the app header so the two system actions remain
 * easy to find from every page. The outcome appears immediately below them.
 */
function DshActions({ lang, locale, showUpdate }: { lang: UiLang; locale: () => string; showUpdate: boolean }) {
  const t = TEXT[lang]
  const [status, setStatus] = useState<ActionStatus>()
  return (
    <div className="mishu-dsh-wrap">
      <div className="mishu-dsh-row">
        <div className="mishu-dsh-group" role="group" aria-label={t.dshGroup} title={t.dshGroup}>
          <RestartButton lang={lang} locale={locale} setStatus={setStatus} />
          {showUpdate ? <><span className="mishu-dsh-sep" aria-hidden="true" /><UpdatePluginsButton lang={lang} locale={locale} setStatus={setStatus} /></> : null}
        </div>
      </div>
      {status === undefined ? null : <span className={status.ok ? 'mishu-hint mishu-status' : 'mishu-hint mishu-status mishu-warn'}>{status.text}</span>}
    </div>
  )
}

/** "Restart DSH", for after plugins were reinstalled or upgraded. Where it cannot work (DSH started from a terminal) it says what to do instead. */
function RestartButton({ lang, locale, setStatus }: { lang: UiLang; locale: () => string; setStatus: (status: ActionStatus) => void }) {
  const t = TEXT[lang]
  const [why, setWhy] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void restartApi.info(locale()).then((r) => { if (r.ok && !r.supported) setWhy(r.why) })
  }, [locale])
  const restart = async () => {
    if (why !== undefined) {
      setStatus({ ok: false, text: why })
      return
    }
    if (!window.confirm(t.restartConfirm)) return
    setBusy(true)
    setStatus({ ok: true, text: t.restarting })
    const r = await restartApi.restart(locale())
    if (!r.ok) {
      setBusy(false)
      setStatus({ ok: false, text: r.message })
    } else if (r.reconnect === true) {
      // On a server the page stays: wait for DSH to go away and come back, then reload.
      setStatus({ ok: true, text: t.restartingWeb })
      setStatus({ ok: true, text: await reconnect(locale) ? t.restartReloading : t.restartSlow })
    }
  }
  return (
    <button type="button" className="mishu-btn" title={why === undefined ? t.restartTip : `${t.restartTip}\n${why}`} disabled={busy} onClick={() => { void restart() }}>{t.restart}</button>
  )
}

const UPDATE_POLL_MS = 1500

/**
 * "Update DSH plugins": one run over every installed plugin that has a newer
 * version. The host does the work and reports progress, so the page polls
 * instead of holding a request open for the minutes an install can take.
 */
function UpdatePluginsButton({ lang, locale, setStatus }: {
  lang: UiLang; locale: () => string; setStatus: (status: ActionStatus) => void
}) {
  const t = TEXT[lang]
  const [why, setWhy] = useState<string | undefined>()
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState<string | undefined>()
  /** Read the host's run in the language on screen now, not the one it started in. */
  const read = async (): Promise<PluginUpdateReport | undefined> => {
    const r = await pluginUpdateApi.info(locale())
    if (!r.ok) return undefined
    if (!r.supported) {
      setWhy(r.why)
      return undefined
    }
    return r.report ?? undefined
  }
  useEffect(() => { void read() }, [locale])
  /** The button's own label while a run is going: what is being installed, of how many. */
  const progressOf = (run: PluginUpdateReport): string => {
    const done = run.updated.length + run.failed.length
    return t.updatePluginsRunning(done, Math.max(run.total, done + 1), run.current ?? '…')
  }
  const describe = (run: PluginUpdateReport): { ok: boolean; text: string } => {
    const lines: string[] = []
    if (run.updated.length === 0 && run.failed.length === 0) lines.push(t.updatePluginsNothing)
    else lines.push(t.updatePluginsDone(run.updated.length))
    if (run.failed.length > 0) {
      const shown = run.failed.slice(0, 3).map(f => t.updatePluginsFailedDetail(f.name, f.error))
      lines.push([t.updatePluginsFailed(run.failed.length), ...shown, ...run.failed.length > 3 ? ['…'] : []].join('\n'))
    }
    // Newer releases held back by the age rule, so nobody wonders why they did not come.
    const waiting = run.skipped.filter(s => s.why === 'too-new' && s.version !== undefined)
    if (waiting.length > 0) lines.push(t.updatePluginsTooNew(waiting.map(s => `${s.name} ${s.version}`).join('、'), run.minAgeDays ?? 3))
    if (run.restartNeeded) lines.push(t.updatePluginsRestart)
    return { ok: run.failed.length === 0, text: lines.join('\n') }
  }
  const update = async () => {
    if (why !== undefined) {
      setStatus({ ok: false, text: why })
      return
    }
    if (!window.confirm(t.updatePluginsConfirm)) return
    setRunning(true)
    setProgress(t.updatePluginsRunning(0, 1, '…'))
    setStatus(undefined)
    const started = await pluginUpdateApi.start(locale())
    if (!started.ok) {
      setRunning(false)
      setProgress(undefined)
      setStatus({ ok: false, text: started.message })
      return
    }
    setProgress(progressOf(started.report))
    // Poll until the run settles; each answer carries the whole run so far.
    for (;;) {
      await new Promise(resolve => setTimeout(resolve, UPDATE_POLL_MS))
      const run = await read()
      if (run === undefined) {
        setRunning(false)
        setProgress(undefined)
        return
      }
      if (run.running) {
        setProgress(progressOf(run))
        continue
      }
      setRunning(false)
      setProgress(undefined)
      setStatus(run.error === null ? describe(run) : { ok: false, text: run.error })
      return
    }
  }
  return (
    <button
      type="button"
      className="mishu-btn"
      title={why !== undefined ? `${t.updatePluginsTip}\n${why}` : progress ?? t.updatePluginsTip}
      disabled={running}
      onClick={() => { void update() }}
    >{progress ?? t.updatePlugins}</button>
  )
}

/** Wait for the server to go down and answer again (up to two minutes), then reload the page. */
async function reconnect(locale: () => string): Promise<boolean> {
  const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
  let wentDown = false
  for (const until = Date.now() + 120_000; Date.now() < until;) {
    await sleep(1500)
    const r = await restartApi.info(locale())
    if (!r.ok) wentDown = true
    else if (wentDown) {
      window.location.reload()
      return true
    }
  }
  return false
}

/**
 * The top of the board: one line of counts, then one row per kind of action
 * with its level (a dot and the word, not colour alone), the sorts of things
 * in it and the first few by name. A row brings its group of cards into view.
 */
function DigestView({ digest, lang, onPick, askAI }: { digest: Digest; lang: UiLang; onPick: (action: string) => void; askAI: ReactNode }) {
  const t = TEXT[lang]
  return (
    <div className="mishu-digest">
      <div className="mishu-digest-head">{digest.headline} {askAI}</div>
      {digest.rows.length === 0 ? null : (
        <ul className="mishu-digest-rows">
          {digest.rows.map(row => {
            const kinds = row.kinds.map(k => (k.count > 1 ? `${k.label} ${k.count}` : k.label)).join(lang === 'zh' ? '，' : ', ')
            const named = row.items.map(i => (i.detail === null ? i.name : lang === 'zh' ? `${i.name}（${i.detail}）` : `${i.name} (${i.detail})`)).join(' · ')
            const more = row.count > row.items.length ? (lang === 'zh' ? ' …' : ' …') : ''
            return (
              <li key={row.action}>
                <button type="button" className={`mishu-digest-row ${row.urgency}`} title={t.digestJump} onClick={() => onPick(row.action)}>
                  <span className="mishu-digest-level"><i aria-hidden="true" />{t.urgency[row.urgency]}</span>
                  <span className="mishu-digest-label">{row.label}</span>
                  <span className="mishu-digest-count">{row.count}</span>
                  <span className="mishu-digest-what">{kinds}{named === '' ? '' : ` — ${named}${more}`}</span>
                </button>
              </li>
            )
          })}
          {digest.waiting > 0 ? <li className="mishu-digest-waiting">{t.digestWaiting(digest.waiting)}</li> : null}
        </ul>
      )}
    </div>
  )
}
