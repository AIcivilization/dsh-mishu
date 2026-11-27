/**
 * 随手贴：中央快速输入，下面用轻量卡片浏览；点卡片后在大卡片弹层里查看和编辑。
 * 相似便签只提示、不合并；保存只提交真正改过的字段，避免把自动分类锁成手动分类。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { NOTES_TEXT, NOTE_CATEGORY_KEYS } from './notes-text.ts'
import { settingsApi } from './api.ts'
import type { UiLang } from './text.ts'
import { computeStreak, dayKey, toneOf } from './noteWall.ts'

// ── 与 Host 的契约 ──────────────────────────────────────────

export type CategorySource = 'rule' | 'model' | 'user'
export type NoteAiState = 'pending' | 'running' | 'done' | 'failed' | 'skipped'
export type NoteStatus = 'live' | 'archived' | 'deleted'

/** Host 已经算好的一句话时间（「刚刚」「3 天前」），这一页不自己算时钟。 */
export interface NoteView {
  id: string
  rev: number
  text: string
  title: string
  category: string
  categorySource: CategorySource
  tags: string[]
  aiState: NoteAiState
  aiBadge: boolean
  aiStale: boolean
  aiPoints: string[]
  aiTodos: string[]
  aiDueHint: string | null
  dueDay: string | null
  seriesId: number | null
  status: NoteStatus
  createdAt: number
  updatedAt: number
  when: string
  sends: Array<{ at: number; target: string }>
}

interface Counts { live: number; archived: number; deleted: number }
interface Related { id: string; title: string; score: number }
interface Edit { id: string; text: string; category: string; tags: string }

type Reply<T> = ({ ok: true } & T) | { ok: false; message: string }

/**
 * 和 api.ts 里那个一模一样：走 DSH 自己那路已认证的 /api，失败一律变成
 * `{ ok:false, message }`，这样每个调用点都只需要处理一种形状。
 */
async function post<T>(path: string, body: Record<string, unknown>): Promise<Reply<T>> {
  try {
    const res = await fetch(new URL(`/api/dsh-mishu${path}`, document.baseURI), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const value = await res.json().catch(() => null) as Reply<T> | null
    if (value === null) return { ok: false, message: `HTTP ${res.status}` }
    return value
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

/** 没有对话服务时的兜底；浏览器不给剪贴板权限就返回 false，由调用方说清楚。 */
async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

// ── 常量与小工具 ────────────────────────────────────────────

const VIEWS = ['live', 'archived', 'deleted'] as const
type ViewId = typeof VIEWS[number]

/** 三档视图各自对应便签的哪种状态，切换档位、判断便签是否还留在这档都靠它。 */
const STATUS_OF: Record<ViewId, NoteStatus> = { live: 'live', archived: 'archived', deleted: 'deleted' }

const REPEATS = ['none', 'weekly', 'monthly', 'yearly'] as const
type Repeat = typeof REPEATS[number]

/** 服务端认的六个类别（键在 notes-text.ts 里，因为它们是数据不是文案）。 */
const CATEGORIES = NOTE_CATEGORY_KEYS
const CATEGORY_LIST = 'mishu-note-categories'

const MUTED = 'var(--desk-ink2, GrayText)'
const FAINT = 'var(--desk-ink3, GrayText)'
const DANGER = 'var(--dsw-alias-state-error-primary, #d14343)'

const FIELD: CSSProperties = {
  font: 'inherit',
  fontSize: 12,
  color: 'var(--desk-ink, CanvasText)',
  background: 'var(--dsw-alias-bg-layer-2, rgba(127,127,127,.10))',
  border: '1px solid var(--desk-line, rgba(127,127,127,.3))',
  borderRadius: 8,
  padding: '5px 8px',
  width: '100%',
  boxSizing: 'border-box',
  resize: 'vertical',
}
const TAG: CSSProperties = {
  fontSize: 11,
  lineHeight: 1.7,
  color: MUTED,
  border: '1px solid var(--desk-line, rgba(127,127,127,.3))',
  borderRadius: 999,
  padding: '0 7px',
  whiteSpace: 'nowrap',
}
const ROW: CSSProperties = { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }

/** 投递时间按浏览器语言格式化；Host 的 `when` 只描述便签本身。 */
function stamp(at: number, locale: string): string {
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString(locale, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

/** 逗号分隔的标签，中英文逗号、顿号都算。 */
function splitTags(value: string): string[] {
  return value.split(/[,，、]/).map(item => item.trim()).filter(item => item !== '')
}

function editOf(note: NoteView): Edit {
  return { id: note.id, text: note.text, category: note.category, tags: note.tags.join(', ') }
}

/**
 * 卡片上那一行字：Host 给的 title，空的话退到正文第一行，再空就明说没有标题。
 * Host 那边的 title 大多已经这么兜过了，这里再兜一层是为了标题被清空之后
 * 卡片不会变成一片空白。
 */
function headingOf(note: NoteView, fallback: string): string {
  if (note.title.trim() !== '') return note.title
  const line = note.text.split(/\r?\n/).find(item => item.trim() !== '')
  return line === undefined ? fallback : line.trim()
}

const sameSet = (a: string[], b: string[]): boolean =>
  a.length === b.length && a.every((id, index) => id === b[index])

// ── 页面 ────────────────────────────────────────────────────

export function MishuNotes({ lang, locale, openChat }: {
  lang: UiLang
  locale: () => string
  /** 没有对话服务时 Board 不给这个函数：那时 +AI 退到剪贴板。 */
  openChat?: (prompt: string) => boolean
}) {
  const t = NOTES_TEXT[lang]

  const [view, setView] = useState<ViewId>('live')
  const [notes, setNotes] = useState<NoteView[]>([])
  const [counts, setCounts] = useState<Counts | undefined>()
  const [found, setFound] = useState<NoteView[] | undefined>()
  const [query, setQuery] = useState('')
  const [openId, setOpenId] = useState<string | undefined>()
  const [edit, setEdit] = useState<Edit | undefined>()
  const [related, setRelated] = useState<Related[]>([])
  const [remindOpen, setRemindOpen] = useState(false)
  const [duePick, setDuePick] = useState('')
  const [repeat, setRepeat] = useState<Repeat>('none')
  const [draft, setDraft] = useState('')
  const [organize, setOrganize] = useState(false)
  // 设置页里的总开关。关着时这个勾选框不该能勾：勾了也会被 Host 静默跳过，
  // 用户只会以为 AI 坏了。所以关着时禁用，并把原因写在旁边。
  const [organiseAllowed, setOrganiseAllowed] = useState(false)
  const [dup, setDup] = useState<{ id: string; title: string } | undefined>()
  const [dueSeen, setDueSeen] = useState<{ day: string; label: string } | undefined>()
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | undefined>()
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [acting, setActing] = useState<string | undefined>()
  const [detailError, setDetailError] = useState<string | undefined>()
  const [saveFailed, setSaveFailed] = useState(false)

  // 异步回来的详情要知道用户是不是已经换了别的便签。
  const detailRef = useRef<string | undefined>(undefined)
  // 上一次由服务端填进编辑框的那份原文：和它对不上，说明用户已经动过手了。
  const seeded = useRef<{ id: string; text: string } | undefined>(undefined)

  // 「记住后让 AI 整理」是异步的：Host 先存下、再排队列。这里跟着看几眼，
  // 等它落定就停；便签换掉了、页面走了也停，免得留一串没人要的定时器。
  const followTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const sayTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const stopFollow = () => {
    if (followTimer.current !== undefined) clearTimeout(followTimer.current)
    followTimer.current = undefined
  }
  useEffect(() => () => { stopFollow(); if (sayTimer.current !== undefined) clearTimeout(sayTimer.current) }, [])

  /** 一句话的结果和一句错误不能同时在屏幕上：新的那个把旧的那个顶掉。 */
  const say = (text: string) => {
    setMsg({ text, bad: false })
    if (sayTimer.current !== undefined) clearTimeout(sayTimer.current)
    sayTimer.current = setTimeout(() => setMsg(undefined), 3600)
  }
  const fail = (message: string) => {
    setMsg({ text: message, bad: true })
    if (sayTimer.current !== undefined) clearTimeout(sayTimer.current)
    sayTimer.current = setTimeout(() => setMsg(undefined), 6000)
  }

  const categoryName = (key: string): string => t.categoryNames[key] ?? key
  const sourceName = (note: NoteView): string =>
    note.categorySource === 'user' ? t.categoryFromUser : note.categorySource === 'model' ? t.categoryFromModel : t.categoryFromRule

  // ── 读 ────────────────────────────────────────────────────

  const load = useCallback(async (mode: ViewId) => {
    setLoading(true)
    const scope = mode === 'archived' ? { archived: true } : mode === 'deleted' ? { trash: true } : { trash: false, archived: false }
    const result = await post<{ notes: NoteView[]; counts: Counts }>('/note-list', { lang, ...scope })
    setLoading(false)
    if (!result.ok) {
      fail(result.message)
      return
    }
    setNotes(result.notes)
    setCounts(result.counts)
  }, [lang])

  useEffect(() => { void load(view) }, [load, view])

  // 读一次设置：开关在别的页签里改，回到这一页时会重新读（lang 变了也读）。
  useEffect(() => {
    let live = true
    void (async () => {
      const result = await settingsApi.load(locale())
      if (!live || !result.ok) return
      const allowed = result.view.settings.notes.organise
      setOrganiseAllowed(allowed)
      // 关了就把勾去掉，否则界面上勾着、实际不整理。
      if (!allowed) setOrganize(false)
    })()
    return () => { live = false }
  }, [locale])

  /** 有词时只显示匹配结果：300ms 防抖，过期的回答按顺序丢掉。 */
  useEffect(() => {
    // 搜索不跨废纸篓（服务端就不返回已删的），所以在那一档里干脆不搜。
    const q = view === 'deleted' ? '' : query.trim()
    if (q === '') {
      setFound(undefined)
      return
    }
    let live = true
    const timer = setTimeout(() => {
      void (async () => {
        const result = await post<{ notes: NoteView[] }>('/note-search', { lang, q, limit: 50 })
        if (!live) return
        if (!result.ok) {
          fail(result.message)
          return
        }
        // 服务端一次搜的是所有没删的便签，而这一页是按档看的：只留下本档的。
        setFound(result.notes.filter(note => note.status === STATUS_OF[view]))
      })()
    }, 300)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [query, lang, view])

  /** 一条便签的新版本，同时更新列表、搜索结果和已打开的详情。 */
  const keep = (note: NoteView) => {
    setNotes(list => list.map(item => (item.id === note.id ? note : item)))
    setFound(list => list === undefined ? undefined : list.map(item => (item.id === note.id ? note : item)))
  }

  const follow = (id: string, rounds: number) => {
    stopFollow()
    if (rounds <= 0) return
    followTimer.current = setTimeout(() => {
      void (async () => {
        const result = await post<{ note: NoteView; related: Related[] }>('/note-get', { lang, id })
        if (!result.ok) return
        keep(result.note)
        if (result.note.aiState === 'pending' || result.note.aiState === 'running') follow(id, rounds - 1)
      })()
    }, 1500)
  }

  // ── 便签动作 ──────────────────────────────────────────────

  const loadDetail = async (id: string) => {
    setDetailError(undefined)
    const result = await post<{ note: NoteView; related: Related[] }>('/note-get', { lang, id })
    // 用户可能已经关了详情或点了别的便签：那样这个回答就没有意义了。
    if (detailRef.current !== id) return
    if (!result.ok) {
      setDetailError(result.message)
      return
    }
    setRelated(result.related)
    keep(result.note)
    // 这一次往返里用户可能已经开始打字了，那样就别用服务端的版本盖掉他的字；
    // 判据是「编辑框里还是点开时那份原文」。
    setEdit((current) => {
      const typed = current !== undefined && current.id === result.note.id && seeded.current !== undefined
        && current.text !== seeded.current.text
      if (typed) return current
      seeded.current = { id: result.note.id, text: result.note.text }
      return editOf(result.note)
    })
    // 人已经在挑提醒的日期了就别动那一行。
    if (!remindOpen) setDuePick(result.note.dueDay ?? '')
  }

  const closeDetail = () => {
    detailRef.current = undefined
    setOpenId(undefined)
    setEdit(undefined)
    setRelated([])
    setRemindOpen(false)
    setSaveFailed(false)
    setDetailError(undefined)
    seeded.current = undefined
  }

  // Esc 收起详情。挂在 window 上是因为焦点可能在任何输入框里 —— 手上正在打字的
  // 时候按 Esc，人想的是「关掉这个」，不是「取消这次输入」。
  useEffect(() => {
    if (openId === undefined) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeDetail()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openId])

  /** 点卡片：同一条就收起，别的就换过去。 */
  const pick = (note: NoteView) => {
    if (openId === note.id) {
      closeDetail()
      return
    }
    detailRef.current = note.id
    setOpenId(note.id)
    seeded.current = { id: note.id, text: note.text }
    setEdit(editOf(note))
    setRelated([])
    setDuePick(note.dueDay ?? '')
    setRemindOpen(false)
    setSaveFailed(false)
    void loadDetail(note.id)
  }

  const openRelated = (id: string) => {
    detailRef.current = id
    setOpenId(id)
    setEdit(undefined)
    setRelated([])
    void loadDetail(id)
  }

  const switchView = (next: ViewId) => {
    if (next === view) return
    setView(next)
    // 先清空再读，避免切档时短暂显示上一档的便签。
    setNotes([])
    setLoading(true)
    closeDetail()
    setQuery('')
    setFound(undefined)
  }

  const capture = async () => {
    const text = draft.trim()
    if (text === '') {
      fail(t.captureEmpty)
      return
    }
    setBusy(true)
    const result = await post<{
      note: NoteView
      duplicate: { id: string; title: string; score: number } | null
      due: { day: string; label: string } | null
    }>('/note-capture', { lang, text, organize })
    setBusy(false)
    if (!result.ok) {
      fail(result.message)
      return
    }
    say(t.captured(headingOf(result.note, t.noTitle)))
    setDraft('')
    setDup(result.duplicate ?? undefined)
    setDueSeen(result.due ?? undefined)
    setQuery('')
    setFound(undefined)
    if (view === 'live') {
      setNotes(list => [result.note, ...list])
      setCounts(current => (current === undefined ? current : { ...current, live: current.live + 1 }))
    } else {
      // 在归档或废纸篓里记的便签也一定是活的：换到「便签」这一档。
      setNotes([result.note])
      setLoading(true)
      setView('live')
    }
    if (result.note.aiState === 'pending' || result.note.aiState === 'running') follow(result.note.id, 20)
  }

  const save = async (note: NoteView) => {
    if (edit === undefined) return
    const category = edit.category.trim()
    setActing('save')
    const result = await post<{ note: NoteView }>('/note-update', {
      lang,
      id: note.id,
      // 带上你看到的那一版：别处改过了就该被拒绝，而不是把别人的改动盖掉。
      rev: note.rev,
      text: edit.text,
      // 类别原样发回去会把它标成「你手选的」，之后 AI 再也改不动，所以只发真的改过的。
      ...category !== '' && category !== note.category ? { category } : {},
      tags: splitTags(edit.tags),
    })
    setActing(undefined)
    if (!result.ok) {
      fail(result.message)
      setSaveFailed(true)
      return
    }
    keep(result.note)
    // 存进去的这份就是新的「原文」：之后详情再回来，基线也对得上。
    seeded.current = { id: result.note.id, text: result.note.text }
    setEdit(editOf(result.note))
    setSaveFailed(false)
    say(t.saved)
  }

  const organizeNow = async (note: NoteView) => {
    setActing('organize')
    const result = await post<{ note: NoteView }>('/note-organize', { lang, id: note.id })
    setActing(undefined)
    if (!result.ok) {
      // 这台 Host 没接模型时服务端就是这么说的，原话照给。
      fail(result.message)
      return
    }
    keep(result.note)
    say(t.organized)
  }

  const toSeries = async (note: NoteView, due: string, every: Repeat) => {
    setActing('remind')
    const result = await post<{ note: NoteView; seriesId: number; title: string }>('/note-to-series', {
      lang,
      id: note.id,
      ...due === '' ? {} : { due },
      repeat: every,
    })
    setActing(undefined)
    if (!result.ok) {
      fail(result.message)
      return
    }
    keep(result.note)
    setRemindOpen(false)
    say(t.reminderSet(result.title))
  }

  const toChat = async (note: NoteView) => {
    setActing('chat')
    const rendered = await post<{ text: string }>('/note-render', { lang, id: note.id })
    if (!rendered.ok) {
      setActing(undefined)
      fail(rendered.message)
      return
    }
    const text = rendered.text
    const opened = openChat === undefined ? false : openChat(text)
    const target: 'new-chat' | 'clipboard' = opened ? 'new-chat' : 'clipboard'
    if (!opened && !(await copy(text))) {
      setActing(undefined)
      fail(t.copyFailed)
      return
    }
    const recorded = await post<{ note: NoteView }>('/note-record', { lang, id: note.id, target, text })
    setActing(undefined)
    if (!recorded.ok) {
      fail(recorded.message)
      return
    }
    keep(recorded.note)
    say(opened ? t.chatOpened : t.chatCopied)
  }

  const changeStatus = async (note: NoteView, status: NoteStatus) => {
    setActing(status)
    const result = await post<{ note: NoteView; counts?: Counts }>('/note-status', { lang, id: note.id, status })
    setActing(undefined)
    if (!result.ok) {
      fail(result.message)
      return
    }
    say(status === 'live' ? t.restored : status === 'archived' ? t.archived : t.deleted)
    setQuery('')
    setFound(undefined)
    // 改过状态后便签会离开当前档，详情也就没有对象了。
    if (status !== STATUS_OF[view]) closeDetail()
    void load(view)
  }

  const purgeNow = async (note: NoteView) => {
    if (!window.confirm(t.purgeConfirm)) return
    setActing('purge')
    const result = await post<{ counts?: Counts }>('/note-purge', { lang, id: note.id })
    setActing(undefined)
    if (!result.ok) {
      fail(result.message)
      return
    }
    say(t.purged)
    closeDetail()
    void load(view)
  }

  // ── 渲染 ──────────────────────────────────────────────────

  const shown = found ?? notes
  const openNote = openId === undefined ? undefined : shown.find(note => note.id === openId) ?? notes.find(note => note.id === openId)

  /** 连续记录几天：便签自带 createdAt，数一份日历就够，不用问 Host。 */
  const streak = useMemo(() => {
    const days = new Set(notes.map(note => dayKey(note.createdAt)))
    return computeStreak(days)
  }, [notes])

  const recentDays = useMemo(() => {
    const days = new Set(notes.map(note => dayKey(note.createdAt)))
    const today = Date.now()
    const out: Array<{ key: string; on: boolean }> = []
    for (let back = 9; back >= 0; back -= 1) {
      const at = today - back * 86_400_000
      const key = dayKey(at)
      out.push({ key, on: days.has(key) })
    }
    return out
  }, [notes])

  const today = dayKey(Date.now())
  const captureDate = new Intl.DateTimeFormat(lang === 'zh' ? 'zh-CN' : 'en-US', { dateStyle: 'long' }).format(new Date())
  const emptyText = (): string => found !== undefined
    ? t.searchEmpty(query.trim())
    : view === 'live' ? t.emptyLive : view === 'archived' ? t.emptyArchived : t.emptyTrash

  /** A compact preview; click opens the full note in the large card dialog. */
  const tile = (note: NoteView, index: number) => {
    const active = openId === note.id
    const title = headingOf(note, t.noTitle)
    const preview = note.text.trim() === title.trim() ? '' : note.text.trim()
    return (
      <button
        key={note.id}
        type="button"
        className={`mishu-desk-tile tone-${toneOf(note.category)}`}
        data-tile={note.id}
        data-open={active ? '1' : undefined}
        style={{ ['--i' as string]: String(index) }}
        title={`${categoryName(note.category)} · ${title}`}
        aria-label={title}
        onClick={() => {
          pick(note)
        }}
      >
        <span className="mishu-desk-tile-meta">
          <span className="mishu-desk-tile-cat">{categoryName(note.category)}</span>
          <span className="mishu-desk-tile-when">{note.when}</span>
        </span>
        <span className="mishu-desk-tile-name">{title}</span>
        {preview === '' ? null : <span className="mishu-desk-tile-preview">{preview}</span>}
        {note.dueDay === null ? null : <span className="mishu-desk-tile-due">{t.dueOn(note.dueDay)}</span>}
      </button>
    )
  }

  return (
    <div className="mishu-desk" data-mishu-notes="">
      <div
        className="mishu-desk-stage"
        role="presentation"
      >
        <main className="mishu-desk-content">
          <div className="mishu-desk-hub" data-hub="1">
            <div className="mishu-desk-hub-in">
              <div className="mishu-desk-hub-line">
                <span className="mishu-desk-hub-day">
                  {captureDate}{streak > 0 ? ` · ${t.streakDays(streak)}` : ''}
                </span>
                <span className="mishu-desk-stamps" aria-hidden="true">
                  {recentDays.map(day => (
                    <i
                      key={day.key}
                      className={`mishu-desk-stamp${day.on ? ' on' : ''}${day.key === today ? ' now' : ''}`}
                      title={day.key}
                    />
                  ))}
                </span>
              </div>
              <textarea
                className="mishu-desk-input"
                rows={3}
                value={draft}
                placeholder={t.capturePlaceholder}
                aria-label={t.capturePlaceholder}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault()
                    void capture()
                  }
                }}
              />
              <div className="mishu-desk-hub-row">
                <button
                  type="button"
                  className="mishu-btn primary"
                  disabled={busy}
                  onClick={() => { void capture() }}
                >
                  {t.captureSave}
                </button>
                <label className="mishu-desk-check" data-off={organiseAllowed ? '0' : '1'} title={organiseAllowed ? undefined : t.captureOrganizeOff}>
                  <input
                    type="checkbox"
                    checked={organize}
                    disabled={!organiseAllowed}
                    onChange={(event) => setOrganize(event.target.checked)}
                  />
                  {t.captureOrganize}
                </label>
                <span className="mishu-desk-note" style={{ marginLeft: 'auto' }}>{t.captureHint}</span>
              </div>
              {dup === undefined ? null : (
                <div className="mishu-desk-note">
                  {t.duplicateHint(dup.title)} {t.duplicateNote}
                  <button type="button" className="mishu-btn mishu-btn-quiet" style={{ marginLeft: 6 }} onClick={() => setDup(undefined)}>{t.dismiss}</button>
                </div>
              )}
              {dueSeen === undefined ? null : (
                <div className="mishu-desk-note">
                  {t.dueSeen(dueSeen.day, dueSeen.label)}
                  <button type="button" className="mishu-btn mishu-btn-quiet" style={{ marginLeft: 6 }} onClick={() => setDueSeen(undefined)}>{t.dismiss}</button>
                </div>
              )}
            </div>
          </div>

          <section className="mishu-desk-index" data-index="1" aria-label={t.tabs[view]} aria-busy={loading}>
            <div className="mishu-desk-index-in">
              {shown.map((note, index) => tile(note, index))}
            </div>
            {shown.length === 0 && !loading ? <div className="mishu-desk-empty">{emptyText()}</div> : null}
            {loading ? <div className="mishu-desk-empty">{t.loading}</div> : null}
          </section>
        </main>

        {/* 顶部：状态筛选和搜索。 */}
        <div className="mishu-desk-top">
          <div className="mishu-desk-tabs mishu-desk-glass" role="tablist" onPointerDown={(event) => event.stopPropagation()}>
            {VIEWS.map(id => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={view === id}
                className={view === id ? 'active' : ''}
                onClick={() => switchView(id)}
              >
                {t.tabs[id]}
                {counts === undefined ? null : <span className="n">{counts[id]}</span>}
              </button>
            ))}
          </div>
          <div className="mishu-desk-find mishu-desk-glass" role="search" onPointerDown={(event) => event.stopPropagation()}>
            <input
              value={query}
              placeholder={t.searchPlaceholder}
              aria-label={t.searchPlaceholder}
              disabled={view === 'deleted'}
              onChange={(event) => setQuery(event.target.value)}
            />
            {query.trim() === ''
              ? null
              : <button type="button" className="mishu-btn mishu-btn-quiet" onClick={() => { setQuery(''); setFound(undefined) }}>{t.clearSearch}</button>}
            {found === undefined ? null : <span className="mishu-desk-note">{t.searchFound(found.length)}</span>}
            <button type="button" className="mishu-btn" disabled={loading} onClick={() => { void load(view) }}>{t.reload}</button>
          </div>
        </div>

        {msg === undefined ? null : (
          <div className={`mishu-desk-toast mishu-desk-glass${msg.bad ? ' bad' : ''}`} role="status">
            <span>{msg.bad ? `${t.failed}${msg.text}` : msg.text}</span>
            <button type="button" className="mishu-btn mishu-btn-quiet" onClick={() => setMsg(undefined)}>{t.dismiss}</button>
          </div>
        )}

        {openNote === undefined ? null : (
          <div className="mishu-desk-modal-backdrop" onClick={(event) => { if (event.target === event.currentTarget) closeDetail() }}>
          <section className={`mishu-desk-sheet mishu-desk-glass tone-${toneOf(openNote.category)}`} role="dialog" aria-modal="true" aria-labelledby="mishu-note-dialog-title" onClick={(event) => event.stopPropagation()}>
            <div className="mishu-desk-sheet-head">
              <div style={{ flex: '1 1 auto', minWidth: 0 }}>
                <h2 id="mishu-note-dialog-title">{headingOf(openNote, t.noTitle)}</h2>
                <div style={{ ...ROW, marginTop: 5 }}>
                  <span style={TAG} title={sourceName(openNote)}>{categoryName(openNote.category)}</span>
                  <span style={{ fontSize: 11, color: FAINT }}>{openNote.when}</span>
                  {openNote.aiBadge ? <span className="mishu-desk-ai" title={openNote.aiStale ? t.aiStaleTitle : t.aiBadgeTitle}>AI</span> : null}
                  {openNote.dueDay === null ? null : <span style={{ fontSize: 11, color: FAINT }}>{t.dueOn(openNote.dueDay)}</span>}
                </div>
              </div>
              <button type="button" className="mishu-btn mishu-btn-quiet" autoFocus onClick={closeDetail}>{t.close}</button>
            </div>

            <div className="mishu-desk-sheet-body">
              {detailError === undefined ? null : <div className="mishu-error">{t.failed}{detailError}</div>}

              {openNote.status === 'deleted' ? (
                <p style={{ margin: 0, fontSize: 12, whiteSpace: 'pre-wrap' }}>{openNote.text}</p>
              ) : (
                <>
                  <label className="mishu-field" style={{ margin: 0 }}>{t.editText}
                    <textarea
                      rows={6}
                      value={edit === undefined ? openNote.text : edit.text}
                      style={FIELD}
                      onChange={(event) => setEdit(current => (current === undefined ? current : { ...current, text: event.target.value }))}
                    />
                  </label>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    <label className="mishu-field" style={{ margin: 0 }}>{t.editCategory}
                      <input
                        list={CATEGORY_LIST}
                        value={edit === undefined ? openNote.category : edit.category}
                        style={FIELD}
                        onChange={(event) => setEdit(current => (current === undefined ? current : { ...current, category: event.target.value }))}
                      />
                    </label>
                    <label className="mishu-field" style={{ margin: 0 }}>{t.editTags}
                      <input
                        value={edit === undefined ? openNote.tags.join(', ') : edit.tags}
                        placeholder={t.tagsPlaceholder}
                        style={FIELD}
                        onChange={(event) => setEdit(current => (current === undefined ? current : { ...current, tags: event.target.value }))}
                      />
                    </label>
                  </div>
                  <datalist id={CATEGORY_LIST}>
                    {CATEGORIES.map(key => <option key={key} value={key} label={categoryName(key)} />)}
                  </datalist>
                  <div style={ROW}>
                    <button type="button" className="mishu-btn primary" disabled={acting !== undefined} onClick={() => { void save(openNote) }}>{t.save}</button>
                    <button
                      type="button"
                      className="mishu-btn mishu-btn-quiet"
                      disabled={acting !== undefined}
                      onClick={() => { seeded.current = { id: openNote.id, text: openNote.text }; setEdit(editOf(openNote)); setSaveFailed(false) }}
                    >
                      {t.resetEdit}
                    </button>
                    <button type="button" className="mishu-btn mishu-btn-quiet" disabled={acting !== undefined} onClick={() => { void loadDetail(openNote.id) }}>{t.refresh}</button>
                  </div>
                  {saveFailed ? <p className="mishu-hint" style={{ margin: 0 }}>{t.refreshHint}</p> : null}
                </>
              )}

              <div className="mishu-actions" style={{ marginTop: 2 }}>
                {openNote.status === 'deleted' ? (
                  <>
                    <button type="button" className="mishu-btn" disabled={acting !== undefined} onClick={() => { void changeStatus(openNote, 'live') }}>{t.restore}</button>
                    <button type="button" className="mishu-btn mishu-btn-quiet" style={{ color: DANGER }} disabled={acting !== undefined} onClick={() => { void purgeNow(openNote) }}>{t.purge}</button>
                  </>
                ) : (
                  <>
                    <button type="button" className="mishu-btn" disabled={acting !== undefined} onClick={() => { void organizeNow(openNote) }}>
                      {acting === 'organize' ? t.aiWorking : t.aiOrganize}
                    </button>
                    {openNote.seriesId !== null ? null : (
                      <button
                        type="button"
                        className="mishu-btn"
                        disabled={acting !== undefined}
                        onClick={() => { setDuePick(openNote.dueDay ?? ''); setRepeat('none'); setRemindOpen(true) }}
                      >
                        {t.remind}
                      </button>
                    )}
                    <button type="button" className="mishu-btn" disabled={acting !== undefined} onClick={() => { void toChat(openNote) }}>{t.toChat}</button>
                    {openNote.status === 'archived'
                      ? <button type="button" className="mishu-btn" disabled={acting !== undefined} onClick={() => { void changeStatus(openNote, 'live') }}>{t.restore}</button>
                      : <button type="button" className="mishu-btn" disabled={acting !== undefined} onClick={() => { void changeStatus(openNote, 'archived') }}>{t.archive}</button>}
                    <button type="button" className="mishu-btn mishu-btn-quiet" disabled={acting !== undefined} onClick={() => { void changeStatus(openNote, 'deleted') }}>{t.remove}</button>
                  </>
                )}
              </div>

              {/* 日期是猜出来的东西，所以只在人点「设为提醒」之后才出现。 */}
              {remindOpen && openNote.status !== 'deleted' ? (
                <div style={{ ...ROW, marginTop: 2 }}>
                  <label className="mishu-field" style={{ margin: 0, flex: '0 0 auto', minWidth: 140 }}>{t.remindPickDay}
                    <input type="date" value={duePick} style={FIELD} onChange={(event) => setDuePick(event.target.value)} />
                  </label>
                  <label className="mishu-field" style={{ margin: 0, flex: '0 0 auto', minWidth: 110 }}>{t.remindRepeat}
                    <select value={repeat} style={FIELD} onChange={(event) => setRepeat(event.target.value as Repeat)}>
                      {REPEATS.map(key => <option key={key} value={key}>{t.repeats[key] ?? key}</option>)}
                    </select>
                  </label>
                  <button type="button" className="mishu-btn primary" disabled={acting !== undefined || duePick === ''} onClick={() => { void toSeries(openNote, duePick, repeat) }}>{t.remind}</button>
                  <button type="button" className="mishu-btn mishu-btn-quiet" onClick={() => setRemindOpen(false)}>{t.cancel}</button>
                </div>
              ) : null}

              <div className="mishu-detail">
                {openNote.aiTodos.length === 0 ? null : (
                  <>
                    <div className="mishu-row-label">{t.aiTodos}</div>
                    <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12 }}>{openNote.aiTodos.map((todo, i) => <li key={`t-${i}`}>{todo}</li>)}</ul>
                  </>
                )}
                {openNote.aiDueHint === null ? null : (
                  <>
                    <div className="mishu-row-label">{t.aiDueHint}</div>
                    <div style={{ fontSize: 12 }}>{openNote.aiDueHint}</div>
                  </>
                )}
                {openNote.sends.length === 0 ? null : (
                  <>
                    <div className="mishu-row-label">{t.sends}</div>
                    <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: MUTED }}>
                      {openNote.sends.map((send, i) => (
                        <li key={`s-${i}`}>
                          <span style={{ color: FAINT, marginRight: 4 }}>{stamp(send.at, locale())}</span>
                          {t.sendTargets[send.target] ?? send.target}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                {related.length === 0 ? null : (
                  <>
                    <div className="mishu-row-label">{t.related}</div>
                    <div style={ROW}>
                      {related.map(hit => (
                        <button key={hit.id} type="button" className="mishu-btn mishu-btn-quiet" onClick={() => openRelated(hit.id)}>
                          {hit.title === '' ? hit.id : hit.title}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            </div>
          </section>
          </div>
        )}
      </div>
    </div>
  )
}
