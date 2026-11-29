/**
 * 食物庫／動作庫的本地搜尋（純函式，不連 DB、不打外部 API）。
 * 資料：data/libraries/*.json（來源見 data/libraries/README.md）。
 *
 * 排序：完全相符 ＞ 開頭相符 ＞ 包含；同一級裡「數值待確認」(needsReview) 排後面，
 * 再來名稱本身相符優先於俗名相符、名稱短的優先。
 * 正規化：NFKC（全形→半形，含全形空白）、小寫、去掉所有空白。
 */

/** 每 100g 的營養數值；資料集裡少數欄位是 null（例：糖的蛋白質），加進一餐時當 0 */
export interface FoodItem {
  id: string
  name: string
  aliases: string[]
  kcal: number | null
  protein: number | null
  carbs: number | null
  fat: number | null
  needsReview?: boolean
}

export interface ExerciseItem {
  name_zh: string
  name_en: string | null
  muscle_group: string | null
  equipment_zh: string | null
  aliases: string[]
}

export const FOOD_SEARCH_LIMIT = 20
export const FOOD_QUERY_MAX_LEN = 30
export const EXERCISE_SUGGEST_LIMIT = 8

export function normalizeQuery(s: string): string {
  return s.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
}

/** 0＝完全相符、1＝開頭相符、2＝包含、-1＝不相符 */
function matchRank(term: string, q: string): number {
  if (term === q) return 0
  if (term.startsWith(q)) return 1
  if (term.includes(q)) return 2
  return -1
}

interface Indexed<T> {
  item: T
  name: string
  aliases: string[]
  order: number
  demote: boolean
}

function rankAll<T>(index: Indexed<T>[], rawQuery: string, limit: number): T[] {
  const q = normalizeQuery(rawQuery)
  if (!q) return []
  const hits: { e: Indexed<T>; rank: number; viaAlias: number }[] = []
  for (const e of index) {
    let rank = matchRank(e.name, q)
    let viaAlias = 0
    if (rank !== 0) {
      for (const a of e.aliases) {
        const r = matchRank(a, q)
        if (r >= 0 && (rank < 0 || r < rank)) { rank = r; viaAlias = 1 }
      }
    }
    if (rank >= 0) hits.push({ e, rank, viaAlias })
  }
  hits.sort((a, b) =>
    a.rank - b.rank ||
    Number(a.e.demote) - Number(b.e.demote) ||
    a.viaAlias - b.viaAlias ||
    a.e.name.length - b.e.name.length ||
    a.e.order - b.e.order
  )
  return hits.slice(0, limit).map(h => h.e.item)
}

// 同一份陣列只建一次正規化索引（API route 模組層、前端 import 都共用）
const foodIndexCache = new WeakMap<readonly FoodItem[], Indexed<FoodItem>[]>()
const exerciseIndexCache = new WeakMap<readonly ExerciseItem[], Indexed<ExerciseItem>[]>()

function foodIndex(foods: readonly FoodItem[]): Indexed<FoodItem>[] {
  let idx = foodIndexCache.get(foods)
  if (!idx) {
    idx = foods.map((f, i) => ({
      item: f,
      name: normalizeQuery(f.name),
      aliases: (f.aliases ?? []).map(normalizeQuery).filter(Boolean),
      order: i,
      demote: !!f.needsReview,
    }))
    foodIndexCache.set(foods, idx)
  }
  return idx
}

function exerciseIndex(list: readonly ExerciseItem[]): Indexed<ExerciseItem>[] {
  let idx = exerciseIndexCache.get(list)
  if (!idx) {
    idx = list.map((x, i) => ({
      item: x,
      name: normalizeQuery(x.name_zh),
      aliases: (x.aliases ?? []).map(normalizeQuery).filter(Boolean),
      order: i,
      demote: false,
    }))
    exerciseIndexCache.set(list, idx)
  }
  return idx
}

/** 搜尋食物：q 空白或超過 30 字回空陣列；最多 20 筆 */
export function searchFoods(foods: readonly FoodItem[], q: string, limit = FOOD_SEARCH_LIMIT): FoodItem[] {
  if (typeof q !== 'string' || q.trim().length === 0 || q.length > FOOD_QUERY_MAX_LEN) return []
  return rankAll(foodIndex(foods), q, limit)
}

/** 動作名稱自動完成：name_zh＋aliases，最多 8 筆 */
export function suggestExercises(list: readonly ExerciseItem[], q: string, limit = EXERCISE_SUGGEST_LIMIT): ExerciseItem[] {
  if (typeof q !== 'string' || q.trim().length === 0 || q.length > FOOD_QUERY_MAX_LEN) return []
  return rankAll(exerciseIndex(list), q, limit)
}

const r1 = (n: number) => Math.round(n * 10) / 10

/** 每 100g → 實際克數的 P/C/F（null 當 0，保留 1 位小數） */
export function scaleFood(food: Pick<FoodItem, 'protein' | 'carbs' | 'fat' | 'kcal'>, grams: number) {
  const g = Number.isFinite(grams) && grams > 0 ? grams : 0
  const s = (v: number | null) => r1(((v ?? 0) * g) / 100)
  return { protein: s(food.protein), carbs: s(food.carbs), fat: s(food.fat), kcal: Math.round(((food.kcal ?? 0) * g) / 100) }
}
