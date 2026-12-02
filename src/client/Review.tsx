/**
 * Looking back over a week, a month or a quarter: what came in and what
 * happened to it, what is still dragging, and what the secretary got wrong.
 *
 * The host counts everything; this page only lays it out. The one thing it
 * changes is "ask me first" on a rule, and that goes through the host too.
 */

import { useCallback, useEffect, useState } from 'react'
import { reviewApi, type Period, type ReviewData } from './api.ts'
import { AskAI, type OpenChat } from './AskAI.tsx'
import { TEXT, type UiLang } from './text.ts'

const PERIOD_KEY = 'dsh-mishu.review-period'

function loadPeriod(): Period {
  try {
    const value = localStorage.getItem(PERIOD_KEY)
    if (value === 'week' || value === 'month' || value === 'quarter') return value
  } catch {
    // storage blocked: start with the week
  }
  return 'week'
}

export type ReviewGo = (where: 'notify' | 'sources' | 'mail' | 'notes') => void

export function MishuReview({ lang, locale, openChat, go }: { lang: UiLang; locale: () => string; openChat: OpenChat; go: ReviewGo }) {
  const t = TEXT[lang]
  const [period, setPeriodState] = useState<Period>(loadPeriod)
  const [offset, setOffset] = useState(0)
  const [review, setReview] = useState<ReviewData | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)

  const setPeriod = (next: Period) => {
    setPeriodState(next)
    setOffset(0)
    try { localStorage.setItem(PERIOD_KEY, next) } catch { /* this visit only */ }
  }

  const load = useCallback(async () => {
    setBusy(true)
    const result = await reviewApi.load(locale(), period, offset)
    setBusy(false)
    if (result.ok) {
      setReview(result.review)
      setError(undefined)
    } else {
      setError(result.message)
    }
  }, [locale, period, offset])

  useEffect(() => { void load() }, [load])

  const hold = async (reason: string, on: boolean) => {
    setBusy(true)
    const result = await reviewApi.hold(locale(), period, offset, reason, on)
    setBusy(false)
    if (result.ok) setReview(result.review)
    else setError(result.message)
  }

  const when = (at: number) => new Date(at).toLocaleString(lang === 'zh' ? 'zh-CN' : 'en', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

  return (
    <div className="mishu-review" aria-busy={busy}>
      <div className="mishu-review-bar">
        <div className="mishu-tabs" role="group" aria-label={t.rPeriod}>
          {(['week', 'month', 'quarter'] as const).map(p => (
            <button key={p} type="button" aria-pressed={period === p} className={period === p ? 'active' : ''} onClick={() => setPeriod(p)}>{t.rPeriods[p]}</button>
          ))}
        </div>
        <div className="mishu-review-step">
          <button type="button" className="mishu-btn mishu-btn-quiet" disabled={busy || review?.earliest === true} onClick={() => setOffset(offset + 1)} aria-label={t.rEarlier}>‹</button>
          <span className="mishu-review-label">{review?.label ?? ''}</span>
          <button type="button" className="mishu-btn mishu-btn-quiet" disabled={busy || offset === 0} onClick={() => setOffset(Math.max(0, offset - 1))} aria-label={t.rLater}>›</button>
          {offset > 0 ? <button type="button" className="mishu-btn mishu-btn-quiet" onClick={() => setOffset(0)}>{t.rNow}</button> : null}
        </div>
        <AskAI topic={{ kind: 'review', period, offset }} lang={lang} locale={locale} openChat={openChat} compact />
      </div>

      {error === undefined ? null : <div className="mishu-error">{t.failed}{error}</div>}
      {review === undefined ? <p className="mishu-hint">{t.loading}</p> : <ReviewBody review={review} lang={lang} when={when} hold={hold} go={go} busy={busy} />}
    </div>
  )
}

function ReviewBody({ review, lang, when, hold, go, busy }: {
  review: ReviewData
  lang: UiLang
  when: (at: number) => string
  hold: (reason: string, on: boolean) => Promise<void>
  go: ReviewGo
  busy: boolean
}) {
  const t = TEXT[lang]
  const { totals, previous, mistakes } = review
  const stats: Array<{ key: keyof typeof totals; label: string; tone?: string }> = [
    { key: 'arrived', label: t.rArrived },
    { key: 'handled', label: t.rHandled },
    { key: 'closedForYou', label: t.rClosedForYou },
    { key: 'closedElsewhere', label: t.rClosedElsewhere },
    { key: 'stillOpen', label: t.rStillOpen, tone: totals.stillOpen > 0 ? 'warn' : undefined },
  ]
  const sep = lang === 'zh' ? '，' : ', '
  const quietMistakes = mistakes.total === 0 && mistakes.unsure === 0
  return (
    <>
      <p className="mishu-review-headline">{review.headline}</p>

      <section className="mishu-review-section">
        <h2>{t.rWhatHappened}</h2>
        <div className="mishu-review-stats">
          {stats.map(s => (
            <div key={s.key} className={`mishu-review-stat${s.tone === undefined ? '' : ` ${s.tone}`}`}>
              <b>{totals[s.key]}</b>
              <span>{s.label}</span>
              {previous === null ? null : <small>{t.rBefore(previous[s.key])}</small>}
            </div>
          ))}
        </div>
        {review.handledBy.length > 0 ? <p className="mishu-review-line"><span>{t.rHandledBy}</span>{review.handledBy.map(c => `${c.label} ${c.count}`).join(sep)}</p> : null}
        {review.closedReasons.length > 0 ? <p className="mishu-review-line"><span>{t.rClosedBy}</span>{review.closedReasons.slice(0, 8).map(c => `${c.label} ${c.count}`).join(sep)}</p> : null}
        {review.sources.length > 0 ? (
          <p className="mishu-review-line"><span>{t.rBySource}</span>{review.sources.map(s => t.rSourceLine(s.label, s.arrived, s.closed)).join(sep)}</p>
        ) : null}
        {review.current ? <p className="mishu-hint">{t.rSoFar}</p> : null}
      </section>

      <section className="mishu-review-section">
        <h2>{t.rDragging}</h2>
        {review.lingering.length === 0 ? <p className="mishu-hint">{t.rNothingDragging}</p> : review.lingering.map(group => (
          <div key={group.key} className="mishu-review-group">
            <h3>{group.label}</h3>
            <ul className="mishu-review-items">
              {group.items.map(item => (
                <li key={item.id}>
                  <span className="mishu-review-name">{item.url === null ? item.name : <a href={item.url} target="_blank" rel="noreferrer">{item.name}</a>}</span>
                  {item.detail === null ? null : <span className="mishu-review-detail">{item.detail}</span>}
                  <span className="mishu-review-why">{item.why}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>

      <section className="mishu-review-section">
        <h2>{t.rMistakes}{mistakes.total > 0 ? <span className="mishu-review-count">{mistakes.total}</span> : null}</h2>
        {quietMistakes ? <p className="mishu-hint">{t.rNoMistakes}</p> : null}

        {mistakes.reopened.length > 0 ? (
          <div className="mishu-review-group">
            <h3>{t.rReopened}</h3>
            <ul className="mishu-review-items">
              {mistakes.reopened.map(x => (
                <li key={`${x.id}-${x.at}`}>
                  <span className="mishu-review-name">{x.url === null ? x.name : <a href={x.url} target="_blank" rel="noreferrer">{x.name}</a>}</span>
                  {x.detail === null ? null : <span className="mishu-review-detail">{x.detail}</span>}
                  <span className="mishu-review-why">{t.rReopenedWhy(x.ruleLabel, when(x.at), x.why)}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {mistakes.failures.length > 0 ? (
          <div className="mishu-review-group">
            <h3>{t.rFailures}</h3>
            <ul className="mishu-review-items">
              {mistakes.failures.map(f => (
                <li key={f.key}>
                  <span className="mishu-review-name">{f.label}</span>
                  <span className="mishu-review-detail">{t.rTimes(f.count, when(f.last))}{f.detail === null ? '' : ` · ${f.detail}`}</span>
                  {f.fix === null ? null : <button type="button" className="mishu-btn" onClick={() => go(f.fix!)}>{t.rFix[f.fix]}</button>}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {mistakes.outages.length > 0 ? (
          <div className="mishu-review-group">
            <h3>{t.rOutages}</h3>
            <ul className="mishu-review-items">
              {mistakes.outages.map(o => (
                <li key={`${o.label}-${o.from}`}>
                  <span className="mishu-review-name">{o.label}</span>
                  <span className="mishu-review-detail">{o.to === null ? t.rStillDown(when(o.from)) : `${when(o.from)} – ${when(o.to)}`}{o.error === '' ? '' : ` · ${o.error}`}</span>
                  {o.to === null ? <button type="button" className="mishu-btn" onClick={() => go('sources')}>{t.rFix.sources}</button> : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {mistakes.unsure > 0 ? <p className="mishu-review-line">{t.rUnsure(mistakes.unsure)}</p> : null}

        {mistakes.rules.length > 0 ? (
          <div className="mishu-review-group">
            <h3>{t.rRules}</h3>
            <p className="mishu-hint">{t.rRulesHint}</p>
            <ul className="mishu-review-items mishu-review-rules">
              {mistakes.rules.map(rule => (
                <li key={rule.reason}>
                  <span className="mishu-review-name">{rule.label}</span>
                  <span className="mishu-review-detail">
                    {t.rRuleStats(rule.fired, rule.corrected)}
                    {rule.correctedNow > 0 ? ` · ${t.rRuleNow(rule.correctedNow)}` : ''}
                  </span>
                  <span className={`mishu-review-state${rule.held || rule.demoted ? ' on' : ''}`}>{rule.held ? t.rHeld : rule.demoted ? t.rDemoted : t.rTrusted}</span>
                  <button type="button" className="mishu-btn" disabled={busy} onClick={() => { void hold(rule.reason, !rule.held) }}>{rule.held ? t.rLetClose : t.rHold}</button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>

      {review.quiet.length > 0 ? (
        <section className="mishu-review-section">
          <h2>{t.rQuiet}</h2>
          <p className="mishu-review-line">{review.quiet.map(q => `${q.label} ${q.count}`).join(sep)}</p>
          <p className="mishu-hint">{t.rQuietHint}</p>
        </section>
      ) : null}
    </>
  )
}
