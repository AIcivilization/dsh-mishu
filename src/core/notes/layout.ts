/**
 * 「随手贴」那面墙的摆位：哪几张贴到墙上了、各自贴在哪儿。
 *
 * 这不是便签本身的一部分（便签只有文字和状态），所以单独存一份 kv，页面整份
 * 写回。写回来的是用户拖出来的数字，不能直接信：进库前一律过一遍
 * `sanitizeLayout` —— 坐标夹在正负两万，倾角夹在正负八度，条数、键长都有上限。
 * 一份坏掉的布局只该让卡片回到中间，不该让记事本打不开。
 */

export interface NoteSpot {
  /** 世界坐标里的中心点。 */
  x: number
  y: number
  /** 倾角，度。 */
  r: number
  /** 大卡被拖过右下角之后的宽高；没拖过就没有这两个字段，用默认尺寸。 */
  w?: number
  h?: number
}

export interface NoteLayout {
  /** 贴在墙上的便签，按贴上去的先后排。 */
  pinned: string[]
  /** 每张墙上便签的位置；没贴的没有条目。 */
  spots: Record<string, NoteSpot>
}

export const MAX_PINNED = 80
export const MAX_SPOTS = 500
export const MAX_COORD = 20_000
export const MAX_TILT = 8
export const MAX_ID = 64
/** 大卡的宽高上下限，和 noteWall.ts 的 MIN_CARD / MAX_CARD 保持一致。 */
export const MIN_W = 220
export const MAX_W = 720
export const MIN_H = 132
export const MAX_H = 640

export function emptyLayout(): NoteLayout {
  return { pinned: [], spots: {} }
}

const isId = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '' && value.length <= MAX_ID

const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

const clamp = (value: number, limit: number): number => Math.max(-limit, Math.min(limit, value))

/** 尺寸不像坐标，负数和 0 都不是合理值：夹在上下限之间，越界就贴到边界上。 */
const within = (value: number, low: number, high: number): number =>
  Math.max(low, Math.min(high, value))

/** 整数化顺手把 -0 收成 0：两个值一样，但存进 JSON 和比较起来是两种东西。 */
const round = (value: number, digits: number): number => {
  const factor = 10 ** digits
  const out = Math.round(value * factor) / factor
  return out === 0 ? 0 : out
}

export function sanitizeLayout(value: unknown): NoteLayout {
  const out = emptyLayout()
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return out
  const raw = value as { pinned?: unknown; spots?: unknown }

  if (Array.isArray(raw.pinned)) {
    const seen = new Set<string>()
    for (const item of raw.pinned) {
      if (!isId(item) || seen.has(item)) continue
      seen.add(item)
      out.pinned.push(item)
      if (out.pinned.length >= MAX_PINNED) break
    }
  }

  if (raw.spots !== null && raw.spots !== undefined && typeof raw.spots === 'object' && !Array.isArray(raw.spots)) {
    let kept = 0
    for (const [key, spot] of Object.entries(raw.spots as Record<string, unknown>)) {
      if (kept >= MAX_SPOTS) break
      if (!isId(key) || spot === null || typeof spot !== 'object') continue
      const { x, y, r, w, h } = spot as { x?: unknown; y?: unknown; r?: unknown; w?: unknown; h?: unknown }
      const nx = num(x)
      const ny = num(y)
      if (nx === undefined || ny === undefined) continue
      const spotOut: NoteSpot = {
        x: round(clamp(nx, MAX_COORD), 0),
        y: round(clamp(ny, MAX_COORD), 0),
        r: round(clamp(num(r) ?? 0, MAX_TILT), 1),
      }
      // 尺寸只有两个都在、都是数时才认：只写了一个的，说明是半截数据，
      // 用默认尺寸比用「宽度对、高度默认」那个怪样子好。
      const nw = num(w)
      const nh = num(h)
      if (nw !== undefined && nh !== undefined) {
        spotOut.w = round(within(nw, MIN_W, MAX_W), 0)
        spotOut.h = round(within(nh, MIN_H, MAX_H), 0)
      }
      out.spots[key] = spotOut
      kept += 1
    }
  }

  // 只留还贴着的：已经不贴了的条目对谁都没用，留着只会越攒越多。
  const pinned = new Set(out.pinned)
  for (const key of Object.keys(out.spots)) {
    if (!pinned.has(key)) delete out.spots[key]
  }
  return out
}
