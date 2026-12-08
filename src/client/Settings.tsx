/**
 * The settings page, as the secretary's job: where it looks (GitHub,
 * mail), what to tell you about, when and how to tell you, what it may
 * do for you; then language and where secrets are kept.
 *
 * Passwords are typed here and sent once to the host, which hands them
 * straight to the system keychain; the page never receives one back. The
 * page only shows what the host answers with.
 */

import { useEffect, useRef, useState } from 'react'
import { AskAI, type OpenChat } from './AskAI.tsx'
import { settingsApi, type AccountDraft, type AccountView, type DeviceView, type FeedbackRepoChoice, type FeedbackSettingsView, type SettingsView, type WatchDraft, type WatchTest, type WatchView } from './api.ts'
import { Fold, FoldGroup } from './Fold.tsx'
import { Modal } from './Modal.tsx'
import { NotifySection } from './Notify.tsx'
import { ScheduleSection } from './Schedule.tsx'
import { TEXT, type UiLang } from './text.ts'

const CATEGORIES = ['document', 'bill', 'birthday', 'renewal', 'other'] as const

export function MishuSettings({ lang, locale, openChat, onSaved, openFold }: {
  lang: UiLang; locale: () => string; openChat: OpenChat
  /** Called after a save, so the board behind the page picks up the change at once. */
  onSaved?: () => void
  /** Open with this card expanded instead of the default ("sources") — e.g. a jump from the
   * notes tab that wants "general" (where the AI-organise switch lives) already open. */
  openFold?: string
}) {
  const t = TEXT[lang]
  const [view, setView] = useState<SettingsView | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [note, setNote] = useState<string | undefined>()
  const [lead, setLead] = useState<Record<string, number>>({})
  const [githubTest, setGithubTest] = useState<string | undefined>()
  const [confirmOn, setConfirmOn] = useState(false)
  const [pasting, setPasting] = useState(false)
  const [editing, setEditing] = useState<AccountDraft | undefined>()
  const [watching, setWatching] = useState<WatchDraft | undefined>()

  const take = (result: { ok: true; view: SettingsView } | { ok: false; message: string }, saved?: string) => {
    if (result.ok) {
      setView(result.view)
      setLead(result.view.settings.leadDays)
      setError(undefined)
      setNote(saved)
      onSaved?.()
    } else {
      setError(result.message)
    }
  }

  useEffect(() => { void settingsApi.load(locale()).then(r => take(r)) }, [locale])

  if (view === undefined) {
    return <div className="mishu-settings">{error === undefined ? <p className="mishu-empty">{t.loading}</p> : <div className="mishu-error">{t.failed}{error}</div>}</div>
  }

  const save = async (settings: Partial<SettingsView['settings']>) => take(await settingsApi.save(locale(), settings), t.sSaved)
  const token = view.github.token
  const secretKind = t.secretKinds[view.secrets.kind] ?? view.secrets.kind

  const markRead = (
    <>
      <label className="mishu-field">{t.sMarkRead}
        <select value={view.settings.markRead} onChange={(e) => {
          const value = e.target.value as SettingsView['settings']['markRead']
          if (value === 'on') setConfirmOn(true)
          else void save({ markRead: value })
        }}>
          <option value="off">{t.sMarkOff}</option>
          <option value="shadow">{t.sMarkShadow}</option>
          <option value="on">{t.sMarkOn}</option>
        </select>
      </label>
      {confirmOn ? (
        <div className="mishu-banner">
          <div>{t.sMarkConfirm}</div>
          <div className="mishu-actions">
            <button type="button" className="mishu-btn primary" onClick={() => { setConfirmOn(false); void save({ markRead: 'on' }) }}>{t.sConfirm}</button>
            <button type="button" className="mishu-btn" onClick={() => setConfirmOn(false)}>{t.sCancel}</button>
          </div>
        </div>
      ) : null}
    </>
  )

  return (
    <FoldGroup initialOpen={openFold ?? 'sources'}>
    <div className="mishu-settings">
      {error === undefined ? null : <div className="mishu-error">{t.failed}{error}</div>}
      {note === undefined ? null : <div className="mishu-ok">{note}</div>}

      <Fold id="sources" className="mishu-panel" title={t.bSources}>
        <p className="mishu-hint">{t.bSourcesHint}</p>

        <h3>{t.sGithub}</h3>
        <label className="mishu-check"><input type="checkbox" checked={view.settings.githubEnabled} onChange={e => { void save({ githubEnabled: e.target.checked }) }} />{t.sGithubOn}</label>
        <div className="mishu-row-explain">
          <span className="mishu-row-label">{t.sToken}</span>
          <span className={token.found ? '' : 'mishu-danger'}>
            {token.found ? (token.from === 'env' ? t.sTokenEnv(view.github.tokenEnv) : token.from === 'keychain' ? t.sTokenKeychain : t.sTokenGh) : token.text}
          </span>
        </div>
        {token.found ? (
          <div className="mishu-actions">
            <button type="button" className="mishu-btn" onClick={() => {
              setGithubTest(t.sTesting)
              void settingsApi.testGithub(locale()).then(r => setGithubTest(r.ok ? t.sGithubOk(r.login) : `${t.failed}${r.message}`))
            }}>{t.sTest}</button>
            {token.from === 'env' || pasting ? null : <button type="button" className="mishu-btn" onClick={() => setPasting(true)}>{t.sTokenReplace}</button>}
            {token.from === 'keychain' ? (
              <button type="button" className="mishu-btn mishu-btn-quiet" onClick={() => {
                if (window.confirm(t.sTokenRemoveConfirm)) void settingsApi.deleteToken(locale()).then(r => { setGithubTest(undefined); take(r) })
              }}>{t.sTokenRemove}</button>
            ) : null}
            {githubTest === undefined ? null : <span className="mishu-hint">{githubTest}</span>}
          </div>
        ) : null}
        {!token.found || pasting
          ? <GithubConnect view={view} lang={lang} locale={locale} onSaved={(next, login) => { setPasting(false); setGithubTest(t.sTokenSaved(login)); take({ ok: true, view: next }) }} onCancel={token.found ? () => setPasting(false) : undefined} />
          : null}

        <FeedbackSection view={view} lang={lang} locale={locale} take={take} />

        <h3>{t.sMail}</h3>
        <p className="mishu-hint">{t.sMailPrivacy}</p>
        {view.accounts.length === 0 ? <p className="mishu-empty">{t.sNoAccounts}</p> : view.accounts.map(account => (
          <AccountRow key={account.id} account={account} secretsOk={view.secrets.available} lang={lang} locale={locale} openChat={openChat}
            onEdit={() => setEditing({ ...account })}
            onView={next => take(next)} />
        ))}
        <button type="button" className="mishu-btn mishu-add-toggle" onClick={() => setEditing({ preset: 'custom', sinceDays: 14, enabled: true })}>{t.sAddAccount}</button>
        {editing === undefined ? null : (
          <MailDialog draft={editing} view={view} lang={lang} locale={locale} openChat={openChat}
            onDone={(next, note) => { setEditing(undefined); if (next !== undefined) take({ ok: true, view: next }, note ?? t.sSaved) }} />
        )}

        <h3>{t.sWatch}</h3>
        <p className="mishu-hint">{t.sWatchHint}</p>
        {view.watches.length === 0 ? <p className="mishu-empty">{t.sNoWatches}</p> : view.watches.map(watch => (
          <WatchRow key={watch.id} watch={watch} lang={lang} locale={locale} openChat={openChat}
            onEdit={() => setWatching({ ...watch })}
            onView={next => take(next)} />
        ))}
        <button type="button" className="mishu-btn mishu-add-toggle" onClick={() => setWatching({ label: '', url: '', keywords: '', enabled: true, intervalMinutes: 60 })}>{t.sAddWatch}</button>
        {watching === undefined ? null : (
          <WatchDialog draft={watching} lang={lang} locale={locale} openChat={openChat}
            onDone={(next, note) => { setWatching(undefined); if (next !== undefined) take({ ok: true, view: next }, note ?? t.sSaved) }} />
        )}
      </Fold>

      <Fold id="what" className="mishu-panel" title={t.bWhat}>
        <Hint text={t.bUrgentRule} more={t.bUrgentRuleMore} label={t.hintMore} />
        <div className="mishu-field">{t.sLead}</div>
        <div className="mishu-grid5">
          {CATEGORIES.map(c => (
            <label key={c} className="mishu-field">{t.categories[c]}
              <input type="number" min={0} max={366} value={lead[c] ?? 0} onChange={e => setLead({ ...lead, [c]: Number(e.target.value) })} />
            </label>
          ))}
        </div>
        <button type="button" className="mishu-btn primary" onClick={() => { void save({ leadDays: lead }) }}>{t.sSave}</button>
      </Fold>

      <Fold id="when" className="mishu-panel" title={t.bWhen}>
        <NotifySection view={view} lang={lang} locale={locale} take={take} />
        <ScheduleSection view={view} lang={lang} locale={locale} take={take} />
      </Fold>

      <Fold id="do" className="mishu-panel" title={t.bDo}>
        {markRead}
        <Hint text={t.bMailReadOnly} more={t.bMailReadOnlyMore} label={t.hintMore} />
      </Fold>

      <Fold id="general" className="mishu-panel" title={t.sGeneral}>
        <label className="mishu-field">{t.sLanguage}
          <select value={view.settings.language} onChange={e => { void save({ language: e.target.value as SettingsView['settings']['language'] }) }}>
            <option value="auto">{t.sLanguageAuto}</option>
            <option value="zh">中文</option>
            <option value="en">English</option>
          </select>
        </label>
        <p className={view.secrets.available && view.secrets.file === undefined ? 'mishu-hint' : 'mishu-hint mishu-warn'}>
          {!view.secrets.available ? t.sSecretsNone(view.secrets.why ?? secretKind)
            : view.secrets.file !== undefined ? t.sSecretsFile(view.secrets.file.path, view.secrets.file.why)
              : t.sSecretsAt(secretKind)}
        </p>
        <label className="mishu-field mishu-checkbox">
          <input
            type="checkbox"
            checked={view.settings.notes.organise}
            onChange={e => { void save({ notes: { organise: e.target.checked } }) }}
          />
          {t.sNotesOrganise}
        </label>
        <Hint text={t.sNotesPrivacy} more={t.sNotesPrivacyMore} label={t.hintMore} />
        <label className="mishu-field mishu-checkbox">
          <input
            type="checkbox"
            checked={view.settings.toolbar.updateButton}
            onChange={e => { void save({ toolbar: { updateButton: e.target.checked } }) }}
          />
          {t.sToolbarUpdate}
        </label>
        <p className="mishu-hint">{t.sToolbarHint}</p>
      </Fold>
    </div>
    </FoldGroup>
  )
}

/** Connect GitHub: "Sign in with GitHub" when an app is configured, pasting a token as the other way. */
function GithubConnect({ view, lang, locale, onSaved, onCancel }: {
  view: SettingsView; lang: UiLang; locale: () => string
  onSaved: (view: SettingsView, login: string) => void; onCancel: (() => void) | undefined
}) {
  const t = TEXT[lang]
  const [signingIn, setSigningIn] = useState(false)
  const [paste, setPaste] = useState(!view.github.deviceLogin)
  if (!view.github.deviceLogin) return <TokenForm view={view} lang={lang} locale={locale} onSaved={onSaved} onCancel={onCancel} />
  return (
    <>
      <div className="mishu-actions">
        <button type="button" className="mishu-btn primary" onClick={() => setSigningIn(true)}>{t.gLogin}</button>
        {paste ? null : <button type="button" className="mishu-btn mishu-btn-quiet" onClick={() => setPaste(true)}>{t.gPasteInstead}</button>}
        {onCancel === undefined ? null : <button type="button" className="mishu-btn" onClick={onCancel}>{t.sCancel}</button>}
      </div>
      {paste ? <TokenForm view={view} lang={lang} locale={locale} onSaved={onSaved} onCancel={undefined} /> : null}
      {signingIn ? <GithubLoginDialog lang={lang} locale={locale} onClose={() => setSigningIn(false)} onSaved={(next, login) => { setSigningIn(false); onSaved(next, login) }} /> : null}
    </>
  )
}

/** The device flow: show the code, open GitHub, wait for the host to receive the token. */
function GithubLoginDialog({ lang, locale, onClose, onSaved }: {
  lang: UiLang; locale: () => string; onClose: () => void; onSaved: (view: SettingsView, login: string) => void
}) {
  const t = TEXT[lang]
  const [login, setLogin] = useState<DeviceView | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [copied, setCopied] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const saved = useRef<{ view: SettingsView; login: string } | undefined>(undefined)

  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    setLogin(undefined)
    setError(undefined)
    const poll = async () => {
      const r = await settingsApi.deviceStatus(locale())
      if (!alive) return
      if (!r.ok) { setError(r.message); return }
      setLogin(r.login)
      if (r.login.state === 'done' && r.view !== undefined) saved.current = { view: r.view, login: r.login.login }
      else if (r.login.state === 'waiting') timer = setTimeout(() => { void poll() }, 2000)
    }
    void settingsApi.deviceStart(locale()).then((r) => {
      if (!alive) return
      if (!r.ok) { setError(r.message); return }
      setLogin(r.login)
      timer = setTimeout(() => { void poll() }, 2000)
    })
    return () => {
      alive = false
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [attempt, locale])

  const close = () => {
    if (saved.current !== undefined) onSaved(saved.current.view, saved.current.login)
    else {
      void settingsApi.deviceCancel(locale())
      onClose()
    }
  }
  const copy = (code: string) => {
    void navigator.clipboard?.writeText(code).then(() => setCopied(true), () => setCopied(false))
  }

  return (
    <Modal title={t.gLogin} onClose={close}>
      {error !== undefined ? (
        <>
          <div className="mishu-preview mishu-danger">{error}</div>
          <div className="mishu-actions"><button type="button" className="mishu-btn" onClick={close}>{t.gClose}</button></div>
        </>
      ) : login === undefined || login.state === 'idle' ? <p className="mishu-hint">{t.gStarting}</p>
        : login.state === 'waiting' ? (
          <>
            <div className="mishu-field">{t.gStep1}</div>
            <div className="mishu-code-row">
              <code className="mishu-code">{login.userCode}</code>
              <button type="button" className="mishu-btn" onClick={() => copy(login.userCode)}>{copied ? t.gCopied : t.gCopy}</button>
            </div>
            <div className="mishu-field">{t.gStep2}</div>
            <div className="mishu-actions">
              <button type="button" className="mishu-btn primary" onClick={() => window.open(login.verificationUri, '_blank', 'noopener')}>{t.gOpen}</button>
              <span className="mishu-hint">{t.gWaiting}</span>
            </div>
            <p className="mishu-hint">{t.gScopes}</p>
          </>
        ) : login.state === 'done' ? (
          <>
            <div className="mishu-ok">{t.gDone(login.login)}</div>
            <div className="mishu-actions"><button type="button" className="mishu-btn primary" onClick={close}>{t.gClose}</button></div>
          </>
        ) : (
          <>
            <div className="mishu-preview mishu-danger">{login.message}</div>
            <div className="mishu-actions">
              <button type="button" className="mishu-btn primary" onClick={() => { setCopied(false); setAttempt(attempt + 1) }}>{t.gRetry}</button>
              <button type="button" className="mishu-btn" onClick={close}>{t.gClose}</button>
            </div>
          </>
        )}
    </Modal>
  )
}

/** Paste a token: the host checks it with GitHub, then keeps it in the keychain. */
function TokenForm({ view, lang, locale, onSaved, onCancel }: {
  view: SettingsView; lang: UiLang; locale: () => string
  onSaved: (view: SettingsView, login: string) => void; onCancel: (() => void) | undefined
}) {
  const t = TEXT[lang]
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | undefined>()
  if (!view.secrets.available) {
    return <p className="mishu-hint mishu-warn">{t.sTokenNoKeychain(view.github.tokenEnv, view.secrets.why ?? '')}</p>
  }
  const save = async () => {
    setBusy(true)
    setMessage(undefined)
    const r = await settingsApi.saveToken(locale(), token)
    setBusy(false)
    if (r.ok) {
      setToken('')
      onSaved(r.view, r.login)
    } else {
      setMessage(r.message)
    }
  }
  return (
    <div className="mishu-add">
      <label className="mishu-field">{t.sTokenPaste}
        <input type="password" value={token} autoComplete="off" spellCheck={false} placeholder="ghp_…" onChange={(e) => { setToken(e.target.value); setMessage(undefined) }} />
      </label>
      <p className="mishu-hint">{t.sTokenHow}</p>
      {message === undefined ? null : <div className="mishu-preview mishu-danger">{message}</div>}
      <div className="mishu-actions">
        <button type="button" className="mishu-btn" onClick={() => window.open(view.github.newTokenUrl, '_blank', 'noopener')}>{t.sTokenNew}</button>
        <button type="button" className="mishu-btn primary" disabled={busy || token.trim() === ''} onClick={() => { void save() }}>{busy ? t.sTesting : t.sTokenSave}</button>
        {onCancel === undefined ? null : <button type="button" className="mishu-btn" onClick={onCancel}>{t.sCancel}</button>}
      </div>
    </div>
  )
}

function AccountRow({ account, secretsOk, lang, locale, openChat, onEdit, onView }: {
  account: AccountView; secretsOk: boolean; lang: UiLang; locale: () => string; openChat: OpenChat; onEdit: () => void
  onView: (result: { ok: true; view: SettingsView } | { ok: false; message: string }) => void
}) {
  const t = TEXT[lang]
  const [busy, setBusy] = useState(false)
  const report = account.report
  // One line about the password when there is none; the sync's own error would only say it again.
  const status = !account.hasPassword ? (secretsOk ? t.sNoPassword : t.sEnvHint(account.envName))
    : report === null ? t.sNeverChecked
      : report.error !== undefined ? report.error[lang]
        : (lang === 'zh' ? `${new Date(report.at).toLocaleString()} 收信，${report.messages} 封未读` : `checked ${new Date(report.at).toLocaleString()}, ${report.messages} unread`)
  const failed = !account.hasPassword || report?.error !== undefined
  return (
    <Fold id={`account-${account.id}`} title={`${account.label}${account.enabled ? '' : ` (${lang === 'zh' ? '已停用' : 'disabled'})`}`}>
      <div className="mishu-card-meta">{account.address} · {account.host}:{account.port}</div>
      {account.mismatch === null ? null : <div className="mishu-card-note mishu-warn">{account.mismatch}</div>}
      <div className={`mishu-card-note ${failed ? 'mishu-danger' : ''}`}>
        {status}
        {account.hasPassword && report?.error !== undefined ? <AskAI topic={{ kind: 'mail-error', accountId: account.id }} lang={lang} locale={locale} openChat={openChat} compact /> : null}
      </div>
      <div className="mishu-actions">
        <button type="button" className="mishu-btn" disabled={busy || !account.hasPassword} onClick={() => { setBusy(true); void settingsApi.syncMail(locale(), account.id).then((r) => { setBusy(false); onView(r) }) }}>{busy ? t.sTesting : t.sCheckNow}</button>
        <button type="button" className={account.hasPassword && account.mismatch === null ? 'mishu-btn' : 'mishu-btn primary'} onClick={onEdit}>{t.sEdit}</button>
        <button type="button" className="mishu-btn mishu-btn-quiet" onClick={() => {
          if (window.confirm(t.sDeleteConfirm)) void settingsApi.deleteMail(locale(), account.id).then(onView)
        }}>{t.sDelete}</button>
      </div>
    </Fold>
  )
}

/**
 * Add or edit a mail account in a dialog: the address picks the provider,
 * the provider's steps say where its app password comes from (with the page
 * to open), and "Test and save" only keeps an account that connects.
 */
function MailDialog({ draft, view, lang, locale, openChat, onDone }: {
  draft: AccountDraft; view: SettingsView; lang: UiLang; locale: () => string; openChat: OpenChat
  onDone: (view?: SettingsView, note?: string) => void
}) {
  const t = TEXT[lang]
  const existing = draft.id !== undefined
  const [account, setAccount] = useState<AccountDraft>(draft)
  // Once you pick a provider yourself (or edit an account), the address no longer changes it.
  const [picked, setPicked] = useState(existing)
  const [password, setPassword] = useState('')
  const [message, setMessage] = useState<{ ok: boolean; text: string } | undefined>()
  const [failedTest, setFailedTest] = useState(false)
  const [busy, setBusy] = useState(false)
  const preset = view.presets.find(p => p.id === account.preset) ?? view.presets[view.presets.length - 1]!
  const custom = preset.id === 'custom'
  const set = (patch: AccountDraft) => { setAccount({ ...account, ...patch }); setMessage(undefined); setFailedTest(false) }

  const setAddress = (address: string) => {
    const domain = address.trim().toLowerCase().split('@')[1] ?? ''
    const known = view.presets.find(p => p.domains.includes(domain))
    set({ address, ...picked ? {} : known !== undefined ? { preset: known.id } : domain.includes('.') ? { preset: 'custom' } : {} })
  }
  const typed = password.replace(/\s+/g, '')
  const lengthOff = preset.passwordLength !== null && typed !== '' && typed.length !== preset.passwordLength

  const save = async (note?: string) => {
    const r = await settingsApi.saveMail(locale(), account, password)
    setBusy(false)
    if (r.ok) onDone(r.view, note)
    else setMessage({ ok: false, text: r.message })
  }
  // Reading and sending fail apart: an account whose IMAP answers is worth
  // keeping even when its SMTP does not, so a refused send is said out loud
  // and the account is still saved.
  const testAndSave = async () => {
    setBusy(true)
    setMessage({ ok: true, text: t.sTesting })
    const r = await settingsApi.testMail(locale(), account, password)
    if (!r.ok) {
      setBusy(false)
      setFailedTest(true)
      setMessage({ ok: false, text: r.message })
      return
    }
    const unread = t.mSavedUnread(r.unread)
    if (r.smtp === 'failed') await save(`${unread} ${t.mSmtpFailed(r.smtpError ?? '')}`)
    else await save(r.smtp === 'none' ? `${unread} ${t.mSmtpNone}` : `${unread} ${t.mSmtpOk}`)
  }

  return (
    <Modal title={existing ? t.mTitleEdit : t.mTitleAdd} onClose={() => onDone()}>
      <label className="mishu-field">{t.sAddress}
        <input type="email" value={account.address ?? ''} autoComplete="off" autoFocus={!existing} onChange={e => setAddress(e.target.value)} />
      </label>
      <label className="mishu-field">{t.sProvider}
        <select value={account.preset} onChange={(e) => { setPicked(true); set({ preset: e.target.value }) }}>
          {view.presets.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
      </label>
      {/* After a failed test the steps light up: that is where the fix is. */}
      <div className={`mishu-steps${preset.supported ? '' : ' mishu-danger'}${failedTest ? ' attention' : ''}`}>
        {preset.steps.length === 0 ? preset.howTo : (
          <ol>
            {preset.steps.map((step, i) => (
              <li key={i}>
                {step.text}
                {step.link === undefined ? null : <> <button type="button" className="mishu-btn" onClick={() => window.open(step.link!.url, '_blank', 'noopener')}>{step.link.label}</button></>}
              </li>
            ))}
          </ol>
        )}
        {preset.supported ? (
          <div className="mishu-steps-help">
            {t.mStepsHelp}
            <AskAI topic={{ kind: 'mail-setup', preset: preset.id }} lang={lang} locale={locale} openChat={openChat} compact />
          </div>
        ) : null}
      </div>
      <label className="mishu-field">{t.sPassword}
        <input type="password" value={password} autoComplete="new-password" placeholder={existing && view.secrets.available ? t.sPasswordKeep : ''} onChange={(e) => { setPassword(e.target.value); setMessage(undefined); setFailedTest(false) }} />
      </label>
      {lengthOff ? <p className="mishu-hint mishu-warn">{t.mLength(preset.label, preset.passwordLength!, typed.length)}</p> : null}
      {view.secrets.available ? null : <p className="mishu-hint mishu-warn">{t.sPasswordTestOnly}</p>}
      {custom ? (
        <div className="mishu-row">
          <label className="mishu-field">{t.sHost}<input value={account.host ?? ''} placeholder="imap.example.com" onChange={e => set({ host: e.target.value })} /></label>
          <label className="mishu-field">{t.sPort}<input type="number" value={account.port ?? 993} onChange={e => set({ port: Number(e.target.value) })} /></label>
        </div>
      ) : null}
      {custom ? (
        <div className="mishu-row">
          <label className="mishu-field">{t.sSmtp}<input value={account.smtpHost ?? ''} placeholder="smtp.example.com" onChange={e => set({ smtpHost: e.target.value })} /></label>
          <label className="mishu-field">{t.sPort}<input type="number" value={account.smtpPort ?? 465} onChange={e => set({ smtpPort: Number(e.target.value) })} /></label>
        </div>
      ) : (
        <p className="mishu-hint">{t.sSmtp}：{preset.smtp.host === '' ? t.mSmtpNone : `${preset.smtp.host}:${preset.smtp.port}`}</p>
      )}
      <details className="mishu-more">
        <summary>{t.mMore}</summary>
        <div className="mishu-row">
          <label className="mishu-field">{t.sLabel}<input value={account.label ?? ''} placeholder={account.address ?? ''} onChange={e => set({ label: e.target.value })} /></label>
          <label className="mishu-field">{t.sUser}<input value={account.user ?? ''} placeholder={account.address ?? ''} autoComplete="off" onChange={e => set({ user: e.target.value })} /></label>
        </div>
        <div className="mishu-row">
          <label className="mishu-field">{t.sSince}<input type="number" min={1} max={90} value={account.sinceDays ?? 14} onChange={e => set({ sinceDays: Number(e.target.value) })} /></label>
          <label className="mishu-check"><input type="checkbox" checked={account.enabled !== false} onChange={e => set({ enabled: e.target.checked })} />{t.sEnabled}</label>
        </div>
      </details>
      {message === undefined ? null : (
        <div className={`mishu-preview ${message.ok ? '' : 'mishu-danger'}`}>
          {message.text}
          {message.ok || !preset.supported ? null : <AskAI topic={{ kind: 'mail-setup', preset: preset.id, error: message.text }} lang={lang} locale={locale} openChat={openChat} compact />}
        </div>
      )}
      <div className="mishu-actions">
        <button type="button" className="mishu-btn primary" disabled={busy || !preset.supported || (account.address ?? '') === ''} onClick={() => { void testAndSave() }}>{busy ? t.sTesting : t.mTestSave}</button>
        {failedTest ? <button type="button" className="mishu-btn mishu-btn-quiet" disabled={busy} onClick={() => { setBusy(true); void save() }}>{t.mSaveAnyway}</button> : null}
        <button type="button" className="mishu-btn" onClick={() => onDone()}>{t.sCancel}</button>
      </div>
    </Modal>
  )
}

/** One watched address: what it is, how often it is read, and what it last found. */
function WatchRow({ watch, lang, locale, openChat, onEdit, onView }: {
  watch: WatchView; lang: UiLang; locale: () => string; openChat: OpenChat; onEdit: () => void
  onView: (result: { ok: true; view: SettingsView } | { ok: false; message: string }) => void
}) {
  const t = TEXT[lang]
  const [busy, setBusy] = useState(false)
  const failed = watch.report?.error !== undefined
  return (
    <Fold id={`watch-${watch.id}`} title={`${watch.label}${watch.enabled ? '' : ` (${t.wDisabled})`}`}>
      <div className="mishu-card-meta">{watch.url} · {t.wEveryUnit(watch.intervalMinutes)}</div>
      <div className="mishu-card-meta">{watch.summary}</div>
      <div className={`mishu-card-note ${failed ? 'mishu-danger' : ''}`}>
        {watch.status}
        {failed ? <AskAI topic={{ kind: 'watch-error', watchId: watch.id }} lang={lang} locale={locale} openChat={openChat} compact /> : null}
      </div>
      <div className="mishu-actions">
        <button type="button" className="mishu-btn" disabled={busy} onClick={() => { setBusy(true); void settingsApi.syncWatch(locale(), watch.id).then((r) => { setBusy(false); onView(r) }) }}>{busy ? t.wTesting : t.wCheckNow}</button>
        <button type="button" className="mishu-btn" onClick={onEdit}>{t.sEdit}</button>
        <button type="button" className="mishu-btn mishu-btn-quiet" onClick={() => {
          if (window.confirm(t.wDeleteConfirm)) void settingsApi.deleteWatch(locale(), watch.id).then(onView)
        }}>{t.sDelete}</button>
      </div>
    </Fold>
  )
}

/**
 * Add or edit a watch. "Read it once" is the important button: a feed, a page
 * and a login wall look the same until you try, and the answer says which.
 */
function WatchDialog({ draft, lang, locale, openChat, onDone }: {
  draft: WatchDraft; lang: UiLang; locale: () => string; openChat: OpenChat
  onDone: (view?: SettingsView, note?: string) => void
}) {
  const t = TEXT[lang]
  const existing = draft.id !== undefined
  const [watch, setWatch] = useState<WatchDraft>(draft)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | undefined>()
  const [tested, setTested] = useState<WatchTest | undefined>()
  const [busy, setBusy] = useState(false)
  const set = (patch: Partial<WatchDraft>) => { setWatch({ ...watch, ...patch }); setMessage(undefined); setTested(undefined) }

  const save = async (thenCheck = false) => {
    setBusy(true)
    const r = await settingsApi.saveWatch(locale(), watch)
    if (!r.ok) { setBusy(false); setMessage({ ok: false, text: r.message }); return }
    // "Save and look once": the check's own answer is the one to show, so the
    // row says what was found rather than "not checked yet".
    let view = r.view
    if (thenCheck) {
      const checked = await settingsApi.syncWatch(locale(), r.id)
      if (checked.ok) view = checked.view
    }
    setBusy(false)
    onDone(view, t.sSaved)
  }
  const test = async () => {
    setBusy(true)
    setMessage({ ok: true, text: t.wTesting })
    const r = await settingsApi.testWatch(locale(), watch)
    setBusy(false)
    if (!r.ok) { setMessage({ ok: false, text: r.message }); return }
    setTested(r)
    const hit = r.keywordHit === undefined ? undefined : r.keyword
    setMessage({
      ok: true,
      text: r.keywordHit === false && hit !== undefined
        ? `${t.wTestOk(r.items, r.title)} ${t.wTestNoHit(hit)}`
        : r.keywordHit === true && hit !== undefined ? `${t.wTestOk(r.items, r.title)} ${t.wTestHit(hit)}` : t.wTestOk(r.items, r.title),
    })
  }

  return (
    <Modal title={existing ? t.wTitleEdit : t.wTitleAdd} onClose={() => onDone()}>
      <label className="mishu-field">{t.wUrl}
        <input value={watch.url} autoComplete="off" autoFocus={!existing} placeholder="https://example.com/news.xml" onChange={e => set({ url: e.target.value })} />
      </label>
      <p className="mishu-hint">{t.wUrlHint}</p>
      <label className="mishu-field">{t.wLabel}
        <input value={watch.label} placeholder={hostOf(watch.url)} onChange={e => set({ label: e.target.value })} />
      </label>
      <label className="mishu-field">{t.wKeywords}
        <input value={watch.keywords} placeholder={lang === 'zh' ? '上新, 补丁, 面试' : 'release, patch, interview'} onChange={e => set({ keywords: e.target.value })} />
      </label>
      <p className="mishu-hint">{t.wKeywordsHint}</p>
      <div className="mishu-row">
        <label className="mishu-field">{t.wEvery}
          <input type="number" min={15} max={1440} step={15} value={watch.intervalMinutes} onChange={e => set({ intervalMinutes: Number(e.target.value) })} />
        </label>
        <label className="mishu-check"><input type="checkbox" checked={watch.enabled} onChange={e => set({ enabled: e.target.checked })} />{t.sEnabled}</label>
      </div>
      {tested === undefined ? null : tested.excerpt === '' ? null : (
        <div className="mishu-preview">{tested.excerpt}</div>
      )}
      {message === undefined ? null : (
        <div className={`mishu-preview ${message.ok ? '' : 'mishu-danger'}`}>
          {message.text}
          {message.ok ? null : <AskAI topic={{ kind: 'watch-setup' }} lang={lang} locale={locale} openChat={openChat} compact />}
        </div>
      )}
      <div className="mishu-actions">
        <button type="button" className="mishu-btn" disabled={busy || watch.url.trim() === ''} onClick={() => { void test() }}>{t.wTest}</button>
        <button type="button" className="mishu-btn primary" disabled={busy || watch.url.trim() === ''} onClick={() => { void save(true) }}>{busy ? t.wTesting : t.wSaveAndCheck}</button>
        <button type="button" className="mishu-btn" onClick={() => onDone()}>{t.sCancel}</button>
      </div>
      {existing ? null : <p className="mishu-hint">{t.wAskSetup} <AskAI topic={{ kind: 'watch-setup' }} lang={lang} locale={locale} openChat={openChat} compact /></p>}
    </Modal>
  )
}

/** The host of an address, as a placeholder name while you type one. */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

/** Minutes offered for how often to look at your repos. */
const FEEDBACK_INTERVALS = [2, 3, 5, 10, 15, 30, 60]

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/**
 * Feedback on your repos: new issues, PRs from others, Discussions and
 * replies that wait on you. Switches save at once; the ticked repos and
 * the teammates are saved with the button. The repo list is read from
 * GitHub when the section opens, not on every page load.
 */
function FeedbackSection({ view, lang, locale, take }: {
  view: SettingsView; lang: UiLang; locale: () => string
  take: (result: { ok: true; view: SettingsView } | { ok: false; message: string }, saved?: string) => void
}) {
  const t = TEXT[lang]
  const f = view.feedback
  const savedKey = f.settings.repos.join('\n')
  const teamText = f.settings.team.join(' ')
  const [picked, setPicked] = useState<string[]>(f.settings.repos)
  const [team, setTeam] = useState(teamText)
  const [choices, setChoices] = useState<FeedbackRepoChoice[] | undefined>()
  const [listError, setListError] = useState<string | undefined>()
  const [loading, setLoading] = useState(false)
  const [filter, setFilter] = useState('')
  const [busy, setBusy] = useState(false)
  // What the host keeps wins: after a save (or another tab's), show its version.
  useEffect(() => { setPicked(savedKey === '' ? [] : savedKey.split('\n')) }, [savedKey])
  useEffect(() => { setTeam(teamText) }, [teamText])

  const githubOff = !view.settings.githubEnabled
  const on = f.settings.enabled && !githubOff
  const loadChoices = async () => {
    setLoading(true)
    setListError(undefined)
    const r = await settingsApi.feedbackRepos(locale())
    setLoading(false)
    if (r.ok) setChoices(r.repos)
    else setListError(r.message)
  }
  useEffect(() => { if (on && choices === undefined) void loadChoices() }, [on])

  const save = async (patch: Partial<Omit<FeedbackSettingsView, 'repos' | 'team'>> & { repos?: string[]; team?: string }) =>
    take(await settingsApi.saveFeedback(locale(), patch), t.sSaved)
  const intervals = [...new Set([...FEEDBACK_INTERVALS, f.settings.intervalMinutes])]
    .filter(m => m >= f.minInterval && m <= f.maxInterval).sort((a, b) => a - b)
  const isPicked = (name: string) => picked.some(p => same(p, name))
  const toggle = (name: string) => setPicked(list => (list.some(p => same(p, name)) ? list.filter(p => !same(p, name)) : [...list, name]))
  const full = picked.length >= f.maxRepos
  const dirty = picked.join('\n') !== savedKey || team !== teamText
  const needle = filter.trim().toLowerCase()
  const rows = (choices ?? []).filter(r => needle === '' || r.fullName.toLowerCase().includes(needle))

  return (
    <>
      <h4 className="mishu-subhead">{t.fbTitle}</h4>
      <Hint text={t.fbHint} more={t.fbHintMore} label={t.hintMore} />
      <label className="mishu-check">
        <input type="checkbox" checked={on} disabled={githubOff} onChange={e => { void save({ enabled: e.target.checked }) }} />{t.fbOn}
      </label>
      {githubOff ? <p className="mishu-hint">{t.fbNeedsGithub}</p> : null}
      {on ? (
        <>
          <div className="mishu-field">{t.fbRepos}</div>
          <p className="mishu-hint">{t.fbReposHint(f.maxRepos)}</p>
          {listError === undefined ? null : <div className="mishu-error">{t.failed}{listError}</div>}
          {choices === undefined ? (loading ? <p className="mishu-empty">{t.fbReposLoading}</p> : null) : (
            <>
              {choices.length > 8 ? (
                <label className="mishu-field">
                  <input value={filter} autoComplete="off" spellCheck={false} placeholder={t.fbReposFilter} onChange={e => setFilter(e.target.value)} />
                </label>
              ) : null}
              <div className="mishu-repo-list">
                {rows.length === 0 ? <p className="mishu-empty">{t.fbReposEmpty}</p> : rows.map((r) => {
                  const checked = isPicked(r.fullName)
                  const quiet = r.archived || r.fork || (!r.issues && !r.discussions)
                  return (
                    <label key={r.fullName} className={`mishu-repo-row${quiet && !checked ? ' off' : ''}`}>
                      <input type="checkbox" checked={checked} disabled={!checked && full} onChange={() => toggle(r.fullName)} />
                      <span className="mishu-repo-name">{r.fullName}</span>
                      {r.missing ? <span className="mishu-badge mishu-danger">{t.fbMissing}</span> : null}
                      {r.private ? <span className="mishu-badge">{t.fbPrivate}</span> : null}
                      {r.fork ? <span className="mishu-badge">{t.fbFork}</span> : null}
                      {r.archived ? <span className="mishu-badge">{t.fbArchived}</span> : null}
                      {!r.missing && r.discussions ? <span className="mishu-badge">{t.fbHasDiscussions}</span> : null}
                      {!r.missing && !r.issues && !r.discussions ? <span className="mishu-badge">{t.fbNothingToRead}</span> : null}
                    </label>
                  )
                })}
              </div>
            </>
          )}
          <p className="mishu-hint">{picked.length === 0 ? t.fbReposNone : t.fbReposCount(picked.length, f.maxRepos)}</p>

          <div className="mishu-row">
            <label className="mishu-field">{t.fbEvery}
              <select value={f.settings.intervalMinutes} onChange={e => { void save({ intervalMinutes: Number(e.target.value) }) }}>
                {intervals.map(m => <option key={m} value={m}>{t.fbEveryUnit(m)}</option>)}
              </select>
            </label>
            <label className="mishu-check"><input type="checkbox" checked={f.settings.pulls} onChange={e => { void save({ pulls: e.target.checked }) }} />{t.fbPulls}</label>
          </div>
          <label className="mishu-check"><input type="checkbox" checked={f.settings.discussions} onChange={e => { void save({ discussions: e.target.checked }) }} />{t.fbDiscussions}</label>
          <label className="mishu-field">{t.fbTeam}
            <input value={team} autoComplete="off" spellCheck={false} placeholder={t.fbTeamPlaceholder} onChange={e => setTeam(e.target.value)} />
          </label>
          <div className="mishu-actions">
            <button type="button" className="mishu-btn primary" disabled={!dirty} onClick={() => { void save({ repos: picked, team }) }}>{t.sSave}</button>
            <button type="button" className="mishu-btn" disabled={loading} onClick={() => { void loadChoices() }}>{t.fbReposRefresh}</button>
            <button type="button" className="mishu-btn" disabled={busy || picked.length === 0 || dirty} onClick={() => {
              setBusy(true)
              void settingsApi.syncFeedback(locale()).then((r) => { setBusy(false); take(r) })
            }}>{busy ? t.fbChecking : t.fbCheckNow}</button>
          </div>
          <div className="mishu-row-explain">
            <span className="mishu-row-label">{t.fbStatus}</span>
            <span className={f.last?.error === undefined && f.errors.length === 0 ? '' : 'mishu-danger'}>{f.status}</span>
          </div>
          {f.login === null ? null : <p className="mishu-hint">{t.fbYou(f.login)}</p>}
          <Hint text={t.fbReach} more={t.fbReachMore} label={t.hintMore} />
        </>
      ) : null}
    </>
  )
}

/** One line to read; the full explanation folded underneath for whoever wants it. */
function Hint({ text, more, label }: { text: string; more: string; label: string }) {
  return (
    <div className="mishu-hint">{text} <details className="mishu-hint-more"><summary>{label}</summary>{more}</details></div>
  )
}
