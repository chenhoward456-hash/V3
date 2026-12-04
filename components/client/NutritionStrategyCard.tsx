'use client'

import { useState } from 'react'
import Link from 'next/link'
import { ChevronDown, Lock } from 'lucide-react'

interface NutritionStrategyCardProps {
  client: {
    goal_type: string | null
    calories_target: number | null
    protein_target: number | null
    carbs_target: number | null
    fat_target: number | null
    carbs_training_day: number | null
    carbs_rest_day: number | null
    gene_depression_risk: string | null  // LL/SL/SS
    subscription_tier: string
  }
  labMacroModifiers?: Array<{ nutrient: string; direction: string; reason: string; percentage?: number }> | null
  weeklyAdjustmentCount?: number
  /**
   * 今天的熱量目標（＝上面飲食主卡「目標 X」，碳循環／Peak Week 已套用）。
   * 跟 calories_target 不一樣時，這行改寫成「每日基準 X（訓練日碳水較高，今天目標 Y）」，
   * 不然學員看到上面 2,525、下面 2370 會以為是錯的（2026-11-30）。
   */
  todayCalories?: number | null
  isTrainingDay?: boolean
  /** Peak Week 當日計畫（理由改講 Peak Week） */
  isPeak?: boolean
  /** 教練鎖定（coach_macro_override 存在，或 auto_adjust_enabled 關）：不能寫「系統已自動調整」 */
  coachLocked?: boolean
}

/** 「每日熱量目標」那一行：今天目標跟基準不同就講清楚為什麼 */
export function caloriesLine(
  base: number, todayCalories: number | null | undefined, isTrainingDay: boolean | undefined, protein: number | null, isPeak = false,
): string {
  const p = protein ? `（蛋白質 ${protein}g）` : ''
  if (todayCalories == null || Math.round(todayCalories) === Math.round(base)) return `每日熱量目標 ${base} kcal${p}`
  const why = isPeak ? '照 Peak Week 當日計畫' : isTrainingDay ? '訓練日碳水較高' : '休息日碳水較低'
  return `每日基準 ${base} kcal（${why}，今天目標 ${Math.round(todayCalories).toLocaleString()}）${protein ? ` · 蛋白質 ${protein}g` : ''}`
}

const GOAL_LABELS: Record<string, string> = {
  cut: '減脂',
  bulk: '增肌',
  recomp: '重組',
  maintain: '維持',
}

export default function NutritionStrategyCard({
  client,
  labMacroModifiers,
  weeklyAdjustmentCount = 0,
  todayCalories,
  isTrainingDay,
  isPeak,
  coachLocked = false,
}: NutritionStrategyCardProps) {
  const [showDetails, setShowDetails] = useState(false)

  const goalLabel = client.goal_type ? (GOAL_LABELS[client.goal_type] || client.goal_type) : null
  const hasCarbCycling = !!(client.carbs_training_day && client.carbs_rest_day)
  const isFree = client.subscription_tier === 'free'
  const hasGeneProtection = client.gene_depression_risk === 'SL' || client.gene_depression_risk === 'SS'
  const hasLabModifiers = labMacroModifiers && labMacroModifiers.length > 0

  // Build the mode description
  const modeDescription = goalLabel
    ? `${goalLabel}${hasCarbCycling && !isFree ? ' — 碳循環' : ''}`
    : null

  // Don't render if there's no goal or no targets at all
  if (!goalLabel && !client.calories_target) return null

  // ─── Free user: simplified version ───
  if (isFree) {
    return (
      <div className="bg-white border border-slate-200 rounded-2xl p-4 mb-3">
        <h3 className="text-sm font-bold text-gray-900 mb-2.5">你的飲食策略</h3>

        {modeDescription && (
          <p className="text-xs text-gray-600 mb-2">
            目前模式：<span className="font-semibold text-slate-900">{modeDescription}</span>
          </p>
        )}

        <div className="space-y-1.5 mb-3">
          <div className="flex items-start gap-1.5">
            <span className="text-text-3 text-xs shrink-0 mt-0.5">&#10003;</span>
            <span className="text-xs text-gray-600">系統已計算你的 TDEE 和巨量營養素</span>
          </div>
        </div>

        {/* Locked features section */}
        <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 mb-3">
          <div className="flex items-start gap-2">
            <Lock size={14} className="text-text-3 shrink-0 mt-0.5" />
            <div>
              <p className="text-xs text-gray-500 leading-relaxed">
                碳循環自動排程、血檢飲食調整、基因保護機制 — 升級自主管理方案解鎖
              </p>
            </div>
          </div>
        </div>

        <Link
          href="/upgrade?from=free&feature=nutrition_strategy"
          className="block text-center bg-primary-600 text-white text-xs font-semibold py-2 rounded-xl hover:bg-primary-700 transition-colors"
        >
          升級自主管理版 — NT$499/月
        </Link>
      </div>
    )
  }

  // ─── Coached / Self-managed user: full version ───
  const strategies: { key: string; text: string }[] = []

  if (hasCarbCycling) {
    strategies.push({
      key: 'carb-cycling',
      text: `訓練日碳水 ${client.carbs_training_day}g ｜ 休息日碳水 ${client.carbs_rest_day}g`,
    })
  }

  if (client.calories_target) {
    strategies.push({ key: 'calories', text: caloriesLine(client.calories_target, todayCalories, isTrainingDay, client.protein_target, isPeak) })
  }

  if (weeklyAdjustmentCount > 0) {
    strategies.push({
      key: 'tdee',
      text: coachLocked
        ? `每天消耗熱量（TDEE）系統估算過 ${weeklyAdjustmentCount} 次（目前教練手動設定，不自動套用）`
        : `每天消耗熱量（TDEE）已自動校正 ${weeklyAdjustmentCount} 次`,
    })
  }

  if (hasGeneProtection) {
    strategies.push({
      key: 'gene',
      text: `休息日碳水不壓太低（你的血清素相關基因屬 ${client.gene_depression_risk} 型，碳水太低容易情緒差）`,
    })
  }

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-4 mb-3">
      {/* Header */}
      <h3 className="text-sm font-bold text-gray-900 mb-2.5">你的飲食策略</h3>

      {/* Current mode */}
      {modeDescription && (
        <p className="text-xs text-gray-600 mb-2.5">
          目前模式：<span className="font-semibold text-slate-900">{modeDescription}</span>
        </p>
      )}

      {/* Active strategies */}
      {strategies.length > 0 && (
        <div className="space-y-1.5 mb-2">
          {strategies.map((s) => (
            <div key={s.key} className="flex items-start gap-1.5">
              <span className="text-text-3 text-xs shrink-0 mt-0.5">&#10003;</span>
              <span className="text-xs text-gray-700">{s.text}</span>
            </div>
          ))}
        </div>
      )}

      {/* Lab-based modifiers */}
      {hasLabModifiers && (
        <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 mt-2.5">
          <p className="text-xs font-semibold text-slate-900 mb-1.5">根據你的血檢：</p>
          <div className="space-y-1">
            {labMacroModifiers!.map((mod, i) => (
              <p key={i} className="text-xs text-slate-600 leading-relaxed">
                {mod.reason}
              </p>
            ))}
          </div>
        </div>
      )}

      {/* Collapsible details */}
      <button
        onClick={() => setShowDetails(!showDetails)}
        className="flex items-center justify-center gap-1.5 w-full mt-3 py-1.5 text-xs text-slate-600 hover:text-slate-900 transition-colors"
      >
        <span>{showDetails ? '收合分析依據' : '查看完整分析依據'}</span>
        <ChevronDown size={12} className={`transition-transform ${showDetails ? 'rotate-180' : ''}`} />
      </button>

      {showDetails && (
        <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 mt-1.5 space-y-2">
          <div className="space-y-1.5 text-xs text-gray-600 leading-relaxed">
            {client.goal_type && (
              <p>
                <span className="font-medium text-gray-700">目標：</span>
                {goalLabel}
                {client.goal_type === 'cut' && ' — 透過熱量赤字逐步降低體脂'}
                {client.goal_type === 'bulk' && ' — 透過熱量盈餘搭配訓練增加肌肉量'}
                {client.goal_type === 'recomp' && ' — 微赤字搭配高蛋白進行身體重組'}
                {client.goal_type === 'maintain' && ' — 維持目前體重與體態'}
              </p>
            )}
            {hasCarbCycling && (
              <p>
                <span className="font-medium text-gray-700">碳循環：</span>
                訓練日提供較多碳水以支持運動表現和恢復；{client.goal_type === 'cut'
                  ? '休息日降低碳水以增加脂肪氧化。'
                  : '休息日活動量低，碳水少一點，避免多出來的熱量變成脂肪。'}
              </p>
            )}
            {client.calories_target && client.protein_target && (
              <p>
                <span className="font-medium text-gray-700">蛋白質策略：</span>
                每日 {client.protein_target}g 蛋白質，確保肌肉合成與恢復所需。
              </p>
            )}
            {hasGeneProtection && (
              <p>
                <span className="font-medium text-gray-700">基因保護：</span>
                你的血清素轉運基因（5-HTTLPR）是 {client.gene_depression_risk} 型，所以休息日碳水下限設得比較高，幫助大腦合成血清素（跟情緒、睡眠有關）。
              </p>
            )}
            {weeklyAdjustmentCount > 0 && (
              <p>
                <span className="font-medium text-gray-700">TDEE 校正：</span>
                {coachLocked
                  ? `系統根據你的體重趨勢和飲食記錄估算過 ${weeklyAdjustmentCount} 次每天消耗熱量；目前熱量由教練手動設定，估算只當參考、不會自己改你的目標。`
                  : `根據你過去的體重趨勢和飲食記錄，系統已自動校正 ${weeklyAdjustmentCount} 次，讓熱量目標更貼近你的實際代謝率。`}
              </p>
            )}
            {hasLabModifiers && (
              <p>
                <span className="font-medium text-gray-700">血檢調整：</span>
                {coachLocked
                  ? '系統根據你的血液檢測結果算出建議調整；目前熱量由教練手動設定，建議只給教練參考。'
                  : '根據你的血液檢測結果，系統已自動調整部分巨量營養素比例。'}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
