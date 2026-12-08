/**
 * log_weight：記體重（body_composition）。只新增、不覆寫。
 *   - 當天已有體重 → 回現值、不寫。
 *   - 當天已有一列但體重是空的（例如只記了 InBody）→ 只把空的 weight（與空的 body_fat）補上，不動其他欄位。
 *   - 絕對不觸發 autoAdjustNutrition（網頁 POST /api/body-composition 會；MCP 刻意不 import 那支，
 *     也不寫 macro_adjustment_log）——Howard 2026-12-08 核准決定 #2。
 */
import { z } from 'zod'
import { validateBodyComposition } from '@/utils/validation'
import { withAudit } from '../audit'
import { resolveDate, spokenDate } from '../dates'
import { fail, type ToolDef } from '../types'
import { DATE_PROP, REQUEST_ID_PROP, requestIdSchema, parseArgs, fmt } from './common'

const schema = z.object({
  date: z.string().optional(),
  weight_kg: z.number(),
  body_fat_pct: z.number().optional().nullable(),
  request_id: requestIdSchema,
})

export const logWeightTool: ToolDef = {
  name: 'log_weight',
  title: '記體重',
  kind: 'write',
  description:
    '記錄當天體重（公斤），可附體脂率（%）。只新增：那天已經有體重就不會覆寫，會回報現有的數字（要改請使用者到 V3 網頁改）。' +
    '寫體重不會自動調整營養目標。範圍：體重 20–300 公斤、體脂 0–100%。',
  inputSchema: {
    type: 'object',
    properties: {
      date: DATE_PROP,
      weight_kg: { type: 'number', minimum: 20, maximum: 300, description: '體重（公斤），例如 72.4' },
      body_fat_pct: { type: 'number', minimum: 0, maximum: 100, description: '選填。體脂率（%）' },
      request_id: REQUEST_ID_PROP,
    },
    required: ['weight_kg'],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const p = parseArgs(schema, args)
    if (!p.ok) return p.outcome
    const { weight_kg, body_fat_pct, request_id } = p.data
    const d = resolveDate(p.data.date, ctx.now)
    if ('error' in d) return fail(d.error)
    const date = d.date
    const w = validateBodyComposition('weight', weight_kg)
    if (!w.isValid) return fail(`體重 ${weight_kg} 不在合理範圍（20–300 公斤），這次沒有寫入。是不是說錯了？`)
    if (body_fat_pct != null) {
      const b = validateBodyComposition('body_fat', body_fat_pct)
      if (!b.isValid) return fail(`體脂率 ${body_fat_pct} 不在合理範圍（0–100%），這次沒有寫入。`)
    }
    const clientId = ctx.caller.clientId
    const when = spokenDate(date, ctx.now)

    const { data: existing, error: exErr } = await ctx.db
      .from('body_composition')
      .select('id, weight, body_fat')
      .eq('client_id', clientId)
      .eq('date', date)
      .maybeSingle()
    if (exErr) return fail('查詢體重紀錄失敗，這次沒有寫入')
    if (existing && existing.weight != null) {
      return {
        status: 'already_exists',
        message: `${when}已經有體重 ${fmt(Number(existing.weight))} 公斤，沒有覆寫。要改請到 V3 網頁。`,
        data: { date, current: { weight_kg: Number(existing.weight), body_fat_pct: existing.body_fat == null ? null : Number(existing.body_fat) } },
      }
    }

    // 前一次體重（念差值用；查不到不影響寫入）
    let prev: { date: string; weight: number } | null = null
    const { data: prevRows } = await ctx.db
      .from('body_composition')
      .select('date, weight')
      .eq('client_id', clientId)
      .lt('date', date)
      .order('date', { ascending: false })
      .limit(14)
    const prevRow = (prevRows ?? []).find((r: { weight: unknown }) => r.weight != null)
    if (prevRow) prev = { date: prevRow.date, weight: Number(prevRow.weight) }

    return withAudit(ctx, {
      tool: 'log_weight',
      targetTables: ['body_composition'],
      requestId: request_id,
      input: { date, weight_kg, body_fat_pct: body_fat_pct ?? null },
    }, async () => {
      let rowId: string
      if (existing) {
        // 同一天已有列、但體重是空的：只補空欄位，條件寫在 WHERE（weight IS NULL）避免蓋掉同時寫進來的值
        const patch: Record<string, number> = { weight: weight_kg }
        if (body_fat_pct != null && existing.body_fat == null) patch.body_fat = body_fat_pct
        const { data, error } = await ctx.db
          .from('body_composition')
          .update(patch)
          .eq('id', existing.id)
          .eq('client_id', clientId)
          .is('weight', null)
          .select('id')
        if (error || !data || data.length !== 1) {
          return { ok: false, rows: [], outcome: fail('寫入體重失敗（可能同時有別的紀錄寫入），這次沒有寫入，請重新查看') }
        }
        rowId = data[0].id
      } else {
        const record: Record<string, unknown> = { client_id: clientId, date, weight: weight_kg }
        if (body_fat_pct != null) record.body_fat = body_fat_pct
        const { data, error } = await ctx.db.from('body_composition').insert(record).select('id').single()
        if (error || !data) return { ok: false, rows: [], outcome: fail('寫入體重失敗，這次沒有寫入') }
        rowId = data.id
      }
      let diff = ''
      if (prev) {
        const dlt = Math.round((weight_kg - prev.weight) * 10) / 10
        diff = dlt === 0 ? `，跟 ${spokenDate(prev.date, ctx.now)}一樣` : `，比 ${spokenDate(prev.date, ctx.now)}的 ${fmt(prev.weight)} ${dlt > 0 ? '多' : '少'} ${fmt(Math.abs(dlt))}`
      }
      const bf = body_fat_pct != null ? `、體脂 ${fmt(body_fat_pct)}%` : ''
      return {
        ok: true,
        rows: [{ table: 'body_composition', id: rowId }],
        outcome: {
          status: 'ok',
          message: `記好了：${when}體重 ${fmt(weight_kg)} 公斤${bf}${diff}。`,
          data: { date, weight_kg, body_fat_pct: body_fat_pct ?? null, previous: prev },
        },
      }
    })
  },
}
