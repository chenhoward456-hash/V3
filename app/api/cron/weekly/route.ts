/**
 * Weekly Cron Job — 每週自動執行
 *
 * 功能：
 * 1. Health Mode 90 天季度自動重置
 * 2. 為所有活躍學員生成本週營養分析摘要
 * 3. 產生教練端通知（alerts 彙整）
 *
 * 排程：Vercel Cron — 每週日 08:00 UTC (台灣時間 16:00)
 * 驗證：CRON_SECRET header 或 admin session
 */

import { startCronRun, completeCronRun } from '@/lib/cron-utils'
import { NextRequest, NextResponse } from 'next/server'
import type { BodyComposition, NutritionLog, TrainingLog, DailyWellness } from '@/types'
import { createServiceSupabase } from '@/lib/supabase'
import { workingSetsOnly } from '@/lib/training-set-kind'
import { getTaiwanDate, taiwanDateAgo } from '@/lib/date-utils'
import { generateNutritionSuggestion, NutritionInput } from '@/lib/nutrition-engine'
import { verifyAdminSession } from '@/lib/auth-middleware'
import { isWeightTraining } from '@/components/client/types'
import { notifyHoward } from '@/lib/line'
import { sendRoutineReminder } from '@/lib/notify'
import { computeTrainingProgress } from '@/lib/training-progress'
import { computeFatigueFlag, getCycleState, getTaipeiDateStr, FATIGUE_RECENT_WINDOW_DAYS, FATIGUE_BASELINE_WINDOW_DAYS, type PeriodizedPlan } from '@/lib/periodization'
import { generateWeeklyAIReport, type InsightData, type ClientProfile } from '@/lib/ai-insights'
import crypto from 'crypto'
import { sendNewsletterEmail } from '@/lib/email'
import { getClientEmail } from '@/lib/get-client-email'
import { createLogger } from '@/lib/logger'
import { isHealthMode } from '@/lib/client-mode'
import { DAY_MS } from '@/lib/date-utils'
import { generateWeeklyTasks, type WeeklyTaskInput } from '@/lib/weekly-tasks'

export const maxDuration = 300

const logger = createLogger('cron-weekly')

/** 停止記錄幾天就進教練警報。週報是週日跑，設 4 天才不會讓週一掉線的人拖到下下週才被看見。 */
const SILENCE_ALERT_DAYS = 4
/** 從未打卡者：加入幾天內還算「啟動失敗要救」，超過就不再佔摘要版面 */
const NEVER_LOGGED_ALERT_DAYS = 21

function parseSerotoninField(value: string | null): { serotonin?: 'LL' | 'SL' | 'SS'; depressionRisk?: 'low' | 'moderate' | 'high' } {
  if (!value) return {}
  if (value === 'LL' || value === 'SL' || value === 'SS') return { serotonin: value }
  if (value === 'low' || value === 'moderate' || value === 'high') return { depressionRisk: value }
  return {}
}

function verifyCronAuth(request: NextRequest): boolean {
  // Vercel Cron 會帶 CRON_SECRET header
  const cronSecret = request.headers.get('authorization')
  if (process.env.CRON_SECRET && cronSecret === `Bearer ${process.env.CRON_SECRET}`) return true

  // 也允許 admin session 手動觸發
  const token = request.cookies.get('admin_session')?.value
  return !!token && verifyAdminSession(token)
}

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: '未授權' }, { status: 401 })
  }

  // 當週任務唯讀預覽：跑生成器、只回 JSON，不寫入不推播（掛真推播前給教練眼過全體）
  const previewTasks = request.nextUrl.searchParams.get('previewTasks') === '1'

  // 一週只跑一次（稽核 R5）：後台「手動執行每週分析」沒有防重，按一下就把週報＋當週任務
  // 再推給所有人（約 16 則 LINE 額度）。以台灣時間「本週日」當 run_date；?force=1 可強制重跑。
  let weeklyRunId: string | null = null
  if (!previewTasks) {
    const twToday = getTaiwanDate()
    const d = new Date(`${twToday}T00:00:00Z`)
    d.setUTCDate(d.getUTCDate() - d.getUTCDay())
    const weekKey = d.toISOString().slice(0, 10)
    const force = request.nextUrl.searchParams.get('force') === '1'
    const { runId, alreadyRan } = await startCronRun('weekly', weekKey)
    if (alreadyRan && !force) {
      return NextResponse.json({ success: true, skipped: true, weekKey, message: `本週（${weekKey} 起）已經跑過，未重複推播` })
    }
    weeklyRunId = runId
  }

  const results = {
    quarterlyResets: 0,
    analysisGenerated: 0,
    alertsGenerated: 0,
    silenceAlerts: 0,
    errors: [] as string[],
  }

  const supabase = createServiceSupabase()

  try {
    // ── 1. 取得所有活躍學員 ──
    const { data: clients, error: clientErr } = await supabase
      .from('clients')
      .select('*')
      .eq('is_active', true)

    if (clientErr || !clients) {
      return NextResponse.json({ error: '無法取得學員資料', detail: clientErr?.message }, { status: 500 })
    }

    const today = new Date()
    // ⚠️ 這支是折進 daily 的 morning run 自呼叫的（台灣早上 6 點＝UTC 前一天 22:00），
    //    所有日曆日一律走 getTaiwanDate / taiwanDateAgo，不能用 toISOString()（會整組偏一天）。
    const todayStr = getTaiwanDate()

    // ── 2. Health Mode 90 天季度自動重置 ──
    for (const client of clients) {
      if (!isHealthMode(client.client_mode) || !client.quarterly_cycle_start) continue

      const start = new Date(client.quarterly_cycle_start)
      const elapsed = Math.floor((today.getTime() - start.getTime()) / DAY_MS)

      if (elapsed >= 90) {
        // 重置到今天，開始新的 90 天週期
        const { error } = await supabase
          .from('clients')
          .update({ quarterly_cycle_start: todayStr })
          .eq('id', client.id)

        if (error) {
          results.errors.push(`季度重置失敗 [${client.name}]: ${error.message}`)
        } else {
          results.quarterlyResets++
        }
      }
    }

    // ── 3. 為每位活躍學員生成本週營養分析摘要 ──
    const sinceDate = taiwanDateAgo(30)
    const sevenDaysStr = taiwanDateAgo(7)
    const trainingWindowStr = taiwanDateAgo(28)
    const fourteenStr = taiwanDateAgo(14)

    // 批量查詢所有數據
    const [bodyRes, nutritionRes, trainingRes, wellnessRes] = await Promise.all([
      supabase
        .from('body_composition')
        .select('client_id, date, weight, height, body_fat')
        .gte('date', sinceDate)
        .not('weight', 'is', null)
        .order('date', { ascending: true }),
      supabase
        .from('nutrition_logs')
        .select('client_id, date, compliant, calories, protein_grams, carbs_grams, fat_grams')
        .gte('date', sinceDate)
        .order('date', { ascending: true }),
      supabase
        .from('training_logs')
        .select('client_id, date, training_type, rpe, duration')
        .gte('date', sinceDate)
        .order('date', { ascending: true }),
      supabase
        .from('daily_wellness')
        .select('client_id, date, energy_level, training_drive, period_start, device_recovery_score, resting_hr, hrv, wearable_sleep_score, respiratory_rate')
        .gte('date', sinceDate)
        .order('date', { ascending: true }),
    ])

    const allBody = bodyRes.data || []
    const allNutrition = nutritionRes.data || []
    const allTraining = trainingRes.data || []
    const allWellness = wellnessRes.data || []

    // 逐組紀錄（近 90 天）→ 算「停滯」用（4 週沒進步）
    const since90 = taiwanDateAgo(90)
    const { data: allSets } = await supabase
      .from('training_sets')
      .select('client_id, date, exercise_name, muscle_group, weight, reps, is_main_lift, note')
      .gte('date', since90)
      .order('date', { ascending: true })
    const setsByClient = new Map<string, NonNullable<typeof allSets>>()
    // 熱身組／計時動作不算 PR／停滯（note='熱身'／'計時'）
    for (const s of workingSetsOnly(allSets)) {
      const arr = setsByClient.get(s.client_id) || []
      arr.push(s)
      setsByClient.set(s.client_id, arr)
    }

    // 預建 Map 索引（避免 O(N*M) filter）
    const bodyByClient = new Map<string, typeof allBody>()
    for (const b of allBody) {
      const arr = bodyByClient.get(b.client_id) || []
      arr.push(b)
      bodyByClient.set(b.client_id, arr)
    }
    const nutritionByClient = new Map<string, typeof allNutrition>()
    for (const n of allNutrition) {
      const arr = nutritionByClient.get(n.client_id) || []
      arr.push(n)
      nutritionByClient.set(n.client_id, arr)
    }
    const trainingByClient = new Map<string, typeof allTraining>()
    for (const t of allTraining) {
      const arr = trainingByClient.get(t.client_id) || []
      arr.push(t)
      trainingByClient.set(t.client_id, arr)
    }
    const wellnessByClient = new Map<string, typeof allWellness>()
    for (const w of allWellness) {
      const arr = wellnessByClient.get(w.client_id) || []
      arr.push(w)
      wellnessByClient.set(w.client_id, arr)
    }

    // 查詢女性學員的經期記錄
    const femaleIds = clients.filter(c => c.gender === '女性').map(c => c.id)
    let periodMap: Record<string, string> = {}
    if (femaleIds.length > 0) {
      const sixtyDaysAgo = new Date()
      sixtyDaysAgo.setDate(today.getDate() - 60)
      const { data: periodData } = await supabase
        .from('daily_wellness')
        .select('client_id, date')
        .eq('period_start', true)
        .gte('date', taiwanDateAgo(60))
        .in('client_id', femaleIds)
        .order('date', { ascending: false })

      if (periodData) {
        for (const p of periodData) {
          if (!periodMap[p.client_id]) periodMap[p.client_id] = p.date
        }
      }
    }

    const summaries: Array<{
      client_id: string
      week_of: string
      status: string
      summary: string
      suggested_calories: number | null
      suggested_protein: number | null
      suggested_carbs: number | null
      suggested_fat: number | null
      weekly_weight_change_rate: number | null
      refeed_suggested: boolean
      warnings: string[]
      tdee_anomaly: boolean
    }> = []

    for (const client of clients) {
      if (!client.nutrition_enabled && !client.body_composition_enabled) continue

      const clientBody = bodyByClient.get(client.id) || []
      const clientNutrition = nutritionByClient.get(client.id) || []
      const clientTraining = trainingByClient.get(client.id) || []
      const clientWellness = wellnessByClient.get(client.id) || []

      // 計算週均體重
      const weeklyWeights: { week: number; avgWeight: number }[] = []
      for (let w = 0; w < 4; w++) {
        const endStr = taiwanDateAgo(w * 7)
        const startStr = taiwanDateAgo(w * 7 + 6)
        const weekWeights = clientBody
          .filter((b: { date: string; weight: number | null }) => b.date >= startStr && b.date <= endStr)
          .map((b: { weight: number | null }) => b.weight as number)
        if (weekWeights.length > 0) {
          const avg = weekWeights.reduce((a: number, b: number) => a + b, 0) / weekWeights.length
          weeklyWeights.push({ week: w, avgWeight: Math.round(avg * 100) / 100 })
        }
      }

      const latestWeight = clientBody.length > 0 ? clientBody[clientBody.length - 1].weight : null
      if (!latestWeight) continue

      const latestHeight = [...clientBody].reverse().find((b: { height: number | null }) => b.height != null)?.height ?? null
      const latestBodyFat = [...clientBody].reverse().find((b: { body_fat: number | null }) => b.body_fat != null)?.body_fat ?? null

      // 飲食合規率
      const recentNutrition = clientNutrition.filter((l: { date: string }) => l.date >= fourteenStr && l.date <= todayStr)
      const compliantCount = recentNutrition.filter((l: { compliant: boolean | null }) => l.compliant).length
      // 合規率以 14 天為分母（跟 nutrition-suggestions 一致）
      const nutritionCompliance = Math.round((compliantCount / 14) * 100)

      const recentWithCalories = recentNutrition.filter((l: { calories: number | null }) => l.calories != null)
      const avgDailyCalories = recentWithCalories.length >= 7
        ? Math.round(recentWithCalories.reduce((s: number, l: { calories: number }) => s + l.calories, 0) / recentWithCalories.length)
        : null

      const recentTraining = clientTraining.filter((l: { date: string; training_type: string }) => l.date >= fourteenStr && l.date <= todayStr && isWeightTraining(l.training_type))
      const trainingDaysPerWeek = Math.round(recentTraining.length / 2)

      try {
        const engineInput: NutritionInput = {
          gender: client.gender || '男性',
          bodyWeight: latestWeight,
          goalType: client.goal_type || 'cut',
          dietStartDate: client.diet_start_date || null,
          height: latestHeight,
          bodyFatPct: latestBodyFat,
          targetWeight: client.target_weight ?? null,
          targetDate: client.competition_date || client.target_date || null,
          currentCalories: client.calories_target ?? null,
          currentProtein: client.protein_target ?? null,
          currentCarbs: client.carbs_target ?? null,
          currentFat: client.fat_target ?? null,
          currentCarbsTrainingDay: client.carbs_training_day ?? null,
          currentCarbsRestDay: client.carbs_rest_day ?? null,
          carbsCyclingEnabled: !!(client.carbs_training_day && client.carbs_rest_day),
          weeklyWeights,
          nutritionCompliance,
          avgDailyCalories,
          trainingDaysPerWeek,
          prepPhase: client.prep_phase || undefined,
          clientMode: (client.client_mode as 'standard' | 'health' | 'bodybuilding' | 'athletic') || undefined,
          isCompetition: !!client.competition_date,
          coachManaged: client.subscription_tier === 'coached' || client.subscription_tier === 'protocol',
          weighInGapHours: (client as any).weigh_in_gap_hours ?? undefined,
          activityProfile: client.activity_profile || undefined,
          recentWellness: clientWellness.map((w: { date: string; energy_level: number | null; training_drive: number | null; device_recovery_score: number | null; resting_hr: number | null; hrv: number | null; wearable_sleep_score: number | null; respiratory_rate: number | null }) => ({
            date: w.date,
            energy_level: w.energy_level ?? null,
            training_drive: w.training_drive ?? null,
            device_recovery_score: w.device_recovery_score ?? null,
            resting_hr: w.resting_hr ?? null,
            hrv: w.hrv ?? null,
            wearable_sleep_score: w.wearable_sleep_score ?? null,
            respiratory_rate: w.respiratory_rate ?? null,
          })),
          recentTrainingLogs: clientTraining
            // 28 天：恢復評估的 ACWR（急慢性訓練負荷比）需要 4 週；7 天內的訓練天數由恢復引擎自己切（稽核 E8）
        .filter((t: { date: string }) => t.date >= trainingWindowStr)
            .map((t: { date: string; rpe: number | null; training_type?: string | null; duration?: number | null }) => ({ date: t.date, rpe: t.rpe ?? null, training_type: t.training_type ?? null, duration: t.duration ?? null })),
          recentCarbsPerDay: clientNutrition
            .filter((n: { date: string }) => n.date >= sevenDaysStr)
            .map((n: { date: string; carbs_grams: number | null }) => ({ date: n.date, carbs: n.carbs_grams ?? null })),
          lastPeriodDate: periodMap[client.id] || null,
          geneticProfile: (client.gene_mthfr || client.gene_apoe || client.gene_depression_risk) ? {
            mthfr: client.gene_mthfr || undefined,
            apoe: client.gene_apoe || undefined,
            ...parseSerotoninField(client.gene_depression_risk),
          } : undefined,
        }

        const suggestion = generateNutritionSuggestion(engineInput)

        summaries.push({
          client_id: client.id,
          week_of: todayStr,
          status: suggestion.status,
          summary: suggestion.message,
          suggested_calories: suggestion.suggestedCalories ?? null,
          suggested_protein: suggestion.suggestedProtein ?? null,
          suggested_carbs: suggestion.suggestedCarbs ?? null,
          suggested_fat: suggestion.suggestedFat ?? null,
          weekly_weight_change_rate: suggestion.weeklyWeightChangeRate ?? null,
          refeed_suggested: suggestion.refeedSuggested,
          warnings: suggestion.warnings || [],
          tdee_anomaly: suggestion.tdeeAnomalyDetected || false,
        })

        results.analysisGenerated++
      } catch (err: unknown) {
        results.errors.push(`分析失敗 [${client.name}]: ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    // ── 當週任務生成（規則型，複用上面已取的數據；餵推播 + 學員端卡）──
    const weeklyTasksByClient: Array<{ client_id: string; name: string; tasks: ReturnType<typeof generateWeeklyTasks> }> = []
    for (const client of clients) {
      const clientBody = bodyByClient.get(client.id) || []
      const clientNutrition = nutritionByClient.get(client.id) || []

      // 週均體重（複用 summaries loop 同款算法）
      const weeklyWeights: { week: number; avgWeight: number }[] = []
      for (let wk = 0; wk < 4; wk++) {
        const endStr = taiwanDateAgo(wk * 7)
        const startStr = taiwanDateAgo(wk * 7 + 6)
        const ws = clientBody
          .filter((b: { date: string; weight: number | null }) => b.date >= startStr && b.date <= endStr)
          .map((b: { weight: number | null }) => b.weight)
          .filter((w): w is number => w != null)
        if (ws.length > 0) {
          weeklyWeights.push({ week: wk, avgWeight: Math.round((ws.reduce((a, b) => a + b, 0) / ws.length) * 100) / 100 })
        }
      }

      const latestBodyRec = clientBody.length > 0 ? clientBody[clientBody.length - 1] : null
      const latestWeight = latestBodyRec?.weight ?? null
      const daysSinceLastWeight = latestBodyRec ? Math.floor((today.getTime() - new Date(latestBodyRec.date).getTime()) / DAY_MS) : null
      const latestNut = clientNutrition.length > 0 ? clientNutrition[clientNutrition.length - 1] : null
      const daysSinceLastNutrition = latestNut ? Math.floor((today.getTime() - new Date(latestNut.date).getTime()) / DAY_MS) : null

      // 資格看「關係 + 近期活躍」：coached／protocol（你在帶的）給 14 天寬限（涵蓋短期停記），
      // 其他人 7 天。兩者都久未記錄的不打擾（不追已放生的學員）。
      const isCoached = client.subscription_tier === 'coached' || client.subscription_tier === 'protocol'
      const activeWindow = isCoached ? 14 : 7
      const activeRecently =
        (daysSinceLastWeight != null && daysSinceLastWeight <= activeWindow) ||
        (daysSinceLastNutrition != null && daysSinceLastNutrition <= activeWindow)
      if (!activeRecently) continue

      const targetDateStr = client.competition_date || client.target_date || null
      const daysToTarget = targetDateStr ? Math.floor((new Date(targetDateStr).getTime() - today.getTime()) / DAY_MS) : null
      const weeksToTarget = daysToTarget != null && daysToTarget > 0 ? +(daysToTarget / 7).toFixed(1) : null
      const isLatePrep = daysToTarget != null && daysToTarget <= 28

      const summary = summaries.find(s => s.client_id === client.id)
      const taskInput: WeeklyTaskInput = {
        clientName: client.name,
        goalType: client.goal_type ?? null,
        daysSinceLastWeight,
        daysSinceLastNutrition,
        weeklyWeights,
        weeklyWeightChangeRatePct: summary?.weekly_weight_change_rate ?? null,
        refeedSuggested: summary?.refeed_suggested ?? false,
        targetWeight: client.target_weight ?? null,
        weeksToTarget,
        isLatePrep,
        latestWeight,
      }
      weeklyTasksByClient.push({ client_id: client.id, name: client.name, tasks: generateWeeklyTasks(taskInput) })
    }

    // 唯讀預覽：只回 JSON，不寫入不推播（掛真推播前給教練眼過全體調性）
    if (previewTasks) {
      return NextResponse.json({
        ok: true,
        previewTasks: true,
        count: weeklyTasksByClient.length,
        weeklyTasks: weeklyTasksByClient.map(w => ({
          name: w.name,
          tasks: w.tasks.map(t => `${t.icon} ${t.title}`),
        })),
      })
    }

    // ── 存當週任務 + 推播（web push 優先、不 gate LINE；只到上面過濾出的活躍學員）──
    // 2026-09-25：有綁 LINE 的人，任務先暫存、接在下面「本週報告」那則一起送（原本同一早上兩則 LINE；
    // 學員都沒開 Web Push，全吃 200 則/月額度）。沒綁 LINE 的照舊單獨送（只會走 Web Push）。
    const pendingTasks = new Map<string, string>()
    let taskPushCount = 0
    for (const wt of weeklyTasksByClient) {
      const client = clients.find(c => c.id === wt.client_id)
      if (!client) continue
      try {
        // 存快照供學員端卡讀取
        await supabase
          .from('clients')
          .update({ weekly_tasks: { week_of: todayStr, generated_at: today.toISOString(), tasks: wt.tasks } })
          .eq('id', wt.client_id)

        // 推播：第一條當標題、全部列進內文（web push 優先，沒綁 LINE 也送得到）
        const top = wt.tasks[0]
        const lineText = `📋 ${client.name} 本週任務\n\n` +
          wt.tasks.map(t => `${t.icon} ${t.title}\n　${t.detail}`).join('\n\n')
        if (client.line_user_id) {
          pendingTasks.set(wt.client_id, lineText)
          continue
        }
        const res = await sendRoutineReminder(wt.client_id, client.line_user_id || '', {
          title: '📋 你的本週任務',
          body: top ? `${top.icon} ${top.title}` : '本週任務已更新',
          lineText,
          url: '/dashboard',
        })
        if (res.success) taskPushCount++
      } catch (err: unknown) {
        results.errors.push(`當週任務推播失敗 [${client.name}]: ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    // 批量寫入 weekly_summaries 表（如果存在）
    if (summaries.length > 0) {
      const { error: insertErr } = await supabase
        .from('weekly_summaries')
        .upsert(summaries, { onConflict: 'client_id,week_of' })

      if (insertErr) {
        logger.warn('weekly_summaries 寫入失敗', { error: insertErr.message })
        results.errors.push(`weekly_summaries 寫入失敗: ${insertErr.message}`)
      }
    }

    // ── 3b. 疲勞旗標前置查詢（訓練週期化第二波） ──
    // wellness 要看「連 2 週」+ 各自的 30 天基線 → 需要 7+7+30 = 44 天窗（獨立查詢，
    // 不動上面共用的 30 天 wellness 查詢——那份還餵營養引擎，改窗會汙染輸入）。
    const fatigueWindowDays = FATIGUE_RECENT_WINDOW_DAYS * 2 + FATIGUE_BASELINE_WINDOW_DAYS // 44
    const fatigueSince = taiwanDateAgo(fatigueWindowDays - 1)
    const { data: fatigueWellnessData } = await supabase
      .from('daily_wellness')
      .select('client_id, date, sleep_quality, energy_level, training_drive')
      .gte('date', fatigueSince)
    const fatigueWellnessByClient = new Map<string, NonNullable<typeof fatigueWellnessData>>()
    for (const w of fatigueWellnessData || []) {
      const arr = fatigueWellnessByClient.get(w.client_id) || []
      arr.push(w)
      fatigueWellnessByClient.set(w.client_id, arr)
    }

    // 14 天冷卻：沒有 per-client 提醒紀錄表（不開新表），改查近 13 天內的 weekly_digest
    // 通知內容有沒有已經帶過「某某：疲勞旗標」——有就這週不重複轟。
    // 限制：靠訊息前綴字串比對（`${name}：疲勞旗標`），前綴改字或學員同名會失效。
    const cooldownSince = taiwanDateAgo(13)
    const { data: recentDigests } = await supabase
      .from('coach_notifications')
      .select('date, content')
      .eq('type', 'weekly_digest')
      .gte('date', cooldownSince)
    const recentFatigueLines: string[] = []
    for (const d of recentDigests || []) {
      try {
        const items = JSON.parse(d.content)
        if (Array.isArray(items)) {
          for (const it of items) {
            if (typeof it === 'string' && it.includes('：疲勞旗標')) recentFatigueLines.push(it)
          }
        }
      } catch { /* 舊格式非 JSON → 忽略 */ }
    }
    const fatigueOnCooldown = (name: string) => recentFatigueLines.some(l => l.startsWith(`${name}：疲勞旗標`))
    const taipeiToday = getTaipeiDateStr(today)

    // ── 4. 產生教練端通知摘要 ──
    const alertItems: string[] = []
    // 沉默警報獨立收集：這是最該出手的一類，摘要要擺最前面
    const silenceItems: string[] = []

    for (const client of clients) {
      // ── 沉默警報 ──
      // 下面每一條規則都要「有資料」才會觸發（停滯要 ≥4 筆體重、合規要 ≥5 筆飲食、能量要 3 筆…），
      // 所以「完全停止記錄」的人反而一則警報都產不出來——而那正是最該被撈回來的人。
      const lastLogDate = [
        ...(bodyByClient.get(client.id) || []),
        ...(nutritionByClient.get(client.id) || []),
        ...(trainingByClient.get(client.id) || []),
        ...(wellnessByClient.get(client.id) || []),
      ].reduce<string | null>((max, r: { date: string }) => (!max || r.date > max ? r.date : max), null)

      if (lastLogDate) {
        const silentDays = Math.floor((today.getTime() - new Date(lastLogDate).getTime()) / DAY_MS)
        if (silentDays >= SILENCE_ALERT_DAYS) {
          const tail = silentDays >= 14
            ? '——自動喚回已經無效，直接約談'
            : silentDays >= 7
              ? '——3/7 天自動喚回都送過了，該你親自出手'
              : '——剛開始掉線，現在拉最省力'
          silenceItems.push(`${client.name}：停止記錄 ${silentDays} 天（最後 ${lastLogDate}）${tail}`)
        }
      } else if (client.created_at) {
        // 近 30 天完全沒資料：只喊「剛加入還沒啟動」的。更久以前就沒動的不再佔版面（叫不回來的鬼魂）。
        const joinedDays = Math.floor((today.getTime() - new Date(client.created_at).getTime()) / DAY_MS)
        if (joinedDays <= NEVER_LOGGED_ALERT_DAYS) {
          silenceItems.push(`${client.name}：加入 ${joinedDays} 天從未打卡——啟動失敗，主動關懷`)
        }
      }

      // 體重停滯
      const bodyLogs = (bodyByClient.get(client.id) || []).filter((b: { date: string }) => b.date >= fourteenStr)
      if (bodyLogs.length >= 4) {
        const weights = bodyLogs.map((b: { weight: number | null }) => b.weight).filter((w): w is number => w != null)
        if (weights.length >= 4 && Math.max(...weights) - Math.min(...weights) < 0.5) {
          alertItems.push(`${client.name}：體重近 14 天停滯`)
        }
      }

      // 飲食合規率低
      const nutLogs = (nutritionByClient.get(client.id) || []).filter((n: { date: string }) => n.date >= fourteenStr)
      const validNutLogs = nutLogs.filter((n: { compliant: boolean | null }) => n.compliant !== null)
      if (validNutLogs.length >= 5) {
        const rate = Math.round((validNutLogs.filter((n: { compliant: boolean | null }) => n.compliant).length / validNutLogs.length) * 100)
        if (rate < 60) alertItems.push(`${client.name}：飲食合規率僅 ${rate}%`)
      }

      // 能量連續偏低
      const wLogs = (wellnessByClient.get(client.id) || [])
        .sort((a: { date: string }, b: { date: string }) => b.date.localeCompare(a.date))
        .slice(0, 3)
      if (wLogs.length >= 3 && wLogs.every((w: { energy_level: number | null }) => w.energy_level != null && w.energy_level <= 2)) {
        alertItems.push(`${client.name}：連續 3 天能量指數低`)
      }

      // Refeed 建議
      const summary = summaries.find(s => s.client_id === client.id)
      if (summary?.refeed_suggested) {
        alertItems.push(`${client.name}：建議安排 Refeed`)
      }

      // TDEE 校正異常（超過 15%）
      if (summary?.tdee_anomaly) {
        alertItems.push(`${client.name}：TDEE 校正幅度異常，建議人工確認`)
      }

      // 季度週期到期
      if (isHealthMode(client.client_mode) && client.quarterly_cycle_start) {
        const elapsed = Math.floor((today.getTime() - new Date(client.quarterly_cycle_start).getTime()) / DAY_MS)
        if (elapsed >= 80 && elapsed < 90) {
          alertItems.push(`${client.name}：季度週期剩餘 ${90 - elapsed} 天，提醒安排血檢`)
        }
      }

      // ── 訓練週期化第二波：疲勞旗標 + 續排提醒（只講話，絕不自動改課表） ──
      const plan = (client.training_plan ?? null) as PeriodizedPlan | null
      const cycle = getCycleState(plan, taipeiToday)
      if (cycle) {
        // 續排提醒：週期已結束 or 本週 = 最後一週 → 提醒排下一塊
        if (cycle.ended) {
          alertItems.push(`${client.name}：課表週期已結束（原 ${cycle.totalWeeks} 週），記得排下一塊（可套公版）`)
        } else if (cycle.week === cycle.totalWeeks) {
          alertItems.push(`${client.name}：課表週期本週結束，記得排下一塊（可套公版）`)
        }

        // 疲勞旗標：flagged 且距排定 deload ≥2 週（沒排 deload 視為「遠」，提前建議才有意義；
        // deload 已過或正在 deload 週 → 不提，避免剛減量完還在轟）
        const deloadWeek = typeof plan?.mesocycle?.deloadWeek === 'number' ? Math.floor(plan.mesocycle.deloadWeek) : null
        const deloadFarEnough = !cycle.ended && (deloadWeek == null || deloadWeek - cycle.week >= 2)
        if (deloadFarEnough && !fatigueOnCooldown(client.name)) {
          const flag = computeFatigueFlag({
            wellness: fatigueWellnessByClient.get(client.id) || [],
            weights: bodyByClient.get(client.id) || [],
            goalType: client.goal_type ?? null,
            isPrep: !!client.prep_phase,
            todayTaipei: taipeiToday,
          })
          if (flag?.flagged) {
            const suffix = flag.confidence === 'low' ? '（訊號單一，僅供參考）' : ''
            alertItems.push(`${client.name}：疲勞旗標｜${flag.reasons.join('、')}——考慮把減量週提前${suffix}`)
          }
        }
      }
    }

    // 沉默的人排最前面（其餘規則的順序不動）
    const digestItems = [...silenceItems, ...alertItems]
    results.alertsGenerated = digestItems.length
    results.silenceAlerts = silenceItems.length

    // 寫入 coach_notifications 表（如果存在）
    if (digestItems.length > 0) {
      const { error: notifErr } = await supabase
        .from('coach_notifications')
        .insert({
          date: todayStr,
          type: 'weekly_digest',
          title: `每週摘要 — ${digestItems.length} 項需注意`,
          content: JSON.stringify(digestItems),
          read: false,
        })

      if (notifErr) {
        logger.warn('coach_notifications 寫入失敗', { error: notifErr.message })
        results.errors.push(`coach_notifications 寫入失敗: ${notifErr.message}`)
      }

      // 推一則到教練自己的 LINE。原本摘要只寫進 DB，要主動去 /admin 才看得到 →
      // 實際結果就是 40 天沒人看。每週一則（LINE 免費額度 200/月，這佔 4 則）。
      const coachLineId = process.env.COACH_LINE_USER_ID
      if (coachLineId) {
        const shown = digestItems.slice(0, 12)
        const more = digestItems.length - shown.length
        const text = [
          `📋 本週教練摘要 ${todayStr}`,
          silenceItems.length > 0 ? `\n🔴 ${silenceItems.length} 人掉線中：` : '',
          ...shown.map(i => `• ${i}`),
          more > 0 ? `…還有 ${more} 項` : '',
          '\n草稿與一鍵關心：/admin/coaching',
        ].filter(Boolean).join('\n')
        await notifyHoward(text).catch((err: unknown) => {
          logger.warn('教練摘要推播失敗', { error: err instanceof Error ? err.message : String(err) })
        })
      }
    }

    // ── 4b. 90 天免費 Review 觸發（499 自主管理用戶滿 90 天） ──
    let reviewTriggered = 0
    for (const client of clients) {
      if (client.subscription_tier !== 'self_managed') continue
      if (!client.line_user_id) continue
      if (!client.created_at) continue

      const daysSinceCreated = Math.floor((today.getTime() - new Date(client.created_at).getTime()) / DAY_MS)
      // 在第 88-92 天之間觸發（只觸發一次）
      if (daysSinceCreated >= 88 && daysSinceCreated <= 92) {
        try {
          await sendRoutineReminder(client.id, client.line_user_id, {
            title: '🎉 你用系統滿 90 天了',
            body: 'Howard 想跟你聊聊你的數據，免費 review，這週方便嗎？',
            lineText: `Howard 教練：\n\n你已經用系統追蹤 90 天了 🎉\n我幫你看了一下你的數據，有幾個地方想跟你聊聊。\n\n這是一次免費的數據 review，不需要升級。\n你方便這週找個時間嗎？`,
            url: '/dashboard',
          })
          reviewTriggered++
        } catch (err: unknown) {
          results.errors.push(`90 天 Review 推播失敗 [${client.name}]: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
    }

    // ── 5. 透過 LINE 推播週報給已綁定的學員（結構化數據 + AI 摘要合併為一則訊息）──
    let linePushCount = 0
    let aiReportCount = 0
    for (const client of clients) {
      if (!client.line_user_id) continue

      const summary = summaries.find(s => s.client_id === client.id)
      const clientBody = bodyByClient.get(client.id) || []

      const msgLines: string[] = [`📋 ${client.name} 本週報告\n`]

      // 體重變化
      const weekWeights = clientBody.filter((b: { date: string }) => b.date >= sevenDaysStr)
      if (weekWeights.length >= 2) {
        const first = weekWeights[0].weight
        const last = weekWeights[weekWeights.length - 1].weight
        const diff = last - first
        const sign = diff > 0 ? '+' : ''
        msgLines.push(`⚖️ 體重：${last}kg（${sign}${diff.toFixed(1)}kg）`)
      }

      // 飲食合規率
      const weekNutrition = (nutritionByClient.get(client.id) || []).filter((n: { date: string }) => n.date >= sevenDaysStr)
      if (weekNutrition.length > 0) {
        const comp = weekNutrition.filter((n: { compliant: boolean | null }) => n.compliant).length
        msgLines.push(`🍽️ 飲食合規：${comp}/${weekNutrition.length} 天`)
      }

      // 訓練天數
      const weekTraining = (trainingByClient.get(client.id) || []).filter((t: { date: string }) => t.date >= sevenDaysStr)
      msgLines.push(`🏋️ 訓練：${weekTraining.length} 天`)

      // 停滯主動提醒（隨週報一起送，不另外轟）：哪些動作 4 週沒進步 → 建議找教練調整
      const clientSets = setsByClient.get(client.id) || []
      if (clientSets.length > 0) {
        const progress = computeTrainingProgress(clientSets)
        if (progress.plateaus.length > 0) {
          msgLines.push(`\n📉 卡關提醒：${progress.plateaus.slice(0, 3).join('、')} 近 4 週沒突破——回我訊息，幫你調整課表/重量區間。`)
        } else if (progress.prsThisWeek.length > 0) {
          msgLines.push(`\n💪 本週刷新個人紀錄：${progress.prsThisWeek.slice(0, 3).join('、')}，繼續保持！`)
        }
      }

      // 營養引擎建議
      if (summary) {
        if (summary.suggested_calories) {
          msgLines.push(`\n💡 建議熱量：${summary.suggested_calories} kcal`)
        }
        if (summary.suggested_protein) {
          msgLines.push(`🥩 建議蛋白質：${summary.suggested_protein}g`)
        }
        if (summary.warnings.length > 0) {
          msgLines.push(`\n⚠️ 注意事項：`)
          for (const w of summary.warnings) {
            msgLines.push(`• ${w}`)
          }
        }
      }

      // AI 個人化摘要（有 API key 且學員啟用 AI 時附加在同一則訊息）
      if (process.env.ANTHROPIC_API_KEY && client.ai_chat_enabled) {
        try {
          const clientWellness = (wellnessByClient.get(client.id) || []).filter((w: { date: string }) => w.date >= sevenDaysStr)
          const latestBodyEntry = clientBody.length > 0 ? clientBody[clientBody.length - 1] : null
          const bodyFatEntry = [...clientBody].reverse().find((b: { body_fat: number | null }) => b.body_fat != null)

          const clientProfile: ClientProfile = {
            name: client.name,
            gender: client.gender || null,
            goalType: client.goal_type || null,
            currentWeight: latestBodyEntry?.weight ?? null,
            currentBodyFat: bodyFatEntry?.body_fat ?? null,
            targetWeight: client.target_weight ?? null,
            caloriesTarget: client.calories_target ?? null,
            proteinTarget: client.protein_target ?? null,
            carbsTarget: client.carbs_target ?? null,
            fatTarget: client.fat_target ?? null,
          }

          const insightData: InsightData = {
            client: clientProfile,
            nutritionLogs: weekNutrition,
            wellnessLogs: clientWellness,
            trainingLogs: weekTraining,
            bodyLogs: clientBody.filter((b: { date: string }) => b.date >= sevenDaysStr),
          }

          const aiReport = await generateWeeklyAIReport(insightData)
          if (aiReport) {
            msgLines.push(`\n───────────────\n🤖 AI 分析\n\n${aiReport}`)
            aiReportCount++
          }
        } catch (err: unknown) {
          results.errors.push(`AI 週報失敗 [${client.name}]: ${err instanceof Error ? err.message : String(err)}`)
        }
      }

      msgLines.push('\n輸入「趨勢」查看詳細分析')
      const tasksText = pendingTasks.get(client.id)
      if (tasksText) msgLines.push(`\n───────────────\n\n${tasksText}`)

      try {
        const res = await sendRoutineReminder(client.id, client.line_user_id, {
          title: '📊 你的本週數據報告出爐',
          body: tasksText ? '本週數據報告＋本週任務' : '點開看這週的體重趨勢與 AI 分析',
          lineText: msgLines.join('\n'),
          url: '/dashboard',
        })
        if (tasksText) {
          pendingTasks.delete(client.id)
          if (res.success) taskPushCount++
        }
        linePushCount++
      } catch (err: unknown) {
        results.errors.push(`推播失敗 [${client.name}]: ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    // 報告那段沒送到的（理論上不會發生：有綁 LINE 的都會進報告迴圈），任務單獨補送
    for (const [clientId, lineText] of pendingTasks) {
      const client = clients.find(c => c.id === clientId)
      try {
        const res = await sendRoutineReminder(clientId, client?.line_user_id || '', { title: '📋 你的本週任務', body: '本週任務已更新', lineText, url: '/dashboard' })
        if (res.success) taskPushCount++
      } catch (err: unknown) {
        results.errors.push(`當週任務補送失敗 [${client?.name ?? clientId}]: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    pendingTasks.clear()

    // ── Section: 每週電子報 ──
    let newsletterSent = 0
    let newsletterFailed = 0
    try {
      // 查本週新文章
      const sevenDaysAgo = new Date(today)
      sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7)
      const sevenDaysStr = sevenDaysAgo.toISOString().slice(0, 10)

      const { data: recentPosts } = await supabase
        .from('blog_posts')
        .select('title, description, slug, category, read_time')
        .gte('date', sevenDaysStr)
        .order('date', { ascending: false })
        .limit(3)

      const posts = (recentPosts || []).map((p: { title: string; description: string; slug: string; category: string; read_time: string }) => ({
        title: p.title,
        description: p.description,
        slug: p.slug,
        category: p.category,
        readTime: p.read_time,
      }))

      if (posts.length > 0) {
        // 查 opt-in 的活躍用戶
        const { data: optedIn } = await supabase
          .from('clients')
          .select('id, name, unique_code')
          .eq('is_active', true)
          .eq('email_newsletter_opt_in', true)

        const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://howard456.vercel.app'
        const cronSecret = process.env.CRON_SECRET || ''

        for (const client of optedIn || []) {
          const email = await getClientEmail(supabase, client.id)
          if (!email) continue

          const token = crypto.createHmac('sha256', cronSecret).update(client.unique_code).digest('hex')
          const unsubscribeUrl = `${siteUrl}/api/unsubscribe?clientId=${encodeURIComponent(client.unique_code)}&token=${token}`

          const result = await sendNewsletterEmail({ to: email, name: client.name, posts, unsubscribeUrl })
          if (result.success) newsletterSent++
          else newsletterFailed++
        }
      }
    } catch (err: unknown) {
      results.errors.push(`電子報寄送失敗: ${err instanceof Error ? err.message : String(err)}`)
    }

    // 通知教練 cron 錯誤
    if (results.errors.length > 0) {
      const coachLineId = process.env.COACH_LINE_USER_ID
      if (coachLineId) {
        const errorSummary = [
          `⚠️ 週排程執行有 ${results.errors.length} 個錯誤：`,
          '',
          ...results.errors.slice(0, 5).map(e => `• ${e}`),
          ...(results.errors.length > 5 ? [`...還有 ${results.errors.length - 5} 個錯誤`] : []),
        ].join('\n')
        notifyHoward(errorSummary).catch(err => {
          logger.error('Failed to notify coach about weekly cron errors', err)
        })
      }
    }

    if (weeklyRunId) await completeCronRun(weeklyRunId, { ...results, linePushCount, taskPushCount }).catch(() => {})

    return NextResponse.json({
      success: results.errors.length === 0,
      timestamp: today.toISOString(),
      results: { ...results, linePushCount, aiReportCount, reviewTriggered, newsletterSent, newsletterFailed, taskPushCount },
      alerts: alertItems,
    })
  } catch (err: unknown) {
    return NextResponse.json({ error: '執行失敗', detail: err instanceof Error ? err.message : String(err) }, { status: 500 })
  }
}
