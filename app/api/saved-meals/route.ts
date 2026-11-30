import { NextRequest, NextResponse } from 'next/server'
import { createServiceSupabase } from '@/lib/supabase'
import { createErrorResponse, createSuccessResponse, rateLimit, getClientIP } from '@/lib/auth-middleware'
import { denyInactiveClient } from '@/lib/active-client'
import { validateMealItems } from '@/lib/meal-items'

/**
 * 常用餐 saved_meals（學員端）：把一餐的品項存起來，下次在「記一餐」一鍵帶入。
 * items：[{ name, grams, protein_g, carb_g, fat_g, kcal }]（驗證同 meal-entries）。
 * 每人最多 20 組（GET 也只回 20 組，新的在前）。RLS 開、無 policy → service role。
 * POST 同名（trim 後完全相同）＝更新那一組的 items，回 { replaced: true }（不算新增、不受 20 組上限擋）。
 */

const supabaseAdmin = createServiceSupabase()

const SAVED_MEALS_LIMIT = 20
const NAME_MAX = 20
const COLS = 'id, name, items, created_at'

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
  const { allowed } = await rateLimit(`saved-meals:${getClientIP(request)}`, 30, 60_000)
  return allowed ? null : NextResponse.json({ error: '請求過於頻繁，請稍後再試' }, { status: 429 })
}

export async function GET(request: NextRequest) {
  try {
    const clientId = new URL(request.url).searchParams.get('clientId')
    if (!clientId) return createErrorResponse('缺少客戶 ID', 400)
    const found = await findClient(clientId, request, false)
    if (found.response) return found.response

    const { data, error } = await supabaseAdmin
      .from('saved_meals')
      .select(COLS)
      .eq('client_id', found.client.id)
      .order('created_at', { ascending: false })
      .limit(SAVED_MEALS_LIMIT)
    if (error) return createErrorResponse('查詢常用餐失敗', 500)
    return createSuccessResponse({ meals: data ?? [] })
  } catch {
    return createErrorResponse('伺服器錯誤', 500)
  }
}

export async function POST(request: NextRequest) {
  const blocked = await limited(request)
  if (blocked) return blocked
  try {
    const { clientId, name: rawName, items: rawItems } = (await request.json()) ?? {}
    if (!clientId || typeof clientId !== 'string') return createErrorResponse('缺少客戶 ID', 400)
    const name = typeof rawName === 'string' ? rawName.trim() : ''
    if (name.length < 1 || name.length > NAME_MAX) return createErrorResponse(`名稱要 1–${NAME_MAX} 字`, 400)
    const v = validateMealItems(rawItems)
    if ('error' in v) return createErrorResponse(v.error, 400)

    const found = await findClient(clientId, request, true)
    if (found.response) return found.response
    const { client } = found

    // 同一人同名（trim 後完全相同）→ 更新那一筆的 items，不再多存一組（之前會出現兩個「QA早餐」）。
    // 舊資料若已經有好幾筆同名，更新最新的那一筆。
    const { data: same, error: sameError } = await supabaseAdmin
      .from('saved_meals')
      .select('id, created_at')
      .eq('client_id', client.id)
      .eq('name', name)
      .order('created_at', { ascending: false })
      .limit(1)
    if (sameError) return createErrorResponse('查詢常用餐失敗', 500)
    if (same && same.length > 0) {
      const { data, error } = await supabaseAdmin
        .from('saved_meals')
        .update({ items: v.items })
        .eq('client_id', client.id)
        .eq('id', (same[0] as { id: string }).id)
        .select(COLS)
        .single()
      if (error || !data) return createErrorResponse('更新常用餐失敗', 500)
      return createSuccessResponse({ meal: data, replaced: true })
    }

    const { count, error: countError } = await supabaseAdmin
      .from('saved_meals')
      .select('id', { count: 'exact', head: true })
      .eq('client_id', client.id)
    if (countError) return createErrorResponse('查詢常用餐失敗', 500)
    if ((count ?? 0) >= SAVED_MEALS_LIMIT) return createErrorResponse(`常用餐最多 ${SAVED_MEALS_LIMIT} 組，先刪掉不用的`, 409)

    const { data, error } = await supabaseAdmin
      .from('saved_meals')
      .insert({ client_id: client.id, name, items: v.items })
      .select(COLS)
      .single()
    if (error || !data) return createErrorResponse('存常用餐失敗', 500)
    return createSuccessResponse({ meal: data, replaced: false })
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
    if (!id || typeof id !== 'string') return createErrorResponse('缺少常用餐 ID', 400)

    const found = await findClient(clientId, request, true)
    if (found.response) return found.response

    // 只刪得到自己的（client_id 一起比對）；刪 0 列＝不是你的或不存在
    const { data, error } = await supabaseAdmin
      .from('saved_meals')
      .delete()
      .eq('client_id', found.client.id)
      .eq('id', id)
      .select('id')
    if (error) return createErrorResponse('刪除常用餐失敗', 500)
    if (!data || data.length === 0) return createErrorResponse('找不到這組常用餐', 404)
    return createSuccessResponse({ id })
  } catch {
    return createErrorResponse('伺服器錯誤', 500)
  }
}
