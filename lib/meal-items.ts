/**
 * 每餐明細（meal_entries）與常用餐（saved_meals.items）共用的品項驗證＋合計。
 * 上限跟 PATCH /api/nutrition-logs 一樣：每項 P≤1000、C≤2000、F≤500、kcal≤10000，不可負。
 * kcal 沒給 → P×4＋C×4＋F×9（跟畫面「這餐 X kcal」同一條公式）。
 */

export interface MealItem {
  name: string
  grams: number | null
  protein_g: number
  carb_g: number
  fat_g: number
  kcal: number
}

export const MEAL_ITEMS_MAX = 30
export const MEAL_ITEM_NAME_MAX = 40
const GRAMS_MAX = 5000

/** 四捨五入到 0.01 */
export const r2 = (n: number) => Math.round(n * 100) / 100

const LIMITS = { protein_g: 1000, carb_g: 2000, fat_g: 500, kcal: 10000 } as const

function numField(v: unknown, max: number, label: string, required: boolean): { value: number | null } | { error: string } {
  if (v === undefined || v === null) {
    return required ? { error: `${label} 必填` } : { value: null }
  }
  if (typeof v !== 'number' || !Number.isFinite(v)) return { error: `${label} 必須是有效的數字` }
  if (v < 0 || v > max) return { error: `${label} 的有效範圍是 0 - ${max}` }
  return { value: v }
}

export function validateMealItems(raw: unknown): { items: MealItem[] } | { error: string } {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MEAL_ITEMS_MAX) {
    return { error: `items 必須是 1–${MEAL_ITEMS_MAX} 項` }
  }
  const items: MealItem[] = []
  for (let i = 0; i < raw.length; i++) {
    const o = raw[i]
    const at = `第 ${i + 1} 項`
    if (!o || typeof o !== 'object') return { error: `${at}格式錯誤` }
    const r = o as Record<string, unknown>
    const name = typeof r.name === 'string' ? r.name.trim() : ''
    if (name.length < 1 || name.length > MEAL_ITEM_NAME_MAX) return { error: `${at}名稱要 1–${MEAL_ITEM_NAME_MAX} 字` }
    const grams = numField(r.grams, GRAMS_MAX, `${at} grams`, false)
    if ('error' in grams) return grams
    const p = numField(r.protein_g, LIMITS.protein_g, `${at} protein_g`, true)
    if ('error' in p) return p
    const c = numField(r.carb_g, LIMITS.carb_g, `${at} carb_g`, true)
    if ('error' in c) return c
    const f = numField(r.fat_g, LIMITS.fat_g, `${at} fat_g`, true)
    if ('error' in f) return f
    const k = numField(r.kcal, LIMITS.kcal, `${at} kcal`, false)
    if ('error' in k) return k
    const protein_g = r2(p.value!), carb_g = r2(c.value!), fat_g = r2(f.value!)
    items.push({
      name,
      grams: grams.value != null ? r2(grams.value) : null,
      protein_g, carb_g, fat_g,
      kcal: k.value != null ? r2(k.value) : r2(protein_g * 4 + carb_g * 4 + fat_g * 9),
    })
  }
  return { items }
}

export interface MealTotals { protein: number; carbs: number; fat: number; kcal: number }

/** ISO 時間落在台北時區的哪一天（YYYY-MM-DD）；格式錯回 null */
export function taipeiDateOf(iso: string): string | null {
  if (typeof iso !== 'string' || iso.length > 40) return null
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return null
  return new Date(t).toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' })
}

/** 「2026-11-30」＋「07:45」（台北）→ ISO；格式錯回 null */
export function taipeiIso(date: string, hhmm: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm)) return null
  const t = Date.parse(`${date}T${hhmm}:00+08:00`)
  return Number.isNaN(t) ? null : new Date(t).toISOString()
}

/** 這餐吃的時間（台北）落在哪個餐別：<10:30 早餐、<14:30 午餐、<17:00 點心、<21:00 晚餐、其他宵夜 */
export function mealNameByTime(iso: string): string {
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return '常用餐'
  const [h, m] = new Date(t).toLocaleTimeString('en-GB', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hour12: false }).split(':').map(Number)
  const mins = (h % 24) * 60 + m
  if (mins < 10 * 60 + 30) return '早餐'
  if (mins < 14 * 60 + 30) return '午餐'
  if (mins < 17 * 60) return '點心'
  if (mins < 21 * 60) return '晚餐'
  return '宵夜'
}

/** 一餐（或任何一組品項）的合計，四捨五入到 0.01 */
export function sumMealItems(items: readonly { protein_g: unknown; carb_g: unknown; fat_g: unknown; kcal: unknown }[]): MealTotals {
  const n = (v: unknown) => (v == null ? 0 : Number(v) || 0)
  let protein = 0, carbs = 0, fat = 0, kcal = 0
  for (const it of items) {
    protein += n(it.protein_g)
    carbs += n(it.carb_g)
    fat += n(it.fat_g)
    kcal += n(it.kcal)
  }
  return { protein: r2(protein), carbs: r2(carbs), fat: r2(fat), kcal: r2(kcal) }
}

/**
 * 同一餐裡品項的固定順序：熱量大的在前，一樣大就照名稱（字碼順序，跟執行環境的語系無關）。
 * 為什麼（E2，2026-11-30）：同一餐的列 created_at 一樣，DB 回傳順序不固定，
 * 同一個常用餐記兩次會一次「豆漿、燕麥、雞蛋」一次「豆漿、雞蛋、燕麥」。
 * GET /api/meal-entries 也 order by eaten_at, kcal desc, name；前端分組後再用這個排一次（DB 的 name 排序看 collation，以這裡為準）。
 */
export function compareMealItems(a: { name: string; kcal: unknown }, b: { name: string; kcal: unknown }): number {
  const k = (v: unknown) => (v == null ? 0 : Number(v) || 0)
  const d = k(b.kcal) - k(a.kcal)
  if (d !== 0) return d
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
}
