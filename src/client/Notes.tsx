/**
 * 随手贴：中央快速输入；每记一条，输入框上方就多一张小卡片。小卡片只露标题，点它
 * 才把这一条贴成大卡片放到桌面上（输入框下方）。那一排小卡片像 Mac 的程序坞：一样大
 * 的竖牌排成一行，鼠标移上去，那一张原地放大一倍、露出更多标题，旁边几张也跟着微微鼓起。桌面上的大卡片按住顶部能随手拖着
 * 走、拖右下角能改大小，位置存在 Host 里；点一下这张随手贴，就打开可操作的大卡片
 * （编辑、分类、提醒、归档、投递到对话都在那里）。
 * 在这一页录入的新便签，除了多一张小卡片，也直接贴到桌面上（叠在最上面、自动找空位）；
 * 不想看了点 × 或再点一下小卡片就拿下来。
 * 相似便签只提示、不合并；保存只提交真正改过的字段，避免把自动分类锁成手动分类。
 */

import {
  useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent,
} from 'react'
import { NOTES_TEXT, NOTE_CATEGORY_KEYS } from './notes-text.ts'
import { settingsApi } from './api.ts'
import type { UiLang } from './text.ts'
import {
  DESK_CARD, MIN_CARD, clampOnDesk, computeStreak, dayKey, deskSize, indexTilt, placeOnDesk, reducedMotion, toneOf,
  type DeskRect,
} from './noteWall.ts'
import { MAX_PINNED, type NoteLayout } from '../core/notes/layout.ts'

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

/**
 * 桌面上的一张大卡片：x/y 是它左上角离桌面左上角多远，w/h 是它现在的大小。
 * 刚贴上、还没摆过的只有 id，等量出桌面多宽再给它找个空位。
 */
interface Pin { id: string; x?: number; y?: number; w?: number; h?: number }

/** 一次拖动或拉角：按下时记下起点，松手才把结果写回去。 */
interface Gesture {
  id: string
  mode: 'move' | 'size'
  pointer: number
  px: number
  py: number
  start: DeskRect
  moved: boolean
}

const PIN_MAX = MAX_PINNED

/**
 * Host 那份摆位（layout.ts）存的是中心点，这一页按左上角摆，进出各换算一次。
 * 算出来是负数的，是早先那面「以写字区为原点」的墙留下的坐标，放到这张桌面上没
 * 意义：当成没摆过，重新找个空位，大小照旧。
 */
function fromLayout(layout: NoteLayout): Pin[] {
  return layout.pinned.map((id): Pin => {
    const spot = layout.spots[id]
    if (spot === undefined) return { id }
    const w = spot.w ?? DESK_CARD.w
    const h = spot.h ?? DESK_CARD.h
    const x = Math.round(spot.x - w / 2)
    const y = Math.round(spot.y - h / 2)
    if (x < 0 || y < 0) return { id, w: spot.w, h: spot.h }
    return { id, x, y, w, h }
  })
}

function toLayout(pins: Pin[]): NoteLayout {
  const layout: NoteLayout = { pinned: [], spots: {} }
  for (const pin of pins.slice(-PIN_MAX)) {
    layout.pinned.push(pin.id)
    if (pin.x === undefined || pin.y === undefined) continue
    const size = deskSize(pin, 0)
    layout.spots[pin.id] = {
      x: Math.round(pin.x + size.w / 2),
      y: Math.round(pin.y + size.h / 2),
      r: indexTilt(pin.id) / 2,
      w: size.w,
      h: size.h,
    }
  }
  return layout
}

/** 方向键微调：一下 16 像素，按着 Shift 一下 64。 */
const NUDGE: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
}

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
  // 贴在桌面上的那几张，按叠放次序排：越靠后越在上面。摆位存在 Host（/note-layout），
  // 换个浏览器打开也还在；读回来之前不往回写，免得一张空桌面把存着的摆位盖掉。
  const [pinned, setPinned] = useState<Pin[]>([])
  const [layoutReady, setLayoutReady] = useState(false)
  const pinnedIds = useMemo(() => new Set(pinned.map(pin => pin.id)), [pinned])
  // 拖动、拉角的这一会儿只改 live，松手才写回 pinned：不然每挪一像素都要存一次。
  const [live, setLive] = useState<Pin | undefined>()
  const liveRef = useRef<Pin | undefined>(undefined)
  const showLive = (pin: Pin | undefined) => {
    liveRef.current = pin
    setLive(pin)
  }
  const gesture = useRef<Gesture | undefined>(undefined)
  // 刚拖完、拉完的那一下松手也会算一次点击：记下时间，紧跟着的那次点击不打开大卡片。
  const droppedAt = useRef(0)
  // 桌面有多宽：卡片不许拖出右边，新卡也按这个宽度找空位。
  const boardRef = useRef<HTMLDivElement | null>(null)
  const [deskW, setDeskW] = useState(0)
  // 程序坞：鼠标停在哪张小卡片上，就在它原地浮起一张放大的，露出完整标题。
  // 放大的那张画在 dock 这一层（不在会滚动、会裁边的那排里），所以不会被切掉。
  const dockRef = useRef<HTMLDivElement | null>(null)
  const chipsRef = useRef<HTMLDivElement | null>(null)
  const lensRef = useRef<HTMLDivElement | null>(null)
  const [lens, setLens] = useState<{ id: string; cx: number; cy: number } | undefined>()
  const dockFrame = useRef<number | undefined>(undefined)
  // 放大的是哪一张：鼠标每动一下都要比一次，用 ref 免得等 React 重画。
  const lensId = useRef<string | undefined>(undefined)
  // 刚点出来的那一张：摆好位置之后滚到看得见的地方。
  const justPinned = useRef<string | undefined>(undefined)
  // 刚记下的那一条：它的小卡片亮一下，让人知道「多了这一张」。
  const [fresh, setFresh] = useState<string | undefined>()
  const freshTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => { if (freshTimer.current !== undefined) clearTimeout(freshTimer.current) }, [])
  /** 点小卡片：没贴就贴到桌面上（叠在最上面），已经贴着就拿下来。 */
  const togglePin = (id: string) => {
    if (pinnedIds.has(id)) {
      setPinned(list => list.filter(pin => pin.id !== id))
      return
    }
    justPinned.current = id
    setPinned(list => [...list.filter(pin => pin.id !== id), { id }].slice(-PIN_MAX))
  }
  const unpin = (id: string) => setPinned(list => list.filter(pin => pin.id !== id))
  /** 碰一下就把这张提到最上面，像真的从一叠纸里抽出来。 */
  const raise = (id: string) => setPinned((list) => {
    const at = list.findIndex(pin => pin.id === id)
    if (at < 0 || at === list.length - 1) return list
    const pin = list[at]!
    return [...list.slice(0, at), ...list.slice(at + 1), pin]
  })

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
    // 录入时多一张小卡片，同时直接贴到桌面上：叠在最上面，由找空位那段摆好，再滚到看得见的地方。
    setFresh(result.note.id)
    justPinned.current = result.note.id
    setPinned(list => [...list.filter(pin => pin.id !== result.note.id), { id: result.note.id }].slice(-PIN_MAX))
    if (freshTimer.current !== undefined) clearTimeout(freshTimer.current)
    freshTimer.current = setTimeout(() => setFresh(undefined), 1600)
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
    // 离开这一档的便签，桌面上那张也一起拿下来，免得切到别的档还贴着。
    if (status !== STATUS_OF[view]) {
      closeDetail()
      unpin(note.id)
    }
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
    unpin(note.id)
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

  const captureDate = new Intl.DateTimeFormat(lang === 'zh' ? 'zh-CN' : 'en-US', { dateStyle: 'long' }).format(new Date())
  const emptyText = (): string => found !== undefined
    ? t.searchEmpty(query.trim())
    : view === 'live' ? t.emptyLive : view === 'archived' ? t.emptyArchived : t.emptyTrash

  /** 桌面上该露出来的大卡：只认当前这一档里有的（搜索时也照样贴着，不跟着筛）。 */
  const onDesk = useMemo(() => {
    const pool = new Map<string, NoteView>()
    for (const note of notes) pool.set(note.id, note)
    for (const note of found ?? []) pool.set(note.id, note)
    const out: Array<{ note: NoteView; pin: Pin; z: number }> = []
    pinned.forEach((pin, z) => {
      const note = pool.get(pin.id)
      if (note !== undefined) out.push({ note, pin, z })
    })
    return out
  }, [pinned, notes, found])

  // ── 桌面摆位：读、存、量宽度、给新卡找位子 ──────────────────────────

  const lastSaved = useRef('')
  const pendingSave = useRef<{ lang: UiLang; layout: NoteLayout } | undefined>(undefined)

  useEffect(() => {
    let alive = true
    setLayoutReady(false)
    void (async () => {
      const result = await post<{ layout: NoteLayout }>('/note-layout', { lang })
      if (!alive) return
      if (!result.ok) {
        // 读不到就不往回写：这一次打开里照样能贴、能拖，只是不存。
        fail(result.message)
        return
      }
      const loaded = fromLayout(result.layout)
      lastSaved.current = JSON.stringify(toLayout(loaded))
      // 读回来之前就点了的那几张也别丢：接在后面，叠在上面。
      setPinned((current) => {
        const ids = new Set(loaded.map(pin => pin.id))
        return [...loaded, ...current.filter(pin => !ids.has(pin.id))].slice(-PIN_MAX)
      })
      setLayoutReady(true)
    })()
    return () => { alive = false }
  }, [lang])

  useEffect(() => {
    if (!layoutReady) return
    const layout = toLayout(pinned)
    const key = JSON.stringify(layout)
    if (key === lastSaved.current) return
    pendingSave.current = { lang, layout }
    const timer = setTimeout(() => {
      pendingSave.current = undefined
      lastSaved.current = key
      void post<{ layout: NoteLayout }>('/note-layout', { lang, set: true, layout }).then((result) => {
        if (result.ok) return
        lastSaved.current = ''
        fail(result.message)
      })
    }, 500)
    return () => clearTimeout(timer)
  }, [pinned, layoutReady, lang])

  // 页面走了还有一份没来得及存的，走之前补一次。
  useEffect(() => () => {
    const pending = pendingSave.current
    if (pending !== undefined) void post('/note-layout', { lang: pending.lang, set: true, layout: pending.layout })
  }, [])

  useEffect(() => {
    const el = boardRef.current
    if (el === null) return
    const measure = () => setDeskW(Math.floor(el.clientWidth))
    measure()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure)
      return () => window.removeEventListener('resize', measure)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // 没摆过的卡（刚点出来的、点过「自动排整齐」的）在这里找空位：从左上往右、往下挨着放。
  useEffect(() => {
    if (deskW <= 0) return
    const showing = new Set(onDesk.map(item => item.note.id))
    if (!pinned.some(pin => showing.has(pin.id) && (pin.x === undefined || pin.y === undefined))) return
    setPinned((list) => {
      const taken: DeskRect[] = []
      for (const pin of list) {
        if (!showing.has(pin.id) || pin.x === undefined || pin.y === undefined) continue
        taken.push(clampOnDesk({ x: pin.x, y: pin.y, ...deskSize(pin, deskW) }, deskW))
      }
      return list.map((pin) => {
        if (!showing.has(pin.id) || (pin.x !== undefined && pin.y !== undefined)) return pin
        const size = deskSize(pin, deskW)
        const at = placeOnDesk(size, taken, deskW)
        taken.push({ ...at, ...size })
        return { ...pin, ...at, ...size }
      })
    })
  }, [pinned, onDesk, deskW])

  useEffect(() => {
    const id = justPinned.current
    if (id === undefined) return
    const pin = pinned.find(item => item.id === id)
    if (pin === undefined) {
      justPinned.current = undefined
      return
    }
    if (pin.x === undefined) return
    justPinned.current = undefined
    const el = boardRef.current?.querySelector<HTMLElement>(`[data-pin="${CSS.escape(id)}"]`)
    el?.scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' })
  }, [pinned])

  /** 这张卡现在在哪、多大：正拖着的用拖动中的那份，其余按存下的，都收回桌面里。 */
  const rectOf = (pin: Pin): DeskRect | undefined => {
    const at = live !== undefined && live.id === pin.id ? live : pin
    if (at.x === undefined || at.y === undefined) return undefined
    return clampOnDesk({ x: at.x, y: at.y, ...deskSize(at, deskW) }, deskW)
  }
  /** 桌面多高：最下面那张的底边再留一点；往下拖多远，桌面就跟着长多高。 */
  const deskH = onDesk.reduce((bottom, item) => {
    const rect = rectOf(item.pin)
    return rect === undefined ? bottom : Math.max(bottom, rect.y + rect.h + 24)
  }, 0)

  const beginGesture = (event: ReactPointerEvent<HTMLElement>, id: string, rect: DeskRect, mode: Gesture['mode']) => {
    if (event.button !== 0 || gesture.current !== undefined) return
    // 按在按钮上就是按按钮，不是拖卡。
    if (mode === 'move' && (event.target as HTMLElement).closest('button') !== null) return
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    gesture.current = { id, mode, pointer: event.pointerId, px: event.clientX, py: event.clientY, start: rect, moved: false }
    raise(id)
  }

  const moveGesture = (event: ReactPointerEvent<HTMLElement>) => {
    const g = gesture.current
    if (g === undefined || g.pointer !== event.pointerId) return
    const dx = event.clientX - g.px
    const dy = event.clientY - g.py
    // 手抖的几个像素不算拖：不然双击展开编辑时卡片会跟着蹭一下。
    if (!g.moved && Math.abs(dx) + Math.abs(dy) < 4) return
    g.moved = true
    if (g.mode === 'move') {
      showLive({ id: g.id, ...clampOnDesk({ ...g.start, x: g.start.x + dx, y: g.start.y + dy }, deskW) })
      return
    }
    // 往右拉不许拉出桌面右边。
    const room = Math.max(MIN_CARD.w, deskW - g.start.x)
    const size = deskSize({ w: Math.min(g.start.w + dx, room), h: g.start.h + dy }, deskW)
    showLive({ id: g.id, x: g.start.x, y: g.start.y, ...size })
  }

  const endGesture = (event: ReactPointerEvent<HTMLElement>) => {
    const g = gesture.current
    if (g === undefined || g.pointer !== event.pointerId) return
    gesture.current = undefined
    const done = liveRef.current
    showLive(undefined)
    if (g.moved) droppedAt.current = Date.now()
    if (!g.moved || done === undefined || done.id !== g.id) return
    setPinned(list => list.map(pin => (pin.id === done.id ? { ...done } : pin)))
  }

  /** 卡片顶部拿到焦点时：方向键挪、回车展开编辑。 */
  const nudge = (event: ReactKeyboardEvent<HTMLElement>, note: NoteView, rect: DeskRect) => {
    // 焦点在里面的按钮上时，回车是按按钮。
    if (event.target !== event.currentTarget) return
    if (event.key === 'Enter') {
      event.preventDefault()
      pick(note)
      return
    }
    const dir = NUDGE[event.key]
    if (dir === undefined) return
    event.preventDefault()
    const step = event.shiftKey ? 64 : 16
    const next = clampOnDesk({ ...rect, x: rect.x + dir[0] * step, y: rect.y + dir[1] * step }, deskW)
    setPinned(list => list.map(pin => (pin.id === note.id ? { ...pin, ...next } : pin)))
  }

  const tidyDesk = () => {
    const ids = new Set(onDesk.map(item => item.note.id))
    // 只清掉位置、留着大小：下一轮由找空位的那段重新排。
    setPinned(list => list.map(pin => (ids.has(pin.id) ? { id: pin.id, w: pin.w, h: pin.h } : pin)))
  }

  /**
   * 旁边那几张跟着鼓起来：离鼠标越近越大，最多大一成。直接改 CSS 变量、不走 React：
   * 鼠标每动一下都重画几十个按钮不值得。
   */
  const magnify = (x?: number, y?: number) => {
    const box = chipsRef.current
    if (box === null) return
    for (const el of box.querySelectorAll<HTMLElement>('[data-chip]')) {
      if (x === undefined || y === undefined || reducedMotion()) {
        el.style.removeProperty('--s')
        continue
      }
      const r = el.getBoundingClientRect()
      const d = Math.hypot(r.left + r.width / 2 - x, (r.top + r.height / 2 - y) * 2.5)
      const grow = Math.max(0, 1 - d / 160)
      if (grow === 0) el.style.removeProperty('--s')
      else el.style.setProperty('--s', (1 + 0.1 * grow).toFixed(3))
    }
  }
  const onDockMove = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.pointerType === 'touch') return
    const { clientX, clientY } = event
    if (dockFrame.current !== undefined) cancelAnimationFrame(dockFrame.current)
    dockFrame.current = requestAnimationFrame(() => {
      dockFrame.current = undefined
      magnify(clientX, clientY)
      // 鼠标底下是哪张就放大哪张。放大的那张不接鼠标（pointer-events:none），所以这里
      // 摸到的总是底下那排真的小卡片；在两张之间的缝里就谁也不放大。
      const hit = document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>('[data-chip]') ?? null
      const id = hit?.dataset.chip
      if (hit === null || id === undefined) {
        if (lensId.current !== undefined) hideLens(lensId.current)
        return
      }
      if (id !== lensId.current) showLens(id, hit)
    })
  }
  const onDockLeave = () => {
    if (dockFrame.current !== undefined) cancelAnimationFrame(dockFrame.current)
    dockFrame.current = undefined
    magnify()
    lensId.current = undefined
    setLens(undefined)
  }
  useEffect(() => () => { if (dockFrame.current !== undefined) cancelAnimationFrame(dockFrame.current) }, [])

  // 一行排不下时横着滚：鼠标滚轮上下滚也换成左右滚，和程序坞一样只有一行。
  useEffect(() => {
    const el = chipsRef.current
    if (el === null) return
    const onWheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return
      if (el.scrollWidth <= el.clientWidth + 1) return
      event.preventDefault()
      el.scrollLeft += event.deltaY
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  /** 在这张小卡片原地浮起放大的那张：记下它的中心点（相对 dock 这一层）。 */
  const showLens = (id: string, el: HTMLElement) => {
    const dock = dockRef.current
    if (dock === null) return
    const box = dock.getBoundingClientRect()
    const r = el.getBoundingClientRect()
    lensId.current = id
    setLens({ id, cx: r.left - box.left + r.width / 2, cy: r.top - box.top + r.height / 2 })
  }
  const hideLens = (id: string) => {
    if (lensId.current === id) lensId.current = undefined
    setLens(current => (current?.id === id ? undefined : current))
  }

  // 放大的那张是原卡的两倍，以原卡为中心摆；碰到 dock 左右边就往里收，不伸出去。
  useLayoutEffect(() => {
    const el = lensRef.current
    const dock = dockRef.current
    if (el === null || dock === null || lens === undefined) return
    const w = el.offsetWidth
    const left = Math.max(0, Math.min(dock.clientWidth - w, lens.cx - w / 2))
    el.style.left = `${Math.round(left)}px`
    el.style.top = `${Math.round(lens.cy)}px`
  }, [lens])

  /** 输入框上方的小卡片：一条便签一张一样大的竖牌，只露几个字；鼠标移上去放大一倍，点它贴到桌面上，再点拿下来。 */
  const chip = (note: NoteView, index: number) => {
    const on = pinnedIds.has(note.id)
    const title = headingOf(note, t.noTitle)
    return (
      <button
        key={note.id}
        type="button"
        className={`mishu-desk-chip tone-${toneOf(note.category)}`}
        data-chip={note.id}
        data-on={on ? '1' : undefined}
        data-fresh={fresh === note.id ? '1' : undefined}
        data-lens={lens?.id === note.id ? '1' : undefined}
        style={{ ['--i' as string]: String(Math.min(index, 24)) }}
        aria-label={`${categoryName(note.category)} · ${title}`}
        aria-description={on ? t.chipUnpin : t.chipPin}
        aria-pressed={on}
        onFocus={(event) => { if (event.currentTarget.matches(':focus-visible')) showLens(note.id, event.currentTarget) }}
        onBlur={() => hideLens(note.id)}
        onClick={() => togglePin(note.id)}
      >
        <span className="mishu-desk-chip-band" aria-hidden="true" />
        <span className="mishu-desk-chip-name">{title}</span>
      </button>
    )
  }

  /** 浮起来的那张：和小卡片一个样子，宽高都是两倍，多露出类别和更多标题。只是看的，点击穿过它落到底下那张。 */
  const lensNote = lens === undefined ? undefined : shown.find(note => note.id === lens.id)
  const lensCard = lensNote === undefined ? null : (
    <div
      ref={lensRef}
      key={lensNote.id}
      className={`mishu-desk-chip mishu-desk-lens tone-${toneOf(lensNote.category)}`}
      data-on={pinnedIds.has(lensNote.id) ? '1' : undefined}
      aria-hidden="true"
      style={{ left: lens?.cx ?? 0, top: lens?.cy ?? 0 }}
    >
      <span className="mishu-desk-chip-band" />
      <span className="mishu-desk-lens-cat">{categoryName(lensNote.category)}</span>
      <span className="mishu-desk-lens-name">{headingOf(lensNote, t.noTitle)}</span>
      {pinnedIds.has(lensNote.id) ? <span className="mishu-desk-lens-on">{t.chipOnDesk}</span> : null}
    </div>
  )

  /** 贴在桌面上的大卡：完整正文都在；按住顶部拖着走，拖右下角改大小，想改字再「展开编辑」。 */
  const pinCard = ({ note, pin, z }: { note: NoteView; pin: Pin; z: number }) => {
    const rect = rectOf(pin)
    if (rect === undefined) return null
    const moving = live !== undefined && live.id === note.id
    const title = headingOf(note, t.noTitle)
    const body = note.text.trim() === title.trim() ? '' : note.text.trim()
    return (
      <article
        key={note.id}
        className={`mishu-desk-pin tone-${toneOf(note.category)}`}
        data-pin={note.id}
        data-open={openId === note.id ? '1' : undefined}
        data-moving={moving ? '1' : undefined}
        style={{
          left: rect.x,
          top: rect.y,
          width: rect.w,
          height: rect.h,
          zIndex: moving ? 999 : z + 1,
          ['--tilt' as string]: `${indexTilt(note.id) / 2}deg`,
        }}
        aria-label={title}
        onPointerDown={() => raise(note.id)}
        onClick={(event) => {
          // 点一下随手贴 = 打开可操作的大卡片。按钮、拉手、刚拖完的那一下、正在选字的那一下都不算。
          if ((event.target as HTMLElement).closest('button, .mishu-desk-pin-grip') !== null) return
          if (Date.now() - droppedAt.current < 260) return
          const picked = window.getSelection()
          if (picked !== null && !picked.isCollapsed && event.currentTarget.contains(picked.anchorNode)) return
          if (openId !== note.id) pick(note)
        }}
      >
        <header
          className="mishu-desk-pin-head"
          tabIndex={0}
          title={t.dragHint}
          aria-label={`${title} · ${t.dragHint}`}
          onPointerDown={(event) => beginGesture(event, note.id, rect, 'move')}
          onPointerMove={moveGesture}
          onPointerUp={endGesture}
          onPointerCancel={endGesture}
          onKeyDown={(event) => nudge(event, note, rect)}
        >
          <span className="mishu-desk-pin-cat" title={sourceName(note)}>{categoryName(note.category)}</span>
          <span className="mishu-desk-pin-when">{note.when}</span>
          {note.aiBadge ? <span className="mishu-desk-ai" title={note.aiStale ? t.aiStaleTitle : t.aiBadgeTitle}>AI</span> : null}
          <button type="button" className="mishu-desk-pin-x" aria-label={t.unpin} title={t.unpin} onClick={() => unpin(note.id)}>×</button>
        </header>
        <h3 className="mishu-desk-pin-title">{title}</h3>
        {body === '' ? null : <p className="mishu-desk-pin-text">{body}</p>}
        {note.aiTodos.length === 0 ? null : <div className="mishu-desk-pin-meta">{t.todoCount(note.aiTodos.length)}</div>}
        <footer className="mishu-desk-pin-foot">
          <span>{note.dueDay === null ? '' : t.dueOn(note.dueDay)}</span>
          <button type="button" className="mishu-btn mishu-btn-quiet" onClick={() => pick(note)}>{t.openFull}</button>
        </footer>
        <span
          className="mishu-desk-pin-grip"
          aria-hidden="true"
          title={t.resizeHint}
          onPointerDown={(event) => beginGesture(event, note.id, rect, 'size')}
          onPointerMove={moveGesture}
          onPointerUp={endGesture}
          onPointerCancel={endGesture}
        />
      </article>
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
                <span className="mishu-desk-hub-hint">{shown.length === 0 ? '' : t.chipsHint}</span>
              </div>
              {/* 一条便签一张小卡片；点了才贴到下面的桌面上。 */}
              <div className="mishu-desk-dock" ref={dockRef} onPointerMove={onDockMove} onPointerLeave={onDockLeave}>
                <div
                  ref={chipsRef}
                  className="mishu-desk-chips"
                  role="group"
                  aria-label={t.chipsLabel}
                  aria-busy={loading}
                  onScroll={() => { magnify(); setLens(undefined) }}
                >
                  {shown.map((note, index) => chip(note, index))}
                  {shown.length === 0
                    ? <span className="mishu-desk-chips-empty">{loading ? t.loading : emptyText()}</span>
                    : null}
                </div>
                {lensCard}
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

          <section className="mishu-desk-board" data-board="1" aria-label={t.deskLabel}>
            {onDesk.length === 0 ? (
              shown.length === 0 ? null : <div className="mishu-desk-empty">{t.deskEmpty}</div>
            ) : (
              <div className="mishu-desk-board-bar">
                <span className="mishu-desk-note">{t.deskCount(onDesk.length)} · {t.deskHowTo}</span>
                <span style={ROW}>
                  <button type="button" className="mishu-btn mishu-btn-quiet" onClick={tidyDesk}>{t.tidyDesk}</button>
                  <button
                    type="button"
                    className="mishu-btn mishu-btn-quiet"
                    onClick={() => {
                      const off = new Set(onDesk.map(item => item.note.id))
                      setPinned(list => list.filter(pin => !off.has(pin.id)))
                    }}
                  >
                    {t.clearDesk}
                  </button>
                </span>
              </div>
            )}
            <div ref={boardRef} className="mishu-desk-board-in" style={{ height: deskH }}>
              {/* DOM 里按 id 排、叠放次序只靠 zIndex：提到最上面时不挪节点，不然按下去的那张被
                  拔出来再插回去，浏览器会把这次点击丢掉。 */}
              {[...onDesk].sort((a, b) => (a.note.id < b.note.id ? -1 : a.note.id > b.note.id ? 1 : 0)).map(item => pinCard(item))}
            </div>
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
