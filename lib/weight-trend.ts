/**
 * 體重 7 天平均＋趨勢：學員端首頁與進度頁的唯一算法。
 *
 * 2026-12 走查：首頁「7 天平均 87.0」、進度頁「最新均值 85.3」（後者是最近 7 筆、不是最近 7 天），
 * 同一頁又同時寫「增長停滯」（引擎）跟「體重連續上升 85→87」（最近 4 筆、可能跨好幾個月）。
 * 現在：
 *   - avg7  = 今天往前 7 個日曆天（含今天）的平均（同一天多筆取最後一筆）
 *   - 前一週 = 第 8～14 天的平均
 *   - 資料不足（這 7 天 < 3 筆、或前一週 < 2 筆）→ trend = 'insufficient'，不下任何趨勢結論
 *   - |差| < 0.2kg → flat；否則 up / down
 *
 * 純函式，today 用參數傳（YYYY-MM-DD，台灣日），方便測試。
 */

export interface WeightPoint {
  date: string
  weight?: number | string | null
}

export type WeightTrendDirection = 'up' | 'down' | 'flat' | 'insufficient'

export interface WeightTrend {
  /** 近 7 天平均（1 位小數）；近 7 天沒有任何紀錄 → null */
  avg7: number | null
  /** 近 7 天筆數 */
  n7: number
  /** 前一週（第 8～14 天）平均（1 位小數） */
  prevAvg7: number | null
  nPrev: number
  /** avg7 − prevAvg7（1 位小數）；資料不足 → null */
  delta: number | null
  /** 週變化率 %（2 位小數）；資料不足 → null */
  weeklyChangePct: number | null
  trend: WeightTrendDirection
  /** 給學員看的一句話 */
  label: string
}

export const WEIGHT_TREND_MIN_THIS_WEEK = 3
export const WEIGHT_TREND_MIN_PREV_WEEK = 2
export const WEIGHT_TREND_FLAT_KG = 0.2

const DAY = 86400000
const dnum = (d: string) => Date.parse(d.slice(0, 10) + 'T00:00:00Z')
const r1 = (x: number) => Math.round(x * 10) / 10
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length

/** 同一天多筆：取陣列裡最後出現的那筆；無效體重略過 */
function weightsByDate(points: readonly WeightPoint[] | null | undefined): Map<string, number> {
  const byDate = new Map<string, number>()
  for (const p of points ?? []) {
    if (!p?.date) continue
    const w = Number(p.weight)
    if (p.weight == null || p.weight === '' || !Number.isFinite(w) || w <= 0) continue
    byDate.set(p.date.slice(0, 10), w)
  }
  return byDate
}

/**
 * 日曆 7 天平均（含 endDate 往前 6 天）。跟 computeWeightTrend 的 avg7 是同一個定義，
 * 進度頁「7 日移動平均」圖上每個點都用這個算，圖跟下面「近 7 天平均」文字才會對得上。
 * （2026-12 第八輪走查：圖用「最近 7 筆」→ 混進 10 月的 85kg，畫出 ~86；文字用日曆 7 天寫 87.2）
 */
export interface DailyWeightAvg {
  date: string
  weight: number
  /** 含當天往前 7 個日曆天的平均（1 位小數） */
  avg7: number
  /** 這 7 天裡有幾筆 */
  n7: number
}

export function rollingWeightAvg7(points: readonly WeightPoint[] | null | undefined): DailyWeightAvg[] {
  const byDate = weightsByDate(points)
  const sorted = [...byDate.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  return sorted.map(([date, weight]) => {
    const t = dnum(date)
    const win = sorted.filter(([d]) => {
      const ago = Math.round((t - dnum(d)) / DAY)
      return ago >= 0 && ago <= 6
    }).map(([, w]) => w)
    return { date, weight, avg7: r1(mean(win)), n7: win.length }
  })
}

export function computeWeightTrend(points: readonly WeightPoint[] | null | undefined, today: string): WeightTrend {
  const t = dnum(today)
  const byDate = weightsByDate(points)
  const thisWeek: number[] = []
  const prevWeek: number[] = []
  for (const [date, w] of byDate) {
    const ago = Math.round((t - dnum(date)) / DAY)
    if (ago < 0) continue
    if (ago <= 6) thisWeek.push(w)
    else if (ago <= 13) prevWeek.push(w)
  }

  const avg7 = thisWeek.length ? r1(mean(thisWeek)) : null
  const prevAvg7 = prevWeek.length ? r1(mean(prevWeek)) : null
  const enough = thisWeek.length >= WEIGHT_TREND_MIN_THIS_WEEK && prevWeek.length >= WEIGHT_TREND_MIN_PREV_WEEK

  if (!enough || avg7 == null || prevAvg7 == null) {
    return {
      avg7, n7: thisWeek.length, prevAvg7, nPrev: prevWeek.length,
      delta: null, weeklyChangePct: null, trend: 'insufficient',
      label: '資料不足',
    }
  }

  // 用未四捨五入的平均算差，避免 0.05 進位誤差
  const rawDelta = mean(thisWeek) - mean(prevWeek)
  const delta = r1(rawDelta)
  const weeklyChangePct = Math.round((rawDelta / mean(prevWeek)) * 10000) / 100
  const trend: WeightTrendDirection = Math.abs(rawDelta) < WEIGHT_TREND_FLAT_KG ? 'flat' : rawDelta > 0 ? 'up' : 'down'
  const sign = delta > 0 ? '+' : delta < 0 ? '−' : '±'
  const label = trend === 'flat'
    ? `體重持平（比前一週 ${sign}${Math.abs(delta).toFixed(1)}kg）`
    : `體重${trend === 'up' ? '上升' : '下降'}中（比前一週 ${sign}${Math.abs(delta).toFixed(1)}kg）`

  return { avg7, n7: thisWeek.length, prevAvg7, nPrev: prevWeek.length, delta, weeklyChangePct, trend, label }
}

/**
 * 學員端顯示用：引擎的「停滯」判定（status === 'plateau'）跟共用體重趨勢不一致時，以共用函式為準。
 * - 共用趨勢 = flat → 照引擎顯示
 * - insufficient → 改顯示「資料不足」（不下停滯結論）
 * - up / down   → 改顯示共用趨勢那句（不會同畫面「停滯」＋「連續上升」）
 *
 * ⚠️ 只改顯示欄位（status / statusLabel / message），不動引擎算出來的 macro／建議數字（紅線 3）。
 * 回傳新物件；不需要調整時回傳原物件。
 */
export const WEIGHT_TREND_DISPLAY_STATUS = 'weight_trend_display' as const

export function reconcileEngineWithWeightTrend<T extends { status?: string | null; statusLabel?: string | null; message?: string | null } | null | undefined>(
  engine: T,
  trend: WeightTrend,
): T {
  if (!engine || engine.status !== 'plateau' || trend.trend === 'flat') return engine
  if (trend.trend === 'insufficient') {
    return ({
      ...engine,
      status: WEIGHT_TREND_DISPLAY_STATUS,
      statusLabel: '資料不足',
      message: `近 7 天要有 ${WEIGHT_TREND_MIN_THIS_WEEK} 筆以上體重、前一週也要有紀錄，才判斷體重趨勢。先照計畫吃、每天早上量。`,
    }) as T
  }
  return ({
    ...engine,
    status: WEIGHT_TREND_DISPLAY_STATUS,
    statusLabel: trend.trend === 'up' ? '體重上升中' : '體重下降中',
    message: `7 天平均 ${trend.avg7}kg，比前一週 ${trend.delta! > 0 ? '+' : '−'}${Math.abs(trend.delta!).toFixed(1)}kg。`,
  }) as T
}
