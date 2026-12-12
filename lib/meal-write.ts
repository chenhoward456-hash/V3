/**
 * 記一餐（meal_entries 明細 ＋ nutrition_logs 當天總數）的共用寫入邏輯。
 *
 * 從 app/api/meal-entries/route.ts 的 POST 抽出來（2026-12-08，MCP 第一階段），
 * 網頁 route 與 MCP 的 log_meal 都呼叫這支，確保「明細」與「當天總數」用同一套順序與補償。
 * 行為與抽出前完全相同（tests/api/meal-entries.test.ts 鎖住）：
 *   第 1 步：先把這餐合計加進 nutrition_logs 當天總數（沒列就 insert，並顯式 compliant:null）
 *   第 2 步：再 insert 明細；回錯就把剛加的總數還原（原本沒列就刪掉剛建的列）
 * 中途中斷的殘留一律落在「其他（未逐筆記錄）」：總數 ≥ 明細合計（見 route 檔頭註解）。
 *
 * 這支只動 protein_grams / carbs_grams / fat_grams / calories；不碰 sodium_mg、water_ml、compliant、note。
 * 呼叫端負責：驗證 items（validateMealItems）、確認 client 存在且可寫。
 */
import { sumMealItems, r2, taipeiDateOf, type MealItem, type MealTotals } from '@/lib/meal-items'

// supabase-js 的鏈式型別很深，這裡只用到 from()；用寬鬆型別讓測試的假 DB 也能傳進來
export type Db = { from: (table: string) => any }

export const MEAL_ENTRY_COLS = 'id, date, eaten_at, name, grams, kcal, protein_g, carb_g, fat_g, created_at'
export const MEAL_TOTAL_COLS = 'protein_grams, carbs_grams, fat_grams, calories'

export type DayTotals = { protein_grams: number | null; carbs_grams: number | null; fat_grams: number | null; calories: number | null }

export const MEAL_FIELD_MAP: [keyof DayTotals, keyof MealTotals][] = [
  ['protein_grams', 'protein'],
  ['carbs_grams', 'carbs'],
  ['fat_grams', 'fat'],
  ['calories', 'kcal'],
]

export const pickDayTotals = (row: Record<string, unknown> | null): DayTotals | null =>
  row
    ? {
        protein_grams: row.protein_grams == null ? null : Number(row.protein_grams),
        carbs_grams: row.carbs_grams == null ? null : Number(row.carbs_grams),
        fat_grams: row.fat_grams == null ? null : Number(row.fat_grams),
        calories: row.calories == null ? null : Number(row.calories),
      }
    : null

/** 這個 eaten_at 已經被別餐用掉 → 往後挪 1ms，最多試 5 次（eaten_at 是一餐的 key）。except＝自己這餐原本的時間 */
export async function freeEatenAt(db: Db, clientDbId: string, date: string, iso: string, except?: string): Promise<string | null> {
  let t = Date.parse(iso)
  for (let i = 0; i < 5; i++) {
    const cand = new Date(t).toISOString()
    if (except && Date.parse(except) === t) return cand
    const { data, error } = await db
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

export type AddMealResult =
  | {
      ok: true
      eatenAt: string
      entries: Record<string, unknown>[]
      meal: MealTotals
      totals: DayTotals | null
      /** nutrition_logs 那一列的 id，與這次是不是新建的（稽核用） */
      logId: string
      logCreated: boolean
    }
  | { ok: false; status: number; error: string }

/**
 * 把一餐（已驗證的 items）加進某學員某天。
 * rawEatenAt：選填；落在同一天（台北）才採用（撞到別餐就往後挪 1ms），否則用現在。
 */
export async function addMealToDay(
  db: Db,
  clientDbId: string,
  date: string,
  items: MealItem[],
  rawEatenAt?: unknown,
): Promise<AddMealResult> {
  const meal = sumMealItems(items)

  // 這一餐的 key：同一餐所有列用同一個 eaten_at。
  // 學員改了時間 → 同一天（台北）才採用；格式錯或跨日一律用現在（不擋這餐）
  let eatenAt = new Date().toISOString()
  if (typeof rawEatenAt === 'string' && taipeiDateOf(rawEatenAt) === date) {
    const free = await freeEatenAt(db, clientDbId, date, rawEatenAt)
    if (free) eatenAt = free
  }

  // ── 第 1 步：先把這餐合計加進 nutrition_logs 當天總數（同 PATCH mode:add）──
  const { data: existing, error: existingError } = await db
    .from('nutrition_logs')
    .select(`id, ${MEAL_TOTAL_COLS}`)
    .eq('client_id', clientDbId)
    .eq('date', date)
    .maybeSingle()
  if (existingError) return { ok: false, status: 500, error: '查詢飲食紀錄失敗' }

  const prevRow = existing as Record<string, unknown> | null
  const patch: Record<string, number> = {}
  for (const [col, key] of MEAL_FIELD_MAP) {
    const prev = prevRow ? Number(prevRow[col] ?? 0) || 0 : 0
    patch[col] = r2(prev + meal[key])
  }

  let saved: Record<string, unknown>
  let undoTotals: () => PromiseLike<unknown>
  let logId: string
  let logCreated: boolean
  if (prevRow) {
    logId = (existing as { id: string }).id
    logCreated = false
    const { data, error } = await db
      .from('nutrition_logs')
      .update(patch)
      .eq('id', logId)
      .select(MEAL_TOTAL_COLS)
      .single()
    if (error || !data) return { ok: false, status: 500, error: '更新飲食紀錄失敗' }
    saved = data
    // 補償：四欄改回原值（原本 null 就回 null）
    const restore: Record<string, number | null> = {}
    for (const [col] of MEAL_FIELD_MAP) restore[col] = prevRow[col] == null ? null : Number(prevRow[col])
    const id = logId
    undoTotals = () => db.from('nutrition_logs').update(restore).eq('id', id)
  } else {
    // ⚠️ 一定要顯式帶 compliant: null：DB 預設 true，不帶會被當成「今天達標」（見 nutrition-logs PATCH 註解）
    const { data, error } = await db
      .from('nutrition_logs')
      .insert({ client_id: clientDbId, date, compliant: null, ...patch })
      .select(`id, ${MEAL_TOTAL_COLS}`)
      .single()
    if (error || !data) return { ok: false, status: 500, error: '新增飲食紀錄失敗' }
    saved = data
    logCreated = true
    // 補償：刪掉剛建的那一列（只刪這個 client 的這個 id）
    logId = (data as { id: string }).id
    const id = logId
    undoTotals = () => db.from('nutrition_logs').delete().eq('client_id', clientDbId).eq('id', id)
  }

  // ── 第 2 步：寫明細；回錯就把剛加的總數還原（盡量）──
  const { data: inserted, error: insertError } = await db
    .from('meal_entries')
    .insert(items.map(it => ({
      client_id: clientDbId,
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
    .select(MEAL_ENTRY_COLS)
  if (insertError || !inserted) {
    await undoTotals()
    return { ok: false, status: 500, error: '記錄這餐失敗' }
  }

  return { ok: true, eatenAt, entries: inserted, meal, totals: pickDayTotals(saved), logId, logCreated }
}

export type RemoveMealResult =
  | { ok: true; deleted: number; entries: Record<string, unknown>[]; meal: MealTotals; totals: DayTotals | null }
  | { ok: false; status: number; error: string }

/**
 * 刪一餐（2026-12-12 從 app/api/meal-entries/route.ts 的 DELETE 抽出來，網頁與 MCP delete_meal 共用；行為不變）。
 *   第 1 步：先刪明細（只刪 select 到的列）
 *   第 2 步：再從 nutrition_logs 當天總數扣回（每欄 max 0；原本 null 的欄位不動）；失敗就把明細原樣 insert 回去
 * 中途中斷的殘留落在「其他（未逐筆記錄）」：總數 ≥ 明細合計。
 */
export async function removeMealFromDay(db: Db, clientDbId: string, date: string, eatenAt: string): Promise<RemoveMealResult> {
  const { data: rows, error: rowsError } = await db
    .from('meal_entries')
    .select(MEAL_ENTRY_COLS)
    .eq('client_id', clientDbId)
    .eq('date', date)
    .eq('eaten_at', eatenAt)
  if (rowsError) return { ok: false, status: 500, error: '查詢每餐明細失敗' }
  if (!rows || rows.length === 0) return { ok: false, status: 404, error: '找不到這一餐' }

  const meal = sumMealItems(rows)
  const ids = rows.map((r: { id: string }) => r.id)

  const { data: existing, error: existingError } = await db
    .from('nutrition_logs')
    .select(`id, ${MEAL_TOTAL_COLS}`)
    .eq('client_id', clientDbId)
    .eq('date', date)
    .maybeSingle()
  if (existingError) return { ok: false, status: 500, error: '查詢飲食紀錄失敗' }

  const { error: deleteError } = await db.from('meal_entries').delete().eq('client_id', clientDbId).in('id', ids)
  if (deleteError) return { ok: false, status: 500, error: '刪除這餐失敗' }

  const reinsert = () =>
    db.from('meal_entries').insert(rows.map((r: Record<string, unknown>) => ({ ...r, client_id: clientDbId, food_id: null })))

  let totals: DayTotals | null = pickDayTotals(existing)
  if (existing) {
    const prev = existing as Record<string, unknown>
    const patch: Record<string, number> = {}
    for (const [col, key] of MEAL_FIELD_MAP) {
      if (prev[col] == null) continue
      patch[col] = Math.max(0, r2((Number(prev[col]) || 0) - meal[key]))
    }
    if (Object.keys(patch).length > 0) {
      const { data, error } = await db
        .from('nutrition_logs')
        .update(patch)
        .eq('id', (existing as { id: string }).id)
        .select(MEAL_TOTAL_COLS)
        .single()
      if (error || !data) {
        await reinsert()
        return { ok: false, status: 500, error: '更新飲食紀錄失敗' }
      }
      totals = pickDayTotals(data)
    }
  }
  return { ok: true, deleted: rows.length, entries: rows, meal, totals }
}
