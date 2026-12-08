import { z } from 'zod'
import { sanitizeTextField } from '@/lib/auth-middleware'
import { fail, type ToolOutcome } from '../types'

export const DATE_PROP = {
  type: 'string',
  pattern: '^\\d{4}-\\d{2}-\\d{2}$',
  description: '日期（台灣時間 YYYY-MM-DD）。沒說就不要帶＝今天。只能是今天或往前 14 天內，不能是未來。',
}

export const REQUEST_ID_PROP = {
  type: 'string',
  minLength: 1,
  maxLength: 80,
  description: '選填。這次寫入的唯一識別碼（自己產生，例如 UUID）。網路重送同一個 request_id，5 分鐘內只會記一次。',
}

export const requestIdSchema = z.string().trim().min(1).max(80).optional()

/** zod 解析；失敗回中文錯誤（不寫入） */
export function parseArgs<T>(schema: z.ZodType<T>, args: unknown): { ok: true; data: T } | { ok: false; outcome: ToolOutcome } {
  const r = schema.safeParse(args ?? {})
  if (r.success) return { ok: true, data: r.data }
  const issues = r.error.issues.slice(0, 5).map(i => `${i.path.join('.') || '參數'}：${i.message}`)
  return { ok: false, outcome: fail(`參數有誤，這次沒有寫入。${issues.join('；')}`, { issues }) }
}

/** 文字欄位：沿用 sanitizeTextField 並限長；空字串回 null */
export const cleanText = (s: string | null | undefined, max: number) => sanitizeTextField(s ?? null, max) || null

export const fmt = (n: number) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10))
