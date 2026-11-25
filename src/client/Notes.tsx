/**
 * 随手贴：一张一面墙的记事本。
 *
 * ---- 这一版和上一版的区别 ----
 * 上一版是「列表 + 详情」两栏。这一版把便签摊在墙上：正中间是写字的地方，没贴
 * 出去的便签围着它排成几圈，像手里摊开的牌；拖走一张，它就变成大卡，贴在墙上
 * 任何地方，下次打开还在那儿。
 *
 * 位置的归属要分清楚：便签本身只有文字和状态（`Note` 里没有坐标，也不该有），
 * 所以「贴在哪儿」单独存一份 kv（`notes.layout`，见 core/notes/layout.ts）。
 * Host 不认识的 id 会被剔掉，坏数据只会让卡片回中间，不会让记事本打不开。
 *
 * ---- 仍然不做的两件事 ----
 * 认出相似便签只提示、不合并；保存只发真正改过的字段（否则改个错字就把类别
 * 锁成「你手选的」，AI 再也改不动）。
 *
 * ---- 中间那块为什么不在世界坐标里 ----
 * 墙可以缩放。要是把写字区也放进世界，缩到 60% 时字就小到没法打字。所以它固定
 * 在视口正中，墙在它后面挪。代价是：把墙拖走之后，卡片可以滑到写字区底下 ——
 * 拖放手会让开（noteWall.ts 的 overHole），「复位视角」也能把镜头拉回来。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as RPointerEvent } from 'react'
import { NOTES_TEXT, NOTE_CATEGORY_KEYS } from './notes-text.ts'
import { settingsApi } from './api.ts'
import type { UiLang } from './text.ts'
import {
  MAX_CARD, MIN_CARD, ZOOM,
  buried, cardSize, computeStreak, dayKey, fitCam, freeSpot, indexTilt, overHole, toneOf,
  zoomAt,
  type Cam, type Size, type Slot, type Spot,
} from './noteWall.ts'
import type { NoteLayout, NoteSpot } from '../core/notes/layout.ts'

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

  const [layout, setLayout] = useState<NoteLayout>({ pinned: [], spots: {} })
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [zoomLabel, setZoomLabel] = useState(1)

  // 相机留在 ref 里：拖动和滚轮每帧只改 CSS 变量，不惊动 React。否则每挪一像素
  // 就重渲染一次这一整面墙。
  const cam = useRef<Cam>({ x: 0, y: 0, s: 1 })
  const stageRef = useRef<HTMLDivElement | null>(null)
  const worldRef = useRef<HTMLDivElement | null>(null)
  const fitted = useRef(false)
  const dragRef = useRef<{ id: string; node: HTMLElement; moved: boolean; x: number; y: number } | undefined>(undefined)
  // 拖完手一松，浏览器紧接着会补一个 click；那一下不是「我要打开这条」，
  // 只是拖动的尾巴。记下松手的时刻，紧跟着的点击就作废。
  const droppedAt = useRef(0)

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

  // 墙上的位置只读一次；之后每次拖动都是整份写回。
  useEffect(() => {
    let live = true
    void (async () => {
      const result = await post<{ layout: NoteLayout }>('/note-layout', { lang })
      if (!live || !result.ok) return
      setLayout(result.layout)
    })()
    return () => { live = false }
  }, [lang])

  const pushLayout = (next: NoteLayout) => {
    setLayout(next)
    void post('/note-layout', { lang, set: true, layout: next })
  }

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

  /** 有词时墙上只剩搜到的：300ms 防抖，过期的回答按顺序丢掉。 */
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

  /** 一条便签的新版本，同时落进墙、搜索结果和已打开的详情。 */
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

  // ── 相机 ──────────────────────────────────────────────────

  const applyCam = () => {
    const c = cam.current
    const stage = stageRef.current
    if (stage === null) return
    stage.style.setProperty('--cam-x', `${c.x}px`)
    stage.style.setProperty('--cam-y', `${c.y}px`)
    stage.style.setProperty('--cam-s', String(c.s))
  }

  const setCam = (next: Cam) => {
    cam.current = next
    applyCam()
    setZoomLabel(next.s)
  }

  // 台面量出尺寸后把镜头对准中间和第一圈；之后换档/搜索都不再自动改镜头，
  // 免得正看着一处、因为多了一条便签就把整面墙缩走。
  useEffect(() => {
    const stage = stageRef.current
    if (stage === null) return
    const observer = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect
      if (box === undefined) return
      setSize({ w: Math.round(box.width), h: Math.round(box.height) })
      if (!fitted.current && box.width > 40) {
        fitted.current = true
        setCam(fitCam(pinnedSpots(), { w: box.width, h: box.height }))
      }
    })
    observer.observe(stage)
    return () => observer.disconnect()
  }, [])

  const recentre = () => {
    const stage = stageRef.current
    const box = stage?.getBoundingClientRect()
    setCam(fitCam(pinnedSpots(), { w: box?.width ?? size.w, h: box?.height ?? size.h }))
  }

  // 滚轮要 preventDefault，所以只能自己挂原生监听（React 那层是 passive 的）。
  useEffect(() => {
    const stage = stageRef.current
    if (stage === null) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const box = stage.getBoundingClientRect()
      const at = { x: event.clientX - box.left, y: event.clientY - box.top }
      // ⌘/Ctrl + 滚轮缩放；不带修饰键就是平移（触控板两指滑动最顺手）。
      if (event.ctrlKey || event.metaKey) {
        setCam(zoomAt(cam.current, at, Math.exp(-event.deltaY * 0.0022), ZOOM))
        return
      }
      setCam({ ...cam.current, x: cam.current.x - event.deltaX, y: cam.current.y - event.deltaY })
    }
    stage.addEventListener('wheel', onWheel, { passive: false })
    return () => stage.removeEventListener('wheel', onWheel)
  }, [])

  const zoomBy = (factor: number) => {
    const box = stageRef.current?.getBoundingClientRect()
    const at = { x: (box?.width ?? size.w) / 2, y: (box?.height ?? size.h) / 2 }
    setCam(zoomAt(cam.current, at, factor, ZOOM))
  }

  // ── 摆位 ──────────────────────────────────────────────────

  const shown = found ?? notes
  /** 已经贴在墙上的 id：只认这一档里还看得见的那些（换档、搜索时旧的自然让开）。 */
  const pinned = useMemo(() => {
    const alive = new Set(shown.map(note => note.id))
    return layout.pinned.filter(id => alive.has(id))
  }, [layout.pinned, shown])

  /**
   * 墙上的位置：只有贴出来的大卡才有。索引条里的那些不在这里 —— 它们排在固定
   * 的一行里，不跟相机走，也不占墙上的地方。
   */
  const spots = useMemo(() => {
    const map = new Map<string, Slot>()
    const taken: Slot[] = []
    for (const note of shown) {
      if (!pinned.includes(note.id)) continue
      const stored = layout.spots[note.id]
      // 存下来的位置也不能全信：窗口换过、写字区大小改过、或者别处写进了一个
      // 整张都埋进玻璃底下的坐标，照着摆就会出现「卡片不见了」—— 它其实好好
      // 贴在写字区下面。读的时候过一遍同样的规矩，和拖动落下时走同一条路。
      // 只认「中心也埋进去了」：边缘伸进玻璃是被允许的摆法，不该被搬走。
      const chosen = stored === undefined || buried(stored) ? freeSpot(stored ?? { x: 0, y: 0, r: 0 }, taken) : stored
      const spot: Slot = { ...chosen, big: true }
      map.set(note.id, spot)
      taken.push(spot)
    }
    return map
  }, [shown, pinned, layout.spots])

  /** 这张卡现在应该出现在哪儿；还没算出来的先放正中（一帧的事）。 */
  const spotOf = (id: string): Slot => spots.get(id) ?? { x: 0, y: 0, r: 0 }

  /**
   * 取景要看的那几张：只有贴出来的大卡。底下那行索引是台面的一部分，位置固定，
   * `fitCam` 自己就按 HUB/INDEX 留了地方；把它们也算进来，卡片一多取景就一路缩，
   * 最后字小到读不成。
   */
  function pinnedSpots(): Slot[] {
    return [...spots.entries()]
      .filter(([id]) => pinned.includes(id))
      .map(([, spot]) => spot)
  }

  /** 谁已经在墙上占着位子：给拖动让路用。 */
  const takenSpots = (exceptId?: string): Slot[] =>
    [...spots.entries()]
      .filter(([id]) => id !== exceptId)
      .map(([, spot]) => ({ ...spot, big: true }))

  /**
   * 把一张卡贴上墙。返回它最终落在哪儿 —— 请求的位置可能压在写字区上被挪开，
   * 调用方（拖动结束时）要拿这个结果回写 DOM，否则 React 认为「值没变」而跳过
   * 更新，屏幕上就会留着拖到一半的位置。
   *
   * `size` 只有拉过右下角才传：没传就沿用原来存的那一份，再没有就用默认大小。
   */
  const pin = (id: string, spot: Spot, size?: Size): Spot => {
    const before = layout.spots[id]
    const wanted: Slot = {
      ...spot,
      big: true,
      ...size === undefined ? {} : size,
    }
    // 尺寸变了要先按新尺寸量一遍：把卡放大之后，原来那点空隙可能已经不够，
    // 而「压在写字区上」更是要按放大后的边算。
    const free = overHole(wanted) ? freeSpot(spot, takenSpots(id)) : spot
    // 拖到台子边上时卡片有一半会伸到看不见的地方（.mishu-desk 是 overflow:hidden），
    // 松手后它还在那儿，可你再也抓不着了。落点先夹到屏幕里，再换回世界坐标：
    // 屏幕坐标 = cam + world * s，反过来 world = (屏幕 - cam) / s。
    const stage = stageRef.current?.getBoundingClientRect()
    const c = cam.current
    const box = cardSize(wanted)
    const clampAxis = (value: number, span: number, view: number, shift: number): number => {
      // 留 10px 缝：贴着边框停住的卡看着像被粘住了，手上也不容易再抓住它。
      const half = (span * c.s) / 2 + 10
      const spotOnScreen = shift + value * c.s
      const low = Math.min(half, view / 2)
      const high = Math.max(view - half, view / 2)
      return (Math.min(high, Math.max(low, spotOnScreen)) - shift) / c.s
    }
    const safe: Spot = stage
      ? {
          x: clampAxis(free.x, box.w, stage.width, c.x),
          y: clampAxis(free.y, box.h, stage.height, c.y),
          r: free.r,
        }
      : free
    const settled: Spot = { x: Math.round(safe.x), y: Math.round(safe.y), r: Math.round(safe.r * 10) / 10 }
    const kept: NoteSpot = size === undefined
      ? { ...settled, ...before?.w === undefined ? {} : { w: before.w, h: before.h } }
      : { ...settled, w: Math.round(size.w), h: Math.round(size.h) }
    const next: NoteLayout = {
      pinned: pinned.includes(id) ? pinned : [...layout.pinned.filter(x => x !== id), id],
      spots: { ...layout.spots, [id]: kept },
    }
    pushLayout(next)
    return settled
  }

  const unpin = (id: string) => {
    const spotsNext = { ...layout.spots }
    delete spotsNext[id]
    pushLayout({ pinned: layout.pinned.filter(x => x !== id), spots: spotsNext })
  }

  const unpinAll = () => pushLayout({ pinned: [], spots: {} })

  // ── 拖 ────────────────────────────────────────────────────

  /** 屏幕上的一点换算成世界坐标（卡片位置用的就是这套）。 */
  const toWorld = (clientX: number, clientY: number): { x: number; y: number } => {
    const box = stageRef.current?.getBoundingClientRect()
    const c = cam.current
    return { x: (clientX - (box?.left ?? 0) - c.x) / c.s, y: (clientY - (box?.top ?? 0) - c.y) / c.s }
  }

  const startPan = (event: RPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    const stage = event.currentTarget
    const start = { px: event.clientX, py: event.clientY, cx: cam.current.x, cy: cam.current.y }
    const id = event.pointerId
    stage.setPointerCapture(id)
    stage.dataset.dragging = '1'
    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== id) return
      setCam({
        x: start.cx + (moveEvent.clientX - start.px),
        y: start.cy + (moveEvent.clientY - start.py),
        s: cam.current.s,
      })
    }
    const end = () => {
      delete stage.dataset.dragging
      stage.removeEventListener('pointermove', move)
      stage.removeEventListener('pointerup', end)
      stage.removeEventListener('pointercancel', end)
      if (stage.hasPointerCapture(id)) stage.releasePointerCapture(id)
    }
    stage.addEventListener('pointermove', move)
    stage.addEventListener('pointerup', end)
    stage.addEventListener('pointercancel', end)
  }

  /**
   * 拖一张卡。拖动过程中只改这一个节点的 transform（不 setState）：整面墙跟着
   * 重渲染的话，手指会明显感觉到黏。松手时把位置写回布局，也就是这一刻它才算
   * 「贴上去了」——没挪动就是点了一下，打开详情。
   */
  const startCard = (event: RPointerEvent<HTMLDivElement>, note: NoteView) => {
    if (event.button !== 0) return
    event.stopPropagation()
    const node = event.currentTarget
    const card = node.querySelector<HTMLElement>('.mishu-desk-card')
    if (card === null) return
    const from = spotOf(note.id)
    const origin = toWorld(event.clientX, event.clientY)
    const pointerId = event.pointerId
    dragRef.current = { id: note.id, node, moved: false, x: from.x, y: from.y }
    card.dataset.dragging = '1'
    node.setPointerCapture(pointerId)

    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return
      const now = toWorld(moveEvent.clientX, moveEvent.clientY)
      const dx = now.x - origin.x
      const dy = now.y - origin.y
      const drag = dragRef.current
      if (drag === undefined) return
      if (!drag.moved && Math.hypot(dx, dy) < 3 / cam.current.s) return
      drag.moved = true
      drag.x = from.x + dx
      drag.y = from.y + dy
      node.style.transform = `translate3d(${drag.x}px,${drag.y}px,0)`
      node.dataset.dragging = '1'
    }
    const end = () => {
      node.removeEventListener('pointermove', move)
      node.removeEventListener('pointerup', end)
      node.removeEventListener('pointercancel', end)
      if (node.hasPointerCapture(pointerId)) node.releasePointerCapture(pointerId)
      delete card.dataset.dragging
      delete node.dataset.dragging
      const drag = dragRef.current
      dragRef.current = undefined
      // 没挪动：这是一次点击，交回给 onClick 处理。
      if (drag === undefined || !drag.moved) {
        node.style.transform = `translate3d(${from.x}px,${from.y}px,0)`
        return
      }
      node.style.transform = ''
      // 挪了：这张卡从此贴在墙上，位置换成松手处。落在写字区上会被挪开，
      // 所以要把最终位置写给 DOM —— 拖的时候是绕过 React 直接写的 transform，
      // 而 React 只会在「值变了」时重绘；要是让它自己看着办，就可能留下一段
      // 停在手指底下、和布局对不上的内联样式。
      const settled = pin(note.id, { x: drag.x, y: drag.y, r: from.r })
      node.style.transform = `translate3d(${settled.x}px,${settled.y}px,0)`
      droppedAt.current = Date.now()
    }
    node.addEventListener('pointermove', move)
    node.addEventListener('pointerup', end)
    node.addEventListener('pointercancel', end)
  }

  /**
   * 从索引条里把一张拖出来。这是「把这一条贴到墙上」的动作：索引里那格只是被
   * 手指带着走，真正落地的是松手处那张大卡。
   *
   * 索引不跟相机走，墙跟 —— 所以落点在屏幕上是手指那儿，换算成世界坐标要过
   * `toWorld`。直接用屏幕像素贴上去，缩到 70% 时松手，卡会落在离手指偏远的
   * 地方，看着像「它自己跑过去了」。
   *
   * 拖动中把这一格稍微抬起来一点（scale + shadow），是给它一个「被拎出来」的
   * 样子；松手后它回到行里，因为这条从此刻起也在墙上了（索引里仍然留着）。
   */
  const startTile = (event: RPointerEvent<HTMLButtonElement>, note: NoteView) => {
    if (event.button !== 0) return
    event.stopPropagation()
    const el = event.currentTarget
    // 拉着牌子往外走的时候它得能走出索引条 —— 那条子是 overflow-x:auto，不放开
    // 就会把牌子裁在行内，看着像拖不动，其实是画不出来。
    const strip = el.closest<HTMLElement>('.mishu-desk-index')
    const origin = { x: event.clientX, y: event.clientY }
    const pointerId = event.pointerId
    let moved = false
    el.setPointerCapture(pointerId)

    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return
      const dx = moveEvent.clientX - origin.x
      const dy = moveEvent.clientY - origin.y
      // 手抖一两像素不算「想把它贴出去」，那只是一下点击。
      if (!moved && Math.hypot(dx, dy) < 6) return
      if (!moved) {
        moved = true
        el.dataset.pulling = '1'
        if (strip !== null) strip.dataset.pulling = '1'
      }
      el.style.transform = `translate(${dx}px,${dy}px) rotate(var(--tilt)) scale(1.06)`
    }
    const end = (upEvent: PointerEvent) => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', end)
      el.removeEventListener('pointercancel', end)
      if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId)
      delete el.dataset.pulling
      if (strip !== null) delete strip.dataset.pulling
      el.style.transform = ''
      if (!moved) return
      const at = toWorld(upEvent.clientX, upEvent.clientY)
      // 贴在墙上的已经在墙上了：从索引里拖它，是把它挪到松手那儿，而不是又贴一张。
      pin(note.id, { x: Math.round(at.x), y: Math.round(at.y), r: indexTilt(note.id) })
      droppedAt.current = Date.now()
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', end)
    el.addEventListener('pointercancel', end)
  }

  /**
   * 拉大卡的右下角。和拖位置一样，过程中只改这一个节点的宽高，不 setState ——
   * 每帧重算整面墙的位置，手指会明显跟不上。松手时写回布局，尺寸才算定了。
   *
   * 缩放和相机是两套坐标：手指移动的是屏幕上的像素，除以 `cam.s` 才是卡长出来
   * 多少，否则缩到 70% 时拉一段，卡只长三分之二。
   */
  const startResize = (event: RPointerEvent<HTMLDivElement>, note: NoteView) => {
    if (event.button !== 0) return
    event.stopPropagation()
    const handle = event.currentTarget
    const face = handle.closest<HTMLElement>('.mishu-desk-card')
    const node = handle.closest<HTMLElement>('.mishu-desk-node')
    if (face === null || node === null) return
    const from = spotOf(note.id)
    const start = cardSize(from)
    const origin = { x: event.clientX, y: event.clientY }
    const pointerId = event.pointerId
    let size = start
    handle.setPointerCapture(pointerId)
    face.dataset.resizing = '1'

    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return
      const dx = (moveEvent.clientX - origin.x) / cam.current.s
      const dy = (moveEvent.clientY - origin.y) / cam.current.s
      // 卡是以中心为锚摆的，拉右边的时候宽度长一倍要两倍地加，否则鼠标跑掉。
      const w = Math.max(MIN_CARD.w, Math.min(MAX_CARD.w, start.w + dx * 2))
      const h = Math.max(MIN_CARD.h, Math.min(MAX_CARD.h, start.h + dy * 2))
      size = { w: Math.round(w), h: Math.round(h) }
      face.style.width = `${size.w}px`
      face.style.height = `${size.h}px`
    }
    const end = () => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', end)
      handle.removeEventListener('pointercancel', end)
      if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId)
      delete face.dataset.resizing
      face.style.width = ''
      face.style.height = ''
      if (size.w === start.w && size.h === start.h) return
      const settled = pin(note.id, from, size)
      // 换到别处了就把位置也写给 DOM，理由和拖动那边一样。
      const moved = settled.x !== from.x || settled.y !== from.y
      if (moved) node.style.transform = `translate3d(${settled.x}px,${settled.y}px,0)`
      droppedAt.current = Date.now()
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', end)
    handle.addEventListener('pointercancel', end)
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
    // 墙清空再读：否则切档的那一瞬间会拿上一档的便签当这一档的先显示出来。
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
    // 改过的状态都不是当前这一档的，便签会从墙上走掉，详情也就没有对象了。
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
    unpin(note.id)
    closeDetail()
    void load(view)
  }

  // ── 渲染 ──────────────────────────────────────────────────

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
  const emptyText = (): string => found !== undefined
    ? t.searchEmpty(query.trim())
    : view === 'live' ? t.emptyLive : view === 'archived' ? t.emptyArchived : t.emptyTrash

  /**
   * 墙上的那张大即时贴。只有贴出来的才有 —— 这里是「我正看着哪几张」，不是清单。
   */
  const wallCard = (note: NoteView, index: number) => {
    const spot = spotOf(note.id)
    const active = openId === note.id
    const title = headingOf(note, t.noTitle)
    const box = cardSize(spot)
    return (
      <div
        key={note.id}
        className="mishu-desk-node"
        data-card={note.id}
        style={{
          transform: `translate3d(${spot.x}px,${spot.y}px,0)`,
          ['--i' as string]: String(index),
        }}
        onPointerDown={(event) => startCard(event, note)}
        onClick={() => {
          // 刚拖完的那一下点击是拖动的尾巴，不当成打开。
          if (Date.now() - droppedAt.current < 260) return
          pick(note)
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          pick(note)
        }}
        role="button"
        tabIndex={0}
        aria-expanded={active}
        aria-label={title}
      >
        <div className="mishu-desk-sit" style={{ transform: `translate(-50%,-50%) rotate(${spot.r}deg)` }}>
          <div
            className={`mishu-desk-card tone-${toneOf(note.category)}`}
            data-size="big"
            data-open={active ? '1' : '0'}
            style={{ width: box.w, height: box.h }}
          >
            <div className="mishu-desk-top-row">
              <span className="mishu-desk-cat" title={sourceName(note)}>{categoryName(note.category)}</span>
              {note.aiBadge ? <span className="mishu-desk-ai" title={note.aiStale ? t.aiStaleTitle : t.aiBadgeTitle}>AI</span> : null}
              {note.aiState === 'pending' || note.aiState === 'running' ? <span>{t.aiWorking}</span> : null}
              <span style={{ marginLeft: 'auto' }}>{note.when}</span>
            </div>
            <div className="mishu-desk-title">{title}</div>
            {note.text.trim() === title.trim() ? null : <div className="mishu-desk-preview">{note.text}</div>}
            {note.aiPoints.length === 0 ? null : (
              <ul className="mishu-desk-points">{note.aiPoints.slice(0, 3).map((point, i) => <li key={`${note.id}-p${i}`}>{point}</li>)}</ul>
            )}
            <div className="mishu-desk-foot">
              {note.aiTodos.length === 0 ? null : <span>{t.todoCount(note.aiTodos.length)}</span>}
              {note.dueDay === null ? null : <span>{t.dueOn(note.dueDay)}</span>}
              {note.seriesId === null ? null : <span>{t.isReminder}</span>}
              {note.categorySource === 'user' ? <span title={t.userPickedTitle}>{t.userPicked.replace(' · ', '')}</span> : null}
              {note.tags.slice(0, 4).map(tag => <span key={tag}>#{tag}</span>)}
            </div>
            {/* 右下角那个角标：拉着改大小。贴在卡片里面，所以跟着卡片一起倾
                斜、一起缩放；pointerdown 停在上头，免得一拉就把卡片拎起来。 */}
            <div
              className="mishu-desk-grip"
              data-resize={note.id}
              role="separator"
              aria-label={t.resizeCard}
              title={t.resizeCard}
              onPointerDown={(event) => startResize(event, note)}
            />
          </div>
        </div>
      </div>
    )
  }

  /**
   * 索引条里的一格。它是一块牌子，不是缩小的便签：只留类别和头几个字，扫一眼
   * 认得出是哪条就够。读内容去点开详情，要看它就拖到墙上。
   *
   * 贴在墙上的那些仍然留在索引里，只是多一个点——索引回答「我有哪些」，墙回答
   * 「我正看着哪几张」，把贴出去的一条从索引里抹掉，手里的牌就越用越少。
   */
  const tile = (note: NoteView, index: number) => {
    const onWall = pinned.includes(note.id)
    const active = openId === note.id
    const title = headingOf(note, t.noTitle)
    return (
      <button
        key={note.id}
        type="button"
        className={`mishu-desk-tile tone-${toneOf(note.category)}`}
        data-tile={note.id}
        data-wall={onWall ? '1' : undefined}
        data-open={active ? '1' : undefined}
        style={{ ['--tilt' as string]: `${indexTilt(note.id)}deg`, ['--i' as string]: String(index) }}
        title={`${categoryName(note.category)} · ${title}`}
        aria-label={title}
        onPointerDown={(event) => startTile(event, note)}
        onClick={() => {
          if (Date.now() - droppedAt.current < 260) return
          pick(note)
        }}
      >
        <span className="mishu-desk-tile-cat">{categoryName(note.category)}</span>
        <span className="mishu-desk-tile-name">{title}</span>
        {onWall ? <i className="mishu-desk-tile-dot" aria-hidden="true" /> : null}
      </button>
    )
  }

  return (
    <div className="mishu-desk" data-mishu-notes="" data-sheet={openNote === undefined ? undefined : 'on'}>
      <div className="mishu-desk-ambient" aria-hidden="true"><i /><i /><i /></div>

      <div
        className="mishu-desk-stage"
        ref={stageRef}
        onPointerDown={startPan}
        role="presentation"
      >
        {/* 墙上只放贴出来的大卡。没贴的那些在底下的索引条里 —— 那是「有哪些」，
            这里是「哪几张我正看着」。 */}
        <div className="mishu-desk-world" ref={worldRef}>
          {shown.map((note, index) => pinned.includes(note.id) ? wallCard(note, index) : null)}
        </div>

        {/* 正中那块：固定在视口中央，不随墙缩放，缩到多远都还能写字。
            宽高和居中都交给样式表（.mishu-desk-hub / .mishu-desk-hub-in），
            这边只负责内容。 */}
        <div
          className="mishu-desk-hub"
          data-hub="1"
          onPointerDown={(event) => event.stopPropagation()}
        >
          <div className="mishu-desk-hub-in">
            <div className="mishu-desk-hub-line">
              <span className="mishu-desk-hub-day">
                {new Date().getFullYear()} · {new Date().getMonth() + 1} 月 {new Date().getDate()} 日
                {streak > 0 ? ` · ${t.streakDays(streak)}` : ''}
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
              rows={1}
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

        {/* 索引条：写字区正下方那一行牌子。它钉在视口里，不跟相机缩放 —— 一块小
            图标而已，缩到 70% 还看不清字就失去意义了。往两边溢出时横着滚。 */}
        <div
          className="mishu-desk-index"
          data-index="1"
          onPointerDown={(event) => event.stopPropagation()}
        >
          <div className="mishu-desk-index-in">
            {shown.map((note, index) => tile(note, index))}
          </div>
          {shown.length === 0 || pinned.length > 0 ? null : <div className="mishu-desk-note mishu-desk-index-hint">{t.indexHint}</div>}
        </div>

        {/* 顶上一排：三档 + 搜索。都挂在玻璃上，不参与墙的挪动。 */}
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

        {/* 底下的胶囊条：缩放、复位、让卡片归位。 */}
        <div className="mishu-desk-dock mishu-desk-glass" onPointerDown={(event) => event.stopPropagation()}>
          <button type="button" onClick={() => zoomBy(1 / 1.22)} aria-label={t.zoomOut}>−</button>
          <button type="button" className="zoom" onClick={recentre} title={t.resetView}>{Math.round(zoomLabel * 100)}%</button>
          <button type="button" onClick={() => zoomBy(1.22)} aria-label={t.zoomIn}>+</button>
          <span className="sep" />
          <button type="button" onClick={recentre}>{t.resetView}</button>
          <button type="button" disabled={pinned.length === 0} onClick={unpinAll}>{t.unpinAll}</button>
        </div>

        {shown.length === 0 && !loading ? (
          <div className="mishu-desk-note" style={{ position: 'absolute', left: '50%', bottom: 84, transform: 'translateX(-50%)', textAlign: 'center', maxWidth: 420 }}>
            {emptyText()}
          </div>
        ) : null}

        {msg === undefined ? null : (
          <div className={`mishu-desk-toast mishu-desk-glass${msg.bad ? ' bad' : ''}`} role="status">
            <span>{msg.bad ? `${t.failed}${msg.text}` : msg.text}</span>
            <button type="button" className="mishu-btn mishu-btn-quiet" onClick={() => setMsg(undefined)}>{t.dismiss}</button>
          </div>
        )}

        {openNote === undefined ? null : (
          <div className="mishu-desk-sheet mishu-desk-glass" onPointerDown={(event) => event.stopPropagation()}>
            <div className="mishu-desk-sheet-head">
              <div style={{ flex: '1 1 auto', minWidth: 0 }}>
                <h2>{headingOf(openNote, t.noTitle)}</h2>
                <div style={{ ...ROW, marginTop: 5 }}>
                  <span style={TAG} title={sourceName(openNote)}>{categoryName(openNote.category)}</span>
                  <span style={{ fontSize: 11, color: FAINT }}>{openNote.when}</span>
                  {openNote.aiBadge ? <span className="mishu-desk-ai" title={openNote.aiStale ? t.aiStaleTitle : t.aiBadgeTitle}>AI</span> : null}
                  {openNote.dueDay === null ? null : <span style={{ fontSize: 11, color: FAINT }}>{t.dueOn(openNote.dueDay)}</span>}
                  {pinned.includes(openNote.id) ? <span style={{ fontSize: 11, color: FAINT }}>{t.pinned}</span> : null}
                </div>
              </div>
              <button type="button" className="mishu-btn mishu-btn-quiet" onClick={closeDetail}>{t.close}</button>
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
                    {/* 墙上这张卡可以取回中间：位置没了，便签还在。 */}
                    {pinned.includes(openNote.id)
                      ? <button type="button" className="mishu-btn" disabled={acting !== undefined} onClick={() => unpin(openNote.id)}>{t.unpin}</button>
                      : null}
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
          </div>
        )}
      </div>
    </div>
  )
}
