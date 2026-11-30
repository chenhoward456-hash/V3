'use client'

import { useState } from 'react'
import { kcalOf } from '@/lib/nutrition-day-targets'
import QuickLogMeal, { type DayTotals } from './QuickLogMeal'

/**
 * 首頁「加分（可選）」外面那行：今天吃了 X / Y kcal ＋「＋ 記一餐」。
 *
 * ## 為什麼（2026-11-30 Howard 用 390 寬手機當新學員跑一天）
 * 要記早餐找不到入口——它藏在收合的「加分（可選）… 沒空就跳過」裡。
 * 這行放在「今天只有一件必做」下面，點了直接開 LogMealSheet（同計畫→飲食頁），不用展開加分區。
 * 「今天只有一件必做」的邏輯不動：體重還是唯一必做，這行只是入口。
 *
 * 記完先用伺服器回的總數更新這行，SWR 回抓到新的 intake 就以伺服器為準（同 NutritionToday 的 seenIntake 寫法）。
 */

type Intake = { protein_grams?: number | null; carbs_grams?: number | null; fat_grams?: number | null; calories?: number | null } | null | undefined

/** 熱量一律四捨五入＋千分位（1,238）。固定 en-US，不跟執行環境語系走 */
export const fmtKcal = (v: number) => Math.round(v).toLocaleString('en-US')

/** 首頁加分區營養卡收起來那行（E3：跟本元件那行同樣用千分位） */
export function formatIntakeSummary(loggedCals: number | null, targetCals: number | null): string {
  if (loggedCals == null) return '今天的飲食記過了'
  return targetCals != null
    ? `今天吃了 ${fmtKcal(loggedCals)} / ${fmtKcal(targetCals)} kcal`
    : `今天吃了 ${fmtKcal(loggedCals)} kcal`
}

const n0 = (v: number | null | undefined) => (v == null ? 0 : Number(v) || 0)
const toEaten = (t: Intake) => ({
  protein: n0(t?.protein_grams),
  carbs: n0(t?.carbs_grams),
  fat: n0(t?.fat_grams),
  calories: t?.calories != null ? n0(t.calories) : kcalOf(n0(t?.protein_grams), n0(t?.carbs_grams), n0(t?.fat_grams)),
})

export default function HomeMealEntry({ clientId, date, intake, target, simpleMode, onMutate }: {
  clientId: string
  date: string
  intake: Intake
  target: { protein: number | null; carbs: number | null; fat: number | null; calories: number | null }
  simpleMode?: boolean
  onMutate?: () => void
}) {
  const [local, setLocal] = useState<DayTotals | null>(null)
  const [seenIntake, setSeenIntake] = useState(intake)
  if (seenIntake !== intake) {
    setSeenIntake(intake)
    setLocal(null)
  }
  const eaten = toEaten(local ?? intake)
  const logged = eaten.calories > 0 || eaten.protein > 0 || eaten.carbs > 0 || eaten.fat > 0
  const kcal = fmtKcal(eaten.calories)

  // E1（2026-11-30 實測 390×844）：這行剛好在第一屏最下面，右下角浮動 AI 顧問鈕（right 16px、48px 寬）
  // 會蓋住貼右邊的「＋ 記一餐」右半、很容易點到聊天 → 按鈕放左邊、文字放右邊，
  // 卡片右邊再留 pr-14（56px）讓文字也不會跑到浮動鈕底下。
  return (
    <div data-testid="home-meal-entry" className="flex items-center gap-3 bg-white border border-slate-200 rounded-2xl pl-2 pr-14 py-2 mb-3">
      <QuickLogMeal
        clientId={clientId}
        date={date}
        eaten={eaten}
        target={target}
        simpleMode={simpleMode}
        onLogged={setLocal}
        onMutate={onMutate}
        className="shrink-0 h-11 min-h-11 px-4 rounded-xl bg-primary-600 text-white text-sm font-semibold"
      />
      <p className="flex-1 min-w-0 text-sm text-slate-600 tabular-nums truncate">
        {logged
          ? <>今天吃了 <b className="font-semibold text-slate-900">{kcal}</b>{target.calories != null ? ` / ${fmtKcal(target.calories)}` : ''} kcal</>
          : '今天還沒記吃的'}
      </p>
    </div>
  )
}
