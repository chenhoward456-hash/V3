/**
 * 學員自訂食物（不需 DDL 版）：只存在這支手機的 localStorage，不寫 DB。
 * key 依 clientId 區分；最多 50 筆（新的在前）；JSON 壞掉／格式不對就當空。
 * 之後 migrations/20261130b_client_custom_foods.sql 套用後再搬到 DB。
 */

import { normalizeQuery } from './food-search'

export interface CustomFood {
  id: string
  name: string
  /** 「每份」幾克；沒填＝只能用「1 份」記 */
  servingG: number | null
  /** 每份的 P/C/F（g） */
  protein: number
  carbs: number
  fat: number
  /** 每份 kcal；沒填就用 P×4+C×4+F×9 */
  kcal: number
  createdAt: number
}

export const CUSTOM_FOOD_LIMIT = 50
export const CUSTOM_FOOD_NAME_MAX = 20

export const customFoodsKey = (clientId: string) => `v3:customFoods:${clientId}`

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)

function sanitize(raw: unknown): CustomFood | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const name = typeof o.name === 'string' ? o.name.trim() : ''
  const id = typeof o.id === 'string' ? o.id : ''
  const p = num(o.protein), c = num(o.carbs), f = num(o.fat)
  if (!id || !name || p == null || c == null || f == null) return null
  const serving = num(o.servingG)
  const kcal = num(o.kcal)
  return {
    id,
    name: name.slice(0, CUSTOM_FOOD_NAME_MAX),
    servingG: serving && serving > 0 ? serving : null,
    protein: p,
    carbs: c,
    fat: f,
    kcal: kcal ?? Math.round(p * 4 + c * 4 + f * 9),
    createdAt: num(o.createdAt) ?? 0,
  }
}

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

export function loadCustomFoods(clientId: string): CustomFood[] {
  const s = storage()
  if (!s || !clientId) return []
  try {
    const parsed = JSON.parse(s.getItem(customFoodsKey(clientId)) ?? '[]')
    if (!Array.isArray(parsed)) return []
    return parsed.map(sanitize).filter((x): x is CustomFood => x != null).slice(0, CUSTOM_FOOD_LIMIT)
  } catch {
    return []
  }
}

function save(clientId: string, list: CustomFood[]) {
  const s = storage()
  if (!s || !clientId) return
  try {
    s.setItem(customFoodsKey(clientId), JSON.stringify(list.slice(0, CUSTOM_FOOD_LIMIT)))
  } catch {
    // 容量滿／隱私模式：靜默略過（這次的食物仍可加進這餐）
  }
}

export interface CustomFoodInput {
  name: string
  servingG: number | null
  protein: number
  carbs: number
  fat: number
  kcal: number | null
}

/** 新增一筆（放最前面，超過 50 筆砍最舊的），回傳新增的那筆與新清單 */
export function addCustomFood(clientId: string, input: CustomFoodInput): { food: CustomFood; list: CustomFood[] } {
  const food = sanitize({
    ...input,
    id: `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    createdAt: Date.now(),
  })
  if (!food) throw new Error('invalid custom food')
  const list = [food, ...loadCustomFoods(clientId)].slice(0, CUSTOM_FOOD_LIMIT)
  save(clientId, list)
  return { food, list }
}

export function removeCustomFood(clientId: string, id: string): CustomFood[] {
  const list = loadCustomFoods(clientId).filter(f => f.id !== id)
  save(clientId, list)
  return list
}

/** 名稱包含比對（同 food-search 的正規化：NFKC、小寫、去空白） */
export function matchCustomFoods(list: readonly CustomFood[], q: string): CustomFood[] {
  const nq = normalizeQuery(q)
  if (!nq) return []
  return list.filter(f => normalizeQuery(f.name).includes(nq))
}
