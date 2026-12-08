/**
 * 随手贴：一张可以拖着走的大桌面（无限画布），正中是写字台 —— 日期、一句话、一排邮票似的
 * 小卡片、输入框。每记一条就多一张小卡片，同时贴一张中卡片到桌面上；点小卡片可以把它贴上
 * 去或拿下来。中卡片按住哪儿都能拖，空白处按住拖是挪整张桌面，滚轮平移、Ctrl/⌘+滚轮缩放；
 * 点一下中卡片，打开能编辑、设提醒、归档、投递的大卡片。摆位存在 Host（/note-layout）。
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
  HUB, MID, ZOOM, buried, clampPan, computeStreak, dayKey, freeSpot, indexTilt, overHole, reducedMotion, toneOf, zoomAt,
  type Cam, type Slot,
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
 * 桌面上的一张中卡片：x/y 是它中心在世界坐标里的位置（原点 = 正中那张写字台），r 是倾角。
 * 刚贴上、还没摆过的只有 id，由找空位那段从写字台往外绕着给它找个地方。
 */
interface Pin { id: string; x?: number; y?: number; r?: number }

const PIN_MAX = MAX_PINNED

/** 一张中卡片占的地方，拿去和别的卡、和写字台比有没有压住。 */
const slotOf = (spot: { x: number; y: number; r?: number }): Slot =>
  ({ x: spot.x, y: spot.y, r: spot.r ?? 0, big: true, w: MID.w, h: MID.h })

/** 每张卡自己的一点歪：按 id 定，±3 度以内，同一张每次一样。 */
const tiltOf = (id: string): number => Math.round(indexTilt(id) * 15) / 10

/**
 * Host 那份摆位（layout.ts）存的就是世界坐标里的中心点，原样读回来。中心整个埋在写字台
 * 底下的（比如上一版「桌面左上角为原点」留下的坐标）当成没摆过，重新找个空位。
 */
function fromLayout(layout: NoteLayout): Pin[] {
  return layout.pinned.map((id): Pin => {
    const spot = layout.spots[id]
    if (spot === undefined || buried(slotOf(spot))) return { id }
    return { id, x: spot.x, y: spot.y, r: spot.r }
  })
}

function toLayout(pins: Pin[]): NoteLayout {
  const layout: NoteLayout = { pinned: [], spots: {} }
  for (const pin of pins.slice(-PIN_MAX)) {
    layout.pinned.push(pin.id)
    if (pin.x === undefined || pin.y === undefined) continue
    layout.spots[pin.id] = { x: Math.round(pin.x), y: Math.round(pin.y), r: pin.r ?? tiltOf(pin.id), w: MID.w, h: MID.h }
  }
  return layout
}

/** 方向键微调：一下 16，按着 Shift 一下 64（世界坐标）。 */
const NUDGE: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
}

/** 写字台的中心落在视口的哪儿：上面有档位和搜索那一条，所以比正中略低一点。 */
const HERO_SHIFT = 36

// ── 页面 ────────────────────────────────────────────────────

export function MishuNotes({ lang, locale, openChat, openSettings }: {
  lang: UiLang
  locale: () => string
  /** 没有对话服务时 Board 不给这个函数：那时 +AI 退到剪贴板。 */
  openChat?: (prompt: string) => boolean
  /** 跳到设置页「让 AI 整理便签」那张卡：开关关着时，旁边那句话配一个「去打开」。 */
  openSettings?: () => void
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
  const [dueSeen, setDueSeen] = useState<{ day: string; label: string; onBoard: boolean } | undefined>()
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
  // 正拿在手里的那张。拖的这一会儿直接改它的 left/top，松手才写回 pinned：不然每挪一像素
  // 都要重画一遍、存一次。
  const [dragging, setDragging] = useState<string | undefined>()
  // 刚拖完的那一下松手也会算一次点击：记下时间，紧跟着的那次点击不打开大卡片。
  const droppedAt = useRef(0)
  // 相机：世界坐标原点（写字台）被搬到视口的 (x, y)，缩放 s。直接改 DOM，不走 React。
  const stageRef = useRef<HTMLDivElement | null>(null)
  const worldRef = useRef<HTMLDivElement | null>(null)
  const cam = useRef<Cam>({ x: 0, y: 0, s: 1 })
  const camFrame = useRef<number | undefined>(undefined)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  // 第一次打开才提示「这是张能拖、能缩的桌面」：拖一下、缩一下，或者自己点掉，就记住不再提示。
  const HINT_KEY = 'dsh-mishu:notes-canvas-hint-seen'
  const [showHint, setShowHint] = useState(() => {
    try { return window.localStorage.getItem(HINT_KEY) !== '1' } catch { return true }
  })
  const dismissHint = () => {
    setShowHint(false)
    try { window.localStorage.setItem(HINT_KEY, '1') } catch { /* 这一次打开里记不住也没关系 */ }
  }
  // 程序坞：鼠标停在哪张小卡片上，就在它原地浮起一张放大的，露出完整标题。
  // 放大的那张画在 dock 这一层（不在会滚动、会裁边的那排里），所以不会被切掉。
  const dockRef = useRef<HTMLDivElement | null>(null)
  const chipsRef = useRef<HTMLDivElement | null>(null)
  const lensRef = useRef<HTMLDivElement | null>(null)
  const [lens, setLens] = useState<{ id: string; cx: number; cy: number } | undefined>()
  const dockFrame = useRef<number | undefined>(undefined)
  // 放大的是哪一张：鼠标每动一下都要比一次，用 ref 免得等 React 重画。
  const lensId = useRef<string | undefined>(undefined)
  // 刚贴上去的那一张：摆好位置之后，相机挪过去让它看得见。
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
      reminder: { seriesId: number; due: string } | null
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
    setDueSeen(result.due == null ? undefined : { ...result.due, onBoard: result.reminder != null })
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

  /** 桌面上该露出来的中卡片：只认当前这一档里有的（搜索时也照样贴着，不跟着筛）。 */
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

  // ── 桌面摆位：读、存 ────────────────────────────────────────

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
      // 读回来之前就贴上去的那几张也别丢：接在后面，叠在上面。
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

  // ── 相机：平移、缩放、回到中间 ─────────────────────────────────

  const applyCam = () => {
    const c = cam.current
    const world = worldRef.current
    const stage = stageRef.current
    if (world !== null) world.style.transform = `translate3d(${c.x}px, ${c.y}px, 0) scale(${c.s})`
    if (stage !== null) {
      // 桌面上那层点阵跟着一起走，挪桌面时才看得出「桌面在动」。
      stage.style.setProperty('--grid-x', `${c.x}px`)
      stage.style.setProperty('--grid-y', `${c.y}px`)
      stage.style.setProperty('--grid-size', `${28 * c.s}px`)
    }
  }

  /** 换机位。`animate` 时缓出 0.32 秒；拖、滚轮这种跟手的就直接到。 */
  const setCam = (next: Cam, animate = false) => {
    if (camFrame.current !== undefined) cancelAnimationFrame(camFrame.current)
    camFrame.current = undefined
    if (!animate || reducedMotion()) {
      cam.current = next
      applyCam()
      return
    }
    const from = { ...cam.current }
    const started = performance.now()
    const step = (now: number) => {
      const k = Math.min(1, (now - started) / 320)
      const e = 1 - (1 - k) ** 3
      cam.current = { x: from.x + (next.x - from.x) * e, y: from.y + (next.y - from.y) * e, s: from.s + (next.s - from.s) * e }
      applyCam()
      camFrame.current = k < 1 ? requestAnimationFrame(step) : undefined
    }
    camFrame.current = requestAnimationFrame(step)
  }
  useEffect(() => () => { if (camFrame.current !== undefined) cancelAnimationFrame(camFrame.current) }, [])

  const stageBox = () => {
    const el = stageRef.current
    return el === null ? { w: 1000, h: 700 } : { w: el.clientWidth, h: el.clientHeight }
  }
  /** 回到中间：写字台居中；窗口窄就整体缩小一点，让写字台整个露出来。 */
  const homeCam = (): Cam => {
    const { w, h } = stageBox()
    const s = Math.max(0.45, Math.min(1, (w - 48) / 620))
    return { x: Math.round(w / 2), y: Math.round(h / 2 + 10 - HERO_SHIFT * s), s }
  }

  useLayoutEffect(() => {
    setCam(homeCam())
    const el = stageRef.current
    if (el === null || typeof ResizeObserver === 'undefined') return
    // 窗口变宽变窄时，桌面跟着平移一半，写字台还在正中。
    let last = el.clientWidth
    const observer = new ResizeObserver(() => {
      const delta = el.clientWidth - last
      last = el.clientWidth
      if (delta !== 0) setCam({ ...cam.current, x: cam.current.x + delta / 2 })
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const zoomBy = (factor: number) => {
    const { w, h } = stageBox()
    setCam(zoomAt(cam.current, { x: w / 2, y: h / 2 }, factor, ZOOM), true)
  }

  // 滚轮平移桌面，Ctrl/⌘ + 滚轮（触控板捏合也是这个）以鼠标为中心缩放。
  useEffect(() => {
    const el = stageRef.current
    if (el === null) return
    const onWheel = (event: WheelEvent) => {
      const area = (event.target as HTMLElement).closest('textarea')
      if (area !== null && area.scrollHeight > area.clientHeight) return
      event.preventDefault()
      const box = el.getBoundingClientRect()
      dismissHint()
      if (event.ctrlKey || event.metaKey) {
        setCam(zoomAt(cam.current, { x: event.clientX - box.left, y: event.clientY - box.top }, Math.exp(-event.deltaY * 0.01), ZOOM))
        return
      }
      setCam(clampPan({ x: cam.current.x - event.deltaX, y: cam.current.y - event.deltaY, s: cam.current.s }, homeCam(), stageBox(), true))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  /** 空白处按住拖：挪整张桌面，松手带一点惯性。 */
  const onStageDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    const stage = event.currentTarget
    const startX = event.clientX
    const startY = event.clientY
    const base = { ...cam.current }
    let lastX = startX
    let lastY = startY
    let lastT = performance.now()
    let vx = 0
    let vy = 0
    let moved = false
    if (camFrame.current !== undefined) cancelAnimationFrame(camFrame.current)
    camFrame.current = undefined
    stage.classList.add('is-panning')
    const onMove = (move: PointerEvent) => {
      if (move.pointerId !== event.pointerId) return
      if (!moved && Math.hypot(move.clientX - startX, move.clientY - startY) > 4) {
        moved = true
        dismissHint()
      }
      const now = performance.now()
      const dt = Math.max(now - lastT, 1)
      vx = (move.clientX - lastX) / dt
      vy = (move.clientY - lastY) / dt
      lastX = move.clientX
      lastY = move.clientY
      lastT = now
      // 拖着的时候是橡皮筋：拖得出去但越拖越沉，不会像撞墙一样硬停。
      const raw = { x: base.x + move.clientX - startX, y: base.y + move.clientY - startY, s: base.s }
      setCam(clampPan(raw, homeCam(), stageBox(), true))
    }
    const onUp = (up: PointerEvent) => {
      if (up.pointerId !== event.pointerId) return
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      stage.classList.remove('is-panning')
      // 松手：带一点惯性，但落点要收回硬边界以内 —— 拖到橡皮筋拉伸区的，弹回边界，
      // 不会停在「拖出去一大截」的地方。单纯点一下、没挪动过，什么都不用做。
      if (!moved) return
      const flung = performance.now() - lastT < 80
      const target = flung
        ? { x: cam.current.x + vx * 160, y: cam.current.y + vy * 160, s: cam.current.s }
        : cam.current
      setCam(clampPan(target, homeCam(), stageBox(), false), true)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  // ── 中卡片：摆位、拖动 ──────────────────────────────────────

  /** 除了这一张，桌面上已经占着的地方。 */
  const takenExcept = (id?: string): Slot[] => onDesk
    .filter(item => item.note.id !== id && item.pin.x !== undefined && item.pin.y !== undefined)
    .map(item => slotOf({ x: item.pin.x!, y: item.pin.y! }))

  // 没摆过的卡（刚贴上的、点过「自动排整齐」的）在这里找空位：从写字台往外绕着找，不压别的卡。
  useEffect(() => {
    const showing = new Set(onDesk.map(item => item.note.id))
    if (!pinned.some(pin => showing.has(pin.id) && (pin.x === undefined || pin.y === undefined))) return
    setPinned((list) => {
      const taken: Slot[] = []
      for (const pin of list) {
        if (showing.has(pin.id) && pin.x !== undefined && pin.y !== undefined) taken.push(slotOf({ x: pin.x, y: pin.y }))
      }
      return list.map((pin) => {
        if (!showing.has(pin.id) || (pin.x !== undefined && pin.y !== undefined)) return pin
        const at = freeSpot({ x: 0, y: 0, r: 0 }, taken, MID)
        taken.push(slotOf(at))
        return { ...pin, x: at.x, y: at.y, r: pin.r ?? tiltOf(pin.id) }
      })
    })
  }, [pinned, onDesk])

  // 刚贴上的那张落在屏幕外面时，相机带过去，让人看到它去了哪儿。
  useEffect(() => {
    const id = justPinned.current
    if (id === undefined) return
    const pin = pinned.find(item => item.id === id)
    if (pin === undefined) {
      justPinned.current = undefined
      return
    }
    if (pin.x === undefined || pin.y === undefined) return
    justPinned.current = undefined
    const { w, h } = stageBox()
    const c = cam.current
    const margin = 60
    const left = c.x + c.s * (pin.x - MID.w / 2)
    const right = c.x + c.s * (pin.x + MID.w / 2)
    const top = c.y + c.s * (pin.y - MID.h / 2)
    const bottom = c.y + c.s * (pin.y + MID.h / 2)
    const dx = left < margin ? margin - left : right > w - margin ? w - margin - right : 0
    const dy = top < margin + 40 ? margin + 40 - top : bottom > h - margin ? h - margin - bottom : 0
    if (dx !== 0 || dy !== 0) setCam({ ...c, x: c.x + dx, y: c.y + dy }, true)
  }, [pinned])

  /** 按住中卡片任何地方都能拖；挪不到 4 像素算点击，打开大卡片。 */
  const onPinDown = (event: ReactPointerEvent<HTMLDivElement>, id: string, pin: Pin) => {
    if (event.button !== 0 || pin.x === undefined || pin.y === undefined) return
    // 按在按钮上就是按按钮，不是拖卡；也不挪桌面。
    event.stopPropagation()
    if ((event.target as HTMLElement).closest('button') !== null) return
    const node = event.currentTarget
    const startX = event.clientX
    const startY = event.clientY
    const origin = { x: pin.x, y: pin.y }
    const scale = cam.current.s
    let at = origin
    let moved = false
    raise(id)
    const onMove = (move: PointerEvent) => {
      if (move.pointerId !== event.pointerId) return
      const dx = (move.clientX - startX) / scale
      const dy = (move.clientY - startY) / scale
      if (!moved && Math.hypot(dx, dy) < 4) return
      if (!moved) {
        moved = true
        setDragging(id)
      }
      at = { x: origin.x + dx, y: origin.y + dy }
      node.style.left = `${at.x}px`
      node.style.top = `${at.y}px`
    }
    const onUp = (up: PointerEvent) => {
      if (up.pointerId !== event.pointerId) return
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      if (!moved) return
      droppedAt.current = Date.now()
      setDragging(undefined)
      // 落在写字台上的就让开，免得盖住输入框；落在别处的就留在那儿，哪怕和别的卡叠着。
      const spot = overHole(slotOf(at)) ? freeSpot({ ...at, r: 0 }, takenExcept(id), MID) : at
      setPinned(list => list.map(item => (item.id === id ? { ...item, x: Math.round(spot.x), y: Math.round(spot.y) } : item)))
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  /** 中卡片拿到焦点时：方向键挪、回车打开大卡片。 */
  const nudge = (event: ReactKeyboardEvent<HTMLElement>, note: NoteView, pin: Pin) => {
    if (event.target !== event.currentTarget) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      pick(note)
      return
    }
    const dir = NUDGE[event.key]
    if (dir === undefined || pin.x === undefined || pin.y === undefined) return
    event.preventDefault()
    const step = event.shiftKey ? 64 : 16
    const x = pin.x + dir[0] * step
    const y = pin.y + dir[1] * step
    setPinned(list => list.map(item => (item.id === note.id ? { ...item, x, y } : item)))
  }

  /** 自动排整齐：只清掉位置，由找空位那段从写字台往外重新排一圈，再回到中间。 */
  const tidyDesk = () => {
    const ids = new Set(onDesk.map(item => item.note.id))
    setPinned(list => list.map(pin => (ids.has(pin.id) ? { id: pin.id, r: pin.r } : pin)))
    setCam(homeCam(), true)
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
        el.style.removeProperty('--mag')
        continue
      }
      const r = el.getBoundingClientRect()
      const d = Math.hypot(r.left + r.width / 2 - x, (r.top + r.height / 2 - y) * 2.5)
      const grow = Math.max(0, 1 - d / 160)
      if (grow === 0) el.style.removeProperty('--mag')
      else el.style.setProperty('--mag', (1 + 0.1 * grow).toFixed(3))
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
      // 这一下滚的是这一排，不是整张桌面。
      event.stopPropagation()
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
    // 写字台在相机里，屏幕上量到的是缩放过的像素；放大镜摆在写字台自己的坐标里，要除回去。
    const k = dock.offsetWidth > 0 ? box.width / dock.offsetWidth : 1
    lensId.current = id
    setLens({ id, cx: (r.left - box.left + r.width / 2) / k, cy: (r.top - box.top + r.height / 2) / k })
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

  /** 输入框上方的小卡片：一条便签一张邮票（34×43），只露标题第一个字；鼠标移上去放大一倍，点它贴到桌面上，再点拿下来。 */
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
        <span className="mishu-desk-chip-char" aria-hidden="true">{Array.from(title.trim())[0] ?? '·'}</span>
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
      <span className="mishu-desk-lens-cat">{categoryName(lensNote.category)}</span>
      <span className="mishu-desk-lens-name">{headingOf(lensNote, t.noTitle)}</span>
      {pinnedIds.has(lensNote.id) ? <span className="mishu-desk-lens-on">{t.chipOnDesk}</span> : null}
    </div>
  )

  /** 桌面上的中卡片：一张即时贴。按住哪儿都能拖，点一下打开能编辑的大卡片。 */
  const pinCard = ({ note, pin, z }: { note: NoteView; pin: Pin; z: number }) => {
    if (pin.x === undefined || pin.y === undefined) return null
    const title = headingOf(note, t.noTitle)
    const body = note.text.trim() === title.trim() ? '' : note.text.trim()
    const moving = dragging === note.id
    return (
      <div
        key={note.id}
        className="mishu-desk-node"
        data-pin={note.id}
        data-moving={moving ? '1' : undefined}
        data-open={openId === note.id ? '1' : undefined}
        style={{ left: pin.x, top: pin.y, zIndex: moving ? 999 : z + 1, ['--r' as string]: `${pin.r ?? tiltOf(note.id)}deg` }}
        onPointerDown={(event) => onPinDown(event, note.id, pin)}
      >
        <article
          className={`mishu-desk-pin tone-${toneOf(note.category)}`}
          role="button"
          tabIndex={0}
          aria-label={`${title} · ${t.dragHint}`}
          onClick={(event) => {
            if ((event.target as HTMLElement).closest('button') !== null) return
            if (Date.now() - droppedAt.current < 260) return
            if (openId !== note.id) pick(note)
          }}
          onKeyDown={(event) => nudge(event, note, pin)}
        >
          <header className="mishu-desk-pin-head">
            <span className="mishu-desk-pin-cat" title={sourceName(note)}>{categoryName(note.category)}</span>
            {note.aiBadge ? <span className="mishu-desk-ai" title={note.aiStale ? t.aiStaleTitle : t.aiBadgeTitle}>AI</span> : null}
            <button type="button" className="mishu-desk-pin-x" aria-label={t.unpin} title={t.unpin} onClick={() => unpin(note.id)}>×</button>
          </header>
          <h3 className="mishu-desk-pin-title">{title}</h3>
          {body === '' ? null : <p className="mishu-desk-pin-text">{body}</p>}
          <footer className="mishu-desk-pin-foot">
            <span className="mishu-desk-pin-when">{note.when}</span>
            {note.aiTodos.length === 0 ? null : <span>{t.todoCount(note.aiTodos.length)}</span>}
            {note.dueDay === null ? null : <span className="mishu-desk-pin-due">{t.dueOn(note.dueDay)}</span>}
          </footer>
        </article>
      </div>
    )
  }

  // 输入框一行起，写多了往下长，最多五行左右，再多就在框里滚。
  useLayoutEffect(() => {
    const el = inputRef.current
    if (el === null) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 24), 120)}px`
  }, [draft])

  return (
    <div className="mishu-desk" data-mishu-notes="">
      <div className="mishu-desk-stage" ref={stageRef} role="presentation" onPointerDown={onStageDown}>
        {!showHint ? null : (
          <div className="mishu-desk-hint mishu-desk-glass" role="status">
            <span>{t.canvasHint}</span>
            <button type="button" className="mishu-btn mishu-btn-quiet" onClick={dismissHint}>{t.dismiss}</button>
          </div>
        )}
        <div className="mishu-desk-world" ref={worldRef}>
          {/* 写字台：世界坐标原点。按在它上面不挪桌面。 */}
          <section className="mishu-desk-hero" data-hub="1" aria-label={t.title} onPointerDown={(event) => event.stopPropagation()}>
            <p className="mishu-desk-hero-date">{captureDate}{streak > 0 ? ` · ${t.streakDays(streak)}` : ''}</p>
            {/* 一条便签一张邮票；点了贴到桌面上，再点拿下来。 */}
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
            <form
              className="mishu-desk-pill"
              onSubmit={(event) => { event.preventDefault(); void capture() }}
            >
              <svg className="mishu-desk-pill-icon" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M8 1.5l1.6 4.2 4.4.3-3.4 2.8 1.1 4.3L8 10.7l-3.7 2.4 1.1-4.3L2 6l4.4-.3z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
              </svg>
              <textarea
                ref={inputRef}
                className="mishu-desk-input"
                rows={1}
                value={draft}
                placeholder={t.capturePlaceholder}
                aria-label={t.capturePlaceholder}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  // 输入法还在选字时的回车是「确认这个词」，不是「记下来」。
                  if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
                  if (event.shiftKey && !(event.metaKey || event.ctrlKey)) return
                  event.preventDefault()
                  void capture()
                }}
              />
              <button type="submit" className="mishu-desk-send" aria-label={t.captureSave} title={t.captureSave} disabled={busy || draft.trim() === ''}>
                <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M8 13V3M3.5 7.5L8 3l4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            </form>
            <div className="mishu-desk-hero-row">
              <label className="mishu-desk-check" data-off={organiseAllowed ? '0' : '1'}>
                <input
                  type="checkbox"
                  checked={organize}
                  disabled={!organiseAllowed}
                  onChange={(event) => setOrganize(event.target.checked)}
                />
                {t.captureOrganize}
              </label>
              <span className="mishu-desk-note">
                {organiseAllowed ? t.captureHint : t.captureOrganizeOff}
                {organiseAllowed || openSettings === undefined ? null : (
                  <button type="button" className="mishu-btn mishu-btn-quiet mishu-desk-inline-link" onClick={openSettings}>{t.captureOrganizeGo}</button>
                )}
              </span>
            </div>
            {dup === undefined ? null : (
              <div className="mishu-desk-note mishu-desk-hero-tip">
                {t.duplicateHint(dup.title)} {t.duplicateNote}
                <button type="button" className="mishu-btn mishu-btn-quiet" style={{ marginLeft: 6 }} onClick={() => setDup(undefined)}>{t.dismiss}</button>
              </div>
            )}
            {dueSeen === undefined ? null : (
              <div className="mishu-desk-note mishu-desk-hero-tip">
                {dueSeen.onBoard ? t.dueOnBoard(dueSeen.day, dueSeen.label) : t.dueSeen(dueSeen.day, dueSeen.label)}
                <button type="button" className="mishu-btn mishu-btn-quiet" style={{ marginLeft: 6 }} onClick={() => setDueSeen(undefined)}>{t.dismiss}</button>
              </div>
            )}
          </section>

          {/* DOM 里按 id 排、叠放次序只靠 zIndex：提到最上面时不挪节点，不然按下去的那张被
              拔出来再插回去，浏览器会把这次点击丢掉。 */}
          {[...onDesk].sort((a, b) => (a.note.id < b.note.id ? -1 : a.note.id > b.note.id ? 1 : 0)).map(item => pinCard(item))}
        </div>
      </div>

      {/* 右下角：缩放、回到中间、整理桌面。 */}
      <div className="mishu-desk-tools mishu-desk-glass" role="toolbar" aria-label={t.deskLabel}>
        {onDesk.length === 0 ? null : (
          <>
            <span className="mishu-desk-note mishu-desk-tools-count">{t.deskCount(onDesk.length)}</span>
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
            <span className="mishu-desk-tools-sep" />
          </>
        )}
        <button type="button" className="mishu-desk-tool" aria-label={t.zoomOut} title={t.zoomOut} onClick={() => zoomBy(0.8)}>−</button>
        <button type="button" className="mishu-desk-tool" aria-label={t.recenter} title={t.recenter} onClick={() => setCam(homeCam(), true)}>
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5" fill="none" stroke="currentColor" strokeWidth="1.4" /><circle cx="8" cy="8" r="1.6" fill="currentColor" /></svg>
        </button>
        <button type="button" className="mishu-desk-tool" aria-label={t.zoomIn} title={t.zoomIn} onClick={() => zoomBy(1.25)}>+</button>
      </div>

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
  )
}
