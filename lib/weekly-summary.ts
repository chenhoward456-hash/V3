/**
 * 每週一總結（2026-12-12）：上週（週一～週日，台灣日期）vs 前一週。
 *   - 體重：這 7 天的平均（同一天多筆取最後一筆，跟 lib/weight-trend.ts 同一個規則）vs 前 7 天平均。
 *     這週 < 3 天有量、或前一週 < 2 天 → 不比較（只給平均，不下結論；門檻沿用 weight-trend）。
 *   - 訓練量：正式組（isWorkingSet，熱身／計時／遞減不算）的 重量 × 次數 加總；另給正式組數、訓練天數。
 *     前一週訓練量 0 → 不算 %。
 * 純函式 summarizeWeek() 好測；loadWeeklySummary() 負責撈資料。
 * 用在：cron 週一推給教練的「每週總結」、MCP 的 get_weekly_summary。
 */
import { isWorkingSet } from '@/lib/training-set-kind'
import { WEIGHT_TREND_MIN_THIS_WEEK, WEIGHT_TREND_MIN_PREV_WEEK, WEIGHT_TREND_FLAT_KG } from '@/lib/weight-trend'
import type { Db } from '@/lib/meal-write'

const DAY = 86_400_000
const toMs = (d: string) => Date.parse(`${d}T00:00:00Z`)
const toDate = (ms: number) => new Date(ms).toISOString().slice(0, 10)
const r1 = (x: number) => Math.round(x * 10) / 10

export interface WeekRange { start: string; end: string }

/** 「上週」：today（台灣日 YYYY-MM-DD）所在週的前一個週一～週日；再前一週一起給 */
export function lastWeekRanges(today: string): { week: WeekRange; prev: WeekRange } {
  const t = toMs(today)
  const dow = new Date(t).getUTCDay() // 0=日
  const thisMon = t - ((dow + 6) % 7) * DAY
  const lastMon = thisMon - 7 * DAY
  return {
    week: { start: toDate(lastMon), end: toDate(lastMon + 6 * DAY) },
    prev: { start: toDate(lastMon - 7 * DAY), end: toDate(lastMon - DAY) },
  }
}

export interface WeightRow { date: string; weight?: number | string | null }
export interface SetRow { date: string; weight?: number | string | null; reps?: number | null; note?: string | null }
export interface SessionRow { date: string; training_type?: string | null }

export interface WeeklySummary {
  week: WeekRange
  prev: WeekRange
  weight: {
    avg: number | null
    days: number
    prevAvg: number | null
    prevDays: number
    /** avg − prevAvg；資料不足 → null */
    delta: number | null
    trend: 'up' | 'down' | 'flat' | 'insufficient'
  }
  training: {
    volumeKg: number
    sets: number
    days: number
    prevVolumeKg: number
    prevSets: number
    prevDays: number
    /** 訓練量變化 %（整數）；前一週 0 → null */
    volumeChangePct: number | null
  }
  /** 一兩句白話，直接給人看 */
  text: string
}

const inRange = (d: string, r: WeekRange) => d >= r.start && d <= r.end

function weightAvg(rows: readonly WeightRow[], r: WeekRange): { avg: number | null; days: number } {
  const byDate = new Map<string, number>()
  for (const x of rows) {
    const d = x.date?.slice(0, 10)
    const w = Number(x.weight)
    if (!d || !inRange(d, r) || x.weight == null || x.weight === '' || !Number.isFinite(w) || w <= 0) continue
    byDate.set(d, w)
  }
  const ws = [...byDate.values()]
  return { avg: ws.length ? r1(ws.reduce((a, b) => a + b, 0) / ws.length) : null, days: ws.length }
}

function trainingOf(sets: readonly SetRow[], sessions: readonly SessionRow[], r: WeekRange) {
  let volume = 0
  let n = 0
  const days = new Set<string>()
  for (const s of sets) {
    const d = s.date?.slice(0, 10)
    if (!d || !inRange(d, r) || !isWorkingSet(s)) continue
    n++
    days.add(d)
    const w = Number(s.weight)
    const reps = Number(s.reps)
    if (Number.isFinite(w) && w > 0 && Number.isFinite(reps) && reps > 0) volume += w * reps
  }
  for (const x of sessions) {
    const d = x.date?.slice(0, 10)
    if (d && inRange(d, r) && x.training_type && x.training_type !== 'rest') days.add(d)
  }
  return { volumeKg: Math.round(volume), sets: n, days: days.size }
}

const sign = (x: number) => (x > 0 ? `+${x}` : `${x}`)
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`

export function summarizeWeek(
  today: string,
  weights: readonly WeightRow[],
  sets: readonly SetRow[],
  sessions: readonly SessionRow[],
): WeeklySummary {
  const { week, prev } = lastWeekRanges(today)
  const a = weightAvg(weights, week)
  const b = weightAvg(weights, prev)
  const enough = a.days >= WEIGHT_TREND_MIN_THIS_WEEK && b.days >= WEIGHT_TREND_MIN_PREV_WEEK && a.avg != null && b.avg != null
  const delta = enough ? r1(a.avg! - b.avg!) : null
  const trend: WeeklySummary['weight']['trend'] =
    delta == null ? 'insufficient' : Math.abs(delta) < WEIGHT_TREND_FLAT_KG ? 'flat' : delta > 0 ? 'up' : 'down'

  const t = trainingOf(sets, sessions, week)
  const p = trainingOf(sets, sessions, prev)
  const pct = p.volumeKg > 0 ? Math.round(((t.volumeKg - p.volumeKg) / p.volumeKg) * 100) : null

  const wLine =
    a.avg == null
      ? '體重：上週沒有量'
      : delta == null
        ? `體重七日平均 ${a.avg}（量了 ${a.days} 天；前一週${b.days ? `量 ${b.days} 天` : '沒量'}，天數不夠不比較）`
        : `體重七日平均 ${a.avg}，前一週 ${b.avg}（${sign(delta)} kg${trend === 'flat' ? '，持平' : ''}）`
  const tLine =
    t.sets === 0 && t.days === 0
      ? '訓練：上週沒有紀錄'
      : `訓練 ${t.days} 天、${t.sets} 組，訓練量 ${t.volumeKg.toLocaleString('en-US')} kg` +
        (pct == null ? (p.volumeKg === 0 ? '（前一週沒有訓練量可比）' : '') : `，比前一週 ${sign(pct)}%`)

  return {
    week,
    prev,
    weight: { avg: a.avg, days: a.days, prevAvg: b.avg, prevDays: b.days, delta, trend },
    training: { volumeKg: t.volumeKg, sets: t.sets, days: t.days, prevVolumeKg: p.volumeKg, prevSets: p.sets, prevDays: p.days, volumeChangePct: pct },
    text: `${md(week.start)}–${md(week.end)}｜${wLine}｜${tLine}`,
  }
}

/** 一位學員一行（教練看的精簡版） */
export function coachLine(name: string, s: WeeklySummary): string {
  const w = s.weight
  const wPart = w.avg == null
    ? '體重沒量'
    : w.delta == null
      ? `體重均 ${w.avg}（${w.days} 天，不夠比）`
      : `體重均 ${w.avg}（${sign(w.delta)}）`
  const t = s.training
  const tPart = t.sets === 0 && t.days === 0
    ? '沒練'
    : `練 ${t.days} 天 ${t.sets} 組 量 ${t.volumeKg.toLocaleString('en-US')}kg${t.volumeChangePct == null ? '' : `（${sign(t.volumeChangePct)}%）`}`
  return `・${name}：${wPart}｜${tPart}`
}

/** 撈一位學員兩週的資料算總結 */
export async function loadWeeklySummary(db: Db, clientId: string, today: string): Promise<WeeklySummary | null> {
  const { week, prev } = lastWeekRanges(today)
  const [w, s, l] = await Promise.all([
    db.from('body_composition').select('date, weight').eq('client_id', clientId).gte('date', prev.start).lte('date', week.end).order('date', { ascending: true }),
    db.from('training_sets').select('date, weight, reps, note').eq('client_id', clientId).gte('date', prev.start).lte('date', week.end),
    db.from('training_logs').select('date, training_type').eq('client_id', clientId).gte('date', prev.start).lte('date', week.end),
  ])
  if (w.error || s.error || l.error) return null
  return summarizeWeek(today, w.data ?? [], s.data ?? [], l.data ?? [])
}
