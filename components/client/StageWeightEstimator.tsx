'use client'

import { daysUntilDateTW } from '@/lib/date-utils'

interface StageWeightEstimatorProps {
  /** 量體脂那一筆 InBody 的體重（必須跟 currentBodyFat 同一筆，FFM 才算得對） */
  currentWeight: number
  currentBodyFat: number  // percentage, e.g. 8.5
  /** 那筆 InBody 的日期（YYYY-MM-DD） */
  measuredOn?: string | null
  /** 今天（最新）的體重：「還要減多少」用這個；沒給就用 currentWeight */
  todayWeight?: number | null
  targetWeight?: number | null
  targetBodyFat?: number | null
  competitionDate?: string | null
}

/** InBody 超過幾天就提醒「體重已經變了、推算僅供參考」 */
const STALE_INBODY_DAYS = 30

export default function StageWeightEstimator({ currentWeight, currentBodyFat, measuredOn, todayWeight, targetWeight, targetBodyFat, competitionDate }: StageWeightEstimatorProps) {
  const ffm = currentWeight * (1 - currentBodyFat / 100)
  const nowWeight = todayWeight ?? currentWeight
  const staleDays = measuredOn ? Math.max(0, -daysUntilDateTW(measuredOn)) : null
  const measuredLabel = measuredOn ? `${Number(measuredOn.slice(5, 7))}/${Number(measuredOn.slice(8, 10))} ` : ''

  // Estimate muscle loss during prep (1-2kg typical for natural athletes)
  const scenarios = [
    { muscleLoss: 0, label: '最佳狀況（零肌肉流失）' },
    { muscleLoss: 1.5, label: '正常範圍（流失 1.5kg）' },
    { muscleLoss: 3, label: '較多流失（流失 3kg）' },
  ]

  const bodyFatTargets = [4, 5, 6, 7]

  const daysLeft = competitionDate
    ? Math.max(0, Math.floor((new Date(competitionDate).getTime() - Date.now()) / (86400000)))
    : null

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-5 mt-3">
      <div className="flex items-start justify-between gap-2 mb-3">
        <div className="min-w-0">
          <h3 className="text-sm font-bold text-gray-900">上台體重推算</h3>
          <p className="text-[11px] text-gray-500 mt-0.5 tabular-nums">
            根據 {measuredLabel}InBody：{currentWeight}kg / 體脂 {currentBodyFat}% / 去脂體重 {ffm.toFixed(1)}kg
          </p>
          {staleDays != null && staleDays > STALE_INBODY_DAYS && (
            <p className="text-[11px] text-amber-700 mt-0.5">
              這筆 InBody 是 {staleDays} 天前量的，之後體重{todayWeight != null && Math.abs(todayWeight - currentWeight) >= 0.5 ? `已經從 ${currentWeight} 變成 ${todayWeight}kg` : '可能已經變了'}，推算只能參考；重量一次 InBody 會比較準
            </p>
          )}
        </div>
        {daysLeft != null && daysLeft > 0 && (
          <span className="shrink-0 whitespace-nowrap text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 tabular-nums">
            {daysLeft} 天
          </span>
        )}
      </div>

      {/* 主要推算表 - 使用正常範圍 (1.5kg 肌肉流失) */}
      <div className="bg-white rounded-xl p-3 mb-3">
        <p className="text-[11px] text-gray-400 mb-2">預估上台體重（假設流失 1.5kg 肌肉）</p>
        <div className="grid grid-cols-4 gap-2">
          {bodyFatTargets.map(bf => {
            const adjFFM = ffm - 1.5
            const stageWeight = adjFFM / (1 - bf / 100)
            const needToLose = nowWeight - stageWeight
            const weeklyRate = daysLeft ? (needToLose / (daysLeft / 7)) : null
            const weeklyPct = weeklyRate ? (weeklyRate / nowWeight * 100) : null
            const feasibility = weeklyPct == null ? 'unknown'
              : weeklyPct <= 0.7 ? 'safe'
              : weeklyPct <= 1.0 ? 'aggressive'
              : 'extreme'
            const colors = {
              safe: 'bg-emerald-50 border-emerald-200 text-emerald-700',
              aggressive: 'bg-amber-50 border-amber-200 text-amber-700',
              extreme: 'bg-rose-50 border-rose-200 text-rose-700',
              unknown: 'bg-slate-50 border-slate-200 text-gray-600',
            }

            return (
              <div key={bf} className={`border rounded-lg p-2 text-center ${colors[feasibility]}`}>
                <p className="text-[11px] font-medium tabular-nums">{bf}% 體脂</p>
                <p className="text-lg font-bold tabular-nums">{stageWeight.toFixed(1)}</p>
                <p className="text-[11px]">kg</p>
                {weeklyRate != null && (
                  <p className="text-[11px] mt-1 tabular-nums">
                    -{needToLose.toFixed(1)}kg
                    <br />
                    {weeklyRate.toFixed(2)}kg/週
                  </p>
                )}
              </div>
            )
          })}
        </div>
        <div className="flex justify-center gap-4 mt-2">
          <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600"><span className="inline-block w-2 h-2 rounded-full bg-emerald-500" />安全（≤0.7%/週）</span>
          <span className="inline-flex items-center gap-1 text-[11px] text-amber-600"><span className="inline-block w-2 h-2 rounded-full bg-amber-500" />積極（0.7-1%）</span>
          <span className="inline-flex items-center gap-1 text-[11px] text-rose-600"><span className="inline-block w-2 h-2 rounded-full bg-rose-500" />極限（&gt;1%）</span>
        </div>
      </div>

      {/* 目標對比 */}
      {targetWeight && targetBodyFat && (
        <div className="bg-slate-50 rounded-xl p-3">
          <p className="text-[11px] text-gray-400 mb-1">教練設定 vs 推算</p>
          <div className="grid grid-cols-2 gap-3">
            <div className="text-center">
              <p className="text-[11px] text-gray-500">教練目標</p>
              <p className="text-base font-bold text-gray-900 tabular-nums">{targetWeight}kg / {targetBodyFat}%</p>
              <p className="text-[11px] text-gray-400 tabular-nums">FFM {(targetWeight * (1 - (targetBodyFat as number) / 100)).toFixed(1)}kg</p>
            </div>
            <div className="text-center">
              <p className="text-[11px] text-gray-500">系統推算（5% 體脂）</p>
              <p className="text-base font-bold text-slate-900 tabular-nums">{((ffm - 1.5) / 0.95).toFixed(1)}kg</p>
              <p className="text-[11px] text-gray-400 tabular-nums">FFM {(ffm - 1.5).toFixed(1)}kg</p>
            </div>
          </div>
        </div>
      )}

      <p className="text-[11px] text-gray-400 mt-2 text-center">
        InBody 對低體脂選手可能偏低 1-2%。建議搭配皮脂夾或 DEXA 交叉驗證。
      </p>
    </div>
  )
}
