'use client'

import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { kcalOf } from '@/lib/nutrition-day-targets'
import FoodSearch, { type AddedFood } from './FoodSearch'

/**
 * ④ 記一餐（底部彈出）：三個數字欄＋−/+＋快速鍵，即時「這餐 X kcal · 記完還剩 Y」。
 * 送出走現有 PATCH mode:'add'（新建列會帶 compliant: null，不灌水）。
 * 「沒算克數」→ 粗估整天（沿用 NutritionLog 的 ROUGH_ESTIMATES），走 PATCH mode:'set'。
 * 「搜尋食物」（FoodSearch）：選食物＋份量（單位或克數）→ 換算的 P/C/F 加進三格；送出仍是三格總數，PATCH 欄位不變。
 * 「最近記過」本輪不做（沒有每餐明細資料，等 meal_entries migration 套用）。
 */

export const ROUGH_ESTIMATES: { key: string; label: string; multiplier: number }[] = [
  { key: 'under', label: '少吃一點', multiplier: 0.85 },
  { key: 'ok', label: '差不多照計畫', multiplier: 1.0 },
  { key: 'over', label: '小超', multiplier: 1.15 },
  { key: 'way_over', label: '大超', multiplier: 1.35 },
]

type Macro = 'protein' | 'carbs' | 'fat'

interface LogMealSheetProps {
  onClose: () => void
  /** 這天已吃 */
  eaten: { protein: number; carbs: number; fat: number; calories: number }
  /** 這天目標（null＝沒設定） */
  target: { protein: number | null; carbs: number | null; fat: number | null; calories: number | null }
  /** 記一餐：PATCH add */
  onSubmitMeal: (meal: { protein: number; carbs: number; fat: number; calories: number }) => Promise<boolean>
  /** 粗估整天：PATCH set（目標 × multiplier） */
  onSubmitRough: (multiplier: number) => Promise<boolean>
  simpleMode?: boolean
  /** 自訂食物 localStorage 分學員存（v3:customFoods:<clientId>） */
  clientId?: string
}

const ROWS: { key: Macro; label: string; quick: [number, number]; step: number }[] = [
  { key: 'protein', label: '蛋白質', quick: [10, 25], step: 5 },
  { key: 'carbs', label: '碳水', quick: [10, 25], step: 5 },
  { key: 'fat', label: '脂肪', quick: [5, 10], step: 2 },
]

const r1 = (n: number) => Math.round(n * 10) / 10

/** 「白飯 1 碗（160g）」／「雞胸肉 120g」／「蛋白棒 1 份」 */
const addedLabel = (a: AddedFood) =>
  a.portion ? `${a.name} ${a.portion}${a.grams != null ? `（${a.grams}g）` : ''}` : `${a.name} ${a.grams ?? 0}g`

export default function LogMealSheet({ onClose, eaten, target, onSubmitMeal, onSubmitRough, simpleMode, clientId }: LogMealSheetProps) {
  const [vals, setVals] = useState<Record<Macro, string>>({ protein: '', carbs: '', fat: '' })
  const [mode, setMode] = useState<'meal' | 'rough'>('meal')
  const [saving, setSaving] = useState(false)
  const [added, setAdded] = useState<AddedFood[]>([])
  const addedSeq = useRef(0)
  const firstRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    // 打開就把游標放在第一格，手機直接跳數字鍵盤
    const t = window.setTimeout(() => firstRef.current?.focus(), 50)
    return () => {
      document.body.style.overflow = prev
      window.removeEventListener('keydown', onKey)
      window.clearTimeout(t)
    }
  }, [onClose])

  const n = (k: Macro) => {
    const v = parseFloat(vals[k])
    return Number.isFinite(v) && v > 0 ? v : 0
  }
  const set = (k: Macro, v: number) => setVals(prev => ({ ...prev, [k]: v <= 0 ? '' : String(r1(v)) }))
  // 食物庫：加入＝三格各加上換算後的克數；移除＝扣回去（不低於 0）
  const shiftVals = (d: { protein: number; carbs: number; fat: number }, sign: 1 | -1) =>
    setVals(prev => {
      const next = { ...prev }
      for (const k of ['protein', 'carbs', 'fat'] as Macro[]) {
        const cur = parseFloat(prev[k])
        const v = (Number.isFinite(cur) && cur > 0 ? cur : 0) + sign * d[k]
        next[k] = v <= 0.05 ? '' : String(r1(v))
      }
      return next
    })
  const addFood = (item: Omit<AddedFood, 'key'>) => {
    addedSeq.current += 1
    setAdded(prev => [...prev, { ...item, key: `f${addedSeq.current}` }])
    shiftVals(item, 1)
  }
  const removeFood = (key: string) => {
    const item = added.find(a => a.key === key)
    if (!item) return
    setAdded(prev => prev.filter(a => a.key !== key))
    shiftVals(item, -1)
  }
  const meal = { protein: n('protein'), carbs: n('carbs'), fat: n('fat') }
  const mealKcal = kcalOf(meal.protein, meal.carbs, meal.fat)
  const hasMeal = mealKcal > 0
  const remainingBefore = target.calories != null ? target.calories - eaten.calories : null
  const remainingAfter = remainingBefore != null ? remainingBefore - mealKcal : null
  const gap = (k: Macro) => {
    const t = target[k]
    return t == null ? null : Math.round(t - eaten[k])
  }
  const gapAfter = (k: Macro) => {
    const g = gap(k)
    return g == null ? null : Math.round(g - meal[k])
  }

  const submit = async () => {
    if (!hasMeal || saving) return
    setSaving(true)
    const ok = await onSubmitMeal({ protein: r1(meal.protein), carbs: r1(meal.carbs), fat: r1(meal.fat), calories: mealKcal })
    setSaving(false)
    if (ok) onClose()
  }

  const submitRough = async (multiplier: number) => {
    if (saving) return
    setSaving(true)
    const ok = await onSubmitRough(multiplier)
    setSaving(false)
    if (ok) onClose()
  }

  const barTotal = Math.max(target.calories ?? 0, eaten.calories + mealKcal, 1)
  const pct = (v: number) => `${Math.max(0, Math.min(100, (v / barTotal) * 100))}%`
  const rows = ROWS

  if (typeof document === 'undefined') return null
  return createPortal(
    <div className="fixed inset-0 z-[70]" role="dialog" aria-modal="true" aria-label="記一餐">
      <button type="button" aria-label="關閉" onClick={onClose} className="absolute inset-0 bg-ink-900/55" />
      <div
        className="absolute left-0 right-0 bottom-0 bg-white rounded-t-[22px] px-4 pt-2 max-h-[92vh] overflow-y-auto"
        style={{ paddingBottom: 'calc(env(safe-area-inset-bottom) + 24px)' }}
      >
        <div className="max-w-xl mx-auto">
          <div className="w-[38px] h-[5px] rounded bg-slate-300 mx-auto mb-3" aria-hidden="true" />
          <div className="flex justify-between items-center mb-3">
            <h2 className="text-xl font-bold text-slate-900">{mode === 'meal' ? '記一餐' : '大概吃了多少？'}</h2>
            <button type="button" onClick={onClose} className="text-[15px] font-medium text-primary-600 min-h-[44px] px-1">取消</button>
          </div>

          {mode === 'meal' ? (
            <>
              <FoodSearch onAdd={addFood} clientId={clientId} />
              {added.length > 0 && (
                <ul aria-label="這餐已加的食物" className="mb-1 flex flex-wrap gap-1.5">
                  {added.map(a => (
                    <li key={a.key} className="inline-flex items-center gap-1 pl-2.5 rounded-lg bg-page text-[13px] text-slate-700 tabular-nums max-w-full">
                      <span className="truncate">{addedLabel(a)}</span>
                      <button
                        type="button"
                        onClick={() => removeFood(a.key)}
                        aria-label={`移除 ${a.name}`}
                        className="w-9 h-9 inline-flex items-center justify-center text-text-3 shrink-0"
                      >
                        <X size={14} aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {rows.map((row, i) => {
                const g = gap(row.key)
                return (
                  <div key={row.key} className={`flex items-center gap-2 py-3 ${i < rows.length - 1 ? 'border-b border-slate-100' : ''}`}>
                    <label htmlFor={`meal-${row.key}`} className="w-[64px] shrink-0 font-semibold text-slate-900 leading-tight">
                      {row.label}
                      {g != null && (
                        <small className="block text-xs font-normal text-text-3 tabular-nums">{g > 0 ? `還差 ${g}g` : `已超 ${-g}g`}</small>
                      )}
                    </label>
                    <button type="button" aria-label={`${row.label}減 ${row.step}`} onClick={() => set(row.key, n(row.key) - row.step)} className="w-10 h-11 rounded-[10px] bg-page text-xl font-semibold text-primary-600 shrink-0">−</button>
                    <div className="flex-1 min-w-0 relative">
                      <input
                        id={`meal-${row.key}`}
                        ref={i === 0 ? firstRef : undefined}
                        type="text"
                        inputMode="decimal"
                        enterKeyHint={i < rows.length - 1 ? 'next' : 'done'}
                        placeholder="0"
                        value={vals[row.key]}
                        onChange={e => setVals(prev => ({ ...prev, [row.key]: e.target.value.replace(/[^\d.]/g, '') }))}
                        className="w-full h-12 rounded-xl border border-slate-200 text-center text-[22px] font-bold tabular-nums text-slate-900 placeholder:text-text-3 focus:outline-none focus:border-2 focus:border-primary-600 pr-6"
                      />
                      <span className="absolute right-3 top-1/2 -translate-y-1/2 text-sm text-text-3 pointer-events-none">g</span>
                    </div>
                    <button type="button" aria-label={`${row.label}加 ${row.step}`} onClick={() => set(row.key, n(row.key) + row.step)} className="w-10 h-11 rounded-[10px] bg-page text-xl font-semibold text-primary-600 shrink-0">＋</button>
                    <div className="flex gap-1 shrink-0">
                      {row.quick.map(q => (
                        <button key={q} type="button" onClick={() => set(row.key, n(row.key) + q)} className="h-11 px-2 rounded-lg bg-primary-50 text-primary-700 text-[13px] font-semibold tabular-nums">+{q}</button>
                      ))}
                    </div>
                  </div>
                )
              })}

              <div className="my-3.5 bg-page rounded-[14px] px-3.5 py-3" aria-live="polite">
                <div className="flex justify-between text-sm text-slate-600 tabular-nums">
                  <span>這餐 <b className="text-lg font-extrabold text-slate-900">{mealKcal.toLocaleString()}</b> kcal</span>
                  {remainingAfter != null && (
                    remainingAfter >= 0
                      ? <span>記完還剩 <b className="text-lg font-extrabold text-slate-900">{remainingAfter.toLocaleString()}</b> kcal</span>
                      : <span className="text-bad">記完超過 <b className="text-lg font-extrabold">{(-remainingAfter).toLocaleString()}</b> kcal</span>
                  )}
                </div>
                {target.calories != null && (
                  <>
                    <div className="h-2 rounded bg-macro-track my-2.5 flex overflow-hidden" aria-hidden="true">
                      <i className="block h-full bg-[#AEBBC6]" style={{ width: pct(eaten.calories) }} />
                      <i className="block h-full bg-primary-600" style={{ width: pct(mealKcal) }} />
                    </div>
                    <div className="flex gap-3 text-[13px] text-text-3 tabular-nums mb-1">
                      <span>■ 之前 {Math.round(eaten.calories).toLocaleString()}</span>
                      <span className="text-primary-600">■ 這餐 {mealKcal.toLocaleString()}</span>
                      {remainingAfter != null && remainingAfter > 0 && <span>□ 剩 {remainingAfter.toLocaleString()}</span>}
                    </div>
                  </>
                )}
                {!simpleMode && (gapAfter('protein') != null || gapAfter('carbs') != null || gapAfter('fat') != null) && (
                  <p className="text-[13px] text-text-3 tabular-nums">
                    記完還差：
                    {(['protein', 'carbs', 'fat'] as Macro[])
                      .filter(k => gapAfter(k) != null)
                      .map(k => `${k === 'protein' ? '蛋白' : k === 'carbs' ? '碳水' : '脂肪'} ${Math.max(0, gapAfter(k)!)}g`)
                      .join(' · ')}
                  </p>
                )}
              </div>

              <button
                type="button"
                onClick={submit}
                disabled={!hasMeal || saving}
                className="w-full h-[52px] rounded-xl bg-primary-600 text-white text-base font-semibold disabled:opacity-50"
              >
                {saving ? '記錄中…' : '記下這餐'}
              </button>
              {target.calories != null && (
                <p className="text-center text-sm text-text-3 mt-3">
                  沒算克數？
                  <button type="button" onClick={() => setMode('rough')} className="font-semibold text-primary-600 min-h-[44px]">用「少一點／差不多／小超／大超」估</button>
                </p>
              )}
              <p className="text-center text-xs text-text-3 mt-2">營養資料來源：衛生福利部食品藥物管理署</p>
            </>
          ) : (
            <>
              <p className="text-sm text-slate-600 mb-3">選一個，這天的總數會直接設成「目標 × 比例」（會蓋掉這天已記的數字）。</p>
              <div className="grid grid-cols-2 gap-2">
                {ROUGH_ESTIMATES.map(est => (
                  <button
                    key={est.key}
                    type="button"
                    disabled={saving}
                    onClick={() => submitRough(est.multiplier)}
                    className="min-h-[56px] rounded-xl bg-white border border-slate-200 text-[15px] font-semibold text-slate-800 disabled:opacity-50"
                  >
                    {est.label}
                    <span className="block text-xs font-normal text-text-3 tabular-nums">
                      約 {target.calories != null ? Math.round(target.calories * est.multiplier).toLocaleString() : '—'} kcal
                    </span>
                  </button>
                ))}
              </div>
              <button type="button" onClick={() => setMode('meal')} className="w-full mt-3 min-h-[44px] text-sm font-semibold text-primary-600">回到輸入克數</button>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body
  )
}
