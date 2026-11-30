/**
 * 學員自訂食物：以 DB（client_custom_foods，經 /api/custom-foods）為準。
 *
 * localStorage（v3:customFoods:<clientId>）是上一版只存手機的舊資料，現在只當「搬家來源」：
 * 第一次載入時若有舊資料、且沒有 v3:customFoods:migrated:<clientId> 標記 → 批次 POST 上傳 →
 * 成功才寫標記並刪掉舊 key；失敗就保留，下次開啟再試。伺服器端另有「名稱＋P/C/F」去重當第二道保險。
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

/** 每人上限（伺服器端也擋） */
export const CUSTOM_FOOD_LIMIT = 100
export const CUSTOM_FOOD_NAME_MAX = 20

export const customFoodsKey = (clientId: string) => `v3:customFoods:${clientId}`
export const customFoodsMigratedKey = (clientId: string) => `v3:customFoods:migrated:${clientId}`

/** 去重 key：正規化名稱＋P/C/F 取到 0.1（伺服器與前端共用） */
export const customFoodDedupeKey = (normName: string, p: number, c: number, f: number) => {
  const t = (v: number) => (Math.round((Number(v) || 0) * 10) / 10).toFixed(1)
  return `${normName}|${t(p)}|${t(c)}|${t(f)}`
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)

function sanitizeLegacy(raw: unknown): CustomFood | null {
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

/** API 回的 DB 列 → 前端格式 */
export function fromRow(row: Record<string, unknown>): CustomFood | null {
  const n = (v: unknown) => (v == null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null)
  const id = typeof row.id === 'string' ? row.id : ''
  const name = typeof row.name === 'string' ? row.name : ''
  const p = n(row.protein_g), c = n(row.carbs_g), f = n(row.fat_g)
  if (!id || !name || p == null || c == null || f == null) return null
  const serving = n(row.serving_g)
  const kcal = n(row.kcal)
  const created = typeof row.created_at === 'string' ? Date.parse(row.created_at) : NaN
  return {
    id, name,
    servingG: serving && serving > 0 ? serving : null,
    protein: p, carbs: c, fat: f,
    kcal: kcal ?? Math.round(p * 4 + c * 4 + f * 9),
    createdAt: Number.isFinite(created) ? created : 0,
  }
}

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

/** 讀手機上的舊清單（只給搬家用）；JSON 壞掉／格式不對就當空 */
export function loadLegacyCustomFoods(clientId: string): CustomFood[] {
  const s = storage()
  if (!s || !clientId) return []
  try {
    const parsed = JSON.parse(s.getItem(customFoodsKey(clientId)) ?? '[]')
    if (!Array.isArray(parsed)) return []
    return parsed.map(sanitizeLegacy).filter((x): x is CustomFood => x != null).slice(0, 50)
  } catch {
    return []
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

async function postFoods(clientId: string, foods: CustomFoodInput[]): Promise<CustomFood[]> {
  const res = await fetch('/api/custom-foods', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId, foods }),
  })
  if (!res.ok) throw new Error(`custom-foods POST ${res.status}`)
  const json = await res.json()
  const rows: unknown[] = Array.isArray(json?.data?.foods) ? json.data.foods : []
  return rows.map(r => fromRow(r as Record<string, unknown>)).filter((x): x is CustomFood => x != null)
}

// 同一頁面同一學員只跑一次（React 重複 mount／多個 FoodSearch 同時開也不會重複上傳）
const inflight = new Map<string, Promise<void>>()

/** 把手機上的舊清單搬到 DB；回傳後（不論成敗）都可以接著 GET */
export function migrateLegacyCustomFoods(clientId: string): Promise<void> {
  const s = storage()
  if (!s || !clientId) return Promise.resolve()
  try {
    if (s.getItem(customFoodsMigratedKey(clientId))) return Promise.resolve()
    if (s.getItem(customFoodsKey(clientId)) == null) return Promise.resolve()
  } catch {
    return Promise.resolve()
  }
  const running = inflight.get(clientId)
  if (running) return running

  const job = (async () => {
    const legacy = loadLegacyCustomFoods(clientId)
    try {
      if (legacy.length > 0) {
        await postFoods(clientId, legacy.map(f => ({
          name: f.name, servingG: f.servingG, protein: f.protein, carbs: f.carbs, fat: f.fat, kcal: f.kcal,
        })))
      }
      s.setItem(customFoodsMigratedKey(clientId), String(Date.now()))
      s.removeItem(customFoodsKey(clientId))
    } catch {
      // 失敗：舊 key 保留、不寫標記，下次開啟再試
    } finally {
      inflight.delete(clientId)
    }
  })()
  inflight.set(clientId, job)
  return job
}

/** FoodSearch 開啟時呼叫：先搬家（有舊資料才會打 POST），再 GET 帳號上的清單 */
export async function fetchCustomFoods(clientId: string): Promise<CustomFood[]> {
  if (!clientId) return []
  await migrateLegacyCustomFoods(clientId)
  const res = await fetch(`/api/custom-foods?clientId=${encodeURIComponent(clientId)}`)
  if (!res.ok) throw new Error(`custom-foods GET ${res.status}`)
  const json = await res.json()
  const rows: unknown[] = Array.isArray(json?.data?.foods) ? json.data.foods : []
  return rows.map(r => fromRow(r as Record<string, unknown>)).filter((x): x is CustomFood => x != null)
}

/** 新增一筆；名稱＋P/C/F 跟現有的一樣時伺服器回現有那筆 */
export async function createCustomFood(clientId: string, input: CustomFoodInput): Promise<CustomFood> {
  const [food] = await postFoods(clientId, [input])
  if (!food) throw new Error('custom food not saved')
  return food
}

export async function deleteCustomFood(clientId: string, id: string): Promise<void> {
  const res = await fetch('/api/custom-foods', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId, id }),
  })
  if (!res.ok) throw new Error(`custom-foods DELETE ${res.status}`)
}

/** 名稱包含比對（同 food-search 的正規化：NFKC、小寫、去空白） */
export function matchCustomFoods(list: readonly CustomFood[], q: string): CustomFood[] {
  const nq = normalizeQuery(q)
  if (!nq) return []
  return list.filter(f => normalizeQuery(f.name).includes(nq))
}
