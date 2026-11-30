'use client'

import { useState } from 'react'
import dynamic from 'next/dynamic'
import { useToast } from '@/components/ui/Toast'
import { taipeiIso } from '@/lib/meal-items'
import type { MealSubmit } from './LogMealSheet'

// 首頁首屏不用載整個記一餐（搜尋、常用餐）：按了才抓
const LogMealSheet = dynamic(() => import('./LogMealSheet'), { ssr: false })
const fmtKcal = (n: number) => Math.round(n).toLocaleString()

/**
 * 首頁的「＋ 記一餐」：開跟計畫→飲食頁同一個 LogMealSheet（搜尋食物、常用餐、POST /api/meal-entries）。
 *
 * ## 為什麼（2026-11-30 Howard 用 390 寬手機當新學員跑一天）
 * 首頁「今日營養攝取」卡的「＋ 記一餐」原本是三格數字＋PATCH add：只加總數、不進「今天記了」，
 * 到飲食頁變成一坨「其他（未逐筆記錄）」。而且入口藏在收合的「加分（可選）」裡，要記早餐找不到。
 * 現在首頁兩個入口（加分區外面那行、營養卡裡那顆）都走這支，跟飲食頁寫法一樣。
 *
 * 記完：onLogged(伺服器回的當天總數) 讓卡片立刻更新，再 onMutate() 讓 SWR 回抓（同 NutritionToday）。
 */

export type DayTotals = { protein_grams: number | null; carbs_grams: number | null; fat_grams: number | null; calories: number | null }

/** POST /api/meal-entries；改了時間就帶那天（台北）的 eatenAt。失敗 throw */
export async function postMeal(clientId: string, date: string, m: MealSubmit) {
  const eatenAt = m.eatenTime ? taipeiIso(date, m.eatenTime) : null
  const res = await fetch('/api/meal-entries', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId, date, items: m.items, source: m.source, ...(eatenAt ? { eatenAt } : {}) }),
  })
  if (!res.ok) throw new Error('meal post failed')
  const json = await res.json().catch(() => null)
  return json?.data as { entries?: unknown[]; totals?: DayTotals | null } | undefined
}

interface QuickLogMealProps {
  clientId: string
  date: string
  eaten: { protein: number; carbs: number; fat: number; calories: number }
  target: { protein: number | null; carbs: number | null; fat: number | null; calories: number | null }
  simpleMode?: boolean
  /** 記好了：伺服器回的當天總數（沒回就自己加），給卡片樂觀更新 */
  onLogged?: (totals: DayTotals) => void
  onMutate?: () => void
  className?: string
  label?: string
}

export default function QuickLogMeal({ clientId, date, eaten, target, simpleMode, onLogged, onMutate, className, label = '＋ 記一餐' }: QuickLogMealProps) {
  const { showToast } = useToast()
  const [open, setOpen] = useState(false)

  const submitMeal = async (m: MealSubmit) => {
    try {
      const d = await postMeal(clientId, date, m)
      onLogged?.(d?.totals ?? {
        protein_grams: eaten.protein + m.protein,
        carbs_grams: eaten.carbs + m.carbs,
        fat_grams: eaten.fat + m.fat,
        calories: eaten.calories + m.calories,
      })
      onMutate?.()
      showToast(`記好了：這餐 ${fmtKcal(m.calories)} kcal`, 'success')
      return true
    } catch {
      showToast('沒存進去，檢查一下網路再試一次', 'error')
      return false
    }
  }

  // 粗估整天：同 NutritionToday（目標 × 比例，PATCH set）
  const submitRough = async (mult: number) => {
    const p = Math.round((target.protein ?? 0) * mult)
    const c = Math.round((target.carbs ?? 0) * mult)
    const f = Math.round((target.fat ?? 0) * mult)
    const kcal = Math.round(p * 4 + c * 4 + f * 9)
    try {
      const res = await fetch('/api/nutrition-logs', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId, date, mode: 'set', protein_grams: p, carbs_grams: c, fat_grams: f, calories: kcal }),
      })
      if (!res.ok) throw new Error('patch failed')
      onLogged?.({ protein_grams: p, carbs_grams: c, fat_grams: f, calories: kcal })
      onMutate?.()
      showToast(`已用目標 ${Math.round(mult * 100)}% 估今天的量`, 'success')
      return true
    } catch {
      showToast('沒存進去，檢查一下網路再試一次', 'error')
      return false
    }
  }

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={className}>{label}</button>
      {open && (
        <LogMealSheet
          onClose={() => setOpen(false)}
          eaten={eaten}
          target={target}
          onSubmitMeal={submitMeal}
          onSubmitRough={submitRough}
          simpleMode={simpleMode}
          clientId={clientId}
        />
      )}
    </>
  )
}
