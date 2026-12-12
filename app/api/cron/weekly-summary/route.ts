/**
 * 每週一總結（2026-12-12）：所有在籍學員「上週 vs 前一週」的體重七日平均＋訓練量，併成一則推給 Howard。
 * 算法在 lib/weekly-summary.ts（MCP get_weekly_summary 用同一支）。
 *
 * 排程：vercel.json 只能跑 2 個 cron，這支由 /api/cron/daily 早上那次在「台灣週一」自呼叫（同 skip-review 的折疊排程）。
 * 推播走 notifyHoward（助手 bot relay，失敗才退回 V3 LINE push）→ 一週一則，不推學員（LINE 免費額度只有 200／月）。
 * 上週跟前一週都沒有任何紀錄的學員不列（沉睡學員不佔版面），最後一行寫有幾位沒紀錄。
 * Auth：CRON_SECRET 或 admin session。?dry=1 只回 JSON 不推。
 */
import { NextRequest, NextResponse } from 'next/server'
import { createServiceSupabase } from '@/lib/supabase'
import { notifyHoward } from '@/lib/line'
import { verifyAdminSession } from '@/lib/auth-middleware'
import { getClientAccessBlock } from '@/lib/active-client'
import { loadWeeklySummary, lastWeekRanges, coachLine, type WeeklySummary } from '@/lib/weekly-summary'
import type { Db } from '@/lib/meal-write'

export const maxDuration = 120

function verifyAuth(request: NextRequest): boolean {
  const h = request.headers.get('authorization')
  if (process.env.CRON_SECRET && h === `Bearer ${process.env.CRON_SECRET}`) return true
  const token = request.cookies.get('admin_session')?.value
  return !!token && verifyAdminSession(token)
}

const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`

export async function GET(request: NextRequest) {
  if (!verifyAuth(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const dry = new URL(request.url).searchParams.get('dry') === '1'
  const supabase = createServiceSupabase()
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' })
  const { week } = lastWeekRanges(today)

  const { data: clients, error } = await supabase.from('clients').select('id, name, is_active, expires_at').order('name')
  if (error) return NextResponse.json({ error: 'clients query failed' }, { status: 500 })

  const rows: { name: string; summary: WeeklySummary }[] = []
  let silent = 0
  let failed = 0
  for (const c of clients ?? []) {
    if (getClientAccessBlock(c)) continue
    const s = await loadWeeklySummary(supabase as unknown as Db, c.id, today)
    if (!s) { failed++; continue }
    const any = s.weight.days + s.weight.prevDays + s.training.sets + s.training.prevSets + s.training.days + s.training.prevDays
    if (any === 0) { silent++; continue }
    rows.push({ name: c.name, summary: s })
  }

  const lines = [`📊 每週總結 ${md(week.start)}–${md(week.end)}（比前一週）`]
  for (const r of rows) lines.push(coachLine(r.name, r.summary))
  if (rows.length === 0) lines.push('上週沒有任何學員有紀錄。')
  if (silent) lines.push(`另有 ${silent} 位兩週都沒紀錄。`)
  lines.push('體重均＝那 7 天量到的平均；訓練量＝正式組 重量×次數（熱身/遞減不算）。')
  const text = lines.join('\n')

  let pushed = false
  if (!dry) pushed = await notifyHoward(text).catch(() => false)
  return NextResponse.json({ ok: true, week, count: rows.length, silent, failed, pushed, text })
}
