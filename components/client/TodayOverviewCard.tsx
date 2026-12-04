'use client'

import { memo, useMemo } from 'react'
import { calcRecommendedStageWeight } from '@/lib/stage-weight'
import { compoundLiftOf } from '@/lib/training-split'
import { computeWeightTrend } from '@/lib/weight-trend'
import { getLocalDateStr } from '@/lib/date-utils'

interface CompletedItem {
  icon: string
  label: string
}

interface TrainingLog {
  date: string
  training_type: string
  duration?: number | null
  sets?: number | null
  rpe?: number | null
  compound_weight?: number | null
  compound_lift?: string | null
  compound_reps?: number | null
}

interface WellnessLog {
  date: string
  energy_level?: number | null
  sleep_quality?: number | null
  training_drive?: number | null
}

interface BodyDataPoint {
  date: string
  weight?: number | null
  body_fat?: number | null
}

interface TodayOverviewCardProps {
  overallStreak: number
  todayCompletedItems: CompletedItem[]
  isCompetition: boolean
  targetWeight: number | null
  competitionDate: string | null
  prepPhase: string | null
  gender: string | null
  latestBodyData: {
    weight?: number | null
    body_fat?: number | null
    height?: number | null
  } | null
  /** 最新一筆有體脂的 InBody（體重＋體脂同一筆）；FFM／參考上台範圍只能用這個算 */
  latestInBody?: { date: string; weight: number; body_fat: number } | null
  // New: data for daily insight
  trainingLogs?: TrainingLog[]
  wellness?: WellnessLog[]
  bodyData?: BodyDataPoint[]
}

interface DailyInsight {
  message: string
  type: 'progress' | 'warning' | 'milestone' | 'trend' | 'gap' | 'neutral'
}

const MILESTONE_DAYS = [7, 14, 21, 30, 60, 90, 180, 365]

const TYPE_LABELS: Record<string, string> = {
  push: '推', pull: '拉', legs: '腿', full_body: '全身', upper_body: '上肢',
  cardio: '有氧', chest: '胸', shoulder: '肩', arms: '手臂',
}

function generateInsight(
  trainingLogs: TrainingLog[],
  wellness: WellnessLog[],
  bodyData: BodyDataPoint[],
  overallStreak: number,
): DailyInsight | null {
  const sorted = [...trainingLogs].sort((a, b) => b.date.localeCompare(a.date))
  const activeLogs = sorted.filter(l => l.training_type !== 'rest')

  // ── Priority 1: Training progress (compound lift trending up) ──
  const typesWithCompound = activeLogs.filter(l => l.compound_weight != null && l.compound_weight > 0)
  if (typesWithCompound.length >= 3) {
    // 依「主項動作」分組，不是依 training_type。
    // 同一個分化可以排兩天（拉A 槓鈴划船 / 拉B 加重引體），照 type 分會把
    // 兩個不同動作的重量混在一起比，得出假的「連漲 3 次」。
    const liftGroups: Record<string, TrainingLog[]> = {}
    for (const l of typesWithCompound) {
      const lift = compoundLiftOf(l)
      if (!lift) continue
      if (!liftGroups[lift]) liftGroups[lift] = []
      liftGroups[lift].push(l)
    }
    for (const [lift, logs] of Object.entries(liftGroups)) {
      if (logs.length < 3) continue
      const last3 = logs.slice(0, 3) // already sorted desc
      const w = last3.map(l => l.compound_weight!)
      // Check if strictly increasing (oldest to newest)
      if (w[2] < w[1] && w[1] < w[0]) {
        const gain = w[0] - w[2]
        return {
          message: `${lift}連漲 3 次（+${gain}kg），保持這個節奏`,
          type: 'progress',
        }
      }
    }
  }

  // ── Priority 2: Recovery warning (yesterday high RPE + poor sleep/energy) ──
  if (activeLogs.length > 0 && wellness.length > 0) {
    const yesterday = activeLogs[0]
    if (yesterday.rpe != null && yesterday.rpe >= 9) {
      const sortedWellness = [...wellness].sort((a, b) => b.date.localeCompare(a.date))
      const recentW = sortedWellness[0]
      if (recentW) {
        const poorSleep = recentW.sleep_quality != null && recentW.sleep_quality <= 2
        const poorEnergy = recentW.energy_level != null && recentW.energy_level <= 2
        if (poorSleep || poorEnergy) {
          return {
            message: `上次訓練 RPE ${yesterday.rpe}${poorSleep ? '，睡眠品質偏低' : ''}${poorEnergy ? '，精力不足' : ''}。今天考慮降量`,
            type: 'warning',
          }
        }
      }
    }
  }

  // ── Priority 3: Streak milestone ──
  if (overallStreak > 0 && MILESTONE_DAYS.includes(overallStreak)) {
    const msgs: Record<number, string> = {
      7: '一週不中斷，習慣正在成形',
      14: '兩週了，身體開始適應你的節奏',
      21: '三週連續，你已經超過大部分人了',
      30: '整整一個月！這不是三分鐘熱度',
      60: '60 天連續記錄，自律已經內化了',
      90: '一整季不間斷，這就是長期主義',
      180: '半年了。你已經不是同一個人',
      365: '365 天。一整年。致敬。',
    }
    return {
      message: `連續 ${overallStreak} 天——${msgs[overallStreak]}`,
      type: 'milestone',
    }
  }

  // ── Priority 4: Body composition trend (3+ weeks direction) ──
  if (bodyData.length >= 3) {
    const sortedBody = [...bodyData]
      .filter(b => b.body_fat != null)
      .sort((a, b) => a.date.localeCompare(b.date))
    if (sortedBody.length >= 3) {
      const last3 = sortedBody.slice(-3)
      const bfValues = last3.map(b => b.body_fat!)
      // Consistently decreasing
      if (bfValues[0] > bfValues[1] && bfValues[1] > bfValues[2]) {
        const drop = (bfValues[0] - bfValues[2]).toFixed(1)
        return {
          message: `體脂連續下降中（-${drop}%），飲食和訓練正在起作用`,
          type: 'trend',
        }
      }
      // Consistently increasing (might be bad or good depending on goal)
      if (bfValues[0] < bfValues[1] && bfValues[1] < bfValues[2]) {
        const rise = (bfValues[2] - bfValues[0]).toFixed(1)
        return {
          message: `體脂連續 3 次上升（+${rise}%），留意飲食或考慮調整`,
          type: 'trend',
        }
      }
    }

    // Weight trend — 跟首頁／進度頁同一個函式（lib/weight-trend.ts：近 7 天 vs 前 7 天）。
    // 以前看「最近 4 筆」，可能跨好幾個月，會跟引擎「停滯」同時出現；資料不足就不下結論
    const wt = computeWeightTrend(bodyData, getLocalDateStr())
    if (wt.trend === 'down' && wt.delta != null && wt.prevAvg7 != null) {
      return {
        message: `體重下降中（7 天平均 ${wt.prevAvg7}→${wt.avg7}kg），確認是否符合目標`,
        type: 'trend',
      }
    }
    if (wt.trend === 'up' && wt.delta != null && wt.prevAvg7 != null) {
      return {
        message: `體重上升中（7 天平均 ${wt.prevAvg7}→${wt.avg7}kg），確認是否符合目標`,
        type: 'trend',
      }
    }
  }

  // ── Priority 5: Training gap (>5 days since a muscle group) ──
  const weightTypes = ['push', 'pull', 'legs', 'chest', 'shoulder', 'arms', 'full_body', 'upper_body']
  const trainedTypes = new Set(activeLogs.slice(0, 14).map(l => l.training_type).filter(t => weightTypes.includes(t)))
  if (trainedTypes.size > 0 && activeLogs.length >= 5) {
    for (const type of trainedTypes) {
      const lastOfType = activeLogs.find(l => l.training_type === type)
      if (lastOfType) {
        const daysAgo = Math.floor(
          (Date.now() - new Date(lastOfType.date + 'T12:00:00').getTime()) / (1000 * 60 * 60 * 24)
        )
        if (daysAgo >= 6) {
          const label = TYPE_LABELS[type] || type
          return {
            message: `${label}已經 ${daysAgo} 天沒練了，考慮排進這週`,
            type: 'gap',
          }
        }
      }
    }
  }

  // ── Fallback: streak info ──
  if (overallStreak >= 3) {
    return {
      message: `連續第 ${overallStreak} 天記錄，繼續保持`,
      type: 'neutral',
    }
  }

  return null
}

const INSIGHT_STYLES: Record<DailyInsight['type'], { bg: string; border: string; text: string }> = {
  progress: { bg: 'bg-emerald-50', border: 'border-emerald-200', text: 'text-emerald-700' },
  warning: { bg: 'bg-amber-50', border: 'border-amber-200', text: 'text-amber-700' },
  milestone: { bg: 'bg-primary-50', border: 'border-primary-200', text: 'text-primary-700' },
  trend: { bg: 'bg-primary-50', border: 'border-primary-200', text: 'text-primary-700' },
  gap: { bg: 'bg-amber-50', border: 'border-amber-200', text: 'text-amber-700' },
  neutral: { bg: 'bg-slate-50', border: 'border-slate-200', text: 'text-slate-600' },
}

function TodayOverviewCardInner({
  overallStreak,
  todayCompletedItems,
  isCompetition,
  targetWeight,
  competitionDate,
  prepPhase,
  gender,
  latestBodyData,
  latestInBody,
  trainingLogs = [],
  wellness = [],
  bodyData = [],
}: TodayOverviewCardProps) {
  const insight = useMemo(
    () => generateInsight(trainingLogs, wellness, bodyData, overallStreak),
    [trainingLogs, wellness, bodyData, overallStreak]
  )

  const insightStyle = insight ? INSIGHT_STYLES[insight.type] : null

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-5 mb-3">
      {/* Daily Insight — the aha moment */}
      {insight && insightStyle && (
        <div className={`${insightStyle.bg} ${insightStyle.border} border rounded-xl px-3.5 py-2.5 mb-3`}>
          <p className={`text-sm font-medium ${insightStyle.text}`}>
            {insight.message}
          </p>
        </div>
      )}

      <div className="flex items-center justify-between mb-2">
        <div className="flex flex-wrap gap-1.5 flex-1">
          {todayCompletedItems.length > 0 ? (
            todayCompletedItems.map(item => (
              <span key={item.label} className="inline-flex items-center gap-0.5 bg-emerald-100 text-emerald-700 rounded-full px-2 py-0.5 text-[11px] font-medium">
                {item.label} ✓
              </span>
            ))
          ) : (
            <p className="text-xs text-gray-500">今天還沒有紀錄</p>
          )}
        </div>
        {overallStreak > 0 && (
          <div className="flex items-center bg-slate-50 border border-slate-200 rounded-full px-2.5 py-0.5 ml-2 shrink-0">
            <span className="text-xs font-bold text-amber-600 tabular-nums">連續 {overallStreak} 天</span>
          </div>
        )}
      </div>

      {/* 備賽模式：FFM 推算的「參考上台範圍」（體重 vs 目標已移到備賽作戰室，這裡不重複） */}
      {isCompetition && latestInBody && (() => {
        // 體重跟體脂取同一筆 InBody（不能拿今天的體重配舊體脂，FFM 會被灌水）
        const rec = calcRecommendedStageWeight(
          latestInBody.weight,
          latestInBody.body_fat,
          gender ?? '男性',
          latestBodyData?.height
        )
        return (
          <div className="mt-2 pt-2 border-t border-slate-100 text-xs text-slate-500 flex items-center gap-1 flex-wrap">
            <span>FFM {rec.ffm} kg</span>
            <span className="text-slate-300">｜</span>
            <span>參考上台範圍</span>
            <span className="font-semibold text-slate-700 tabular-nums">{rec.recommendedLow}–{rec.recommendedHigh} kg</span>
            <span className="text-slate-400 tabular-nums">（體脂 {rec.targetBFLow}–{rec.targetBFHigh}%）</span>
            <span className="basis-full text-[11px] text-slate-400 tabular-nums">依 {Number(latestInBody.date.slice(5, 7))}/{Number(latestInBody.date.slice(8, 10))} InBody（{latestInBody.weight}kg／體脂 {latestInBody.body_fat}%）推算</span>
          </div>
        )
      })()}
    </div>
  )
}

export default memo(TodayOverviewCardInner)
