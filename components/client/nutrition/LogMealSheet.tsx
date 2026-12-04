'use client'

import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { kcalOf } from '@/lib/nutrition-day-targets'
import FoodSearch, { type AddedFood, type FoodEditRequest, type FoodEditState } from './FoodSearch'

/**
 * ④ 記一餐（底部彈出）：三個數字欄＋−/+＋快速鍵，即時「這餐 X kcal · 記完還剩 Y」。
 * 送出走 POST /api/meal-entries（每樣食物一列明細＋伺服器把合計加進當天總數）：
 *   - 已加的食物各一列；
 *   - 沒選食物、只打三格＝一列「手動輸入」；
 *   - 三格被手動改大、跟食物合計不同 → 多一列「手動調整」補差；
 *   - 三格比食物合計「小」→ 不送（差額不能是負的），提示並給「改回食物合計」。
 *   所以送出的品項合計＝畫面「這餐」的 P/C/F。
 * 「沒算克數」→ 粗估整天（沿用 NutritionLog 的 ROUGH_ESTIMATES），仍走 PATCH mode:'set'。
 * 「常用」chip（saved_meals）：點一下把那餐的品項帶進這餐（可再改），長按或「管理」可刪。
 * 已加的品項 chip：點本體＝用原本的單位／數量重新打開選份量卡改，「加入這餐」取代那一項；× 刪除。
 * 打開時不 autofocus 任何數字欄（手機鍵盤會蓋住搜尋框和常用餐，2026-11-30）。
 * 底部「時間：現在 · 改」：改了就帶 eatenTime（HH:MM，父層換成那天的時間），伺服器同一天才採用。
 * kcal 一律四捨五入到整數＋千分位（上面主卡也是整數，兩邊才對得起來）。
 */

export const ROUGH_ESTIMATES: { key: string; label: string; multiplier: number }[] = [
  { key: 'under', label: '少吃一點', multiplier: 0.85 },
  { key: 'ok', label: '差不多照計畫', multiplier: 1.0 },
  { key: 'over', label: '小超', multiplier: 1.15 },
  { key: 'way_over', label: '大超', multiplier: 1.35 },
]

type Macro = 'protein' | 'carbs' | 'fat'

/** 送給 POST /api/meal-entries 的一列（kcal 不送：伺服器用 P×4+C×4+F×9，跟畫面同公式） */
export interface MealItemPayload {
  name: string
  grams: number | null
  protein_g: number
  carb_g: number
  fat_g: number
}

export interface MealSubmit {
  items: MealItemPayload[]
  source: 'manual' | 'search' | 'saved'
  /** 畫面上「這餐」的數字（＝items 合計） */
  protein: number
  carbs: number
  fat: number
  calories: number
  /** 學員改了時間才有（HH:MM，台北）；沒有＝現在 */
  eatenTime?: string
}

export interface SavedMeal {
  id: string
  name: string
  items: { name: string; grams: number | null; protein_g: number; carb_g: number; fat_g: number; kcal?: number | null }[]
}

interface LogMealSheetProps {
  onClose: () => void
  /** 這天已吃 */
  eaten: { protein: number; carbs: number; fat: number; calories: number }
  /** 這天目標（null＝沒設定） */
  target: { protein: number | null; carbs: number | null; fat: number | null; calories: number | null }
  /** 記一餐：POST /api/meal-entries */
  onSubmitMeal: (meal: MealSubmit) => Promise<boolean>
  /** 粗估整天：PATCH set（目標 × multiplier） */
  onSubmitRough: (multiplier: number) => Promise<boolean>
  simpleMode?: boolean
  /** 自訂食物／常用餐都依學員帳號（unique_code）存 */
  clientId?: string
}

type SheetFood = AddedFood & { from?: 'saved' }

export const MANUAL_ITEM = '手動輸入'
export const ADJUST_ITEM = '手動調整'
const NAME_MAX = 40
const LONG_PRESS_MS = 600

const ROWS: { key: Macro; label: string; quick: [number, number]; step: number }[] = [
  { key: 'protein', label: '蛋白質', quick: [10, 25], step: 5 },
  { key: 'carbs', label: '碳水', quick: [10, 25], step: 5 },
  { key: 'fat', label: '脂肪', quick: [5, 10], step: 2 },
]

const r1 = (n: number) => Math.round(n * 10) / 10
/** kcal 顯示：整數＋千分位 */
export const fmtKcal = (n: number) => Math.round(n).toLocaleString()
const pad2 = (n: number) => String(n).padStart(2, '0')
const nowHHMM = () => { const d = new Date(); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}` }

/** 沒有 edit 的品項（常用餐帶進來的）→ 當成「這一份」：有克數就用克數改、沒有就用份數改 */
function editStateOf(a: SheetFood): FoodEditState {
  if (a.edit) return a.edit
  const servingG = a.grams != null && a.grams > 0 ? a.grams : null
  return {
    picked: {
      kind: 'item',
      food: { id: a.key, name: a.name, servingG, protein: a.protein, carbs: a.carbs, fat: a.fat, kcal: kcalOf(a.protein, a.carbs, a.fat), createdAt: 0 },
    },
    unitIdx: servingG ? null : 0,
    qty: 1,
    grams: servingG ? String(servingG) : '100',
  }
}

/** 「白飯 1 碗（160g）」／「雞胸肉 120g」／「蛋白棒 1 份」 */
const addedLabel = (a: AddedFood) =>
  a.portion ? `${a.name} ${a.portion}${a.grams != null ? `（${a.grams}g）` : ''}` : `${a.name} ${a.grams ?? 0}g`

export default function LogMealSheet({ onClose, eaten, target, onSubmitMeal, onSubmitRough, simpleMode, clientId }: LogMealSheetProps) {
  const [vals, setVals] = useState<Record<Macro, string>>({ protein: '', carbs: '', fat: '' })
  const [mode, setMode] = useState<'meal' | 'rough'>('meal')
  const [saving, setSaving] = useState(false)
  const [added, setAdded] = useState<SheetFood[]>([])
  const requestCloseRef = useRef<() => void>(() => onClose())
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const addedSeq = useRef(0)
  const [editReq, setEditReq] = useState<FoodEditRequest | null>(null)
  /** null＝現在；改了＝HH:MM */
  const [eatenTime, setEatenTime] = useState<string | null>(null)
  const [saved, setSaved] = useState<SavedMeal[]>([])
  const [manageSaved, setManageSaved] = useState(false)
  const [savedError, setSavedError] = useState<string | null>(null)
  /** 正在確認刪除的常用餐 id（就地確認，不用 window.confirm） */
  const [confirmSavedId, setConfirmSavedId] = useState<string | null>(null)

  // 常用餐：打開 sheet 時抓一次；沒有就不顯示那排
  useEffect(() => {
    if (!clientId) return
    let alive = true
    fetch(`/api/saved-meals?clientId=${encodeURIComponent(clientId)}`)
      .then(res => (res.ok ? res.json() : null))
      .then(json => {
        if (!alive) return
        const list = Array.isArray(json?.data?.meals) ? json.data.meals : []
        setSaved(list.filter((m: SavedMeal) => m && typeof m.id === 'string' && Array.isArray(m.items) && m.items.length > 0))
      })
      .catch(() => {})
    return () => { alive = false }
  }, [clientId])

  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') requestCloseRef.current() }
    window.addEventListener('keydown', onKey)
    // ⚠️ 不要 autofocus 數字欄：手機鍵盤一跳出來就蓋住搜尋框和常用餐（2026-11-30 實測 390 寬）
    return () => {
      document.body.style.overflow = prev
      window.removeEventListener('keydown', onKey)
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
  // replaceKey 有值＝改數量：取代那一項（三格扣掉舊的、加上新的），不重複加
  const addFood = (item: Omit<SheetFood, 'key'>, replaceKey?: string) => {
    const old = replaceKey ? added.find(a => a.key === replaceKey) : undefined
    if (old) {
      setAdded(prev => prev.map(a => (a.key === old.key ? { ...item, key: old.key, ...(old.from ? { from: old.from } : {}) } : a)))
      shiftVals({ protein: item.protein - old.protein, carbs: item.carbs - old.carbs, fat: item.fat - old.fat }, 1)
    } else {
      addedSeq.current += 1
      setAdded(prev => [...prev, { ...item, key: `f${addedSeq.current}` }])
      shiftVals(item, 1)
    }
    setEditReq(null)
  }
  const editFood = (a: SheetFood) => setEditReq({ key: a.key, state: editStateOf(a) })
  // 常用餐 → 每個品項當一樣食物加進這餐（可再移除／改三格）
  const addSaved = (m: SavedMeal) => {
    const foods: SheetFood[] = m.items.map(it => {
      addedSeq.current += 1
      return {
        key: `f${addedSeq.current}`,
        name: it.name,
        grams: it.grams != null && Number(it.grams) > 0 ? Number(it.grams) : null,
        protein: r1(Number(it.protein_g) || 0),
        carbs: r1(Number(it.carb_g) || 0),
        fat: r1(Number(it.fat_g) || 0),
        from: 'saved',
      }
    })
    setAdded(prev => [...prev, ...foods])
    shiftVals(foods.reduce((s, f) => ({ protein: s.protein + f.protein, carbs: s.carbs + f.carbs, fat: s.fat + f.fat }), { protein: 0, carbs: 0, fat: 0 }), 1)
  }
  // 刪除常用餐：先在常用那排底下就地確認（E4：不用 window.confirm——系統框寫著網址，看起來像錯誤訊息；同 D9）
  const askDeleteSaved = (m: SavedMeal) => { if (clientId) setConfirmSavedId(m.id) }
  const deleteSaved = async (m: SavedMeal) => {
    setConfirmSavedId(null)
    if (!clientId) return
    setSaved(prev => prev.filter(x => x.id !== m.id))
    try {
      const res = await fetch('/api/saved-meals', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId, id: m.id }),
      })
      if (!res.ok) throw new Error(String(res.status))
      setSavedError(null)
    } catch {
      setSaved(prev => (prev.some(x => x.id === m.id) ? prev : [m, ...prev]))
      setSavedError(`「${m.name}」沒刪成功，再試一次`)
    }
  }
  const pressTimer = useRef<number | null>(null)
  const longPressed = useRef(false)
  const pressStart = (m: SavedMeal) => {
    longPressed.current = false
    pressTimer.current = window.setTimeout(() => { longPressed.current = true; askDeleteSaved(m) }, LONG_PRESS_MS)
  }
  const pressEnd = () => {
    if (pressTimer.current != null) window.clearTimeout(pressTimer.current)
    pressTimer.current = null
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

  // 已加食物的合計 vs 三格：差額＝手動調整（只允許補正數）
  const foodSum = {
    protein: r1(added.reduce((s, a) => s + a.protein, 0)),
    carbs: r1(added.reduce((s, a) => s + a.carbs, 0)),
    fat: r1(added.reduce((s, a) => s + a.fat, 0)),
  }
  const diff = {
    protein: r1(r1(meal.protein) - foodSum.protein),
    carbs: r1(r1(meal.carbs) - foodSum.carbs),
    fat: r1(r1(meal.fat) - foodSum.fat),
  }
  // 取消／點背景／Esc：已經填了東西就先就地問一次，不要直接丟掉（第七輪 3-5）
  // 不用系統跳框（E4：nutrition 元件一律就地確認）
  const dirty = hasMeal || added.length > 0
  const requestClose = () => {
    if (dirty && !confirmDiscard) { setConfirmDiscard(true); return }
    onClose()
  }
  useEffect(() => { requestCloseRef.current = requestClose })

  const shortOfFoods = added.length > 0 && (diff.protein < 0 || diff.carbs < 0 || diff.fat < 0)
  const resetToFoods = () =>
    setVals({
      protein: foodSum.protein > 0 ? String(foodSum.protein) : '',
      carbs: foodSum.carbs > 0 ? String(foodSum.carbs) : '',
      fat: foodSum.fat > 0 ? String(foodSum.fat) : '',
    })

  const buildItems = (): MealItemPayload[] => {
    if (added.length === 0) {
      return [{ name: MANUAL_ITEM, grams: null, protein_g: r1(meal.protein), carb_g: r1(meal.carbs), fat_g: r1(meal.fat) }]
    }
    const items: MealItemPayload[] = added.map(a => ({
      name: a.name.trim().slice(0, NAME_MAX) || MANUAL_ITEM,
      grams: a.grams != null && a.grams > 0 ? a.grams : null,
      protein_g: a.protein, carb_g: a.carbs, fat_g: a.fat,
    }))
    if (diff.protein > 0 || diff.carbs > 0 || diff.fat > 0) {
      items.push({ name: ADJUST_ITEM, grams: null, protein_g: Math.max(0, diff.protein), carb_g: Math.max(0, diff.carbs), fat_g: Math.max(0, diff.fat) })
    }
    return items
  }

  const submit = async () => {
    if (!hasMeal || saving || shortOfFoods) return
    setSaving(true)
    const source: MealSubmit['source'] = added.some(a => a.from === 'saved') ? 'saved' : added.length > 0 ? 'search' : 'manual'
    const ok = await onSubmitMeal({
      items: buildItems(),
      source,
      protein: r1(meal.protein), carbs: r1(meal.carbs), fat: r1(meal.fat), calories: mealKcal,
      ...(eatenTime ? { eatenTime } : {}),
    })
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
      <button type="button" aria-label="關閉" onClick={requestClose} className="absolute inset-0 bg-ink-900/55" />
      <div
        className="absolute left-0 right-0 bottom-0 bg-white rounded-t-[22px] px-4 pt-2 max-h-[92vh] overflow-y-auto"
        style={{ paddingBottom: 'calc(env(safe-area-inset-bottom) + 24px)' }}
      >
        <div className="max-w-xl mx-auto">
          <div className="w-[38px] h-[5px] rounded bg-slate-300 mx-auto mb-3" aria-hidden="true" />
          <div className="flex justify-between items-center mb-3">
            <h2 className="text-xl font-bold text-slate-900">{mode === 'meal' ? '記一餐' : '大概吃了多少？'}</h2>
            <button type="button" onClick={requestClose} className="text-[15px] font-medium text-primary-600 min-h-[44px] px-1">取消</button>
          </div>
          {confirmDiscard && (
            <div role="alert" className="flex items-center gap-2 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 mb-3">
              <span className="flex-1 text-sm text-amber-800">這餐還沒記下來，要放棄嗎？</span>
              <button type="button" onClick={() => setConfirmDiscard(false)} className="h-9 px-3 text-sm font-medium text-slate-700 shrink-0">繼續記</button>
              <button type="button" onClick={onClose} className="h-9 px-3 rounded-lg bg-white border border-amber-300 text-sm font-semibold text-amber-800 shrink-0">放棄</button>
            </div>
          )}

          {mode === 'meal' ? (
            <>
              {saved.length > 0 && (
                <div className="mb-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[13px] font-medium text-text-3">常用</span>
                    <button type="button" onClick={() => { setManageSaved(v => !v); setConfirmSavedId(null) }} className="min-h-[36px] px-1 text-[13px] font-medium text-primary-600">
                      {manageSaved ? '完成' : '管理'}
                    </button>
                  </div>
                  <div role="group" aria-label="常用餐" className="flex gap-1.5 overflow-x-auto -mx-1 px-1 pb-1">
                    {saved.map(m => manageSaved ? (
                      <button
                        key={m.id}
                        type="button"
                        aria-label={`刪除常用 ${m.name}`}
                        aria-pressed={confirmSavedId === m.id}
                        onClick={() => askDeleteSaved(m)}
                        className={`shrink-0 inline-flex items-center gap-1 h-9 pl-3 pr-2 rounded-full border bg-white text-[13px] font-semibold text-slate-700 whitespace-nowrap ${confirmSavedId === m.id ? 'border-primary-600 ring-1 ring-primary-600' : 'border-slate-200'}`}
                      >
                        {m.name}<X size={14} aria-hidden="true" className="text-text-3" />
                      </button>
                    ) : (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => { if (!longPressed.current) addSaved(m) }}
                        onPointerDown={() => pressStart(m)}
                        onPointerUp={pressEnd}
                        onPointerLeave={pressEnd}
                        onPointerCancel={pressEnd}
                        onContextMenu={e => e.preventDefault()}
                        className={`shrink-0 h-9 px-3 rounded-full bg-primary-50 text-primary-700 text-[13px] font-semibold whitespace-nowrap select-none ${confirmSavedId === m.id ? 'ring-1 ring-primary-600' : ''}`}
                      >
                        {m.name}
                      </button>
                    ))}
                  </div>
                  {(() => {
                    const m = confirmSavedId ? saved.find(x => x.id === confirmSavedId) : undefined
                    if (!m) return null
                    return (
                      <div role="group" aria-label={`確定刪除常用 ${m.name}`} className="flex items-center gap-1.5 mt-1">
                        <span className="flex-1 min-w-0 truncate text-sm font-semibold text-slate-900">確定刪除「{m.name}」？</span>
                        <button type="button" onClick={() => setConfirmSavedId(null)} className="h-10 px-3 text-sm font-medium text-slate-600 shrink-0">取消</button>
                        <button
                          type="button"
                          onClick={() => void deleteSaved(m)}
                          className="h-10 px-4 rounded-[10px] bg-bad text-white text-sm font-semibold shrink-0"
                        >刪除</button>
                      </div>
                    )
                  })()}
                  {savedError && <p role="alert" className="text-[13px] text-bad">{savedError}</p>}
                </div>
              )}
              <FoodSearch onAdd={addFood} clientId={clientId} editRequest={editReq} />
              {added.length > 0 && (
                <ul aria-label="這餐已加的食物" className="mb-1 flex flex-wrap gap-1.5">
                  {added.map(a => (
                    <li key={a.key} className={`inline-flex items-center gap-1 rounded-lg bg-page text-[13px] text-slate-700 tabular-nums max-w-full ${editReq?.key === a.key ? 'ring-2 ring-primary-600' : ''}`}>
                      <button
                        type="button"
                        onClick={() => editFood(a)}
                        aria-label={`改 ${addedLabel(a)}`}
                        className="min-w-0 min-h-[36px] pl-2.5 text-left truncate"
                      >
                        {addedLabel(a)}
                      </button>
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
                // 已吃＋這餐之後還差多少：跟下面「記完還差」同一個數字（第七輪 3-4）
                const g = gapAfter(row.key)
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
                        <button key={q} type="button" onClick={() => set(row.key, n(row.key) + q)} className="h-11 w-[42px] rounded-lg bg-primary-50 text-primary-700 text-[13px] font-semibold tabular-nums">+{q}</button>
                      ))}
                    </div>
                  </div>
                )
              })}

              <div className="my-3.5 bg-page rounded-[14px] px-3.5 py-3" aria-live="polite">
                <div className="flex justify-between text-sm text-slate-600 tabular-nums">
                  <span>這餐 <b className="text-lg font-extrabold text-slate-900">{fmtKcal(mealKcal)}</b> kcal</span>
                  {remainingAfter != null && (
                    Math.round(remainingAfter) >= 0
                      ? <span>記完還剩 <b className="text-lg font-extrabold text-slate-900">{fmtKcal(remainingAfter)}</b> kcal</span>
                      : <span className="text-bad">記完超過 <b className="text-lg font-extrabold">{fmtKcal(-remainingAfter)}</b> kcal</span>
                  )}
                </div>
                {target.calories != null && (
                  <>
                    <div className="h-2 rounded bg-macro-track my-2.5 flex overflow-hidden" aria-hidden="true">
                      <i className="block h-full bg-[#AEBBC6]" style={{ width: pct(eaten.calories) }} />
                      <i className="block h-full bg-primary-600" style={{ width: pct(mealKcal) }} />
                    </div>
                    <div className="flex gap-3 text-[13px] text-text-3 tabular-nums mb-1">
                      <span>■ 之前 {fmtKcal(eaten.calories)}</span>
                      <span className="text-primary-600">■ 這餐 {fmtKcal(mealKcal)}</span>
                      {remainingAfter != null && Math.round(remainingAfter) > 0 && <span>□ 剩 {fmtKcal(remainingAfter)}</span>}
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

              {shortOfFoods && (
                <p role="alert" className="text-[13px] text-text-3 mb-2">
                  三格比已加的食物合計還少（差額不能是負的）。
                  <button type="button" onClick={resetToFoods} className="font-semibold text-primary-600 min-h-[36px]">改回食物合計</button>
                  或移除一樣食物。
                </p>
              )}
              {/* 時間：預設現在；補記早餐時可以改（伺服器只接受同一天） */}
              <div className="flex items-center gap-2 mb-2 min-h-[36px] text-[13px] text-text-3 tabular-nums">
                {eatenTime == null ? (
                  <>
                    <span>時間：現在</span>
                    <span aria-hidden="true">·</span>
                    <button type="button" onClick={() => setEatenTime(nowHHMM())} aria-label="改這餐的時間" className="font-semibold text-primary-600 min-h-[36px]">改</button>
                  </>
                ) : (
                  <>
                    <label htmlFor="meal-time">時間</label>
                    <input
                      id="meal-time"
                      type="time"
                      value={eatenTime}
                      onChange={e => setEatenTime(e.target.value || null)}
                      className="h-9 px-2 rounded-[10px] border border-slate-200 text-[15px] text-slate-900 focus:outline-none focus:border-primary-600"
                    />
                    <button type="button" onClick={() => setEatenTime(null)} className="font-semibold text-primary-600 min-h-[36px]">用現在</button>
                  </>
                )}
              </div>
              <button
                type="button"
                onClick={submit}
                disabled={!hasMeal || saving || shortOfFoods}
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
                      約 {target.calories != null ? fmtKcal(target.calories * est.multiplier) : '—'} kcal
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
