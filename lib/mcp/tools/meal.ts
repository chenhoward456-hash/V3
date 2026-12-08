/**
 * log_meal：記一餐（meal_entries 明細＋nutrition_logs 當天總數，走 lib/meal-write.ts，跟網頁同一段）。
 * 規則（Howard 2026-12-08 核准）：
 *   - 營養由 V3 食物庫算（克數 × 每 100g），不收 AI 自己估的數字。
 *   - 份量不清楚 → needs_amount（問，不猜）；多個候選 → needs_choice；找不到 → not_found。
 *   - 使用者口述營養數字（custom）→ 寫入並標估算：品項名稱加「（估）」、mcp_write_log.is_estimate=true。
 *   - 有任何一個品項沒解決，整餐都不寫（不會只寫一半）。
 */
import { z } from 'zod'
import { validateMealItems, taipeiIso, MEAL_ITEM_NAME_MAX, MEAL_ITEMS_MAX, type MealItem } from '@/lib/meal-items'
import { scaleFood } from '@/lib/food-search'
import { addMealToDay } from '@/lib/meal-write'
import { withAudit } from '../audit'
import { resolveDate, spokenDate, taipeiToday } from '../dates'
import { loadCustomFoods, pickFood, foodFromId, matchUnit, UNITS, unitView, type FoodPick } from '../libraries'
import { fail, type ToolDef } from '../types'
import { DATE_PROP, REQUEST_ID_PROP, requestIdSchema, parseArgs, cleanText, fmt } from './common'

const GRAMS_MAX = 5000
const ESTIMATE_MARK = '（估）'

const itemSchema = z.object({
  food_id: z.string().trim().min(1).max(80).optional(),
  name: z.string().trim().min(1).max(60).optional(),
  grams: z.number().positive().max(GRAMS_MAX).optional(),
  unit: z.string().trim().min(1).max(20).optional(),
  qty: z.number().positive().max(50).optional(),
  custom: z.object({
    kcal: z.number().min(0).max(10000).optional(),
    protein_g: z.number().min(0).max(1000),
    carb_g: z.number().min(0).max(2000),
    fat_g: z.number().min(0).max(500),
  }).optional(),
})

const schema = z.object({
  date: z.string().optional(),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, '時間格式要是 HH:MM').optional(),
  items: z.array(itemSchema).min(1).max(MEAL_ITEMS_MAX),
  request_id: requestIdSchema,
})

type Item = z.infer<typeof itemSchema>

type Resolved = { item: MealItem; label: string; estimate: boolean }
type ProblemBody = { status: 'needs_amount' | 'needs_choice' | 'not_found'; name: string; [k: string]: unknown }
type Problem = ProblemBody & { index: number }

export const logMealTool: ToolDef = {
  name: 'log_meal',
  title: '記一餐',
  kind: 'write',
  description:
    '記錄一餐吃了什麼，會同時加進當天的飲食總數。每個品項三選一：' +
    '(1) food_id（search_foods 回來的）＋份量；(2) name（食物名稱，伺服器自己查食物庫）＋份量；' +
    '(3) name＋custom（使用者口述的熱量／蛋白質／碳水／脂肪，會標成「估算」）。' +
    '份量用 grams（克），或 unit＋qty（例如 unit「碗」qty 1、unit「半碗」）。' +
    '不確定時伺服器會回 needs_amount（問份量）、needs_choice（多個候選，請使用者選，再用 food_id 重送）、not_found（食物庫沒有，可請使用者口述營養數字改用 custom）。' +
    '有任何品項沒解決，整餐都不會寫入。不要自己猜份量或營養數字。',
  inputSchema: {
    type: 'object',
    properties: {
      date: DATE_PROP,
      time: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', description: '選填。吃的時間（台灣時間 HH:MM）。沒說就不要帶＝現在（補記過去日期時＝當天 12:00）。' },
      items: {
        type: 'array',
        minItems: 1,
        maxItems: MEAL_ITEMS_MAX,
        description: '這餐的品項',
        items: {
          type: 'object',
          properties: {
            food_id: { type: 'string', description: 'search_foods 或 needs_choice 回來的 food_id（自訂食物是 custom:開頭）' },
            name: { type: 'string', description: '食物名稱（沒有 food_id 時必填；custom 時是品項名稱）' },
            grams: { type: 'number', exclusiveMinimum: 0, maximum: GRAMS_MAX, description: '份量（克）' },
            unit: { type: 'string', description: '份量單位，例如「碗」「半碗」「顆」「份」；要是該食物 units 裡有的' },
            qty: { type: 'number', exclusiveMinimum: 0, maximum: 50, description: '單位數量，預設 1（例如 2 顆蛋＝unit「顆」qty 2）' },
            custom: {
              type: 'object',
              description: '只有使用者親口說出營養數字時才用（食物庫找不到的情況）。會標成估算。',
              properties: {
                kcal: { type: 'number', minimum: 0, maximum: 10000, description: '熱量（大卡）；不給就用 蛋白×4＋碳水×4＋脂肪×9' },
                protein_g: { type: 'number', minimum: 0, maximum: 1000, description: '蛋白質（克）' },
                carb_g: { type: 'number', minimum: 0, maximum: 2000, description: '碳水（克）' },
                fat_g: { type: 'number', minimum: 0, maximum: 500, description: '脂肪（克）' },
              },
              required: ['protein_g', 'carb_g', 'fat_g'],
              additionalProperties: false,
            },
          },
          additionalProperties: false,
        },
      },
      request_id: REQUEST_ID_PROP,
    },
    required: ['items'],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const p = parseArgs(schema, args)
    if (!p.ok) return p.outcome
    const { items, time, request_id } = p.data
    const d = resolveDate(p.data.date, ctx.now)
    if ('error' in d) return fail(d.error)
    const date = d.date
    const clientId = ctx.caller.clientId

    const customs = await loadCustomFoods(ctx.db, clientId)
    if (customs === null) return fail('讀取自訂食物失敗，這次沒有寫入')

    const resolved: Resolved[] = []
    const problems: Problem[] = []
    items.forEach((it, index) => {
      const r = resolveItem(it, customs)
      if ('problem' in r) problems.push({ index, ...r.problem })
      else resolved.push(r)
    })
    if (problems.length > 0) {
      const order: Problem['status'][] = ['not_found', 'needs_choice', 'needs_amount']
      const status = order.find(s => problems.some(x => x.status === s))!
      const lines = problems.map(x =>
        x.status === 'needs_amount' ? `「${x.name}」吃了多少？` :
        x.status === 'needs_choice' ? `「${x.name}」是哪一個？` :
        `「${x.name}」食物庫沒有，要用估的嗎？大概幾大卡、蛋白質／碳水／脂肪各多少？`)
      return { status, message: `這餐還沒記：${lines.join(' ')}`, data: { problems } }
    }

    const v = validateMealItems(resolved.map(r => r.item))
    if ('error' in v) return fail(`品項數值有誤，這次沒有寫入：${v.error}`)

    if (time) {
      const t = taipeiIso(date, time)
      if (!t || Date.parse(t) > ctx.now.getTime() + 5 * 60_000) return fail(`時間 ${time} 還沒到，不能記未來的餐，這次沒有寫入`)
    }

    const isEstimate = resolved.some(r => r.estimate)
    const eatenAt = time ? taipeiIso(date, time) : (date === taipeiToday(ctx.now) ? undefined : taipeiIso(date, '12:00'))

    return withAudit(ctx, {
      tool: 'log_meal',
      targetTables: ['nutrition_logs', 'meal_entries'],
      isEstimate,
      requestId: request_id,
      input: { date, time: time ?? null, items: resolved.map(r => ({ ...r.item, estimate: r.estimate })) },
    }, async () => {
      const res = await addMealToDay(ctx.db, clientId, date, v.items, eatenAt ?? undefined)
      if (!res.ok) return { ok: false, rows: [], outcome: fail(`${res.error}，這次沒有寫入`) }
      const rows = [
        { table: 'nutrition_logs', id: res.logId },
        ...res.entries.map(e => ({ table: 'meal_entries', id: String(e.id) })),
      ]
      const t = res.totals
      const meal = res.meal
      const est = isEstimate ? '（含估算）' : ''
      const today = t && t.calories != null ? `${spokenDate(date, ctx.now)}累計約 ${Math.round(t.calories)} 大卡、蛋白 ${Math.round(t.protein_grams ?? 0)} 克。` : ''
      return {
        ok: true,
        rows,
        outcome: {
          status: 'ok',
          message: `記好了：${resolved.map(r => r.label).join('、')}，這餐約 ${Math.round(meal.kcal)} 大卡、蛋白 ${Math.round(meal.protein)} 克${est}。${today}`,
          data: {
            date,
            eaten_at: res.eatenAt,
            meal: { kcal: meal.kcal, protein_g: meal.protein, carb_g: meal.carbs, fat_g: meal.fat },
            day_totals: t ? { kcal: t.calories, protein_g: t.protein_grams, carb_g: t.carbs_grams, fat_g: t.fat_grams } : null,
            items: res.entries.map(e => ({ name: e.name, grams: e.grams, kcal: e.kcal, protein_g: e.protein_g, carb_g: e.carb_g, fat_g: e.fat_g })),
            is_estimate: isEstimate,
          },
        },
      }
    })
  },
}

const clampName = (s: string, suffix = '') => {
  const base = (cleanText(s, MEAL_ITEM_NAME_MAX) ?? '').slice(0, MEAL_ITEM_NAME_MAX - suffix.length)
  return `${base}${suffix}`
}

function resolveItem(it: Item, customs: Parameters<typeof pickFood>[1]): Resolved | { problem: ProblemBody } {
  const label0 = it.name ?? it.food_id ?? '?'

  // (3) 口述營養數字 → 估算
  if (it.custom) {
    if (!it.name) return { problem: { status: 'not_found', name: '（沒有名稱）', hint: 'custom 品項要帶 name' } }
    const suffix = it.name.includes('估') ? '' : ESTIMATE_MARK
    const name = clampName(it.name, suffix)
    const c = it.custom
    return {
      item: { name, grams: it.grams ?? null, protein_g: c.protein_g, carb_g: c.carb_g, fat_g: c.fat_g, kcal: c.kcal ?? Math.round((c.protein_g * 4 + c.carb_g * 4 + c.fat_g * 9) * 100) / 100 },
      label: `${name}${it.grams ? ` ${fmt(it.grams)}g` : ''}`,
      estimate: true,
    }
  }

  // (1)(2) 找食物
  let pick: FoodPick | null = null
  if (it.food_id) {
    pick = foodFromId(it.food_id, customs)
    if (!pick) return { problem: { status: 'not_found', name: label0, hint: '這個 food_id 不存在，請重新 search_foods' } }
  } else if (it.name) {
    const r = pickFood(it.name, customs)
    if (r.status === 'not_found') return { problem: { status: 'not_found', name: it.name } }
    if (r.status === 'needs_choice') return { problem: { status: 'needs_choice', name: it.name, candidates: r.candidates } }
    pick = r.pick
  } else {
    return { problem: { status: 'not_found', name: '（沒有名稱）', hint: '每個品項要有 food_id、name 其中一個' } }
  }

  // 自訂食物：每份數值；份量＝qty 份，或 grams（有 serving_g 才能換算）
  if (pick.kind === 'custom') {
    const f = pick.food
    let servings: number | null = null
    if (it.grams != null) servings = f.serving_g ? it.grams / f.serving_g : null
    else if (it.qty != null) servings = it.qty
    if (servings == null) {
      return { problem: { status: 'needs_amount', name: f.name, units: f.serving_g ? [{ label: '1 份', g: f.serving_g }] : [{ label: '1 份' }], hint: '自訂食物請給份數（unit「份」＋qty）' + (f.serving_g ? '或克數' : '') } }
    }
    const s = (n: number) => Math.round(n * servings! * 100) / 100
    const name = clampName(f.name)
    return {
      item: { name, grams: f.serving_g ? Math.round(f.serving_g * servings * 10) / 10 : null, protein_g: s(f.protein_g), carb_g: s(f.carbs_g), fat_g: s(f.fat_g), kcal: f.kcal != null ? s(f.kcal) : s(f.protein_g * 4 + f.carbs_g * 4 + f.fat_g * 9) },
      label: `${name} ${fmt(servings)} 份`,
      estimate: false,
    }
  }

  const food = pick.food
  const displayName = food.commonLabel ?? food.name
  const units = UNITS[food.id] ?? []
  let grams: number | null = null
  let amountLabel = ''
  let unitEstimated = false
  if (it.grams != null) {
    grams = it.grams
    amountLabel = `${fmt(grams)}g`
  } else if (it.unit) {
    if (/^(g|克|公克)$/i.test(it.unit.trim()) && it.qty != null) {
      grams = it.qty
      amountLabel = `${fmt(grams)}g`
    } else {
      const u = matchUnit(units, it.unit)
      if (!u) return { problem: { status: 'needs_amount', name: displayName, units: units.map(unitView), hint: `「${it.unit}」不是這個食物的單位，請用克數或上面的單位` } }
      const qty = it.qty ?? 1
      grams = Math.round(u.g * qty * 10) / 10
      unitEstimated = unitView(u).estimated === true
      amountLabel = `${qty === 1 ? '' : `${fmt(qty)}×`}${u.label}（${fmt(grams)}g）`
    }
  }
  if (grams == null) return { problem: { status: 'needs_amount', name: displayName, units: units.map(unitView) } }
  if (grams > GRAMS_MAX) return { problem: { status: 'needs_amount', name: displayName, hint: `份量太大（上限 ${GRAMS_MAX}g）` } }

  const n = scaleFood(food, grams)
  const name = clampName(displayName)
  return {
    item: { name, grams, protein_g: n.protein, carb_g: n.carbs, fat_g: n.fat, kcal: n.kcal },
    label: `${name} ${amountLabel}`,
    // 常見外食是 V3 估算值；份量單位是 V3 估計的也算估算（名稱不加「（估）」，那是給口述數字用的）
    estimate: !!food.estimated || unitEstimated,
  }
}
