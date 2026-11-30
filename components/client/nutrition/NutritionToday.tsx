'use client'

import { useEffect, useMemo, useState } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { useToast } from '@/components/ui/Toast'
import { getLocalDateStr } from '@/lib/date-utils'
import { type DayTargets, kcalOf, dayAdherence } from '@/lib/nutrition-day-targets'
import { sumMealItems, mealNameByTime, taipeiIso, compareMealItems } from '@/lib/meal-items'
import LogMealSheet, { type MealSubmit } from './LogMealSheet'
import { postMeal } from './QuickLogMeal'

/**
 * ③ 飲食・今天（計畫分頁）。取代計畫頁的 NutritionLog；首頁 TodayNutritionIntake 不動。
 * 保留 NutritionLog 的能力：補記過去日子（date）、備註、水、鈉（Peak Week）、沒達標原因、粗估。
 * compliant 維持學員自答（Howard 2026-11-30）：數字先記，題目放卡片底部一鍵回答，寫法跟 NutritionLog 一樣（POST）。
 * 「照目標吃完」保留但收在次要文字連結（Howard 2026-11-30）。
 * 寫入：記一餐 POST /api/meal-entries（明細＋伺服器把合計加進總數）；跟昨天一樣／照目標／粗估 PATCH set、
 * 水 PATCH add、鈉／compliant／備註 POST（只帶要改的欄位）。
 * 「X 記了」清單：GET /api/meal-entries 的明細依 eaten_at 分組成一餐一張卡；總數比明細多的（舊資料、LINE、
 * 拉桿、照目標一鍵記）收在最後一列「其他（未逐筆記錄）」，只顯示正差額；它的「⋯」可以「清掉這筆」
 * （DELETE clearOther：總數改成各餐合計，只往下調）。
 * 每餐「⋯」：存成常用（預設名＝依時間的早餐／午餐／點心／晚餐／宵夜，同名＝更新那組）、改時間（PATCH）、刪除。
 * 刪除／清掉都在卡片裡就地確認，不用 window.confirm（系統框寫著網址，看起來像錯誤訊息）。
 * 明細還在載入、當天又有總數 → 先放一張灰色骨架卡（aria-busy），版面不往下跳。
 */

type MealEntry = {
  id: string
  eaten_at: string
  name: string
  grams: number | null
  kcal: number | null
  protein_g: number | null
  carb_g: number | null
  fat_g: number | null
}
type Totals = { protein_grams: number | null; carbs_grams: number | null; fat_grams: number | null; calories: number | null }

const pad2 = (n: number) => String(n).padStart(2, '0')
const hhmm = (iso: string) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}
const fmtG = (v: number) => String(Math.round(v * 10) / 10)
const itemLabel = (e: MealEntry) => (e.grams != null && Number(e.grams) > 0 ? `${e.name} ${fmtG(Number(e.grams))}g` : e.name)
const OTHER_KEY = '__other__'

const NONCOMPLIANT_REASONS = ['外食', '應酬', '壓力', '沒時間', '其他']
const REASON_PREFIX = /^\[(外食|應酬|壓力|沒時間|其他)\]\s*/

type Intake = {
  date: string
  compliant: boolean | null
  note: string | null
  protein_grams: number | null
  carbs_grams?: number | null
  fat_grams?: number | null
  calories?: number | null
  water_ml: number | null
  sodium_mg?: number | null
} | null

interface NutritionTodayProps {
  clientId: string
  date: string
  isToday: boolean
  intake: Intake
  nutritionLogs: any[]
  targets: DayTargets
  /** Peak Week 才有 */
  sodiumTarget: number | null
  carbsTrainingDay?: number | null
  carbsRestDay?: number | null
  isTrainingDay: boolean
  /** 這天已記了重訓（碳循環說明用） */
  trainingLogged: boolean
  simpleMode?: boolean
  onMutate: () => void
}

type Eaten = { protein: number; carbs: number; fat: number; calories: number; water: number }

const n0 = (v: number | null | undefined) => (v == null ? 0 : Number(v) || 0)
const WEEK_LABELS = ['日', '一', '二', '三', '四', '五', '六']

export default function NutritionToday({
  clientId, date, isToday, intake, nutritionLogs, targets, sodiumTarget,
  carbsTrainingDay, carbsRestDay, isTrainingDay, trainingLogged, simpleMode, onMutate,
}: NutritionTodayProps) {
  const { showToast } = useToast()
  const [sheetOpen, setSheetOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  // 樂觀更新：送出成功先改本地，等 SWR 回抓到新的 intake 就以伺服器為準
  const [local, setLocal] = useState<Eaten | null>(null)
  const [localCompliant, setLocalCompliant] = useState<{ v: boolean | null; note: string | null } | null>(null)
  const [localSodium, setLocalSodium] = useState<number | null>(null)
  const [seenIntake, setSeenIntake] = useState(intake)
  if (seenIntake !== intake) {
    setSeenIntake(intake)
    setLocal(null)
    setLocalCompliant(null)
    setLocalSodium(null)
  }

  const eaten: Eaten = local ?? {
    protein: n0(intake?.protein_grams),
    carbs: n0(intake?.carbs_grams),
    fat: n0(intake?.fat_grams),
    calories: intake?.calories != null ? n0(intake.calories) : kcalOf(n0(intake?.protein_grams), n0(intake?.carbs_grams), n0(intake?.fat_grams)),
    water: n0(intake?.water_ml),
  }
  const compliant = localCompliant ? localCompliant.v : intake?.compliant ?? null
  const rawNote = localCompliant ? localCompliant.note : intake?.note ?? null
  const reason = rawNote?.match(REASON_PREFIX)?.[1] ?? null
  const noteText = (rawNote || '').replace(REASON_PREFIX, '')
  const sodium = localSodium ?? (intake?.sodium_mg != null ? Number(intake.sodium_mg) : null)

  const hasTargets = !!(targets.calories || targets.protein || targets.carbs || targets.fat)
  const hasEatenAny = eaten.protein > 0 || eaten.carbs > 0 || eaten.fat > 0 || eaten.calories > 0
  const hasMacros = !!(intake && (intake.protein_grams != null || intake.carbs_grams != null || intake.fat_grams != null || intake.calories != null))
  const dayWord = isToday ? '今天' : `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`

  // ── API（全部是現有端點、現有欄位）──
  const patch = async (body: Record<string, unknown>) => {
    const res = await fetch('/api/nutrition-logs', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId, date, ...body }),
    })
    if (!res.ok) throw new Error('patch failed')
  }
  const post = async (body: Record<string, unknown>) => {
    // POST 一定要帶 compliant（API 規定）；只帶要改的其他欄位，沒帶的欄位不會被清掉
    const res = await fetch('/api/nutrition-logs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId, date, compliant, ...body }),
    })
    if (!res.ok) throw new Error('post failed')
  }
  const run = async <T,>(fn: () => Promise<T>, okMsg: string, onOk?: (v: T) => void) => {
    if (busy) return false
    setBusy(true)
    try {
      const v = await fn()
      onOk?.(v)
      onMutate()
      showToast(okMsg, 'success')
      return true
    } catch {
      showToast('沒存進去，檢查一下網路再試一次', 'error')
      return false
    } finally {
      setBusy(false)
    }
  }

  // ── 每餐明細（meal_entries）──
  const [meals, setMeals] = useState<{ date: string; list: MealEntry[] } | null>(null)
  // 這天的明細抓完了沒（成功或失敗都算）；還沒 → 骨架卡
  const [mealsSettled, setMealsSettled] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    fetch(`/api/meal-entries?clientId=${encodeURIComponent(clientId)}&date=${encodeURIComponent(date)}`)
      .then(res => (res.ok ? res.json() : null))
      .then(json => {
        if (!alive) return
        // 抓失敗（null）→ 整個清單不顯示，免得把一整天都當成「其他」
        const list = json?.data?.entries
        setMeals(Array.isArray(list) ? { date, list } : null)
        setMealsSettled(date)
      })
      .catch(() => { if (alive) { setMeals(null); setMealsSettled(date) } })
    return () => { alive = false }
  }, [clientId, date])
  const mealsLoading = mealsSettled !== date

  const totalsToEaten = (t: Totals): Eaten => ({
    ...eaten,
    protein: n0(t.protein_grams),
    carbs: n0(t.carbs_grams),
    fat: n0(t.fat_grams),
    calories: t.calories != null ? n0(t.calories) : kcalOf(n0(t.protein_grams), n0(t.carbs_grams), n0(t.fat_grams)),
  })

  const submitMeal = (m: MealSubmit) =>
    run(
      async () => (await postMeal(clientId, date, m)) as { entries?: MealEntry[]; totals?: Totals | null } | undefined,
      `記好了：這餐 ${m.calories} kcal`,
      d => {
        setLocal(d?.totals ? totalsToEaten(d.totals) : { ...eaten, protein: eaten.protein + m.protein, carbs: eaten.carbs + m.carbs, fat: eaten.fat + m.fat, calories: eaten.calories + m.calories })
        if (Array.isArray(d?.entries)) {
          const added = d.entries
          setMeals(prev => (prev && prev.date === date ? { date, list: [...prev.list, ...added] } : prev))
        }
      }
    )

  type MealGroup = { eatenAt: string; items: MealEntry[]; sum: ReturnType<typeof sumMealItems> }
  const mealGroups: MealGroup[] = useMemo(() => {
    if (!meals || meals.date !== date) return []
    const map = new Map<string, MealEntry[]>()
    for (const e of meals.list) {
      const arr = map.get(e.eaten_at)
      if (arr) arr.push(e)
      else map.set(e.eaten_at, [e])
    }
    return [...map.entries()]
      .map(([eatenAt, items]) => ({ eatenAt, items: [...items].sort(compareMealItems), sum: sumMealItems(items) }))
      .sort((a, b) => Date.parse(a.eatenAt) - Date.parse(b.eatenAt))
  }, [meals, date])

  // 總數比明細多（任一欄 >1g 或 >10kcal）→ 最後一列「其他（未逐筆記錄）」；只顯示正差額，絕不顯示負數
  const other = (() => {
    if (!meals || meals.date !== date) return null
    const listed = mealGroups.reduce(
      (s, g) => ({ protein: s.protein + g.sum.protein, carbs: s.carbs + g.sum.carbs, fat: s.fat + g.sum.fat, kcal: s.kcal + g.sum.kcal }),
      { protein: 0, carbs: 0, fat: 0, kcal: 0 }
    )
    const d = {
      protein: eaten.protein - listed.protein,
      carbs: eaten.carbs - listed.carbs,
      fat: eaten.fat - listed.fat,
      kcal: eaten.calories - listed.kcal,
    }
    if (!(d.protein > 1 || d.carbs > 1 || d.fat > 1 || d.kcal > 10)) return null
    return {
      protein: Math.max(0, Math.round(d.protein)),
      carbs: Math.max(0, Math.round(d.carbs)),
      fat: Math.max(0, Math.round(d.fat)),
      kcal: Math.max(0, Math.round(d.kcal)),
    }
  })()

  const [menuFor, setMenuFor] = useState<string | null>(null)
  const [saveDraft, setSaveDraft] = useState<{ eatenAt: string; name: string } | null>(null)
  /** 就地確認中的那張（eatenAt 或 OTHER_KEY） */
  const [confirmFor, setConfirmFor] = useState<string | null>(null)
  const [timeDraft, setTimeDraft] = useState<{ eatenAt: string; value: string } | null>(null)
  const toggleMenu = (key: string) => {
    setMenuFor(menuFor === key ? null : key)
    setSaveDraft(null)
    setConfirmFor(null)
    setTimeDraft(null)
  }

  const deleteMeal = async (g: MealGroup) => {
    setMenuFor(null)
    setConfirmFor(null)
    await run(
      async () => {
        const res = await fetch('/api/meal-entries', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clientId, date, eatenAt: g.eatenAt }),
        })
        if (!res.ok) throw new Error('meal delete failed')
        const json = await res.json().catch(() => null)
        return json?.data as { totals?: Totals | null } | undefined
      },
      '已刪除這餐',
      d => {
        const sub = (a: number, b: number) => Math.max(0, Math.round((a - b) * 100) / 100)
        setLocal(d?.totals
          ? totalsToEaten(d.totals)
          : { ...eaten, protein: sub(eaten.protein, g.sum.protein), carbs: sub(eaten.carbs, g.sum.carbs), fat: sub(eaten.fat, g.sum.fat), calories: sub(eaten.calories, g.sum.kcal) })
        setMeals(prev => (prev ? { ...prev, list: prev.list.filter(e => e.eaten_at !== g.eatenAt) } : prev))
      }
    )
  }

  // 改時間：PATCH 這餐所有列的 eaten_at；同一天才收（伺服器也擋），存了列表照時間重排
  const saveTime = async (g: MealGroup, hm: string) => {
    const newEatenAt = taipeiIso(date, hm)
    if (!newEatenAt) { showToast('時間格式不對', 'error'); return }
    const ok = await run(
      async () => {
        const res = await fetch('/api/meal-entries', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clientId, date, eatenAt: g.eatenAt, newEatenAt }),
        })
        if (!res.ok) throw new Error('meal patch failed')
        const json = await res.json().catch(() => null)
        return (json?.data?.new_eaten_at as string | undefined) ?? newEatenAt
      },
      `改好了：${hm}`,
      to => setMeals(prev => (prev ? { ...prev, list: prev.list.map(e => (e.eaten_at === g.eatenAt ? { ...e, eaten_at: to } : e)) } : prev))
    )
    if (ok) { setTimeDraft(null); setMenuFor(null) }
  }

  // 清掉「其他（未逐筆記錄）」：總數改成上面各餐合計（伺服器只往下調，各餐比總數大回 409）
  const clearOther = async () => {
    setConfirmFor(null)
    setMenuFor(null)
    if (busy) return
    setBusy(true)
    try {
      const res = await fetch('/api/meal-entries', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId, date, clearOther: true }),
      })
      const json = await res.json().catch(() => null)
      if (!res.ok) {
        showToast(res.status === 409 && json?.error ? json.error : '沒清掉，檢查一下網路再試一次', 'error')
        return
      }
      const t = json?.data?.totals as Totals | null | undefined
      if (t) setLocal(totalsToEaten(t))
      onMutate()
      showToast(`已清掉，${dayWord}總數＝上面各餐加起來`, 'success')
    } catch {
      showToast('沒清掉，檢查一下網路再試一次', 'error')
    } finally {
      setBusy(false)
    }
  }

  const saveAsCommon = async (g: MealGroup, name: string) => {
    const nm = name.trim()
    if (!nm || nm.length > 20 || busy) return
    setBusy(true)
    try {
      const res = await fetch('/api/saved-meals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId,
          name: nm,
          items: g.items.map(e => ({
            name: e.name,
            grams: e.grams != null ? Number(e.grams) : null,
            protein_g: n0(e.protein_g), carb_g: n0(e.carb_g), fat_g: n0(e.fat_g),
            kcal: e.kcal != null ? Number(e.kcal) : null,
          })),
        }),
      })
      if (!res.ok) {
        const json = await res.json().catch(() => null)
        showToast(res.status === 409 && json?.error ? json.error : '沒存進去，檢查一下網路再試一次', 'error')
        return
      }
      const json = await res.json().catch(() => null)
      setSaveDraft(null)
      setMenuFor(null)
      // 同名＝伺服器更新那一組（不會多一組重複的）
      showToast(json?.data?.replaced ? `已更新常用「${nm}」` : `已存成常用「${nm}」，記一餐時點一下就帶入`, 'success')
    } catch {
      showToast('沒存進去，檢查一下網路再試一次', 'error')
    } finally {
      setBusy(false)
    }
  }

  const setDay = (p: number, c: number, f: number, msg: string) => {
    const kcal = kcalOf(p, c, f)
    return run(
      () => patch({ mode: 'set', protein_grams: Math.round(p), carbs_grams: Math.round(c), fat_grams: Math.round(f), calories: kcal }),
      msg,
      () => setLocal({ ...eaten, protein: Math.round(p), carbs: Math.round(c), fat: Math.round(f), calories: kcal })
    )
  }

  const submitRough = (mult: number) =>
    setDay((targets.protein ?? 0) * mult, (targets.carbs ?? 0) * mult, (targets.fat ?? 0) * mult, `已用目標 ${Math.round(mult * 100)}% 估${dayWord}的量`)

  // 「跟昨天一樣」：這天之前最近一天有記數字的
  const lastNutrition = useMemo(
    () => (nutritionLogs || [])
      .filter((l: any) => l.date < date && (l.protein_grams != null || l.carbs_grams != null))
      .sort((a: any, b: any) => b.date.localeCompare(a.date))[0] || null,
    [nutritionLogs, date]
  )

  const addWater = () =>
    run(() => patch({ mode: 'add', water_ml: 250 }), '飲水 +250 ml', () => setLocal({ ...eaten, water: eaten.water + 250 }))

  const [sodiumEdit, setSodiumEdit] = useState<string | null>(null)
  const saveSodium = async () => {
    const v = sodiumEdit === '' || sodiumEdit == null ? null : Number(sodiumEdit)
    if (v != null && (!Number.isFinite(v) || v < 0 || v > 15000)) { showToast('鈉要在 0–15000 mg', 'error'); return }
    const ok = await run(() => post({ sodium_mg: v }), '鈉已更新', () => setLocalSodium(v))
    if (ok) setSodiumEdit(null)
  }

  const answer = (v: boolean, r: string | null = null) => {
    const finalNote = (v === false && r ? `[${r}] ` : '') + noteText
    return run(
      () => post({ compliant: v, ...(v === false || reason ? { note: finalNote || null } : {}) }),
      v ? '記下了：有照計畫' : '記下了：沒照計畫',
      () => setLocalCompliant({ v, note: v === false || reason ? finalNote || null : rawNote })
    )
  }
  const [showReasons, setShowReasons] = useState(false)
  const [editingAnswer, setEditingAnswer] = useState(false)

  const [noteDraft, setNoteDraft] = useState<string | null>(null)
  const saveNote = async () => {
    const finalNote = (compliant === false && reason ? `[${reason}] ` : '') + (noteDraft || '')
    const ok = await run(() => post({ note: finalNote || null }), '備註已存', () => setLocalCompliant({ v: compliant, note: finalNote || null }))
    if (ok) setNoteDraft(null)
  }

  // ── 最近 7 天（這天往前 6 天＋這天）：紅黃綠只用在這裡 ──
  const week = useMemo(() => {
    const base = new Date(date + 'T12:00:00')
    const avgCarbs = carbsTrainingDay && carbsRestDay ? (carbsTrainingDay + carbsRestDay) / 2 : targets.carbs
    const refCalories = targets.isPeak || targets.protein == null || avgCarbs == null || targets.fat == null
      ? targets.calories
      : kcalOf(targets.protein, avgCarbs, targets.fat)
    const days: { date: string; label: string; status: ReturnType<typeof dayAdherence>; isThis: boolean }[] = []
    for (let i = 6; i >= 0; i--) {
      const d = new Date(base)
      d.setDate(base.getDate() - i)
      const ds = getLocalDateStr(d)
      const log = (nutritionLogs || []).find((l: any) => l.date === ds) || null
      days.push({ date: ds, label: WEEK_LABELS[d.getDay()], status: dayAdherence(log, { calories: refCalories, protein: targets.protein }), isThis: i === 0 })
    }
    const past = days.filter(d => !d.isThis)
    return { days, ok: past.filter(d => d.status === 'ok').length, logged: past.filter(d => d.status != null).length }
  }, [date, nutritionLogs, targets, carbsTrainingDay, carbsRestDay])

  // ── 墨色主卡數字 ──
  const remaining = targets.calories != null ? Math.round(targets.calories - eaten.calories) : null
  const macroRows = [
    { key: 'protein' as const, label: '蛋白質', t: targets.protein, v: eaten.protein, color: '#8FB4D6' },
    { key: 'carbs' as const, label: '碳水', t: targets.carbs, v: eaten.carbs, color: '#5E89B3' },
    { key: 'fat' as const, label: '脂肪', t: targets.fat, v: eaten.fat, color: '#AEBBC6' },
  ]
  const kbarTotal = Math.max(targets.calories ?? 0, eaten.calories, 1)
  const seg = (kcal: number) => `${Math.max(0, Math.min(100, (kcal / kbarTotal) * 100))}%`

  // 一句白話：先補哪個＋碳循環／Peak Week 說明
  const lead = (() => {
    const gaps = macroRows
      .filter(m => m.t)
      .map(m => ({ label: m.label, ratio: (m.t! - m.v) / m.t! }))
      .filter(g => g.ratio > 0.15)
      .sort((a, b) => b.ratio - a.ratio)
    return gaps[0] ? `先補${gaps[0].label === '蛋白質' ? '蛋白' : gaps[0].label}。` : null
  })()
  const why = (() => {
    if (targets.isPeak) return `Peak Week：${targets.dayLabel ?? '今天'}，數字照備賽當日計畫。`
    if (!targets.carbCycling) return null
    if (isTrainingDay) {
      return `${trainingLogged ? `${dayWord}記了重訓` : '課表排了重訓'}，碳水目標用訓練日的 ${carbsTrainingDay}g；沒練的話會回到休息日的 ${carbsRestDay}g。`
    }
    return `${dayWord}是休息日，碳水用 ${carbsRestDay}g；有練重訓會換成訓練日的 ${carbsTrainingDay}g。`
  })()
  const dayTag = targets.isPeak
    ? targets.dayLabel
    : targets.carbCycling
    ? `${isTrainingDay ? '訓練日' : '休息日'} · 碳水用${isTrainingDay ? '高' : '低'}的量`
    : null

  return (
    <div className="mb-3">
      <section aria-label={`${dayWord}還能吃`} className="bg-ink-900 text-on-ink rounded-[20px] p-5">
        <div className="flex justify-between items-center gap-2 text-[13px] text-on-ink-muted">
          <span>{remaining != null ? `${dayWord}還能吃` : `${dayWord}吃了`}</span>
          {dayTag && <span className="text-xs text-on-ink-accent border border-ink-600 rounded-full px-2.5 py-0.5 text-right">{dayTag}</span>}
        </div>
        <div className="flex items-baseline gap-2 mt-1.5 mb-1 flex-wrap">
          <b className="text-[52px] leading-[1.05] font-extrabold tracking-[-0.04em] tabular-nums">
            {remaining != null ? Math.max(0, remaining).toLocaleString() : Math.round(eaten.calories).toLocaleString()}
          </b>
          <span className="text-[15px] text-on-ink-muted tabular-nums">
            kcal{targets.calories != null ? ` ／ 目標 ${targets.calories.toLocaleString()}` : ''}
          </span>
        </div>
        {remaining != null && remaining < 0 && (
          <p className="text-sm font-semibold text-rose-300">已超過 {(-remaining).toLocaleString()} kcal</p>
        )}

        {targets.calories != null && (
          <div className="h-2.5 rounded-md bg-ink-700 overflow-hidden flex mt-2.5 mb-[18px]" aria-hidden="true">
            <i className="block h-full" style={{ width: seg(eaten.protein * 4), background: '#8FB4D6' }} />
            <i className="block h-full" style={{ width: seg(eaten.carbs * 4), background: '#5E89B3' }} />
            <i className="block h-full" style={{ width: seg(eaten.fat * 9), background: '#AEBBC6' }} />
          </div>
        )}

        {!simpleMode && macroRows.some(m => m.t) && (
          <div className="grid grid-cols-3 gap-2.5">
            {macroRows.map(m => {
              const gap = m.t != null ? Math.round(m.t - m.v) : null
              return (
                <div key={m.key}>
                  <div className="text-[13px] text-on-ink-muted">{m.label} {gap != null && gap < 0 ? '超過' : '還差'}</div>
                  <b className="block text-[22px] font-extrabold tracking-tight mt-0.5 tabular-nums">
                    {gap != null ? Math.abs(gap) : Math.round(m.v)}<small className="text-[13px] font-semibold text-on-ink-muted"> g</small>
                  </b>
                  <div className="h-1.5 rounded bg-ink-700 mt-2 mb-1 overflow-hidden" aria-hidden="true">
                    <i className="block h-full rounded" style={{ width: m.t ? `${Math.min(100, (m.v / m.t) * 100)}%` : '0%', background: m.color }} />
                  </div>
                  <div className="text-xs font-medium text-on-ink-muted tabular-nums">{Math.round(m.v)} / {m.t ?? '—'}</div>
                </div>
              )
            })}
          </div>
        )}

        {!simpleMode && (lead || why) && (
          <p className="text-[13px] text-on-ink-muted mt-4 pt-3 border-t border-ink-600 leading-relaxed">
            {lead && <b className="text-on-ink font-semibold">{lead}</b>}{why}
          </p>
        )}
      </section>

      {/* 快捷鍵：記一餐（主）＋跟昨天一樣；「照目標吃完」收在下面的次要連結 */}
      <div className={`grid gap-2 mt-3.5 ${lastNutrition && !hasMacros && !simpleMode ? 'grid-cols-[1.3fr_1fr]' : 'grid-cols-1'}`}>
        <button type="button" onClick={() => setSheetOpen(true)} className="h-[50px] rounded-xl bg-primary-600 text-white text-[15px] font-semibold">＋ 記一餐</button>
        {lastNutrition && !hasMacros && !simpleMode && (
          <button
            type="button"
            disabled={busy}
            onClick={() => setDay(n0(lastNutrition.protein_grams), n0(lastNutrition.carbs_grams), n0(lastNutrition.fat_grams), `已帶入 ${Number(lastNutrition.date.slice(5, 7))}/${Number(lastNutrition.date.slice(8, 10))} 的數字`)}
            className="h-[50px] rounded-xl bg-white border border-slate-200 text-primary-600 text-[15px] font-semibold disabled:opacity-50"
          >
            跟昨天一樣
          </button>
        )}
      </div>
      {/* 已記了任何數字就收起來：這顆是整天覆蓋（mode: set），按下去會把已記的餐蓋掉 */}
      {hasTargets && !hasEatenAny && targets.protein != null && targets.carbs != null && targets.fat != null && (
        <p className="mt-1.5 text-center">
          <button
            type="button"
            disabled={busy}
            onClick={() => setDay(targets.protein!, targets.carbs!, targets.fat!, `已記成${dayWord}照目標吃完`)}
            className="min-h-[40px] text-[13px] text-text-3 underline underline-offset-2 disabled:opacity-50"
          >
            {dayWord}照目標吃完了？一鍵記成目標值
          </button>
        </p>
      )}

      {/* X 記了：一餐一張小卡＋最後的「其他（未逐筆記錄）」 */}
      {(mealGroups.length > 0 || other) && (
        <section aria-label={`${dayWord}記了`} className="mt-4">
          <h3 className="text-[15px] font-bold text-slate-900 mx-1 mb-2">{dayWord}記了</h3>
          <ul className="space-y-2">
            {mealGroups.map(g => {
              const open = menuFor === g.eatenAt
              const drafting = saveDraft?.eatenAt === g.eatenAt
              const confirming = confirmFor === g.eatenAt
              const timing = timeDraft?.eatenAt === g.eatenAt
              return (
                <li key={g.eatenAt} className="bg-white border border-slate-200 rounded-2xl pl-4 pr-1 py-2.5">
                  <div className="flex items-start gap-1">
                    <div className="min-w-0 flex-1 pt-0.5">
                      <div className="flex items-baseline gap-2 tabular-nums">
                        <span className="text-[13px] text-text-3">{hhmm(g.eatenAt)}</span>
                        <b className="text-[15px] font-semibold text-slate-900">{Math.round(g.sum.kcal).toLocaleString()} kcal</b>
                      </div>
                      <p className="text-sm text-slate-700 truncate">{g.items.map(itemLabel).join('、')}</p>
                      {!simpleMode && <p className="text-xs text-text-3 tabular-nums">P {fmtG(g.sum.protein)} · C {fmtG(g.sum.carbs)} · F {fmtG(g.sum.fat)}</p>}
                    </div>
                    <button
                      type="button"
                      aria-label={`${hhmm(g.eatenAt)} 這餐的選項`}
                      aria-expanded={open}
                      onClick={() => toggleMenu(g.eatenAt)}
                      className="w-11 h-11 shrink-0 inline-flex items-center justify-center text-text-3"
                    >
                      <MoreHorizontal size={18} aria-hidden="true" />
                    </button>
                  </div>
                  {open && !drafting && !confirming && !timing && (
                    <div className="flex gap-1.5 mt-1.5 pr-3">
                      <button
                        type="button"
                        onClick={() => setSaveDraft({ eatenAt: g.eatenAt, name: mealNameByTime(g.eatenAt) })}
                        className="flex-1 h-10 rounded-[10px] bg-primary-50 text-primary-700 text-sm font-semibold"
                      >存成常用</button>
                      <button
                        type="button"
                        onClick={() => setTimeDraft({ eatenAt: g.eatenAt, value: hhmm(g.eatenAt) })}
                        className="flex-1 h-10 rounded-[10px] bg-page text-slate-700 text-sm font-semibold"
                      >改時間</button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmFor(g.eatenAt)}
                        className="flex-1 h-10 rounded-[10px] bg-page text-bad text-sm font-semibold disabled:opacity-50"
                      >刪除這餐</button>
                    </div>
                  )}
                  {confirming && (
                    <div role="group" aria-label="確定刪除這餐" className="flex items-center gap-1.5 mt-1.5 pr-3">
                      <span className="flex-1 text-sm font-semibold text-slate-900">確定刪除這餐？</span>
                      <button type="button" onClick={() => setConfirmFor(null)} className="h-10 px-3 text-sm font-medium text-slate-600 shrink-0">取消</button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void deleteMeal(g)}
                        className="h-10 px-4 rounded-[10px] bg-bad text-white text-sm font-semibold shrink-0 disabled:opacity-50"
                      >刪除</button>
                    </div>
                  )}
                  {timing && timeDraft && (
                    <div className="flex items-center gap-1.5 mt-1.5 pr-3">
                      <input
                        type="time"
                        aria-label="這餐的時間"
                        value={timeDraft.value}
                        onChange={e => setTimeDraft({ eatenAt: g.eatenAt, value: e.target.value })}
                        className="flex-1 min-w-0 h-10 rounded-[10px] border border-slate-200 px-2.5 text-[15px] tabular-nums focus:outline-none focus:border-primary-600"
                      />
                      <button type="button" onClick={() => setTimeDraft(null)} className="h-10 px-2.5 text-sm font-medium text-slate-600 shrink-0">取消</button>
                      <button
                        type="button"
                        disabled={busy || !timeDraft.value}
                        onClick={() => void saveTime(g, timeDraft.value)}
                        className="h-10 px-3 rounded-[10px] bg-primary-600 text-white text-sm font-semibold shrink-0 disabled:opacity-50"
                      >存</button>
                    </div>
                  )}
                  {drafting && saveDraft && (
                    <div className="flex gap-1.5 mt-1.5 pr-3">
                      <input
                        type="text"
                        aria-label="常用餐名稱"
                        value={saveDraft.name}
                        maxLength={20}
                        onChange={e => setSaveDraft({ eatenAt: g.eatenAt, name: e.target.value })}
                        className="flex-1 min-w-0 h-10 rounded-[10px] border border-slate-200 px-2.5 text-[15px] focus:outline-none focus:border-primary-600"
                      />
                      <button type="button" onClick={() => setSaveDraft(null)} className="h-10 px-2.5 text-sm font-medium text-slate-600 shrink-0">取消</button>
                      <button
                        type="button"
                        disabled={busy || !saveDraft.name.trim()}
                        onClick={() => void saveAsCommon(g, saveDraft.name)}
                        className="h-10 px-3 rounded-[10px] bg-primary-600 text-white text-sm font-semibold shrink-0 disabled:opacity-50"
                      >存</button>
                    </div>
                  )}
                </li>
              )
            })}
            {other && (
              <li className="pl-4 pr-1 py-1 text-text-3">
                <div className="flex items-start gap-1">
                  <div className="min-w-0 flex-1 pt-1.5">
                    <div className="flex items-baseline justify-between gap-2 tabular-nums">
                      <span className="text-sm">其他（未逐筆記錄）</span>
                      <span className="text-sm">{other.kcal.toLocaleString()} kcal</span>
                    </div>
                    {!simpleMode && <p className="text-xs tabular-nums">P {other.protein} · C {other.carbs} · F {other.fat}</p>}
                  </div>
                  <button
                    type="button"
                    aria-label="其他（未逐筆記錄）的選項"
                    aria-expanded={menuFor === OTHER_KEY}
                    onClick={() => toggleMenu(OTHER_KEY)}
                    className="w-11 h-11 shrink-0 inline-flex items-center justify-center text-text-3"
                  >
                    <MoreHorizontal size={18} aria-hidden="true" />
                  </button>
                </div>
                {menuFor === OTHER_KEY && (
                  <div className="mt-1 pr-3">
                    <p className="text-xs leading-relaxed">這是用舊方式（拉桿、達標、LINE）記的量，清掉後{dayWord}總數＝上面各餐加起來</p>
                    {confirmFor === OTHER_KEY ? (
                      <div role="group" aria-label="確定清掉這筆" className="flex items-center gap-1.5 mt-1.5">
                        <span className="flex-1 text-sm font-semibold text-slate-900">確定清掉這筆？</span>
                        <button type="button" onClick={() => setConfirmFor(null)} className="h-10 px-3 text-sm font-medium text-slate-600 shrink-0">取消</button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void clearOther()}
                          className="h-10 px-4 rounded-[10px] bg-bad text-white text-sm font-semibold shrink-0 disabled:opacity-50"
                        >清掉</button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmFor(OTHER_KEY)}
                        className="w-full h-10 mt-1.5 rounded-[10px] bg-page text-bad text-sm font-semibold disabled:opacity-50"
                      >清掉這筆</button>
                    )}
                  </div>
                )}
              </li>
            )}
          </ul>
        </section>
      )}
      {/* 明細還在抓、當天又有總數 → 先放同高的骨架卡，等清單出來版面不往下跳 */}
      {mealsLoading && hasEatenAny && (
        <div aria-busy="true" aria-label={`${dayWord}記了（載入中）`} className="mt-4">
          <div className="h-[22px] w-20 mx-1 mb-2 rounded bg-slate-100" aria-hidden="true" />
          <div className="h-[78px] rounded-2xl bg-slate-100 animate-pulse" aria-hidden="true" />
        </div>
      )}

      {/* 飲水／鈉 */}
      {(targets.water || sodiumTarget) && (
        <div className={`grid gap-2.5 mt-3 ${targets.water && sodiumTarget ? 'grid-cols-2' : 'grid-cols-1'}`}>
          {targets.water ? (
            <div className="bg-white border border-slate-200 rounded-2xl p-4">
              <div className="text-[13px] font-medium text-text-3">飲水</div>
              <b className="text-xl font-extrabold tracking-tight tabular-nums text-slate-900">
                {(eaten.water / 1000).toFixed(1)}<small className="text-[13px] font-semibold text-text-3"> / {(targets.water / 1000).toFixed(1)} L</small>
              </b>
              <div className="h-1.5 rounded bg-macro-track mt-2 mb-2.5 overflow-hidden" aria-hidden="true">
                <i className="block h-full bg-primary-500" style={{ width: `${Math.min(100, (eaten.water / targets.water) * 100)}%` }} />
              </div>
              <button type="button" disabled={busy} onClick={addWater} className="w-full h-11 rounded-[10px] bg-primary-50 text-primary-700 text-sm font-semibold disabled:opacity-50">＋ 250 ml</button>
            </div>
          ) : null}
          {sodiumTarget ? (
            <div className="bg-white border border-slate-200 rounded-2xl p-4">
              <div className="text-[13px] font-medium text-text-3">鈉</div>
              <b className="text-xl font-extrabold tracking-tight tabular-nums text-slate-900">
                {sodium != null ? sodium.toLocaleString() : '—'}<small className="text-[13px] font-semibold text-text-3"> / {sodiumTarget.toLocaleString()} mg</small>
              </b>
              <div className="h-1.5 rounded bg-macro-track mt-2 mb-2.5 overflow-hidden" aria-hidden="true">
                <i className="block h-full bg-primary-500" style={{ width: `${Math.min(100, ((sodium ?? 0) / sodiumTarget) * 100)}%` }} />
              </div>
              {sodiumEdit == null ? (
                <button type="button" onClick={() => setSodiumEdit(sodium != null ? String(sodium) : '')} className="w-full h-11 rounded-[10px] bg-primary-50 text-primary-700 text-sm font-semibold">調整</button>
              ) : (
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    inputMode="numeric"
                    aria-label="鈉（mg）"
                    value={sodiumEdit}
                    onChange={e => setSodiumEdit(e.target.value.replace(/[^\d]/g, ''))}
                    className="flex-1 min-w-0 h-11 rounded-[10px] border border-slate-200 px-2 text-center text-base font-semibold tabular-nums focus:outline-none focus:border-primary-600"
                  />
                  <button type="button" disabled={busy} onClick={saveSodium} className="h-11 px-3 rounded-[10px] bg-primary-600 text-white text-sm font-semibold disabled:opacity-50">存</button>
                </div>
              )}
            </div>
          ) : null}
        </div>
      )}

      {/* 有照計畫嗎？（學員自答，數字先記、題目放這裡一鍵回答） */}
      {hasTargets && (
        <div className="bg-white border border-slate-200 rounded-2xl p-4 mt-3">
          {compliant == null || editingAnswer ? (
            <>
              <p className="text-[15px] font-semibold text-slate-900">{dayWord}有照計畫嗎？</p>
              <div className="grid grid-cols-2 gap-2 mt-2.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={async () => { setShowReasons(false); const ok = await answer(true); if (ok) setEditingAnswer(false) }}
                  className={`h-11 rounded-xl border text-[15px] font-semibold disabled:opacity-50 ${compliant === true ? 'border-primary-600 text-primary-700 bg-primary-50' : 'border-slate-200 text-slate-700'}`}
                >有</button>
                <button type="button" disabled={busy} onClick={() => setShowReasons(true)} className={`h-11 rounded-xl border text-[15px] font-semibold disabled:opacity-50 ${showReasons || compliant === false ? 'border-primary-600 text-primary-700 bg-primary-50' : 'border-slate-200 text-slate-700'}`}>沒有</button>
              </div>
              {showReasons && (
                <div className="mt-3">
                  <p className="text-[13px] text-text-3 mb-2">原因（點一個就記下）</p>
                  <div className="flex flex-wrap gap-2">
                    {[...NONCOMPLIANT_REASONS, '不想說'].map(r => (
                      <button
                        key={r}
                        type="button"
                        disabled={busy}
                        onClick={async () => { const ok = await answer(false, r === '不想說' ? null : r); if (ok) { setShowReasons(false); setEditingAnswer(false) } }}
                        className={`h-9 px-3.5 rounded-full border text-[13px] font-medium disabled:opacity-50 ${reason === r ? 'border-primary-600 text-primary-700 bg-primary-50' : 'border-slate-200 text-slate-600'}`}
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="flex items-center justify-between gap-2">
              <p className="text-[15px] text-slate-700">
                {dayWord}：<b className="font-semibold text-slate-900">{compliant ? '有照計畫' : '沒照計畫'}</b>
                {compliant === false && reason && <span className="text-text-3">（{reason}）</span>}
              </p>
              <button type="button" onClick={() => { setEditingAnswer(true); setShowReasons(compliant === false) }} className="min-h-[44px] px-1 text-sm font-medium text-primary-600">
                改
              </button>
            </div>
          )}
        </div>
      )}

      {/* 備註 */}
      <div className="mt-3">
        {noteDraft == null ? (
          noteText ? (
            <button type="button" onClick={() => setNoteDraft(noteText)} className="w-full text-left bg-white border border-slate-200 rounded-2xl px-4 py-3">
              <span className="text-[13px] font-medium text-text-3">備註 · 點一下修改</span>
              <span className="block text-sm text-slate-700 whitespace-pre-wrap break-words mt-0.5">{noteText}</span>
            </button>
          ) : (
            <button type="button" onClick={() => setNoteDraft('')} className="min-h-[44px] px-1 text-sm font-medium text-primary-600">
              ＋ 新增備註 <span className="text-text-3 text-xs font-normal">（選填）</span>
            </button>
          )
        ) : (
          <div className="bg-white border border-slate-200 rounded-2xl p-3">
            <textarea
              value={noteDraft}
              onChange={e => setNoteDraft(e.target.value)}
              placeholder={`${dayWord}吃了什麼？有什麼特別情況？`}
              rows={2}
              aria-label="飲食備註"
              className="w-full px-3 py-2 border border-slate-200 rounded-xl text-[15px] focus:outline-none focus:ring-2 focus:ring-primary-500 resize-none placeholder:text-text-3"
            />
            <div className="flex justify-end gap-2 mt-2">
              <button type="button" onClick={() => setNoteDraft(null)} className="h-11 px-4 text-sm font-medium text-slate-600">取消</button>
              <button type="button" disabled={busy} onClick={saveNote} className="h-11 px-4 rounded-xl bg-primary-600 text-white text-sm font-semibold disabled:opacity-50">存備註</button>
            </div>
          </div>
        )}
      </div>

      {/* 最近 7 天（紅黃綠只用在這裡；看數字，不看自答） */}
      {hasTargets && targets.calories != null && (
        <>
          <div className="flex justify-between items-baseline mt-[22px] mb-2.5 mx-1">
            <h3 className="text-[17px] font-bold text-slate-900">最近 7 天</h3>
            {week.logged > 0 && <span className="text-sm font-medium text-primary-600 tabular-nums">達標 {week.ok} / {week.logged} 天</span>}
          </div>
          <div className="bg-white border border-slate-200 rounded-2xl p-4">
            <div className="flex justify-between">
              {week.days.map(d => {
                const st = d.status
                const bg = st === 'ok' ? 'bg-ok-bg' : st === 'warn' ? 'bg-warn-bg' : st === 'bad' ? 'bg-bad-bg' : ''
                const dot = st === 'ok' ? 'bg-ok' : st === 'warn' ? 'bg-warn' : st === 'bad' ? 'bg-bad' : ''
                const label = st === 'ok' ? '達標' : st === 'warn' ? '部分達標' : st === 'bad' ? '未達標' : '沒記'
                return (
                  <div key={d.date} className="flex flex-col items-center gap-1.5 text-xs text-text-3" aria-label={`${d.isThis ? dayWord : `週${d.label}`}：${label}`}>
                    <span className={`w-[30px] h-[30px] rounded-full flex items-center justify-center ${bg} ${d.isThis && !st ? 'border-2 border-dashed border-slate-300' : ''}`}>
                      {dot && <span className={`w-2 h-2 rounded-full ${dot}`} />}
                    </span>
                    {d.isThis ? <b className="text-primary-600">{isToday ? '今天' : dayWord}</b> : d.label}
                  </div>
                )
              })}
            </div>
            <div className="flex gap-3.5 text-xs text-text-3 mt-3">
              <span className="flex items-center gap-1"><i className="w-2 h-2 rounded-full bg-ok" />達標</span>
              <span className="flex items-center gap-1"><i className="w-2 h-2 rounded-full bg-warn" />部分達標</span>
              <span className="flex items-center gap-1"><i className="w-2 h-2 rounded-full bg-bad" />未達標</span>
            </div>
          </div>
        </>
      )}

      {sheetOpen && (
        <LogMealSheet
          onClose={() => setSheetOpen(false)}
          eaten={eaten}
          target={{ protein: targets.protein, carbs: targets.carbs, fat: targets.fat, calories: targets.calories }}
          onSubmitMeal={submitMeal}
          onSubmitRough={submitRough}
          simpleMode={simpleMode}
          clientId={clientId}
        />
      )}
    </div>
  )
}
