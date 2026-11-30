/**
 * 食物庫／動作庫的本地搜尋（純函式，不連 DB、不打外部 API）。
 * 資料：data/libraries/*.json（來源見 data/libraries/README.md）。
 *
 * 食物排序：先看常用名對照（data/libraries/food-common.json，V3 自編）——查詢字等於某組 terms 之一、
 * 或是某個 term 的開頭 → 該組 ids 依序置頂並帶 commonLabel（完全相符的組先於開頭相符的組）；
 * 其餘：完全相符 ＞ 開頭相符 ＞ 包含；同一級裡「數值待確認」(needsReview) 排後面，
 * 再來「平均值」品項優先、名稱本身相符優先於俗名相符、名稱短的優先。
 * 正規化：NFKC（全形→半形，含全形空白）、小寫、去掉所有空白；食物另外套同義字（normalizeFoodText：奶／乳、吐司／土司、起司／起士／乾酪、番／蕃）。
 * 同級同樣靠俗名命中時，常見外食估算（estimated）排在食藥署品項前面。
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
  /** 常見外食（data/libraries/food-eatout.ts，V3 估算，不是食藥署資料）→ 介面標「估算」 */
  estimated?: boolean
}

/** 常用名對照一組：label＝日常名、terms＝觸發詞、ids＝食藥署 source_id（依序置頂） */
export interface CommonFoodGroup {
  label: string
  terms: string[]
  ids: string[]
}

/** 份量單位（data/libraries/food-units.json，key＝source_id）：label＝「1 碗」、g＝換算克數、src＝來源 */
export interface FoodUnit {
  label: string
  g: number
  /** 衛福部食物代換表／食藥署每單位重／V3 估計（可帶括號說明） */
  src: string
}

/** src 是 V3 自己估的（介面標「約」）：V3 估計／常見外食估算 */
export const isEstimatedUnit = (u: Pick<FoodUnit, 'src'>) => u.src.startsWith('V3 估計') || u.src.startsWith('常見外食估算')

// 選食物時預設哪個單位：最像「一餐一份」的優先（即食燕麥原本預設「1 湯匙 7g」，一般人一餐 40g）。
// 括號裡的說明不算（「1 份（3 湯匙）」看「1 份」）。
const MEAL_UNIT_RE = /[份碗杯顆個片根條]/
const SPOON_UNIT_RE = /(湯匙|茶匙|小匙|大匙)/

/** 0＝份／碗／杯／顆／個／片／根／條、1＝其他、2＝湯匙／茶匙／小匙／大匙 */
export function unitPriority(label: string): number {
  const head = label.replace(/[（(].*$/, '')
  if (SPOON_UNIT_RE.test(head)) return 2
  if (MEAL_UNIT_RE.test(head)) return 0
  return 1
}

/** 預設選第幾個單位；沒有單位回 null。同一級照原本順序 */
export function defaultUnitIndex(units: readonly Pick<FoodUnit, 'label'>[]): number | null {
  if (units.length === 0) return null
  let best = 0
  for (let i = 1; i < units.length; i++) {
    if (unitPriority(units[i].label) < unitPriority(units[best].label)) best = i
  }
  return best
}

/** 數量 ＋／−：≥1 一次 1；1 往下＝0.5、0.5 往上＝1；最小 0.5 */
export function stepQty(q: number, dir: 1 | -1): number {
  if (dir === 1) return q < 1 ? 1 : Math.round((q + 1) * 10) / 10
  if (q > 1) return Math.max(1, Math.round((q - 1) * 10) / 10)
  return 0.5
}

/** 搜尋結果：被常用名置頂的會帶 commonLabel（日常名） */
export type FoodHit = FoodItem & { commonLabel?: string }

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

/**
 * 食物同義字（2026-12-01 Howard：「同義字比對也一起修」）：搜尋時兩邊都換成同一個寫法，不改資料原名。
 * 奶／乳（低脂鮮奶 → 低脂鮮乳）、吐司／土司、起司／起士／乾酪、番／蕃。雙向：查詢字和資料都過這一關。
 * 只用在食物庫（名稱、俗名、常用名 terms），動作庫不套用。
 */
const FOOD_SYNONYMS: readonly [RegExp, string][] = [
  [/乾酪|起士/g, '起司'],
  [/吐司/g, '土司'],
  [/乳/g, '奶'],
  [/蕃/g, '番'],
]

export function normalizeFoodText(s: string): string {
  let t = normalizeQuery(s)
  for (const [re, to] of FOOD_SYNONYMS) t = t.replace(re, to)
  return t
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
  /** 同分時優先（食物＝「平均值」品項） */
  prefer: boolean
  /** 同樣靠俗名命中時優先（食物＝常見外食估算：它的俗名就是學員日常說法，例：青菜→燙青菜、壽司→握壽司） */
  boost?: boolean
}

function rankAll<T>(index: Indexed<T>[], rawQuery: string, limit: number, skip?: ReadonlySet<T>, norm: (s: string) => string = normalizeQuery): T[] {
  const q = norm(rawQuery)
  if (!q || limit <= 0) return []
  const hits: { e: Indexed<T>; rank: number; viaAlias: number }[] = []
  for (const e of index) {
    if (skip?.has(e.item)) continue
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
    Number(b.e.prefer) - Number(a.e.prefer) ||
    a.viaAlias - b.viaAlias ||
    Number(!!b.e.boost) - Number(!!a.e.boost) ||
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
      name: normalizeFoodText(f.name),
      aliases: (f.aliases ?? []).map(normalizeFoodText).filter(Boolean),
      order: i,
      demote: !!f.needsReview,
      prefer: f.name.includes('平均值'),
      boost: !!f.estimated,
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
      prefer: false,
    }))
    exerciseIndexCache.set(list, idx)
  }
  return idx
}

const byIdCache = new WeakMap<readonly FoodItem[], Map<string, FoodItem>>()
function foodById(foods: readonly FoodItem[]): Map<string, FoodItem> {
  let m = byIdCache.get(foods)
  if (!m) {
    m = new Map(foods.map(f => [f.id, f]))
    byIdCache.set(foods, m)
  }
  return m
}

/** 常用名置頂：完全相符的組先、再來開頭相符的組，組內照 ids 順序；id 不重複、不存在的略過 */
function commonHits(foods: readonly FoodItem[], common: readonly CommonFoodGroup[], q: string): FoodHit[] {
  const exact: CommonFoodGroup[] = []
  const prefix: CommonFoodGroup[] = []
  for (const g of common) {
    const terms = g.terms.map(normalizeFoodText).filter(Boolean)
    if (terms.includes(q)) exact.push(g)
    else if (terms.some(t => t.startsWith(q))) prefix.push(g)
  }
  const byId = foodById(foods)
  const seen = new Set<string>()
  const out: FoodHit[] = []
  for (const g of [...exact, ...prefix]) {
    for (const id of g.ids) {
      const f = byId.get(id)
      if (!f || seen.has(id)) continue
      seen.add(id)
      out.push({ ...f, commonLabel: g.label })
    }
  }
  return out
}

/** 搜尋食物：q 空白或超過 30 字回空陣列；最多 20 筆。傳 common（常用名對照）時相符的組置頂 */
export function searchFoods(
  foods: readonly FoodItem[],
  q: string,
  limit = FOOD_SEARCH_LIMIT,
  common: readonly CommonFoodGroup[] = [],
): FoodHit[] {
  if (typeof q !== 'string' || q.trim().length === 0 || q.length > FOOD_QUERY_MAX_LEN) return []
  const pinned = common.length ? commonHits(foods, common, normalizeFoodText(q)).slice(0, limit) : []
  if (pinned.length === 0) return rankAll(foodIndex(foods), q, limit, undefined, normalizeFoodText)
  const byId = foodById(foods)
  const skip = new Set(pinned.map(p => byId.get(p.id)!))
  return [...pinned, ...rankAll(foodIndex(foods), q, limit - pinned.length, skip, normalizeFoodText)]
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
