/**
 * Recovery Assessment API
 * GET /api/recovery-assessment?clientId={unique_code}
 *
 * 呼叫 recovery-engine 回傳完整恢復評估（多系統、ACWR、自律神經、軌跡）
 * 前端 RecoveryDashboard 元件消費此 API
 */

import { NextRequest, NextResponse } from 'next/server'
import { createLogger } from '@/lib/logger'
import { createServiceSupabase } from '@/lib/supabase'
import { generateRecoveryAssessment } from '@/lib/recovery-engine'
import { buildRecoveryInput, recoverySinceDate, RECOVERY_LAB_LIMIT } from '@/lib/recovery-input'
import { deepDegrade } from '@/lib/compliance-scrub'
import { denyInactiveClient } from '@/lib/active-client'

const logger = createLogger('api-recovery-assessment')

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const clientId = request.nextUrl.searchParams.get('clientId')
    if (!clientId) {
      return NextResponse.json({ error: '缺少 clientId' }, { status: 400 })
    }

    const supabase = createServiceSupabase()

    const { data: client } = await supabase
      .from('clients')
      .select('id, gender, diet_start_date, prep_phase, client_mode, goal_type, competition_enabled, is_active, expires_at')
      .eq('unique_code', clientId)
      .single()

    if (!client) {
      return NextResponse.json({ error: '找不到客戶' }, { status: 404 })
    }
    // 稽核 S-13：停用／過期帳號的碼不可再讀
    const denied = await denyInactiveClient(client, request)
    if (denied) return denied

    // 查最近 30 天 wellness（recovery engine 用前 3 天 vs 4-30 天計算基線）
    // 時間窗／欄位／減脂週數判斷都在 lib/recovery-input.ts（跟 /api/training-readiness 共用 → 分數一致）
    const now = new Date()
    const sinceDate = recoverySinceDate(now)

    const [wellnessRes, trainingRes, labRes] = await Promise.all([
      supabase
        .from('daily_wellness')
        .select('date, sleep_quality, energy_level, mood, stress_level, training_drive, device_recovery_score, hrv, resting_hr, wearable_sleep_score, respiratory_rate')
        .eq('client_id', client.id)
        .gte('date', sinceDate)
        .order('date'),
      supabase
        .from('training_logs')
        .select('date, training_type, rpe, duration, sets')
        .eq('client_id', client.id)
        .gte('date', sinceDate)
        .order('date'),
      supabase
        .from('lab_results')
        .select('test_name, value, unit, status')
        .eq('client_id', client.id)
        .order('date', { ascending: false })
        .limit(RECOVERY_LAB_LIMIT),
    ])

    // 減脂週數只在減脂／備賽減脂階段才算（休賽／增肌 = null，不會出現「減脂已 N 週」）
    const input = buildRecoveryInput({
      client,
      wellness: wellnessRes.data || [],
      trainingLogs: trainingRes.data || [],
      labs: labRes.data || [],
      now,
    })

    const assessment = generateRecoveryAssessment(input)

    // 合規 backstop：整包輸出（signals/reasons/recommendations…）過一遍，命中醫療紅線的字串降級
    const { value: safeAssessment, hits } = deepDegrade(assessment)
    if (hits.length > 0) {
      logger.warn('recovery-assessment 輸出命中醫療紅線，已降級', { clientId: client.id, terms: hits.map(h => h.term) })
    }

    return NextResponse.json(safeAssessment)
  } catch (error) {
    logger.error('GET /api/recovery-assessment unexpected error', error)
    return NextResponse.json({ error: '恢復評估失敗' }, { status: 500 })
  }
}
