/**
 * MCP 用的食物庫／動作庫比對（純函式＋一次 DB 讀自訂食物）。
 * 資料跟網頁同一份：data/libraries/*（見 app/api/foods/search/route.ts）、lib/food-search.ts、lib/volume-audit.ts。
 */
import foodsData from '@/data/libraries/foods-tfda.json'
import commonData from '@/data/libraries/food-common.json'
import unitsData from '@/data/libraries/food-units.json'
import exercisesData from '@/data/libraries/exercises.json'
import { EATOUT_FOODS, EATOUT_UNITS } from '@/data/libraries/food-eatout'
import {
  searchFoods, suggestExercises, normalizeFoodText, normalizeQuery, isEstimatedUnit, FOOD_QUERY_MAX_LEN,
  type FoodItem, type CommonFoodGroup, type FoodUnit, type FoodHit, type ExerciseItem,
} from '@/lib/food-search'
import { resolveExercise as resolveVolumeExercise, MUSCLE_LABEL, type Muscle } from '@/lib/volume-audit'
import type { Db } from './types'

export const FOODS: readonly FoodItem[] = [...(foodsData as unknown as FoodItem[]), ...EATOUT_FOODS]
export const COMMON = commonData as unknown as readonly CommonFoodGroup[]
export const UNITS: Readonly<Record<string, FoodUnit[]>> = { ...(unitsData as unknown as Record<string, FoodUnit[]>), ...EATOUT_UNITS }
export const EXERCISES = exercisesData as unknown as readonly ExerciseItem[]

const FOOD_BY_ID = new Map(FOODS.map(f => [f.id, f]))
export const foodById = (id: string) => FOOD_BY_ID.get(id) ?? null

export const CUSTOM_PREFIX = 'custom:'

export interface CustomFood {
  id: string
  name: string
  serving_g: number | null
  protein_g: number
  carbs_g: number
  fat_g: number
  kcal: number | null
}

/** 這位學員自己的自訂食物（client_custom_foods，每份數值）。讀失敗回 null */
export async function loadCustomFoods(db: Db, clientId: string): Promise<CustomFood[] | null> {
  const { data, error } = await db
    .from('client_custom_foods')
    .select('id, name, serving_g, protein_g, carbs_g, fat_g, kcal')
    .eq('client_id', clientId)
    .limit(200)
  if (error) return null
  return (data ?? []).map((r: Record<string, unknown>) => ({
    id: String(r.id),
    name: String(r.name ?? ''),
    serving_g: r.serving_g == null ? null : Number(r.serving_g),
    protein_g: Number(r.protein_g) || 0,
    carbs_g: Number(r.carbs_g) || 0,
    fat_g: Number(r.fat_g) || 0,
    kcal: r.kcal == null ? null : Number(r.kcal),
  }))
}

export const unitView = (u: FoodUnit) => ({ label: u.label, g: u.g, ...(isEstimatedUnit(u) ? { estimated: true } : {}) })

/** 給 AI 看的候選（不含任何身份資訊） */
export function foodCandidate(f: FoodHit) {
  return {
    food_id: f.id,
    name: f.commonLabel ? `${f.commonLabel}（${f.name}）` : f.name,
    per_100g: { kcal: f.kcal, protein_g: f.protein, carb_g: f.carbs, fat_g: f.fat },
    units: (UNITS[f.id] ?? []).map(unitView),
    ...(f.estimated ? { estimated: true } : {}),
    ...(f.needsReview ? { needs_review: true } : {}),
  }
}

export function customCandidate(c: CustomFood) {
  return {
    food_id: `${CUSTOM_PREFIX}${c.id}`,
    name: `${c.name}（自訂）`,
    per_serving: { serving_g: c.serving_g, kcal: c.kcal, protein_g: c.protein_g, carb_g: c.carbs_g, fat_g: c.fat_g },
  }
}

export type FoodPick =
  | { kind: 'library'; food: FoodHit }
  | { kind: 'custom'; food: CustomFood }

/**
 * 名稱 → 唯一食物，或候選清單。規則（寧可問、不要猜）：
 *   1. 自訂食物名稱完全相同（正規化後）且只有一筆 → 用它
 *   2. 查詢字完全等於某組常用名的觸發詞、而且是那組日常名的開頭（例：雞胸→雞胸肉、白飯→白飯）→ 用那組第一個
 *      （「雞肉」雖然也是雞胸肉那組的觸發詞，但不是「雞胸肉」的開頭 → 回候選讓使用者選）
 *   3. 食物庫名稱完全相同只有一筆、或總共只有一筆命中 → 用它
 *   4. 其他：有命中 → needs_choice；都沒有 → not_found
 */
export function pickFood(query: string, customs: readonly CustomFood[]):
  | { status: 'ok'; pick: FoodPick }
  | { status: 'needs_choice'; candidates: unknown[] }
  | { status: 'not_found' } {
  const q = normalizeFoodText(query)
  if (!q) return { status: 'not_found' }
  const customExact = customs.filter(c => normalizeFoodText(c.name) === q)
  if (customExact.length === 1) return { status: 'ok', pick: { kind: 'custom', food: customExact[0] } }

  const hits = query.length <= FOOD_QUERY_MAX_LEN ? searchFoods(FOODS, query, 20, COMMON) : []
  const groups = COMMON.filter(g => g.terms.some(t => normalizeFoodText(t) === q))
  if (groups.length === 1 && q.length >= 2 && normalizeFoodText(groups[0].label).startsWith(q)) {
    const first = hits.find(h => h.commonLabel === groups[0].label)
    if (first) return { status: 'ok', pick: { kind: 'library', food: first } }
  }
  const exactName = hits.filter(h => normalizeFoodText(h.name) === q)
  if (exactName.length === 1 && customExact.length === 0) return { status: 'ok', pick: { kind: 'library', food: exactName[0] } }
  const customPartial = customs.filter(c => normalizeFoodText(c.name).includes(q))
  if (hits.length === 1 && customPartial.length === 0) return { status: 'ok', pick: { kind: 'library', food: hits[0] } }
  if (hits.length === 0 && customPartial.length === 1) return { status: 'ok', pick: { kind: 'custom', food: customPartial[0] } }
  if (hits.length === 0 && customPartial.length === 0) return { status: 'not_found' }
  return {
    status: 'needs_choice',
    candidates: [...customPartial.slice(0, 3).map(customCandidate), ...hits.slice(0, 5).map(foodCandidate)],
  }
}

/** food_id（食物庫 id 或 custom:<uuid>）→ 食物 */
export function foodFromId(foodId: string, customs: readonly CustomFood[]): FoodPick | null {
  if (foodId.startsWith(CUSTOM_PREFIX)) {
    const c = customs.find(x => x.id === foodId.slice(CUSTOM_PREFIX.length))
    return c ? { kind: 'custom', food: c } : null
  }
  const f = foodById(foodId)
  if (!f) return null
  const pinned = COMMON.find(g => g.ids[0] === f.id)
  return { kind: 'library', food: pinned ? { ...f, commonLabel: pinned.label } : f }
}

/** 單位字串比對（「碗」「1 碗」「半碗」「1碗」都可），回該單位；比不到回 null */
export function matchUnit(units: readonly FoodUnit[], raw: string): FoodUnit | null {
  const u = normalizeQuery(raw)
  if (!u) return null
  const strip = (label: string) => normalizeQuery(label.replace(/[（(].*$/, ''))
  return units.find(x => strip(x.label) === u)
    ?? units.find(x => strip(x.label) === `1${u}`)
    ?? units.find(x => normalizeQuery(x.label) === u)
    ?? null
}

// ── 動作 ──

export type ExerciseResolution =
  | { status: 'ok'; exercise: ExerciseItem; how: 'exact' | 'alias' | 'partial' }
  | { status: 'needs_choice'; candidates: { name_zh: string; muscle_group: string | null; equipment_zh: string | null }[] }
  | { status: 'not_found'; muscle_hint: string | null }

const exView = (x: ExerciseItem) => ({ name_zh: x.name_zh, muscle_group: x.muscle_group, equipment_zh: x.equipment_zh })
const stripParen = (s: string) => s.replace(/[（(][^）)]*[）)]/g, '')

/**
 * 口語動作名 → 動作庫的 name_zh（存檔用這個名字，跟網頁記組一致）。
 *   1. name_zh 或別名完全相同（正規化；別名去掉括號說明也算，例：平胸推 → 「平胸推（機械/槓鈴）」→ 槓鈴臥推）→ 唯一就用
 *   2. 自動完成（開頭／包含）只有 1 筆 → 用；多筆 → needs_choice；0 筆 → not_found（附部位提示）
 */
export function resolveExerciseName(raw: string): ExerciseResolution {
  const q = normalizeQuery(raw)
  if (!q) return { status: 'not_found', muscle_hint: null }
  const byName = EXERCISES.filter(x => normalizeQuery(x.name_zh) === q)
  if (byName.length === 1) return { status: 'ok', exercise: byName[0], how: 'exact' }
  const byAlias = EXERCISES.filter(x => (x.aliases ?? []).some(a => normalizeQuery(a) === q || normalizeQuery(stripParen(a)) === q))
  if (byAlias.length === 1) return { status: 'ok', exercise: byAlias[0], how: 'alias' }
  if (byName.length + byAlias.length > 1) return { status: 'needs_choice', candidates: [...byName, ...byAlias].slice(0, 6).map(exView) }
  const sug = suggestExercises(EXERCISES, raw, 6)
  if (sug.length === 1) return { status: 'ok', exercise: sug[0], how: 'partial' }
  if (sug.length > 1) return { status: 'needs_choice', candidates: sug.map(exView) }
  const vol = resolveVolumeExercise(raw)
  return { status: 'not_found', muscle_hint: vol ? (MUSCLE_LABEL[vol.entry.muscle as Muscle] ?? vol.entry.muscle) : null }
}

/** 對不到動作庫、使用者確認要用原名記時的部位（從訓練量對照表推；推不出來＝null） */
export function muscleGroupForCustom(raw: string): string | null {
  const vol = resolveVolumeExercise(raw)
  return vol ? vol.entry.muscle : null
}
