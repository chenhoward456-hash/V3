/**
 * MCP 第二階段（2026-12-12）：查自己的紀錄、改／刪記錯的紀錄、每週總結。
 *
 * 規則（跟記錄工具一致）：
 *   - 只動「通行證本人」的列：每一個查詢與寫入都帶 client_id = caller.clientId，別人的 id 一律當「找不到」。
 *   - 只能動今天往前 14 天內的紀錄（同 resolveDate）。
 *   - 每次改／刪都走 withAudit：mcp_write_log 留「改之前的值」（summary.input.before），記錯刪錯查得回來。
 *   - 改體重不會觸發自動調整營養（同 log_weight，Howard 2026-12-08 決定 #2）。
 *   - 改一餐的內容＝delete_meal 再 log_meal（明細與當天總數走同一套共用邏輯，不另外寫一份）。
 */
import { z } from 'zod'
import { validateBodyComposition } from '@/utils/validation'
import { removeMealFromDay, MEAL_ENTRY_COLS } from '@/lib/meal-write'
import { loadWeeklySummary } from '@/lib/weekly-summary'
import { withAudit } from '../audit'
import { resolveDate, spokenDate, taipeiToday } from '../dates'
import { fail, type ToolContext, type ToolDef } from '../types'
import { DATE_PROP, REQUEST_ID_PROP, requestIdSchema, parseArgs, cleanText, fmt } from './common'
import { TRAINING_TYPES, TYPE_ZH } from './training'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const uuid = z.string().regex(UUID_RE, '不是有效的 id')
const SET_COLS = 'id, date, exercise_name, set_number, weight, reps, rpe, note'

type SetRow = { id: string; date: string; exercise_name: string; set_number: number | null; weight: number | null; reps: number | null; rpe: number | null; note: string | null }

const setView = (s: SetRow) => ({
  set_id: s.id, exercise: s.exercise_name, set_number: s.set_number,
  weight_kg: s.weight == null ? null : Number(s.weight), reps: s.reps, rpe: s.rpe == null ? null : Number(s.rpe), note: s.note,
})
const setText = (s: SetRow) =>
  `${s.exercise_name} 第 ${s.set_number ?? '?'} 組 ${s.weight == null ? '' : `${fmt(Number(s.weight))}kg×`}${s.reps ?? '?'}`

/** 這天在不在 14 天內（給從 id 查到的列用） */
function inWindow(date: string, ctx: ToolContext): boolean {
  const d = resolveDate(date, ctx.now)
  return 'date' in d
}

// ─────────────────────────── list_my_records ───────────────────────────

export const listMyRecordsTool: ToolDef = {
  name: 'list_my_records',
  title: '查某天的紀錄',
  kind: 'read',
  description:
    '列出某一天自己記過的東西：每一餐（含 meal_ref）、訓練紀錄、每一組（含 set_id）、體重。' +
    '要改或刪之前先呼叫這個拿 meal_ref／set_id，不要猜。',
  inputSchema: { type: 'object', properties: { date: DATE_PROP }, additionalProperties: false },
  async run(args, ctx) {
    const p = parseArgs(z.object({ date: z.string().optional() }), args)
    if (!p.ok) return p.outcome
    const d = resolveDate(p.data.date, ctx.now)
    if ('error' in d) return fail(d.error)
    const date = d.date
    const cid = ctx.caller.clientId
    const [meals, sets, session, body] = await Promise.all([
      ctx.db.from('meal_entries').select(MEAL_ENTRY_COLS).eq('client_id', cid).eq('date', date).order('eaten_at', { ascending: true }),
      ctx.db.from('training_sets').select(SET_COLS).eq('client_id', cid).eq('date', date).order('set_number', { ascending: true }),
      ctx.db.from('training_logs').select('training_type, duration, rpe, note').eq('client_id', cid).eq('date', date).maybeSingle(),
      ctx.db.from('body_composition').select('weight, body_fat').eq('client_id', cid).eq('date', date).maybeSingle(),
    ])
    if (meals.error || sets.error || session.error || body.error) return fail('查詢紀錄失敗，請稍後再試')

    const byMeal = new Map<string, Record<string, unknown>[]>()
    for (const r of (meals.data ?? []) as Record<string, unknown>[]) {
      const k = String(r.eaten_at)
      if (!byMeal.has(k)) byMeal.set(k, [])
      byMeal.get(k)!.push(r)
    }
    const mealList = [...byMeal.entries()].map(([ref, items]) => ({
      meal_ref: ref,
      time: new Date(ref).toLocaleTimeString('zh-TW', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hour12: false }),
      kcal: Math.round(items.reduce((a, x) => a + (Number(x.kcal) || 0), 0)),
      protein_g: Math.round(items.reduce((a, x) => a + (Number(x.protein_g) || 0), 0)),
      items: items.map(x => ({ name: x.name, grams: x.grams == null ? null : Number(x.grams), kcal: x.kcal == null ? null : Number(x.kcal) })),
    }))
    const setList = ((sets.data ?? []) as SetRow[]).map(setView)
    const w = body.data as { weight: number | null; body_fat: number | null } | null
    const s = session.data as { training_type: string; duration: number | null; rpe: number | null; note: string | null } | null

    const when = spokenDate(date, ctx.now)
    const parts = [
      mealList.length ? `${mealList.length} 餐` : '沒有記飲食',
      s ? `訓練：${TYPE_ZH[s.training_type as keyof typeof TYPE_ZH] ?? s.training_type}` : '沒有訓練紀錄',
      setList.length ? `${setList.length} 組` : null,
      w?.weight != null ? `體重 ${fmt(Number(w.weight))}` : '沒有體重',
    ].filter(Boolean)
    return {
      status: 'ok',
      message: `${when}：${parts.join('、')}。`,
      data: {
        date,
        meals: mealList,
        training_session: s ? { training_type: s.training_type, duration_min: s.duration, rpe: s.rpe, note: s.note } : null,
        sets: setList,
        weight: w?.weight != null ? { weight_kg: Number(w.weight), body_fat_pct: w.body_fat == null ? null : Number(w.body_fat) } : null,
      },
    }
  },
}

// ─────────────────────────── get_weekly_summary ───────────────────────────

export const getWeeklySummaryTool: ToolDef = {
  name: 'get_weekly_summary',
  title: '每週總結',
  kind: 'read',
  description: '上週（週一到週日）的總結：體重七日平均 vs 前一週、訓練量（正式組 重量×次數）與組數、訓練天數 vs 前一週。',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  async run(_args, ctx) {
    const s = await loadWeeklySummary(ctx.db, ctx.caller.clientId, taipeiToday(ctx.now))
    if (!s) return fail('查詢失敗，請稍後再試')
    return { status: 'ok', message: s.text, data: { week: s.week, previous_week: s.prev, weight: s.weight, training: s.training } }
  },
}

// ─────────────────────────── delete_meal ───────────────────────────

export const deleteMealTool: ToolDef = {
  name: 'delete_meal',
  title: '刪一餐',
  kind: 'write',
  destructive: true,
  description:
    '刪掉某天的一整餐（明細一起刪，當天總熱量／三大營養素同步扣回）。meal_ref 從 list_my_records 拿。' +
    '要改一餐的內容：先 delete_meal，再用 log_meal 重記。刪之前先跟使用者確認是哪一餐。',
  inputSchema: {
    type: 'object',
    properties: { date: DATE_PROP, meal_ref: { type: 'string', maxLength: 40, description: 'list_my_records 給的 meal_ref' }, request_id: REQUEST_ID_PROP },
    required: ['meal_ref'],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const p = parseArgs(z.object({ date: z.string().optional(), meal_ref: z.string().max(40), request_id: requestIdSchema }), args)
    if (!p.ok) return p.outcome
    const d = resolveDate(p.data.date, ctx.now)
    if ('error' in d) return fail(d.error)
    if (Number.isNaN(Date.parse(p.data.meal_ref))) return fail('meal_ref 格式不對，請先用 list_my_records 查')
    const date = d.date
    return withAudit(ctx, {
      tool: 'delete_meal', targetTables: ['meal_entries', 'nutrition_logs'], requestId: p.data.request_id,
      input: { date, meal_ref: p.data.meal_ref },
    }, async () => {
      const r = await removeMealFromDay(ctx.db, ctx.caller.clientId, date, p.data.meal_ref)
      if (!r.ok) {
        return { ok: false, rows: [], outcome: r.status === 404 ? { status: 'not_found', message: '找不到這一餐（可能已經刪過），沒有刪任何東西。', isError: true } : fail(`${r.error}，沒有刪除`) }
      }
      const names = r.entries.map(x => String(x.name)).slice(0, 6).join('、')
      return {
        ok: true,
        rows: r.entries.map(x => ({ table: 'meal_entries', id: String(x.id) })),
        outcome: {
          status: 'ok',
          message: `刪好了：${spokenDate(date, ctx.now)}那一餐（${names}，${Math.round(r.meal.kcal)} 大卡）。`,
          // before：刪掉的明細原樣留在稽核表，刪錯可以照著重記
          data: { date, deleted_items: r.entries, removed: r.meal, day_totals: r.totals },
        },
      }
    })
  },
}

// ─────────────────────────── update_set / delete_sets ───────────────────────────

const updateSetSchema = z.object({
  set_id: uuid,
  weight_kg: z.number().min(0).max(1000).optional().nullable(),
  reps: z.number().int().min(0).max(1000).optional().nullable(),
  rpe: z.number().min(1).max(10).optional().nullable(),
  note: z.string().max(200).optional().nullable(),
  request_id: requestIdSchema,
})

async function readOwnSets(ctx: ToolContext, ids: string[]): Promise<SetRow[] | 'error'> {
  const { data, error } = await ctx.db.from('training_sets').select(SET_COLS).eq('client_id', ctx.caller.clientId).in('id', ids)
  if (error) return 'error'
  return (data ?? []) as SetRow[]
}

export const updateSetTool: ToolDef = {
  name: 'update_set',
  title: '改一組',
  kind: 'write',
  destructive: true,
  description: '修改一組的重量、次數、RPE 或備註（只改有帶的欄位）。set_id 從 list_my_records 拿。數字不確定就先問使用者。',
  inputSchema: {
    type: 'object',
    properties: {
      set_id: { type: 'string', description: 'list_my_records 給的 set_id' },
      weight_kg: { type: ['number', 'null'], minimum: 0, maximum: 1000 },
      reps: { type: ['integer', 'null'], minimum: 0, maximum: 1000 },
      rpe: { type: ['number', 'null'], minimum: 1, maximum: 10 },
      note: { type: ['string', 'null'], maxLength: 200, description: '「熱身」「計時」「遞減」是保留字：標了就不算正式組' },
      request_id: REQUEST_ID_PROP,
    },
    required: ['set_id'],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const p = parseArgs(updateSetSchema, args)
    if (!p.ok) return p.outcome
    const { set_id, request_id, ...rest } = p.data
    const patch: Record<string, unknown> = {}
    if (rest.weight_kg !== undefined) patch.weight = rest.weight_kg
    if (rest.reps !== undefined) patch.reps = rest.reps
    if (rest.rpe !== undefined) patch.rpe = rest.rpe
    if (rest.note !== undefined) patch.note = cleanText(rest.note, 200)
    if (Object.keys(patch).length === 0) return { status: 'needs_fields', message: '要改哪一項？重量、次數、RPE 或備註至少給一個。', isError: true }

    const found = await readOwnSets(ctx, [set_id])
    if (found === 'error') return fail('查詢組數失敗，這次沒有修改')
    const before = found[0]
    if (!before) return { status: 'not_found', message: '找不到這一組（請先用 list_my_records 查 set_id），沒有修改。', isError: true }
    if (!inWindow(before.date, ctx)) return fail('只能改 14 天內的紀錄，更早的請到 V3 網頁')

    return withAudit(ctx, {
      tool: 'update_set', targetTables: ['training_sets'], requestId: request_id,
      input: { set_id, patch, before: setView(before) },
    }, async () => {
      const { data, error } = await ctx.db.from('training_sets').update(patch).eq('id', set_id).eq('client_id', ctx.caller.clientId).select(SET_COLS)
      if (error || !data || data.length !== 1) return { ok: false, rows: [], outcome: fail('修改失敗，這次沒有修改') }
      const after = data[0] as SetRow
      return {
        ok: true,
        rows: [{ table: 'training_sets', id: set_id }],
        outcome: { status: 'ok', message: `改好了：${spokenDate(after.date, ctx.now)} ${setText(before)} → ${setText(after)}。`, data: { before: setView(before), after: setView(after) } },
      }
    })
  },
}

export const deleteSetsTool: ToolDef = {
  name: 'delete_sets',
  title: '刪組數',
  kind: 'write',
  destructive: true,
  description: '刪掉一組或多組（最多 50 組）。set_id 從 list_my_records 拿；只要有一個 id 找不到或超過 14 天，整批都不刪。刪之前先跟使用者確認。',
  inputSchema: {
    type: 'object',
    properties: { set_ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 50 }, request_id: REQUEST_ID_PROP },
    required: ['set_ids'],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const p = parseArgs(z.object({ set_ids: z.array(uuid).min(1).max(50), request_id: requestIdSchema }), args)
    if (!p.ok) return p.outcome
    const ids = [...new Set(p.data.set_ids.map(s => s.toLowerCase()))]
    const found = await readOwnSets(ctx, ids)
    if (found === 'error') return fail('查詢組數失敗，這次沒有刪除')
    if (found.length !== ids.length) return { status: 'not_found', message: `有 ${ids.length - found.length} 個 set_id 找不到（請先用 list_my_records 查），整批都沒有刪。`, isError: true }
    if (found.some(s => !inWindow(s.date, ctx))) return fail('只能刪 14 天內的紀錄，整批都沒有刪')

    return withAudit(ctx, {
      tool: 'delete_sets', targetTables: ['training_sets'], requestId: p.data.request_id,
      input: { set_ids: ids, before: found.map(s => ({ ...setView(s), date: s.date })) },
    }, async () => {
      const { data, error } = await ctx.db.from('training_sets').delete().eq('client_id', ctx.caller.clientId).in('id', ids).select('id')
      if (error) return { ok: false, rows: [], outcome: fail('刪除失敗，這次沒有刪除') }
      const gone = (data ?? []) as { id: string }[]
      return {
        ok: true,
        rows: gone.map(r => ({ table: 'training_sets', id: r.id })),
        outcome: { status: 'ok', message: `刪好了 ${gone.length} 組：${found.slice(0, 5).map(setText).join('；')}${found.length > 5 ? '…' : ''}。`, data: { deleted: found.map(setView) } },
      }
    })
  },
}

// ─────────────────────────── update_training_session ───────────────────────────

export const updateTrainingSessionTool: ToolDef = {
  name: 'update_training_session',
  title: '改當天訓練紀錄',
  kind: 'write',
  destructive: true,
  description: '修改某天的訓練紀錄（類型、時長、RPE、備註，只改有帶的欄位）。那天沒有訓練紀錄就用 log_training_session 新增。',
  inputSchema: {
    type: 'object',
    properties: {
      date: DATE_PROP,
      training_type: { type: 'string', enum: TRAINING_TYPES },
      duration_min: { type: ['integer', 'null'], minimum: 1, maximum: 600 },
      rpe: { type: ['integer', 'null'], minimum: 1, maximum: 10, description: '整數 1–10' },
      note: { type: ['string', 'null'], maxLength: 200 },
      request_id: REQUEST_ID_PROP,
    },
    additionalProperties: false,
  },
  async run(args, ctx) {
    const p = parseArgs(z.object({
      date: z.string().optional(),
      training_type: z.enum(TRAINING_TYPES).optional(),
      duration_min: z.number().int().min(1).max(600).optional().nullable(),
      rpe: z.number().int().min(1).max(10).optional().nullable(),
      note: z.string().max(200).optional().nullable(),
      request_id: requestIdSchema,
    }), args)
    if (!p.ok) return p.outcome
    const d = resolveDate(p.data.date, ctx.now)
    if ('error' in d) return fail(d.error)
    const date = d.date
    const patch: Record<string, unknown> = {}
    if (p.data.training_type !== undefined) patch.training_type = p.data.training_type
    if (p.data.duration_min !== undefined) patch.duration = p.data.duration_min
    if (p.data.rpe !== undefined) patch.rpe = p.data.rpe
    if (p.data.note !== undefined) patch.note = cleanText(p.data.note, 200)
    if (patch.training_type === 'rest') { patch.duration = null; patch.rpe = null }
    if (Object.keys(patch).length === 0) return { status: 'needs_fields', message: '要改哪一項？類型、時長、RPE 或備註至少給一個。', isError: true }

    const { data: before, error } = await ctx.db.from('training_logs').select('id, training_type, duration, rpe, note').eq('client_id', ctx.caller.clientId).eq('date', date).maybeSingle()
    if (error) return fail('查詢訓練紀錄失敗，這次沒有修改')
    if (!before) return { status: 'not_found', message: `${spokenDate(date, ctx.now)}沒有訓練紀錄，要新增請用 log_training_session。`, isError: true }

    return withAudit(ctx, {
      tool: 'update_training_session', targetTables: ['training_logs'], requestId: p.data.request_id,
      input: { date, patch, before },
    }, async () => {
      const { data, error: e } = await ctx.db.from('training_logs').update(patch).eq('id', before.id).eq('client_id', ctx.caller.clientId).select('id, training_type, duration, rpe, note')
      if (e || !data || data.length !== 1) return { ok: false, rows: [], outcome: fail('修改失敗，這次沒有修改') }
      const a = data[0] as { training_type: string; duration: number | null; rpe: number | null; note: string | null }
      const zh = TYPE_ZH[a.training_type as keyof typeof TYPE_ZH] ?? a.training_type
      return {
        ok: true,
        rows: [{ table: 'training_logs', id: before.id }],
        outcome: { status: 'ok', message: `改好了：${spokenDate(date, ctx.now)}訓練＝${zh}${a.duration ? `、${a.duration} 分鐘` : ''}${a.rpe ? `、RPE ${a.rpe}` : ''}。`, data: { date, before, after: a } },
      }
    })
  },
}

// ─────────────────────────── update_weight / delete_weight ───────────────────────────

export const updateWeightTool: ToolDef = {
  name: 'update_weight',
  title: '改體重',
  kind: 'write',
  destructive: true,
  description: '修改某天已經記過的體重（可一起改體脂）。那天還沒有體重就用 log_weight。改體重不會自動調整營養目標。',
  inputSchema: {
    type: 'object',
    properties: {
      date: DATE_PROP,
      weight_kg: { type: 'number', minimum: 20, maximum: 300 },
      body_fat_pct: { type: ['number', 'null'], minimum: 0, maximum: 100, description: '選填；帶 null＝清掉體脂' },
      request_id: REQUEST_ID_PROP,
    },
    required: ['weight_kg'],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const p = parseArgs(z.object({ date: z.string().optional(), weight_kg: z.number(), body_fat_pct: z.number().optional().nullable(), request_id: requestIdSchema }), args)
    if (!p.ok) return p.outcome
    const d = resolveDate(p.data.date, ctx.now)
    if ('error' in d) return fail(d.error)
    const date = d.date
    if (!validateBodyComposition('weight', p.data.weight_kg).isValid) return fail(`體重 ${p.data.weight_kg} 不在合理範圍（20–300 公斤），沒有修改。`)
    if (p.data.body_fat_pct != null && !validateBodyComposition('body_fat', p.data.body_fat_pct).isValid) return fail(`體脂率 ${p.data.body_fat_pct} 不在合理範圍，沒有修改。`)

    const { data: before, error } = await ctx.db.from('body_composition').select('id, weight, body_fat').eq('client_id', ctx.caller.clientId).eq('date', date).maybeSingle()
    if (error) return fail('查詢體重失敗，這次沒有修改')
    if (!before || before.weight == null) return { status: 'not_found', message: `${spokenDate(date, ctx.now)}還沒有體重，要新增請用 log_weight。`, isError: true }

    const patch: Record<string, number | null> = { weight: p.data.weight_kg }
    if (p.data.body_fat_pct !== undefined) patch.body_fat = p.data.body_fat_pct
    return withAudit(ctx, {
      tool: 'update_weight', targetTables: ['body_composition'], requestId: p.data.request_id,
      input: { date, patch, before: { weight_kg: Number(before.weight), body_fat_pct: before.body_fat == null ? null : Number(before.body_fat) } },
    }, async () => {
      const { data, error: e } = await ctx.db.from('body_composition').update(patch).eq('id', before.id).eq('client_id', ctx.caller.clientId).select('id')
      if (e || !data || data.length !== 1) return { ok: false, rows: [], outcome: fail('修改失敗，這次沒有修改') }
      return {
        ok: true,
        rows: [{ table: 'body_composition', id: before.id }],
        outcome: { status: 'ok', message: `改好了：${spokenDate(date, ctx.now)}體重 ${fmt(Number(before.weight))} → ${fmt(p.data.weight_kg)} 公斤。`, data: { date, before: Number(before.weight), after: p.data.weight_kg } },
      }
    })
  },
}

/** body_composition 裡「體重／體脂以外」有沒有別的量測值（InBody 等）：有就只清體重，不刪整列 */
const OTHER_BODY_COLS = ['height', 'muscle_mass', 'visceral_fat', 'bmi', 'inbody_weight']

export const deleteWeightTool: ToolDef = {
  name: 'delete_weight',
  title: '刪體重',
  kind: 'write',
  destructive: true,
  description: '刪掉某天記錯的體重（連同體脂）。那天如果還有 InBody 其他數據，只清體重、其他保留。刪之前先跟使用者確認日期。',
  inputSchema: { type: 'object', properties: { date: DATE_PROP, request_id: REQUEST_ID_PROP }, additionalProperties: false },
  async run(args, ctx) {
    const p = parseArgs(z.object({ date: z.string().optional(), request_id: requestIdSchema }), args)
    if (!p.ok) return p.outcome
    const d = resolveDate(p.data.date, ctx.now)
    if ('error' in d) return fail(d.error)
    const date = d.date
    const { data: before, error } = await ctx.db.from('body_composition').select('*').eq('client_id', ctx.caller.clientId).eq('date', date).maybeSingle()
    if (error) return fail('查詢體重失敗，這次沒有刪除')
    if (!before || before.weight == null) return { status: 'not_found', message: `${spokenDate(date, ctx.now)}沒有體重紀錄，沒有刪任何東西。`, isError: true }
    const hasOther = OTHER_BODY_COLS.some(c => before[c] != null)

    return withAudit(ctx, {
      tool: 'delete_weight', targetTables: ['body_composition'], requestId: p.data.request_id,
      input: { date, before, mode: hasOther ? 'clear_weight' : 'delete_row' },
    }, async () => {
      const q = hasOther
        ? ctx.db.from('body_composition').update({ weight: null, body_fat: null }).eq('id', before.id).eq('client_id', ctx.caller.clientId).select('id')
        : ctx.db.from('body_composition').delete().eq('id', before.id).eq('client_id', ctx.caller.clientId).select('id')
      const { data, error: e } = await q
      if (e || !data || data.length !== 1) return { ok: false, rows: [], outcome: fail('刪除失敗，這次沒有刪除') }
      return {
        ok: true,
        rows: [{ table: 'body_composition', id: before.id }],
        outcome: { status: 'ok', message: `刪好了：${spokenDate(date, ctx.now)}的體重 ${fmt(Number(before.weight))} 公斤${hasOther ? '（那天其他 InBody 數據保留）' : ''}。`, data: { date, deleted_weight_kg: Number(before.weight) } },
      }
    })
  },
}
