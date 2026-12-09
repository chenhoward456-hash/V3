import { NextRequest, NextResponse } from 'next/server'
import { createLogger } from '@/lib/logger'
import { createServiceSupabase } from '@/lib/supabase'
import { sanitizeTextField, rateLimit, getClientIP } from '@/lib/auth-middleware'
import { validateBody } from '@/lib/schemas/validate'
import { trainingSetsSchema } from '@/lib/schemas/api'
import { getClientAccessBlock } from '@/lib/active-client'
import { mcpWroteSetsOnDate } from '@/lib/mcp/set-source'
import { isWorkingSet } from '@/lib/training-set-kind'

const logger = createLogger('api-training-sets')
const supabaseAdmin = createServiceSupabase()

function createErrorResponse(message: string, status: number) {
  return NextResponse.json({ error: message }, { status })
}

function createSuccessResponse(data: Record<string, unknown> | unknown[] | null, message?: string) {
  return NextResponse.json({
    success: true,
    data,
    ...(message && { message })
  })
}

/**
 * Look up a client's internal ID by their unique_code.
 * 稽核 S-13：同時擋停用／過期帳號（原本只查碼存不存在，停用的碼照樣讀寫訓練組數）。
 * 回傳 { id } 或已組好的錯誤 response（404 找不到 / 403 停用或過期）。
 */
async function resolveClientId(uniqueCode: string): Promise<{ id: string; response?: undefined } | { id?: undefined; response: NextResponse }> {
  const { data: client, error } = await supabaseAdmin
    .from('clients')
    .select('id, is_active, expires_at')
    .eq('unique_code', uniqueCode)
    .single()

  if (error || !client) return { response: createErrorResponse('找不到客戶', 404) }
  const block = getClientAccessBlock(client)
  if (block) return { response: createErrorResponse(block.message, block.status) }
  return { id: client.id as string }
}

// ─────────────────────────────────────────────
// GET /api/training-sets?clientId=xxx&date=2026-04-03&trainingType=push
// ─────────────────────────────────────────────
export async function GET(request: NextRequest) {
  const ip = getClientIP(request)
  const { allowed } = await rateLimit(`training-sets-get:${ip}`, 20, 60_000)
  if (!allowed) return createErrorResponse('請求過於頻繁，請稍後再試', 429)

  try {
    const { searchParams } = new URL(request.url)
    const clientId = searchParams.get('clientId')
    const date = searchParams.get('date')
    const trainingType = searchParams.get('trainingType')

    if (!clientId || !date) {
      return createErrorResponse('缺少客戶 ID 或日期', 400)
    }

    const resolved = await resolveClientId(clientId)
    if (resolved.response) return resolved.response
    const resolvedId = resolved.id

    // 1) Fetch today's training sets
    const { data: todaySets, error: todayError } = await supabaseAdmin
      .from('training_sets')
      .select('*')
      .eq('client_id', resolvedId)
      .eq('date', date)
      // 動作順序：POST 依畫面順序把 created_at 逐列 +1ms（見下）。舊資料同一批 created_at 相同 → 退回 set_number，跟以前一樣
      .order('created_at', { ascending: true })
      .order('set_number', { ascending: true })

    if (todayError) {
      logger.error('GET training_sets query failed', todayError)
      return createErrorResponse('查詢訓練組數失敗', 500)
    }

    // 2) "Last same type" lookup — only when trainingType is provided
    let lastSameTypeSets: typeof todaySets = []
    let lastSameTypeDate: string | null = null

    if (trainingType) {
      // Find the most recent training_log of the same type that is NOT the current date
      const { data: lastLog, error: lastLogError } = await supabaseAdmin
        .from('training_logs')
        .select('date')
        .eq('client_id', resolvedId)
        .eq('training_type', trainingType)
        .lt('date', date)
        .order('date', { ascending: false })
        .limit(1)
        .maybeSingle()

      if (lastLogError) {
        logger.warn('Last same-type log query failed', { message: lastLogError.message, code: lastLogError.code })
        // Non-fatal — continue without last sets
      }

      if (lastLog) {
        lastSameTypeDate = lastLog.date as string

        const { data: prevSets, error: prevError } = await supabaseAdmin
          .from('training_sets')
          .select('*')
          .eq('client_id', resolvedId)
          .eq('date', lastSameTypeDate)
          .order('created_at', { ascending: true })
          .order('set_number', { ascending: true })

        if (prevError) {
          logger.warn('Last same-type sets query failed', { message: prevError.message, code: prevError.code })
        } else {
          lastSameTypeSets = prevSets ?? []
        }
      }
    }

    // 3) 每個動作各自的「上次」
    //    同一個分化可能排兩天（例：拉A 背厚度 / 拉B 背寬度），只看 lastSameType
    //    會抓到另一天的動作清單與重量。改成逐動作找它自己的上一次紀錄。
    const sinceDate = new Date(date + 'T00:00:00Z')
    sinceDate.setUTCDate(sinceDate.getUTCDate() - 120)
    const sinceStr = sinceDate.toISOString().slice(0, 10)

    const { data: recentSets, error: recentError } = await supabaseAdmin
      .from('training_sets')
      .select('exercise_name, muscle_group, weight, reps, rpe, is_main_lift, date, set_number, note')
      .eq('client_id', resolvedId)
      .lt('date', date)
      .gte('date', sinceStr)
      .order('date', { ascending: false })
      .order('set_number', { ascending: true })

    if (recentError) {
      logger.warn('lastByExercise query failed', { message: recentError.message, code: recentError.code })
    }

    const lastByExercise: Record<string, {
      exercise_name: string
      muscle_group: string | null
      date: string
      weight: number | null
      reps: number | null
      num_sets: number
      /** 那天這個動作的每一組正式組（總結「比上次同類型」補算用） */
      sets: Array<{ weight: number | null; reps: number | null }>
    }> = {}

    // 熱身組／計時動作不算「上次」（note='熱身'／'計時'，見 lib/training-set-kind）
    for (const s of (recentSets ?? []).filter(isWorkingSet)) {
      const key = s.exercise_name as string
      const existing = lastByExercise[key]
      if (!existing) {
        // rows 已按日期新到舊排序 → 第一次遇到的就是最近一次
        lastByExercise[key] = {
          exercise_name: key,
          muscle_group: (s.muscle_group as string) ?? null,
          date: s.date as string,
          weight: s.weight as number | null,
          reps: s.reps as number | null,
          num_sets: 1,
          sets: [{ weight: s.weight as number | null, reps: s.reps as number | null }],
        }
      } else if (existing.date === s.date) {
        existing.num_sets += 1   // 同一天的其他組 → 累加組數
        existing.sets.push({ weight: s.weight as number | null, reps: s.reps as number | null })
      }
      // 更舊日期的同名動作直接忽略
    }

    // 這天有沒有 AI 助理經 MCP 寫入的組（記組畫面據此決定課表剩下的動作要不要預設「已略過」；見 lib/mcp/set-source.ts）
    const mcpSetsToday = (todaySets ?? []).length > 0 ? await mcpWroteSetsOnDate(supabaseAdmin, resolvedId, date) : false

    return createSuccessResponse({
      client_id: resolvedId,
      date,
      sets: todaySets ?? [],
      mcpSetsToday,
      lastSameType: {
        date: lastSameTypeDate,
        sets: lastSameTypeSets,
      },
      lastByExercise,
    })

  } catch (error) {
    logger.error('GET /api/training-sets unexpected error', error)
    return createErrorResponse('伺服器錯誤', 500)
  }
}

// ─────────────────────────────────────────────
// POST /api/training-sets  (insert 新組 → 刪掉被取代的舊組；見 replaceIds)
// ─────────────────────────────────────────────
export async function POST(request: NextRequest) {
  const ip = getClientIP(request)
  const { allowed } = await rateLimit(`training-sets-post:${ip}`, 10, 60_000)
  if (!allowed) return createErrorResponse('請求過於頻繁，請稍後再試', 429)

  try {
    const body = await request.json()
    const parsed = validateBody(trainingSetsSchema, body)
    if (!parsed.success) return parsed.response

    const { clientId, date, sets, replaceIds } = parsed.data

    const resolved = await resolveClientId(clientId)
    if (resolved.response) return resolved.response
    const resolvedId = resolved.id

    // Sanitize note fields
    // 動作順序（記組畫面可以換序）：training_sets 沒有跨動作的順序欄，set_number 是「動作內第幾組」。
    // 不加 DDL 的做法：同一批 insert 的 created_at 依陣列順序逐列 +1ms，GET 先排 created_at 再排 set_number。
    const baseMs = Date.now()
    const rows = sets.map((s, i) => ({
      created_at: new Date(baseMs + i).toISOString(),
      client_id: resolvedId,
      date,
      exercise_name: s.exercise_name,
      muscle_group: s.muscle_group ?? null,
      set_number: s.set_number,
      weight: s.weight ?? null,
      reps: s.reps ?? null,
      rpe: s.rpe ?? null,
      is_main_lift: s.is_main_lift ?? false,
      note: sanitizeTextField(s.note ?? null),
    }))

    // 要取代哪些舊列：
    // - 有 replaceIds（現行記組畫面）→ 只取代「畫面載入過」的組；其他組（畫面開著時 AI 助理經 MCP 追加的）保留。
    //   仍查一次 DB，只留真的屬於這個學員＋這一天的 id；有 id 對不到（已被別處換掉，或根本不是他的）→ 409 不寫。
    // - 沒帶 replaceIds（舊版前端）→ 維持整天覆蓋。
    // 稽核 D5：先記下舊列 id → insert 新列 → 成功後才刪舊列。insert 失敗時舊資料完整保留。
    let oldIds: string[] = []
    if (!replaceIds || replaceIds.length > 0) {
      let oldQuery = supabaseAdmin
        .from('training_sets')
        .select('id')
        .eq('client_id', resolvedId)
        .eq('date', date)
      if (replaceIds) oldQuery = oldQuery.in('id', replaceIds)
      const { data: oldRows, error: oldError } = await oldQuery

      if (oldError) {
        logger.error('POST training_sets read-old failed', oldError)
        return createErrorResponse('儲存訓練組數失敗（讀取舊資料）', 500)
      }
      oldIds = (oldRows ?? []).map((r: { id: string }) => r.id)

      // 畫面載入過的組有些已經不在了 → 別的分頁／裝置在這之後存過檔（舊列被它換掉）。
      // 這時照樣 insert 會讓整天的組變兩份 → 擋下來，不寫任何東西，叫前端重讀。
      if (replaceIds && oldIds.length < new Set(replaceIds).size) {
        return NextResponse.json({
          error: '今天的訓練組數在別的地方更新過，請重新載入後再存',
          code: 'STALE_SETS',
        }, { status: 409 })
      }
    }

    let inserted: unknown[] = []
    if (rows.length > 0) {
      const { data: insertedRows, error: insertError } = await supabaseAdmin
        .from('training_sets')
        .insert(rows)
        .select()

      if (insertError) {
        logger.error('POST training_sets insert failed', insertError)
        return createErrorResponse('儲存訓練組數失敗', 500)
      }
      inserted = insertedRows ?? []
    }

    if (oldIds.length > 0) {
      const { error: deleteError } = await supabaseAdmin
        .from('training_sets')
        .delete()
        .eq('client_id', resolvedId)
        .in('id', oldIds)

      if (deleteError) {
        // 新資料已寫入、舊的沒刪掉 → 會重複。回錯誤讓學員再按一次。
        // 新列 id 放進回應，前端下次存檔把「舊列＋這批新列」一起列進 replaceIds，才換得掉兩批。
        logger.error('POST training_sets delete-old failed', deleteError)
        return NextResponse.json({
          error: '儲存訓練組數失敗（清除舊資料）',
          insertedIds: (inserted as Array<{ id?: string }>).map(r => r.id).filter(Boolean),
        }, { status: 500 })
      }
    }

    // sets 空陣列 → 只做上面的刪除（有 replaceIds：清掉那些組；沒有：清整天）
    if (rows.length === 0) {
      return createSuccessResponse([], '訓練組數已清除')
    }

    return createSuccessResponse(inserted as Record<string, unknown>[], '訓練組數已儲存')

  } catch (error) {
    logger.error('POST /api/training-sets unexpected error', error)
    return createErrorResponse('伺服器錯誤', 500)
  }
}

// ─────────────────────────────────────────────
// DELETE /api/training-sets?clientId=xxx&date=2026-04-03
// ─────────────────────────────────────────────
export async function DELETE(request: NextRequest) {
  const ip = getClientIP(request)
  const { allowed } = await rateLimit(`training-sets-del:${ip}`, 10, 60_000)
  if (!allowed) return createErrorResponse('請求過於頻繁，請稍後再試', 429)

  try {
    const { searchParams } = new URL(request.url)
    const clientId = searchParams.get('clientId')
    const date = searchParams.get('date')

    if (!clientId || !date) {
      return createErrorResponse('缺少客戶 ID 或日期', 400)
    }

    const resolved = await resolveClientId(clientId)
    if (resolved.response) return resolved.response
    const resolvedId = resolved.id

    const { error: deleteError, count } = await supabaseAdmin
      .from('training_sets')
      .delete({ count: 'exact' })
      .eq('client_id', resolvedId)
      .eq('date', date)

    if (deleteError) {
      logger.error('DELETE training_sets failed', deleteError)
      return createErrorResponse('刪除訓練組數失敗', 500)
    }

    return createSuccessResponse(
      { deleted: count ?? 0 },
      '訓練組數已刪除'
    )

  } catch (error) {
    logger.error('DELETE /api/training-sets unexpected error', error)
    return createErrorResponse('伺服器錯誤', 500)
  }
}
