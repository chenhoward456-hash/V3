/**
 * 恢復評估的「輸入組裝」——/api/recovery-assessment 與 /api/training-readiness 共用。
 *
 * 2026-12 走查：同一天健康頁 62 分、計畫頁 71 分，因為兩支 API 各自組輸入
 *（readiness 只拿 7 天感受、沒有減脂週數；assessment 拿 30 天＋減脂週數）。
 * 現在兩邊都用這裡的 buildRecoveryInput，吃同樣的時間窗、同樣的欄位，
 * 再丟進 recovery-engine 的 generateRecoveryAssessment → 分數只有一個。
 *
 * 純函式（不碰 DB），日期用參數傳進來方便測試。
 */

import { calculateLabStatus } from '@/utils/labStatus'
import { isCompetitionMode } from './client-mode'
import type { RecoveryInput } from './recovery-engine'

/** 恢復評估的資料窗（天） */
export const RECOVERY_WINDOW_DAYS = 30
/** 血檢取最近幾筆 */
export const RECOVERY_LAB_LIMIT = 30

/**
 * 目前是否在「減脂」階段——減脂週數（代謝適應訊號）只在這時候才算。
 * - 備賽／競技模式（bodybuilding/athletic）且有 prep_phase：看 prep_phase
 *   （cut 減脂期、peak_week、preparation 備戰降體重 = 減脂；off_season/bulk/recovery/rebound… = 不是）
 * - 其他：看 goal_type === 'cut'
 */
export function isFatLossPhase(client: {
  client_mode?: string | null
  prep_phase?: string | null
  goal_type?: string | null
}): boolean {
  if (isCompetitionMode(client.client_mode) && client.prep_phase) {
    return client.prep_phase === 'cut' || client.prep_phase === 'peak_week' || client.prep_phase === 'preparation'
  }
  return client.goal_type === 'cut'
}

/** 減脂週數：不在減脂階段 → null（休賽／增肌不顯示「減脂已 N 週」） */
export function dietDurationWeeksFor(
  client: { diet_start_date?: string | null; client_mode?: string | null; prep_phase?: string | null; goal_type?: string | null },
  now: Date = new Date(),
): number | null {
  if (!client.diet_start_date || !isFatLossPhase(client)) return null
  const start = new Date(client.diet_start_date)
  if (Number.isNaN(start.getTime())) return null
  return Math.max(0, Math.floor((now.getTime() - start.getTime()) / (7 * 24 * 60 * 60 * 1000)))
}

export interface RecoveryClientRow {
  gender?: string | null
  diet_start_date?: string | null
  prep_phase?: string | null
  client_mode?: string | null
  goal_type?: string | null
}

export interface RecoveryWellnessRow {
  date: string
  sleep_quality?: number | null
  energy_level?: number | null
  mood?: number | null
  stress_level?: number | null
  training_drive?: number | null
  device_recovery_score?: number | null
  hrv?: number | null
  resting_hr?: number | null
  wearable_sleep_score?: number | null
  respiratory_rate?: number | null
}

export interface RecoveryTrainingRow {
  date: string
  training_type?: string | null
  rpe?: number | null
  duration?: number | null
  sets?: number | null
}

export interface RecoveryLabRow {
  test_name: string
  value: number | string | null
  unit?: string | null
  status?: string | null
}

/** 資料窗起點（YYYY-MM-DD，跟 /api/recovery-assessment 原本的算法一致：now − 30 天，UTC 日期） */
export function recoverySinceDate(now: Date = new Date()): string {
  const d = new Date(now.getTime())
  d.setDate(d.getDate() - RECOVERY_WINDOW_DAYS)
  return d.toISOString().split('T')[0]
}

export function buildRecoveryInput(args: {
  client: RecoveryClientRow
  wellness: RecoveryWellnessRow[]
  trainingLogs: RecoveryTrainingRow[]
  /** 依日期新→舊排序 */
  labs: RecoveryLabRow[]
  now?: Date
}): RecoveryInput {
  const now = args.now ?? new Date()
  const since = recoverySinceDate(now)
  const g = args.client.gender === '女性' ? '女性' : args.client.gender === '男性' ? '男性' : undefined

  return {
    wellness: args.wellness
      .filter(w => w.date >= since)
      .sort((a, b) => a.date.localeCompare(b.date))
      .map(w => ({
        date: w.date,
        sleep_quality: w.sleep_quality,
        energy_level: w.energy_level,
        mood: w.mood,
        stress: w.stress_level,
        training_drive: w.training_drive,
        device_recovery_score: w.device_recovery_score,
        hrv: w.hrv,
        resting_hr: w.resting_hr,
        wearable_sleep_score: w.wearable_sleep_score,
        respiratory_rate: w.respiratory_rate,
      })),
    trainingLogs: args.trainingLogs
      .filter(t => t.date >= since)
      .sort((a, b) => a.date.localeCompare(b.date))
      .map(t => ({
        date: t.date,
        training_type: t.training_type,
        rpe: t.rpe,
        duration: t.duration,
        sets: t.sets,
      })),
    labResults: args.labs.slice(0, RECOVERY_LAB_LIMIT).map(l => ({
      test_name: l.test_name,
      value: l.value as number | null,
      unit: l.unit ?? undefined,
      // 紅線 4／稽核 E11：用 calculateLabStatus 重算，不讀 DB status
      status: (l.value != null && Number.isFinite(Number(l.value))
        ? calculateLabStatus(String(l.test_name), Number(l.value), g)
        : 'normal') as 'normal' | 'attention' | 'alert',
    })),
    dietDurationWeeks: dietDurationWeeksFor(args.client, now),
    prepPhase: (args.client.prep_phase ?? null) as RecoveryInput['prepPhase'],
  }
}
