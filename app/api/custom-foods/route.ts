import { NextRequest, NextResponse } from 'next/server'
import { createServiceSupabase } from '@/lib/supabase'
import { createErrorResponse, createSuccessResponse, rateLimit, getClientIP } from '@/lib/auth-middleware'
import { denyInactiveClient } from '@/lib/active-client'
import { normalizeQuery } from '@/lib/food-search'
import { CUSTOM_FOOD_LIMIT, CUSTOM_FOOD_NAME_MAX, customFoodDedupeKey } from '@/lib/custom-foods'

/**
 * 學員自訂食物 client_custom_foods（取代原本只存手機 localStorage 的版本）。
 *
 * POST 是批次（1–50 筆）：新增一筆＝送一筆；手機上舊的 localStorage 清單搬家＝一次送整批。
 * 伺服器端用「正規化名稱（NFKC、小寫、去空白）＋P/C/F（取到 0.1）」去重：已存在就跳過、回傳現有列，
 * 所以搬家重送也不會重複（前端的 migrated 標記是第一道、這裡是第二道保險）。
 * 每人上限 100 筆；超過的部分不寫（dropped），一筆都寫不進去才回 409。
 * DB 欄位：serving_g / protein_g / carbs_g / fat_g / kcal（kcal 沒填存 null，前端用 P×4+C×4+F×9 補）。
 */

const supabaseAdmin = createServiceSupabase()

const BATCH_MAX = 50
const COLS = 'id, name, serving_g, protein_g, carbs_g, fat_g, kcal, created_at'

type Row = { id: string; name: string; serving_g: number | null; protein_g: number; carbs_g: number; fat_g: number; kcal: number | null; created_at: string }
type Input = { name: string; serving_g: number | null; protein_g: number; carbs_g: number; fat_g: number; kcal: number | null }

async function findClient(clientId: string, request: NextRequest, write: boolean) {
  const { data: client, error } = await supabaseAdmin
    .from('clients')
    .select('id, is_active, expires_at')
    .eq('unique_code', clientId)
    .maybeSingle()
  if (error || !client) return { response: createErrorResponse('找不到客戶', 404) }
  if (write) {
    if (client.is_active === false) return { response: createErrorResponse('帳號已暫停', 403) }
    if (client.expires_at && new Date(client.expires_at) < new Date()) return { response: createErrorResponse('帳號已過期', 403) }
  } else {
    const denied = await denyInactiveClient(client, request)
    if (denied) return { response: denied }
  }
  return { client: client as { id: string } }
}

async function limited(request: NextRequest) {
  const { allowed } = await rateLimit(`custom-foods:${getClientIP(request)}`, 30, 60_000)
  return allowed ? null : NextResponse.json({ error: '請求過於頻繁，請稍後再試' }, { status: 429 })
}

function num(v: unknown, max: number, label: string, required: boolean): { value: number | null } | { error: string } {
  if (v === undefined || v === null) return required ? { error: `${label} 必填` } : { value: null }
  if (typeof v !== 'number' || !Number.isFinite(v)) return { error: `${label} 必須是有效的數字` }
  if (v < 0 || v > max) return { error: `${label} 的有效範圍是 0 - ${max}` }
  return { value: Math.round(v * 100) / 100 }
}

function validateFood(raw: unknown, i: number): { food: Input } | { error: string } {
  const at = `第 ${i + 1} 筆`
  if (!raw || typeof raw !== 'object') return { error: `${at}格式錯誤` }
  const o = raw as Record<string, unknown>
  const name = typeof o.name === 'string' ? o.name.trim() : ''
  if (name.length < 1 || name.length > CUSTOM_FOOD_NAME_MAX) return { error: `${at}名稱要 1–${CUSTOM_FOOD_NAME_MAX} 字` }
  const s = num(o.servingG, 5000, `${at} servingG`, false)
  if ('error' in s) return s
  const p = num(o.protein, 1000, `${at} protein`, true)
  if ('error' in p) return p
  const c = num(o.carbs, 2000, `${at} carbs`, true)
  if ('error' in c) return c
  const f = num(o.fat, 500, `${at} fat`, true)
  if ('error' in f) return f
  const k = num(o.kcal, 10000, `${at} kcal`, false)
  if ('error' in k) return k
  return {
    food: {
      name,
      serving_g: s.value && s.value > 0 ? s.value : null,
      protein_g: p.value!, carbs_g: c.value!, fat_g: f.value!,
      kcal: k.value,
    },
  }
}

const keyOf = (r: { name: string; protein_g: unknown; carbs_g: unknown; fat_g: unknown }) =>
  customFoodDedupeKey(normalizeQuery(r.name), Number(r.protein_g), Number(r.carbs_g), Number(r.fat_g))

export async function GET(request: NextRequest) {
  try {
    const clientId = new URL(request.url).searchParams.get('clientId')
    if (!clientId) return createErrorResponse('缺少客戶 ID', 400)
    const found = await findClient(clientId, request, false)
    if (found.response) return found.response
    const { data, error } = await supabaseAdmin
      .from('client_custom_foods')
      .select(COLS)
      .eq('client_id', found.client.id)
      .order('created_at', { ascending: false })
      .limit(CUSTOM_FOOD_LIMIT)
    if (error) return createErrorResponse('查詢自訂食物失敗', 500)
    return createSuccessResponse({ foods: data ?? [] })
  } catch {
    return createErrorResponse('伺服器錯誤', 500)
  }
}

export async function POST(request: NextRequest) {
  const blocked = await limited(request)
  if (blocked) return blocked
  try {
    const { clientId, foods: rawFoods } = (await request.json()) ?? {}
    if (!clientId || typeof clientId !== 'string') return createErrorResponse('缺少客戶 ID', 400)
    if (!Array.isArray(rawFoods) || rawFoods.length < 1 || rawFoods.length > BATCH_MAX) {
      return createErrorResponse(`foods 必須是 1–${BATCH_MAX} 筆`, 400)
    }
    const inputs: Input[] = []
    for (let i = 0; i < rawFoods.length; i++) {
      const v = validateFood(rawFoods[i], i)
      if ('error' in v) return createErrorResponse(v.error, 400)
      inputs.push(v.food)
    }

    const found = await findClient(clientId, request, true)
    if (found.response) return found.response
    const { client } = found

    const { data: existingRows, error: existingError } = await supabaseAdmin
      .from('client_custom_foods')
      .select(COLS)
      .eq('client_id', client.id)
    if (existingError) return createErrorResponse('查詢自訂食物失敗', 500)
    const existing = (existingRows ?? []) as Row[]

    const byKey = new Map<string, Row>()
    for (const r of existing) if (!byKey.has(keyOf(r))) byKey.set(keyOf(r), r)

    // 去重（跟現有列、也跟同一批彼此），再依剩餘名額截斷
    const toInsert: Input[] = []
    const seen = new Set<string>()
    let skipped = 0
    for (const it of inputs) {
      const k = keyOf(it)
      if (byKey.has(k) || seen.has(k)) { skipped++; continue }
      seen.add(k)
      toInsert.push(it)
    }
    const room = Math.max(0, CUSTOM_FOOD_LIMIT - existing.length)
    const accepted = toInsert.slice(0, room)
    const dropped = toInsert.length - accepted.length
    if (toInsert.length > 0 && accepted.length === 0) {
      return createErrorResponse(`自訂食物最多 ${CUSTOM_FOOD_LIMIT} 筆，先刪掉不用的`, 409)
    }

    if (accepted.length > 0) {
      const { data: inserted, error } = await supabaseAdmin
        .from('client_custom_foods')
        .insert(accepted.map(it => ({ client_id: client.id, ...it })))
        .select(COLS)
      if (error || !inserted) return createErrorResponse('存自訂食物失敗', 500)
      for (const r of inserted as Row[]) byKey.set(keyOf(r), r)
    }

    // 依請求順序回傳（已存在＝現有列；新增＝新列；超過上限沒寫的不回）
    const foods: Row[] = []
    const out = new Set<string>()
    for (const it of inputs) {
      const r = byKey.get(keyOf(it))
      if (r && !out.has(r.id)) { out.add(r.id); foods.push(r) }
    }
    return createSuccessResponse({ foods, inserted: accepted.length, skipped, dropped })
  } catch {
    return createErrorResponse('伺服器錯誤', 500)
  }
}

export async function DELETE(request: NextRequest) {
  const blocked = await limited(request)
  if (blocked) return blocked
  try {
    const { clientId, id } = (await request.json()) ?? {}
    if (!clientId || typeof clientId !== 'string') return createErrorResponse('缺少客戶 ID', 400)
    if (!id || typeof id !== 'string') return createErrorResponse('缺少食物 ID', 400)
    const found = await findClient(clientId, request, true)
    if (found.response) return found.response
    const { data, error } = await supabaseAdmin
      .from('client_custom_foods')
      .delete()
      .eq('client_id', found.client.id)
      .eq('id', id)
      .select('id')
    if (error) return createErrorResponse('刪除自訂食物失敗', 500)
    if (!data || data.length === 0) return createErrorResponse('找不到這筆自訂食物', 404)
    return createSuccessResponse({ id })
  } catch {
    return createErrorResponse('伺服器錯誤', 500)
  }
}
