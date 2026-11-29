/**
 * 随手贴那面墙的几何：正中一块写字区，底下排一行索引，贴出去的大即时贴落在墙上。
 *
 * 只有纯计算，不碰 DOM，也不碰 React —— 这样摆位可以被单独推演，出问题时先
 * 怀疑它，而不是怀疑渲染。
 *
 * ---- 索引和墙是两件事 ----
 * 底下那一行是**索引**：把手里有哪些便签列出来，扫一眼就知道存了什么，看中哪
 * 一张就拖出去贴成大的。它不显示便签内容，也不跟着墙缩放——一块小图标而已。
 * 索引是固定在视口里的界面件，和写字区一样不参与相机变换；只有拖出来的大卡才
 * 进入世界坐标。
 *
 * 墙上是**大即时贴**：真正贴在界面上、可以随手挪、可以拉大拉小的那张。索引里的
 * 每一条始终在索引里，贴上去只是多了一张大的，不是把这一条从索引里拿走——索引
 * 是「有哪些」，墙是「哪几张我正看着」。这两件事混在一起的话，贴出去一条就从
 * 手里的牌里少一张，越用越空，最后看到的是零散几张，而不是我的全部。
 *
 * ---- 为什么不再围成一圈 ----
 * 早先没贴出去的卡绕着写字区排成几圈，像手里摊开的牌。可是墙一宽，那几圈就
 * 成了一个大圆环，中间空得能再放一桌子东西，而真正的便签被推到老远。现在改成
 * 写字区正下方一行，视线不用离开输入框就看得到。
 */

export interface Spot {
  x: number
  y: number
  r: number
}

/**
 * 墙上占着的一块地方。`big` 决定按哪套尺寸判重叠：贴着的大卡默认 372 宽，
 * 一行里的小卡只有 168 —— 一律按大卡算，小卡之间就会显得隔了半个空档。
 * `w`/`h` 是大卡被拖过右下角之后的实际大小，没拖过就没有这两个字段。
 */
export interface Slot extends Spot {
  big?: boolean
  w?: number
  h?: number
}

export interface Size {
  w: number
  h: number
}

/**
 * 底下一行里的一张索引卡。它是一块「小图标」，不是缩小的便签：一行放得下高
 * 度、放不下内容，真要读就去点开详情或者拖出来贴成大的。
 */
export const TILE: Size = { w: 136, h: 48 }
/** 贴在桌面上的中卡片：一张即时贴的大小，随手拖着走，点开才是能编辑的大卡片。 */
export const MID: Size = { w: 232, h: 186 }
/** 拖出来贴在墙上的大卡：没被拖过右下角时就是这个大小。 */
export const BIG: Size = { w: 372, h: 300 }
/** 大卡能被缩到多小、放到多大。窄过 220 一行放不下几个字，高过 640 一屏就它了。 */
export const MIN_CARD: Size = { w: 220, h: 132 }
export const MAX_CARD: Size = { w: 720, h: 640 }

/**
 * 台面上固定不动的一块。`dy` 是它的中心相对台面正中的上下偏移。
 *
 * 写字区那一块的 `dy` 必须是 0：它是在样式表里用 `left:50%;top:50%` 钉在台面
 * 正中的，不跟着相机走。这里要是写成负数，几何上以为它挪上去了，屏幕上它还在
 * 正中，底下那一行就会压着输入框 —— 看着像「索引贴在写字区上」，其实是两套
 * 坐标各说各话。
 */
export interface Rect { w: number; h: number; dy: number }

/**
 * 正中那一桌（世界坐标原点）：日期、一排邮票似的小卡片、输入框。卡片不许压在上面，
 * 也不许压在它下面那一行（「让 AI 整理」和提示）上。
 *
 * 这几个数字要和 deskStyles.ts 里 `.mishu-desk-hero` 的实际尺寸跟得上：它宽 560，
 * 顶边钉在 -HUB.h/2（-110），核心部分正好 220 高；对不上就会出现「卡片明明没压上去，
 * 却被推走」，或者反过来。INDEX 是下面那一行提示：从 110+DECK_GAP 起，高 56。
 */
export const HUB: Rect = { w: 560, h: 220, dy: 0 }
/** 写字台下面那一行（整理开关、提示、「记过类似的」）。它和 `HUB` 一起构成「桌子」。 */
export const INDEX: Rect = { w: 560, h: 56, dy: 154 }
/** 写字区和索引条之间留的缝。 */
export const DECK_GAP = 16
/** 整桌（写字区 + 缝 + 索引条）的高度，取景要框住它。 */
export const DECK_H = HUB.h + DECK_GAP + INDEX.h

const DECK: Rect[] = [HUB, INDEX]

const clampSize = (value: number, low: number, high: number): number =>
  Math.max(low, Math.min(high, value))

/** 一张卡的实际尺寸。索引卡不跟着 resize 走，它的大小由那一行决定。 */
export function cardSize(spot: { big?: boolean; w?: number; h?: number }): Size {
  if (spot.big !== true) return TILE
  return {
    w: clampSize(spot.w ?? BIG.w, MIN_CARD.w, MAX_CARD.w),
    h: clampSize(spot.h ?? BIG.h, MIN_CARD.h, MAX_CARD.h),
  }
}

/**
 * 这块地方压着正中那一桌吗。按卡自己的尺寸算：拿大卡的 372×300 去量索引卡，
 * 整行都会被判成「压着写字区」而被推走 —— 明明离开还差着半个卡身。
 *
 * 索引卡只看写字区：它自己就排在那一行的格子里，连那一行也算「压住了」的话，
 * 整行一个合法位子都没有，每张都会被推走。大卡两块都得让 —— 只让开写字区，
 * 大卡正好压在那行索引上，看着像把索引盖住了。
 */
const coversDeck = (spot: Spot, size: Size, whole: boolean): boolean =>
  (whole ? DECK : [HUB]).some(rect =>
    Math.abs(spot.x) < (rect.w + size.w) / 2
    && Math.abs(spot.y - rect.dy) < (rect.h + size.h) / 2)

/** 稳定散列：同一张卡每次拿到的抖动一样，不会每帧乱跳。 */
export function hash(id: string): number {
  let h = 2166136261
  for (let i = 0; i < id.length; i += 1) {
    h ^= id.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return Math.abs(h)
}

/**
 * 索引卡片叠得太挤时错开多少：负二到正二度，按 id 定。叠着的时候每张都露出
 * 左边一道，角度各不相同才看得出「这里有一叠」而不是一块厚纸。
 */
export function indexTilt(id: string): number {
  const unit = (hash(id) % 1000) / 1000
  return Math.round((unit * 4 - 2) * 10) / 10 || 0
}

/**
 * 这张卡是不是已经被玻璃整个盖住了（中心点落在写字区或那行索引里）。
 *
 * 和 `overHole` 不是一回事，两个不能混用：拖动落下时用 `overHole`，只要压着一
 * 点就挪开，免得刚贴上的卡被玻璃切掉半个角；读存下来的位置时只认「中心都埋进
 * 去了」这种真的没法要的情况 —— 用户把大卡拉大、边缘伸到那一行上面，是他自己
 * 摆的样子，下次打开不该被搬到别处去。
 */
export const buried = (spot: Slot): boolean =>
  (spot.big === true ? DECK : [HUB]).some(rect =>
    Math.abs(spot.x) < rect.w / 2 && Math.abs(spot.y - rect.dy) < rect.h / 2)

/**
 * 这个位置放不放得下：不压正中那一桌，也不压已经有主的卡。
 * 小卡排成一行、大卡拖放，认的是同一条规矩；只是各自按自己的尺寸算。
 */
export const spotFree = (spot: Slot, taken: Slot[], gap = 12): boolean => {
  const here = cardSize(spot)
  // 大卡两块都让开；索引卡只让开写字区 —— 它本来就是排在那一格上的。
  if (coversDeck(spot, here, spot.big === true)) return false
  return !taken.some(other => {
    const there = cardSize(other)
    return Math.abs(spot.x - other.x) < (here.w + there.w) / 2 + gap
      && Math.abs(spot.y - other.y) < (here.h + there.h) / 2 + gap
  })
}

/** 这张卡是不是压着正中那一桌（拖放时用来决定要不要让开）。 */
export const overHole = (spot: Slot): boolean => coversDeck(spot, cardSize(spot), true)

/**
 * 给一张卡找个不压住别人、也不压住正中那一桌的地方：从 `from` 出发按黄金角往外
 * 试，撞到已经有卡的位子就往下一格。找不到就落在最外圈，宁可叠一张也不堆在正中。
 */
export function freeSpot(from: Spot, taken: Slot[], size?: Size): Spot {
  for (let i = 0; i < 160; i += 1) {
    const angle = i * 2.39996
    const radius = i === 0 ? 0 : 120 + 92 * Math.sqrt(i)
    const spot: Slot = {
      x: Math.round(from.x + Math.cos(angle) * radius),
      y: Math.round(from.y + Math.sin(angle) * radius),
      r: 0,
      big: true,
      ...size === undefined ? {} : { w: size.w, h: size.h },
    }
    if (spotFree(spot, taken, 24)) return { x: spot.x, y: spot.y, r: 0 }
  }
  return { x: Math.round(from.x), y: Math.round(from.y), r: 0 }
}

/** 相机：世界坐标里那一小块被搬到视口正中，缩放 `s`。 */
export interface Cam { x: number; y: number; s: number }

/**
 * 取景：正中那一桌，加上给进来的这几张大卡。一张卡都没贴出来的时候就是「整桌
 * 居中、原大」—— 那时墙上本来就只有桌子和底下那行索引，缩进或拉远都是多余的。
 *
 * 不封顶到 1 以上：窗口再大，卡还是原大，放大只是把它们拉开距离，没有意义。
 */
export function fitCam(spots: Slot[], view: { w: number; h: number }): Cam {
  let halfX = Math.max(HUB.w, INDEX.w) / 2 + 24
  let halfY = Math.max(Math.abs(HUB.dy) + HUB.h / 2, Math.abs(INDEX.dy) + INDEX.h / 2) + 16
  for (const spot of spots) {
    const size = cardSize(spot)
    halfX = Math.max(halfX, Math.abs(spot.x) + size.w / 2)
    halfY = Math.max(halfY, Math.abs(spot.y) + size.h / 2)
  }
  const w = view.w > 0 ? view.w : 1000
  const h = view.h > 0 ? view.h : 700
  // 上下留的边比左右多：顶上那条档位和搜索、底下的缩放条是浮在台面上的，
  // 只留左右那么多，最上面一张牌会正好钻进玻璃底下。
  const room = Math.min(1, (w - 88) / (halfX * 2), (h - 124) / (halfY * 2))
  return { x: w / 2, y: h / 2, s: Math.max(0.3, room) }
}

/**
 * 平移能拖多远：离「回到中间」那个机位超过这个距离，就不再是「桌面还在附近」，
 * 而是「拖丢了」。按视口大小算，窗口越大能拖的也越远。
 */
export function panLimit(view: { w: number; h: number }): { x: number; y: number } {
  return { x: view.w * 0.9 + 160, y: view.h * 0.9 + 160 }
}

/**
 * 橡皮筋：超出 `limit` 之后，拖得越多，实际挪动的越少（但永远不会卡死不动），
 * 就是手机上拉到头那种阻力感。
 */
function rubberBand(delta: number, limit: number): number {
  if (Math.abs(delta) <= limit) return delta
  const sign = Math.sign(delta)
  const extra = Math.abs(delta) - limit
  return sign * (limit + limit * 0.6 * (1 - limit / (limit + extra * 0.6)))
}

/**
 * 把一次平移收在「回到中间」那个机位附近：`elastic` 时是拖着的手感（橡皮筋，
 * 允许拖出一截，但越往外越沉）；松手后用 `elastic: false` 硬夹一次，超出的那截
 * 直接弹回边界，不留在拉伸区里。
 */
export function clampPan(cam: Cam, home: Cam, view: { w: number; h: number }, elastic: boolean): Cam {
  const limit = panLimit(view)
  const dx = cam.x - home.x
  const dy = cam.y - home.y
  if (elastic) return { x: home.x + rubberBand(dx, limit.x), y: home.y + rubberBand(dy, limit.y), s: cam.s }
  return {
    x: home.x + Math.max(-limit.x, Math.min(limit.x, dx)),
    y: home.y + Math.max(-limit.y, Math.min(limit.y, dy)),
    s: cam.s,
  }
}

/** 以视口里某个点为锚缩放：鼠标底下的那张卡不动。 */
export function zoomAt(cam: Cam, at: { x: number; y: number }, scale: number, limit: { min: number; max: number }): Cam {
  const s = Math.max(limit.min, Math.min(limit.max, cam.s * scale))
  const k = s / cam.s
  return { x: at.x - (at.x - cam.x) * k, y: at.y - (at.y - cam.y) * k, s }
}

export const ZOOM = { min: 0.28, max: 1.9 }

/** 本地日历日，用来数「连续记录几天」。 */
export function dayKey(at: number): string {
  const date = new Date(at)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/**
 * 连续记录了几天。今天还没记就从昨天往回数 —— 一天还没过完，
 * 不该因为上午还没动笔就把连续纪录清零。
 */
export function computeStreak(days: Set<string>, now = Date.now()): number {
  const cursor = new Date(now)
  if (!days.has(dayKey(cursor.getTime()))) cursor.setDate(cursor.getDate() - 1)
  let streak = 0
  while (days.has(dayKey(cursor.getTime()))) {
    streak += 1
    cursor.setDate(cursor.getDate() - 1)
  }
  return streak
}

/** 六个类别六个调子；不认识的类别落到最后一个，不额外造颜色。 */
const TONES: Record<string, number> = { 工作: 0, 想法: 1, 待办: 2, 参考: 3, 生活: 4, 未分类: 5 }

export function toneOf(category: string): number {
  return TONES[category] ?? 5
}

export const reducedMotion = (): boolean =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
