/** 讀取工具：search_foods、resolve_exercise（不寫任何資料） */
import { z } from 'zod'
import { searchFoods, normalizeFoodText, FOOD_QUERY_MAX_LEN } from '@/lib/food-search'
import { FOODS, COMMON, loadCustomFoods, foodCandidate, customCandidate, resolveExerciseName } from '../libraries'
import { fail, type ToolDef } from '../types'
import { parseArgs } from './common'

const searchSchema = z.object({ query: z.string().trim().min(1).max(FOOD_QUERY_MAX_LEN) })

export const searchFoodsTool: ToolDef = {
  name: 'search_foods',
  title: '查食物庫',
  kind: 'read',
  description:
    '在 V3 食物庫（食藥署營養成分＋常見外食估算＋使用者自訂食物）搜尋食物，回傳候選清單。' +
    '每個候選有 food_id、名稱、每 100 克的熱量／蛋白質／碳水／脂肪（自訂食物是「每份」）、可用份量單位（例如「1 碗＝160g」）。' +
    'estimated＝估算值、needs_review＝數值待確認。記一餐前不確定是哪個食物時用它，再把 food_id 帶進 log_meal。',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', minLength: 1, maxLength: FOOD_QUERY_MAX_LEN, description: '食物名稱關鍵字（中文），例如「雞胸」「白飯」「茶葉蛋」' },
    },
    required: ['query'],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const p = parseArgs(searchSchema, args)
    if (!p.ok) return p.outcome
    const { query } = p.data
    const customs = await loadCustomFoods(ctx.db, ctx.caller.clientId)
    if (customs === null) return fail('讀取自訂食物失敗，請稍後再試')
    const q = normalizeFoodText(query)
    const mine = customs.filter(c => normalizeFoodText(c.name).includes(q)).slice(0, 5).map(customCandidate)
    const lib = searchFoods(FOODS, query, 10, COMMON).map(foodCandidate)
    const candidates = [...mine, ...lib]
    if (candidates.length === 0) {
      return { status: 'not_found', message: `食物庫找不到「${query}」。可以換個說法再查，或請使用者口述熱量、蛋白質、碳水、脂肪，用 log_meal 的 custom 記成估算。`, data: { candidates: [] } }
    }
    return { status: 'ok', message: `找到 ${candidates.length} 個「${query}」的候選`, data: { candidates } }
  },
}

const exSchema = z.object({ name: z.string().trim().min(1).max(100) })

export const resolveExerciseTool: ToolDef = {
  name: 'resolve_exercise',
  title: '查動作庫',
  kind: 'read',
  description:
    '把口語的訓練動作名稱（例如「平胸推」「胸推」「深蹲」）對到 V3 動作庫的標準名稱 name_zh 與部位 muscle_group。' +
    '回 ok＝唯一對到；needs_choice＝有多個可能，請問使用者是哪一個；not_found＝動作庫沒有。' +
    '記組（log_sets）時可以直接帶口語名稱，log_sets 會自己對；這個工具用來事先確認。',
  inputSchema: {
    type: 'object',
    properties: { name: { type: 'string', minLength: 1, maxLength: 100, description: '動作名稱（口語即可）' } },
    required: ['name'],
    additionalProperties: false,
  },
  async run(args) {
    const p = parseArgs(exSchema, args)
    if (!p.ok) return p.outcome
    const r = resolveExerciseName(p.data.name)
    if (r.status === 'ok') {
      return {
        status: 'ok',
        message: `「${p.data.name}」＝${r.exercise.name_zh}`,
        data: { name_zh: r.exercise.name_zh, muscle_group: r.exercise.muscle_group, equipment_zh: r.exercise.equipment_zh, match: r.how },
      }
    }
    if (r.status === 'needs_choice') {
      return { status: 'needs_choice', message: `「${p.data.name}」可能是：${r.candidates.map(c => c.name_zh).join('、')}。請問是哪一個？`, data: { candidates: r.candidates } }
    }
    return {
      status: 'not_found',
      message: `動作庫找不到「${p.data.name}」。請使用者換個說法；若確定要用這個名字記，log_sets 那組帶 use_as_is: true。`,
      data: { muscle_hint: r.muscle_hint },
    }
  },
}
