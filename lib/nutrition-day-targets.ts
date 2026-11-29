/**
 * 某一天「該吃多少」的解析——跟學員首頁 TodayNutritionIntake 用同一套規則（app/c/[clientId]/page.tsx 首頁段）：
 *   碳水：Peak Week 當日計畫 > 碳循環當日值（訓練日／休息日）> 固定目標
 *   蛋白／脂肪／水：Peak Week 當日計畫 > clients 設定
 *   熱量：三大巨量加總（P×4＋C×4＋F×9）；巨量不齊才 fallback calories_target（Howard 2026-07-29 拍板）
 * 純函式、只讀，不碰引擎、不改 macros。
 */

export interface PeakDayLike {
  carbs?: number | null
  protein?: number | null
  fat?: number | null
  water?: number | null
  label?: string | null
}

export interface DayTargetsInput {
  peakDay: PeakDayLike | null | undefined
  isTrainingDay: boolean
  caloriesTarget?: number | null
  proteinTarget?: number | null
  carbsTarget?: number | null
  fatTarget?: number | null
  carbsTrainingDay?: number | null
  carbsRestDay?: number | null
  waterTarget?: number | null
}

export interface DayTargets {
  calories: number | null
  protein: number | null
  carbs: number | null
  fat: number | null
  water: number | null
  /** 碳循環有設定（訓練日／休息日兩個值都有） */
  carbCycling: boolean
  /** 這天走 Peak Week 當日計畫 */
  isPeak: boolean
  /** 顯示用標籤：Peak Week 當日 label > 訓練日／休息日 > null */
  dayLabel: string | null
}

const num = (v: number | null | undefined): number | null => (v == null || !Number.isFinite(Number(v)) ? null : Number(v))

export function resolveDayTargets(i: DayTargetsInput): DayTargets {
  const carbCycling = !!(i.carbsTrainingDay && i.carbsRestDay)
  const peak = i.peakDay ?? null
  const carbs = num(peak?.carbs) ?? (carbCycling ? num(i.isTrainingDay ? i.carbsTrainingDay : i.carbsRestDay) : num(i.carbsTarget))
  const protein = num(peak?.protein) ?? num(i.proteinTarget)
  const fat = num(peak?.fat) ?? num(i.fatTarget)
  const water = num(peak?.water) ?? num(i.waterTarget)
  const macroSum = protein != null && carbs != null && fat != null ? Math.round(protein * 4 + carbs * 4 + fat * 9) : null
  return {
    calories: macroSum ?? num(i.caloriesTarget),
    protein,
    carbs,
    fat,
    water,
    carbCycling,
    isPeak: !!peak,
    dayLabel: peak?.label ?? (carbCycling ? (i.isTrainingDay ? '訓練日' : '休息日') : null),
  }
}

/** P×4＋C×4＋F×9（四捨五入） */
export function kcalOf(p: number, c: number, f: number): number {
  return Math.round((p || 0) * 4 + (c || 0) * 4 + (f || 0) * 9)
}

/**
 * 「最近 7 天」點點用的數字判斷（只看數字，不碰學員自答的 compliant）：
 *   ok   = 熱量在目標 ±10% 且蛋白 ≥ 80%
 *   warn = 熱量在 ±20%
 *   bad  = 其他有記的日子
 *   null = 沒記數字
 */
export function dayAdherence(
  log: { calories?: number | null; protein_grams?: number | null } | null | undefined,
  target: { calories: number | null; protein: number | null }
): 'ok' | 'warn' | 'bad' | null {
  const kcal = num(log?.calories ?? null)
  if (kcal == null || kcal <= 0 || !target.calories) return null
  const r = kcal / target.calories
  const proteinOk = target.protein ? (num(log?.protein_grams ?? null) ?? 0) / target.protein >= 0.8 : true
  if (r >= 0.9 && r <= 1.1 && proteinOk) return 'ok'
  if (r >= 0.8 && r <= 1.2) return 'warn'
  return 'bad'
}
