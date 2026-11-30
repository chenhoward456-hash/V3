import { NextRequest, NextResponse } from 'next/server'
import { createServiceSupabase } from '@/lib/supabase'
import { createErrorResponse, createSuccessResponse, rateLimit, getClientIP } from '@/lib/auth-middleware'
import { denyInactiveClient } from '@/lib/active-client'
import { validateMealItems, sumMealItems, r2, taipeiDateOf, type MealTotals } from '@/lib/meal-items'

/**
 * 每餐明細 meal_entries（學員端）。
 *
 * 表沒有 meal_id：同一餐的所有列共用「完全相同」的 eaten_at（伺服器產生），eaten_at 就是一餐的 key。
 * food_id 一律 null（foods 表是空的，食物庫在靜態檔）。
 *
 * nutrition_logs 當天總數仍是「真相」（引擎、教練端、首頁都讀它）。這支 route 只負責：
 *   POST   ＝ 把這餐合計「加」進總數（同 PATCH mode:add；沒列就 insert 並顯式 compliant:null）＋ 寫明細
 *   DELETE ＝ 刪這餐明細 ＋ 把這餐合計從總數「扣」回去（每欄 max(0, 四捨五入 0.01)）
 *   DELETE { clearOther: true } ＝ 清掉「其他（未逐筆記錄）」：總數改成當天明細合計（只往下調；明細比總數大 → 409 不動）
 *   PATCH  ＝ 改一餐的時間（只改 eaten_at，總數不動）；新時間要落在同一天（台北）
 * POST 可帶選填 eatenAt（學員改了「時間」）：落在同一天（台北）才用，否則用現在。
 * 同一個 eaten_at 已經有別餐 → 往後挪 1ms（eaten_at 是一餐的 key，撞在一起會變成同一餐）。
 * 只動 protein_grams / carbs_grams / fat_grams / calories；不碰 sodium_mg、water_ml、compliant、note。
 *
 * ⚠️ 兩步寫入「不是交易」（supabase-js 沒有跨語句交易，也不寫 RPC/DDL）。
 * 而且用戶端中途斷線（關 App、重整、網路斷）實測會讓伺服器端這支 API 跟著被中止，可能只做完第 1 步。
 * 所以順序刻意排成「中途中斷的殘留一律落在『其他（未逐筆記錄）』」——總數 ≥ 明細合計，不會明細大於總數：
 *   POST   ＝ 先加總數 → 再 insert 明細（斷在中間＝總數多了、明細沒有＝「其他」多一點）
 *   DELETE ＝ 先刪明細 → 再扣總數（斷在中間＝明細少了、總數沒扣＝「其他」多一點）
 * 第 2 步回錯時盡量補償：POST 把總數改回原值（原本沒列就刪掉剛建的列）；DELETE 把刪掉的明細原樣 insert 回去。
 * 補償本身也可能失敗／被中斷——殘留方向同上，畫面上的「其他」列只顯示正差額，不會出錯或顯示負數。
 *
 * 三張表 RLS 開、無 policy → 一律用 service role，驗證照 nutrition-logs（unique_code＋is_active＋expires_at）。
 */

const supabaseAdmin = createServiceSupabase()

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const ENTRY_COLS = 'id, date, eaten_at, name, grams, kcal, protein_g, carb_g, fat_g, created_at'
const TOTAL_COLS = 'protein_grams, carbs_grams, fat_grams, calories'
const SOURCES = ['manual', 'search', 'saved'] as const

type Totals = { protein_grams: number | null; carbs_grams: number | null; fat_grams: number | null; calories: number | null }

async function findClient(clientId: string, request: NextRequest, write: boolean) {
  const { data: client, error } = await supabaseAdmin
    .from('clients')
    .select('id, is_active, expires_at')
    .eq('unique_code', clientId)
    .maybeSingle()
  if (error || !client) return { response: createErrorResponse('找不到客戶', 404) }
  if (write) {
    // 寫入：跟 nutrition-logs POST/PATCH 一樣，停用／過期一律擋
    if (client.is_active === false) return { response: createErrorResponse('帳號已暫停', 403) }
    if (client.expires_at && new Date(client.expires_at) < new Date()) return { response: createErrorResponse('帳號已過期', 403) }
  } else {
    const denied = await denyInactiveClient(client, request)
    if (denied) return { response: denied }
  }
  return { client: client as { id: string } }
}

const pickTotals = (row: Record<string, unknown> | null): Totals | null =>
  row
    ? {
        protein_grams: row.protein_grams == null ? null : Number(row.protein_grams),
        carbs_grams: row.carbs_grams == null ? null : Number(row.carbs_grams),
        fat_grams: row.fat_grams == null ? null : Number(row.fat_grams),
        calories: row.calories == null ? null : Number(row.calories),
      }
    : null

const FIELD_MAP: [keyof Totals, keyof MealTotals][] = [
  ['protein_grams', 'protein'],
  ['carbs_grams', 'carbs'],
  ['fat_grams', 'fat'],
  ['calories', 'kcal'],
]

async function limited(request: NextRequest) {
  const { allowed } = await rateLimit(`meal-entries:${getClientIP(request)}`, 30, 60_000)
  return allowed ? null : NextResponse.json({ error: '請求過於頻繁，請稍後再試' }, { status: 429 })
}

/** 這個 eaten_at 已經被別餐用掉 → 往後挪 1ms，最多試 5 次（eaten_at 是一餐的 key）。except＝自己這餐原本的時間 */
async function freeEatenAt(clientDbId: string, date: string, iso: string, except?: string): Promise<string | null> {
  let t = Date.parse(iso)
  for (let i = 0; i < 5; i++) {
    const cand = new Date(t).toISOString()
    if (except && Date.parse(except) === t) return cand
    const { data, error } = await supabaseAdmin
      .from('meal_entries')
      .select('id')
      .eq('client_id', clientDbId)
      .eq('date', date)
      .eq('eaten_at', cand)
      .limit(1)
    if (error) return null
    if (!data || data.length === 0) return cand
    t += 1
  }
  return null
}

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const clientId = searchParams.get('clientId')
    const date = searchParams.get('date')
    if (!clientId || !date || !DATE_RE.test(date)) return createErrorResponse('缺少客戶 ID 或日期', 400)

    const found = await findClient(clientId, request, false)
    if (found.response) return found.response
    const { client } = found

    const { data: entries, error } = await supabaseAdmin
      .from('meal_entries')
      .select(ENTRY_COLS)
      .eq('client_id', client.id)
      .eq('date', date)
      .order('eaten_at', { ascending: true })
      // 同一餐的列 created_at 一樣、順序不固定 → 熱量大的在前、再照名稱（E2；前端 compareMealItems 再排一次）
      .order('kcal', { ascending: false })
      .order('name', { ascending: true })
    if (error) return createErrorResponse('查詢每餐明細失敗', 500)

    const { data: log, error: logError } = await supabaseAdmin
      .from('nutrition_logs')
      .select(TOTAL_COLS)
      .eq('client_id', client.id)
      .eq('date', date)
      .maybeSingle()
    if (logError) return createErrorResponse('查詢飲食紀錄失敗', 500)

    return createSuccessResponse({ date, entries: entries ?? [], totals: pickTotals(log) })
  } catch {
    return createErrorResponse('伺服器錯誤', 500)
  }
}

export async function POST(request: NextRequest) {
  const blocked = await limited(request)
  if (blocked) return blocked

  try {
    const body = await request.json()
    const { clientId, date, items: rawItems, source, eatenAt: rawEatenAt } = body ?? {}
    if (!clientId || typeof clientId !== 'string' || !date || !DATE_RE.test(date)) {
      return createErrorResponse('缺少客戶 ID 或日期', 400)
    }
    if (source !== undefined && !SOURCES.includes(source)) {
      return createErrorResponse('source 必須是 manual、search 或 saved', 400)
    }
    const v = validateMealItems(rawItems)
    if ('error' in v) return createErrorResponse(v.error, 400)
    const items = v.items
    const meal = sumMealItems(items)

    const found = await findClient(clientId, request, true)
    if (found.response) return found.response
    const { client } = found

    // 這一餐的 key：同一餐所有列用同一個 eaten_at。
    // 學員改了時間 → 同一天（台北）才採用；格式錯或跨日一律用現在（不擋這餐）
    let eatenAt = new Date().toISOString()
    if (typeof rawEatenAt === 'string' && taipeiDateOf(rawEatenAt) === date) {
      const free = await freeEatenAt(client.id, date, rawEatenAt)
      if (free) eatenAt = free
    }

    // ── 第 1 步：先把這餐合計加進 nutrition_logs 當天總數（同 PATCH mode:add）──
    const { data: existing, error: existingError } = await supabaseAdmin
      .from('nutrition_logs')
      .select(`id, ${TOTAL_COLS}`)
      .eq('client_id', client.id)
      .eq('date', date)
      .maybeSingle()
    if (existingError) return createErrorResponse('查詢飲食紀錄失敗', 500)

    const prevRow = existing as Record<string, unknown> | null
    const patch: Record<string, number> = {}
    for (const [col, key] of FIELD_MAP) {
      const prev = prevRow ? Number(prevRow[col] ?? 0) || 0 : 0
      patch[col] = r2(prev + meal[key])
    }

    let saved: Record<string, unknown>
    let undoTotals: () => PromiseLike<unknown>
    if (prevRow) {
      const logId = (existing as { id: string }).id
      const { data, error } = await supabaseAdmin
        .from('nutrition_logs')
        .update(patch)
        .eq('id', logId)
        .select(TOTAL_COLS)
        .single()
      if (error || !data) return createErrorResponse('更新飲食紀錄失敗', 500)
      saved = data
      // 補償：四欄改回原值（原本 null 就回 null）
      const restore: Record<string, number | null> = {}
      for (const [col] of FIELD_MAP) restore[col] = prevRow[col] == null ? null : Number(prevRow[col])
      undoTotals = () => supabaseAdmin.from('nutrition_logs').update(restore).eq('id', logId)
    } else {
      // ⚠️ 一定要顯式帶 compliant: null：DB 預設 true，不帶會被當成「今天達標」（見 nutrition-logs PATCH 註解）
      const { data, error } = await supabaseAdmin
        .from('nutrition_logs')
        .insert({ client_id: client.id, date, compliant: null, ...patch })
        .select(`id, ${TOTAL_COLS}`)
        .single()
      if (error || !data) return createErrorResponse('新增飲食紀錄失敗', 500)
      saved = data
      // 補償：刪掉剛建的那一列（只刪這個 client 的這個 id）
      const logId = (data as { id: string }).id
      undoTotals = () => supabaseAdmin.from('nutrition_logs').delete().eq('client_id', client.id).eq('id', logId)
    }

    // ── 第 2 步：寫明細；回錯就把剛加的總數還原（盡量）──
    const { data: inserted, error: insertError } = await supabaseAdmin
      .from('meal_entries')
      .insert(items.map(it => ({
        client_id: client.id,
        date,
        eaten_at: eatenAt,
        food_id: null,
        name: it.name,
        grams: it.grams,
        protein_g: it.protein_g,
        carb_g: it.carb_g,
        fat_g: it.fat_g,
        kcal: it.kcal,
      })))
      .select(ENTRY_COLS)
    if (insertError || !inserted) {
      await undoTotals()
      return createErrorResponse('記錄這餐失敗', 500)
    }

    return createSuccessResponse({ date, eaten_at: eatenAt, entries: inserted, meal, totals: pickTotals(saved) })
  } catch {
    return createErrorResponse('伺服器錯誤', 500)
  }
}

export async function DELETE(request: NextRequest) {
  const blocked = await limited(request)
  if (blocked) return blocked

  try {
    const body = await request.json()
    const { clientId, date, eatenAt, clearOther } = body ?? {}
    if (!clientId || typeof clientId !== 'string' || !date || !DATE_RE.test(date)) {
      return createErrorResponse('缺少客戶 ID 或日期', 400)
    }
    if (clearOther === true) return await clearOtherTotals(clientId, date, request)
    if (typeof eatenAt !== 'string' || eatenAt.length > 40 || Number.isNaN(Date.parse(eatenAt))) {
      return createErrorResponse('eatenAt 格式錯誤', 400)
    }

    const found = await findClient(clientId, request, true)
    if (found.response) return found.response
    const { client } = found

    // 只找得到自己的列（client_id 是查到的 client.id，不吃 body 傳來的任何 id）
    // 整列都拿：第 2 步失敗時要原樣 insert 回去
    const { data: rows, error: rowsError } = await supabaseAdmin
      .from('meal_entries')
      .select(ENTRY_COLS)
      .eq('client_id', client.id)
      .eq('date', date)
      .eq('eaten_at', eatenAt)
    if (rowsError) return createErrorResponse('查詢每餐明細失敗', 500)
    if (!rows || rows.length === 0) return createErrorResponse('找不到這一餐', 404)

    const meal = sumMealItems(rows)
    const ids = rows.map((r: { id: string }) => r.id)

    const { data: existing, error: existingError } = await supabaseAdmin
      .from('nutrition_logs')
      .select(`id, ${TOTAL_COLS}`)
      .eq('client_id', client.id)
      .eq('date', date)
      .maybeSingle()
    if (existingError) return createErrorResponse('查詢飲食紀錄失敗', 500)

    // ── 第 1 步：先刪明細（只刪剛剛 select 到的這幾列）──
    const { error: deleteError } = await supabaseAdmin
      .from('meal_entries')
      .delete()
      .eq('client_id', client.id)
      .in('id', ids)
    if (deleteError) return createErrorResponse('刪除這餐失敗', 500)

    // 補償：第 2 步回錯就把刪掉的列原樣 insert 回去（同 id、同 eaten_at → 還是同一餐）
    const reinsert = () =>
      supabaseAdmin
        .from('meal_entries')
        .insert(rows.map((r: Record<string, unknown>) => ({ ...r, client_id: client.id, food_id: null })))

    // ── 第 2 步：從總數扣回（直接 update，不走 PATCH——PATCH 拒負值；每欄 max 0）──
    let totals: Totals | null = pickTotals(existing)
    if (existing) {
      const prev = existing as Record<string, unknown>
      const patch: Record<string, number> = {}
      for (const [col, key] of FIELD_MAP) {
        if (prev[col] == null) continue // 原本沒值就不動（不把 null 變 0）
        patch[col] = Math.max(0, r2((Number(prev[col]) || 0) - meal[key]))
      }
      if (Object.keys(patch).length > 0) {
        const { data, error } = await supabaseAdmin
          .from('nutrition_logs')
          .update(patch)
          .eq('id', (existing as { id: string }).id)
          .select(TOTAL_COLS)
          .single()
        if (error || !data) {
          await reinsert()
          return createErrorResponse('更新飲食紀錄失敗', 500)
        }
        totals = pickTotals(data)
      }
    }

    return createSuccessResponse({ date, eaten_at: eatenAt, deleted: rows.length, meal, totals })
  } catch {
    return createErrorResponse('伺服器錯誤', 500)
  }
}

/**
 * 清掉「其他（未逐筆記錄）」：把當天總數（P/C/F/kcal）改成當天明細合計。
 * 只往下調：任何一欄明細合計比總數大（> 0.01）→ 409、什麼都不動。
 * 原本是 null 的欄位維持 null（沒有數字可以往下調）。只動這四欄，不碰 water／sodium／compliant／note。
 */
async function clearOtherTotals(clientId: string, date: string, request: NextRequest) {
  const found = await findClient(clientId, request, true)
  if (found.response) return found.response
  const { client } = found

  const { data: rows, error: rowsError } = await supabaseAdmin
    .from('meal_entries')
    .select('protein_g, carb_g, fat_g, kcal')
    .eq('client_id', client.id)
    .eq('date', date)
  if (rowsError) return createErrorResponse('查詢每餐明細失敗', 500)
  const listed = sumMealItems(rows ?? [])

  const { data: existing, error: existingError } = await supabaseAdmin
    .from('nutrition_logs')
    .select(`id, ${TOTAL_COLS}`)
    .eq('client_id', client.id)
    .eq('date', date)
    .maybeSingle()
  if (existingError) return createErrorResponse('查詢飲食紀錄失敗', 500)
  if (!existing) return createErrorResponse('這天沒有飲食紀錄', 404)

  const prev = existing as Record<string, unknown>
  const patch: Record<string, number> = {}
  for (const [col, key] of FIELD_MAP) {
    if (prev[col] == null) continue
    const cur = Number(prev[col]) || 0
    if (listed[key] > cur + 0.01) {
      return createErrorResponse('各餐加起來比今天總數還多，沒辦法清（總數只能往下調）', 409)
    }
    patch[col] = r2(listed[key])
  }

  let totals: Totals | null = pickTotals(existing)
  if (Object.keys(patch).length > 0) {
    const { data, error } = await supabaseAdmin
      .from('nutrition_logs')
      .update(patch)
      .eq('id', (existing as { id: string }).id)
      .select(TOTAL_COLS)
      .single()
    if (error || !data) return createErrorResponse('更新飲食紀錄失敗', 500)
    totals = pickTotals(data)
  }
  return createSuccessResponse({ date, cleared: true, listed, totals })
}

/** 改一餐的時間：{ clientId, date, eatenAt, newEatenAt } → 這餐所有列的 eaten_at 改成 newEatenAt（同一天、只改自己的；總數不動） */
export async function PATCH(request: NextRequest) {
  const blocked = await limited(request)
  if (blocked) return blocked

  try {
    const body = await request.json()
    const { clientId, date, eatenAt, newEatenAt } = body ?? {}
    if (!clientId || typeof clientId !== 'string' || !date || !DATE_RE.test(date)) {
      return createErrorResponse('缺少客戶 ID 或日期', 400)
    }
    if (typeof eatenAt !== 'string' || eatenAt.length > 40 || Number.isNaN(Date.parse(eatenAt))) {
      return createErrorResponse('eatenAt 格式錯誤', 400)
    }
    const newDate = typeof newEatenAt === 'string' ? taipeiDateOf(newEatenAt) : null
    if (newDate == null) return createErrorResponse('newEatenAt 格式錯誤', 400)
    if (newDate !== date) return createErrorResponse('時間要在同一天', 400)

    const found = await findClient(clientId, request, true)
    if (found.response) return found.response
    const { client } = found

    // 只找得到自己的列（client_id 是查到的 client.id）
    const { data: rows, error: rowsError } = await supabaseAdmin
      .from('meal_entries')
      .select('id')
      .eq('client_id', client.id)
      .eq('date', date)
      .eq('eaten_at', eatenAt)
    if (rowsError) return createErrorResponse('查詢每餐明細失敗', 500)
    if (!rows || rows.length === 0) return createErrorResponse('找不到這一餐', 404)

    const target = await freeEatenAt(client.id, date, newEatenAt, eatenAt)
    if (!target) return createErrorResponse('改時間失敗', 500)

    const { error } = await supabaseAdmin
      .from('meal_entries')
      .update({ eaten_at: target })
      .eq('client_id', client.id)
      .in('id', rows.map((r: { id: string }) => r.id))
    if (error) return createErrorResponse('改時間失敗', 500)

    return createSuccessResponse({ date, eaten_at: eatenAt, new_eaten_at: target, updated: rows.length })
  } catch {
    return createErrorResponse('伺服器錯誤', 500)
  }
}
