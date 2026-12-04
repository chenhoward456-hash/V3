'use client'

import { useState, useMemo, useRef, useEffect } from 'react'
import { Calendar, X, Plus, Scale, Activity, Dumbbell, Ruler, Heart } from 'lucide-react'
import LazyChart from '@/components/charts/LazyChart'
import { useMeasuredContainer } from '@/hooks/useMeasuredContainer'
import { getLocalDateStr, daysUntilDateTW } from '@/lib/date-utils'
import { projectWeightVerdict } from '@/lib/comp-projection'
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine } from 'recharts'
import { useToast } from '@/components/ui/Toast'
import { lineBindDeeplink } from '@/lib/line-links'
import { computeWeightTrend, rollingWeightAvg7 } from '@/lib/weight-trend'

interface BodyCompositionProps {
  latestBodyData: any
  prevBodyData: any
  bmi: string | null
  trendData: Record<string, any[]>
  bodyData: any[]
  clientId: string
  competitionEnabled?: boolean
  targetWeight?: number | null
  competitionDate?: string | null
  targetDate?: string | null
  simpleMode?: boolean
  goalType?: string | null
  prepPhase?: string | null
  tier?: string
  caloriesTarget?: number | null
  proteinTarget?: number | null
  height?: number | null
  hasLineBinding?: boolean
  uniqueCode?: string
  onMutate: (appliedTargets?: Record<string, number | undefined>) => void
}

function getWeightFeedback(
  newWeight: number,
  bodyData: any[],
  submittedDate: string,
  goalType?: string | null,
  targetWeight?: number | null,
  prepPhase?: string | null,
  competitionDate?: string | null,
  tier?: string,
): { message: string; emoji: string; teaser?: string } {
  // Priority 1: First record
  const pastRecords = bodyData.filter((r: any) => r.weight != null)
  if (pastRecords.length === 0) {
    return { message: '第一筆紀錄完成！持續記錄是最重要的一步', emoji: '🎉' }
  }

  // ── Peak Week context-aware feedback (highest priority) ──
  // 備賽 Peak Week 的體重變化有特殊意義，需要根據階段解讀
  if (prepPhase === 'peak_week' && competitionDate) {
    const compDate = new Date(competitionDate + 'T00:00:00')
    const submitted = new Date(submittedDate + 'T00:00:00')
    const daysOut = Math.round((compDate.getTime() - submitted.getTime()) / (1000 * 60 * 60 * 24))

    // Find previous weight for comparison
    const sorted = [...pastRecords].sort((a: any, b: any) => b.date.localeCompare(a.date))
    const prevRecord = sorted.find((r: any) => r.date < submittedDate && r.weight != null)
    const prevWeight = prevRecord?.weight
    const delta = prevWeight != null ? newWeight - prevWeight : null

    if (daysOut >= 4) {
      // Day 7-4: 耗竭期 — 體重應該下降
      if (delta != null && delta < -0.2) {
        return { message: `耗竭期體重下降 ${Math.abs(delta).toFixed(1)}kg，肝醣正在消耗，完全正常`, emoji: '✅' }
      }
      if (delta != null && delta > 0.2) {
        return { message: '耗竭期體重微升，可能是水分波動，不影響後續超補效果', emoji: '💧' }
      }
      return { message: '耗竭期進行中，持續記錄體重幫助追蹤肝醣消耗', emoji: '📋' }
    }

    if (daysOut === 3 || daysOut === 2) {
      // Day 3-2: 碳水超補期 — 體重上升是好事！
      if (delta != null && delta > 0) {
        return { message: `充碳中體重上升 +${delta.toFixed(1)}kg — 肝醣和水分正在回填肌肉，這是你要的效果！`, emoji: '🎯' }
      }
      if (delta != null && delta < -0.2) {
        return { message: '充碳後體重反而下降，這是超棒的訊號 — 代表身體在高效吸收碳水，肌肉飽滿度會很好', emoji: '🔥' }
      }
      return { message: '碳水超補進行中，肝醣正在儲存，持續跟著計畫走', emoji: '⚡' }
    }

    if (daysOut === 1) {
      // Day 1: Taper — 微調期
      if (delta != null && delta < 0) {
        return { message: '微調日體重回落，皮下水分正在排出，肌肉分離度會更清晰', emoji: '💎' }
      }
      return { message: '微調日，身體正在做最後調整，明天就是你的舞台', emoji: '🏆' }
    }

    if (daysOut === 0) {
      // Show day!
      return { message: '比賽日！你已經準備好了，去展現你的成果', emoji: '🏆' }
    }
  }

  // ── Competition phase (比賽日當天或之後) ──
  if (prepPhase === 'competition') {
    return { message: '比賽階段，專注在恢復和享受成果', emoji: '🏆' }
  }

  // ── Consecutive recording streaks ──
  const dateSet = new Set(pastRecords.map((r: any) => r.date))
  dateSet.add(submittedDate)
  const baseDate = new Date(submittedDate + 'T00:00:00')
  let consecutiveDays = 0
  for (let i = 0; i < dateSet.size + 1; i++) {
    const d = new Date(baseDate)
    d.setDate(d.getDate() - i)
    const dateStr = d.toISOString().split('T')[0]
    if (dateSet.has(dateStr)) {
      consecutiveDays++
    } else {
      break
    }
  }

  if (consecutiveDays >= 7) {
    return { message: `連續記錄 ${consecutiveDays} 天了！一致性是最大的武器`, emoji: '🔥' }
  }
  if (consecutiveDays >= 3) {
    return { message: `已連續記錄 ${consecutiveDays} 天，養成習慣中`, emoji: '💪' }
  }

  // ── Weekly trend calculation ──
  const today = new Date(submittedDate + 'T00:00:00')
  const thisWeekWeights: number[] = [newWeight]
  const lastWeekWeights: number[] = []

  for (const r of pastRecords) {
    if (r.date === submittedDate) continue
    const daysAgo = Math.floor((today.getTime() - new Date(r.date + 'T00:00:00').getTime()) / (1000 * 60 * 60 * 24))
    if (daysAgo >= 0 && daysAgo < 7) {
      thisWeekWeights.push(r.weight)
    } else if (daysAgo >= 7 && daysAgo < 14) {
      lastWeekWeights.push(r.weight)
    }
  }

  const avg = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / arr.length
  const hasWeeklyData = thisWeekWeights.length >= 1 && lastWeekWeights.length >= 1
  const weeklyChange = hasWeeklyData ? avg(thisWeekWeights) - avg(lastWeekWeights) : null

  // 情境化 teaser：停滯時比平時更有說服力
  let freeTeaser: string | undefined
  if (tier === 'free' && pastRecords.length >= 7) {
    if (weeklyChange !== null && Math.abs(weeklyChange) <= 0.1) {
      freeTeaser = '體重卡住了？升級後系統會自動幫你調整熱量突破停滯'
    } else if (weeklyChange !== null && goalType === 'cut' && weeklyChange > 0.1) {
      freeTeaser = '減脂期體重上升？升級後系統會根據趨勢自動校正你的目標'
    } else {
      freeTeaser = '升級後系統會自動分析你的趨勢，每週調整飲食目標'
    }
  }

  // ── Cut (減脂) phase ──
  if (goalType === 'cut' && weeklyChange !== null) {
    if (weeklyChange < -0.1) {
      return { message: `本週趨勢下降 ${Math.abs(weeklyChange).toFixed(1)}kg，穩定進步中`, emoji: '📉', teaser: freeTeaser }
    }
    if (weeklyChange >= -0.1 && weeklyChange <= 0.1) {
      return { message: '體重穩定中，不一定是停滯 — 持續保持', emoji: '⚖️', teaser: freeTeaser }
    }
    return { message: '短期波動很正常，看週均趨勢比較準', emoji: '📊', teaser: freeTeaser }
  }

  // ── Bulk (增肌) phase ──
  if (goalType === 'bulk' && weeklyChange !== null) {
    if (weeklyChange > 0.5) {
      return { message: '增重速度偏快，注意控制增脂比例', emoji: '⚠️', teaser: freeTeaser }
    }
    if (weeklyChange > 0) {
      return { message: '增重節奏很好，繼續保持', emoji: '💪', teaser: freeTeaser }
    }
    if (weeklyChange < 0) {
      return { message: '增肌期體重微降，留意熱量是否充足', emoji: '🍽️', teaser: freeTeaser }
    }
    return { message: '體重持平，確認熱量盈餘是否足夠', emoji: '📊', teaser: freeTeaser }
  }

  // ── Close to target weight ──
  if (targetWeight != null) {
    const gap = Math.abs(newWeight - targetWeight)
    if (gap < 2) {
      return { message: `離目標只剩 ${gap.toFixed(1)}kg，快到了！`, emoji: '🎯' }
    }
  }

  // ── Default ──
  return { message: '已記錄，保持規律量測', emoji: '✅', teaser: freeTeaser }
}

export default function BodyComposition({
  latestBodyData, prevBodyData, bmi, trendData, bodyData, clientId, competitionEnabled, targetWeight, competitionDate, targetDate, simpleMode, goalType, prepPhase, tier, caloriesTarget, proteinTarget, height, hasLineBinding, uniqueCode, onMutate
}: BodyCompositionProps) {
  const [trendType, setTrendType] = useState<'weight' | 'body_fat'>('weight')
  const [showModal, setShowModal] = useState(false)
  const { ref: trajChartRef, measured: trajChartMeasured } = useMeasuredContainer()
  const { showToast } = useToast()
  const [nudgeDismissed, setNudgeDismissed] = useState(() => {
    if (typeof window === 'undefined') return false
    const ts = localStorage.getItem('hp_upgrade_nudge_dismissed')
    return !!ts && Date.now() - parseInt(ts) < 7 * 86400000
  })
  const [firstRecordInsight, setFirstRecordInsight] = useState<{ weight: number; bmiVal: string; targetGap: number | null; weeksToGoal: number | null; calories: number | null; protein: number | null } | null>(null)
  const [nutritionAdjusted, setNutritionAdjusted] = useState<{ message?: string; calories?: number; protein?: number; carbs?: number; fat?: number; adjusted?: boolean } | null>(null)
  const timerRefs = useRef<ReturnType<typeof setTimeout>[]>([])
  useEffect(() => {
    return () => { timerRefs.current.forEach(t => clearTimeout(t)) }
  }, [])
  const todayStr = getLocalDateStr()
  // entryMode 分流：'weight' = 每日早晨空腹體重（只寫 weight、驅動趨勢與引擎）；
  // 'inbody' = InBody 量測（體脂/肌肉/內臟 + InBody 自己的體重 inbody_weight，永遠不碰 weight 趨勢）。
  const [entryMode, setEntryMode] = useState<'weight' | 'inbody'>('weight')
  const [form, setForm] = useState({
    date: todayStr,
    weight: '', body_fat: '', muscle_mass: '', height: '', visceral_fat: '', inbody_weight: ''
  })

  // 選定日期是否已有紀錄
  const existingRecord = bodyData?.find((r: any) => r.date === form.date) || null
  const isUpdate = !!existingRecord

  // 7 日移動平均線（備賽模式）
  // 每個點＝日曆上含當天往前 7 天的平均（lib/weight-trend.ts rollingWeightAvg7），
  // 跟下面「近 7 天平均」文字、首頁 7 天平均同一個定義；不是「最近 7 筆」（紀錄稀疏時會混進幾個月前的數字）
  const weightMAData = useMemo(() => {
    if (!bodyData?.length) return null
    const daily = rollingWeightAvg7(bodyData)
    if (daily.length < 3) return null
    return daily.map((d, idx) => {
      const prev = idx > 0 ? daily[idx - 1].date : null
      const gapDays = prev ? Math.round((Date.parse(d.date) - Date.parse(prev)) / 86400000) : 0
      return {
        date: `${d.date.slice(5, 7)}/${d.date.slice(8, 10)}`,
        rawDate: d.date,
        value: d.weight,
        ma7: d.avg7,
        // 跟前一筆相隔超過 7 天：圖上標「⋯」，不要讓兩個多月的空檔看起來像相鄰兩天
        gapBefore: gapDays > 7,
      }
    })
  }, [bodyData])

  // 某個欄位最新有值那筆的日期（體脂／肌肉量常常是幾個月前的 InBody，要標出來）
  const latestFieldDate = (field: 'weight' | 'body_fat' | 'muscle_mass'): string | null => {
    let best: string | null = null
    for (const r of (bodyData ?? []) as any[]) {
      if (r?.[field] == null || !r.date) continue
      if (best == null || r.date > best) best = r.date
    }
    return best
  }

  // 7 天平均＋比上週：跟首頁同一個函式（lib/weight-trend.ts，日曆 7 天，不是「最近 7 筆」）
  const weightTrend = useMemo(() => computeWeightTrend(bodyData ?? [], getLocalDateStr()), [bodyData])

  // 體重軌跡 vs 目標體重（含預測線）。有比賽日就用比賽日；沒有就用自訂目標日 target_date，
  // 讓「非比賽、自己設期限」的學員（例如純減脂到某天）也能看到到期日預測。
  // 預測走共用 projectWeightVerdict（14 天窗、真實日期回歸、容差 1.0kg）——
  // 與今日分頁作戰室、教練端 /admin 備賽倒數同一套，三處數字必須一致。
  // （舊版用「最後 14 筆、索引當天數」自己回歸，紀錄稀疏時斜率會被灌水）
  const trajectoryData = useMemo(() => {
    const deadline = competitionDate || targetDate
    if (!competitionEnabled || !targetWeight || !deadline || !weightMAData || weightMAData.length < 3) return null

    const compDate = new Date(deadline)
    const now = new Date()
    const daysToComp = daysUntilDateTW(deadline)
    if (daysToComp < 0) return null // 期限已過

    const verdict = projectWeightVerdict(
      (bodyData || []).map((b: any) => ({ date: b.date, value: b.weight })),
      deadline,
      targetWeight
    )
    if (!verdict) return null // 近 14 天資料不足 → 跟作戰室一樣不硬給預測

    const slope = verdict.slopePerWeek / 7
    const lastMA = weightMAData[weightMAData.length - 1].ma7
    const predictedWeight = Math.round(verdict.projected * 10) / 10

    // 構建圖表數據：實際數據 + 預測延伸
    const chartData: { date: string; actual: number | null; ma7: number | null; predicted: number | null }[] = []

    // 加入歷史數據（最近 30 天）
    const recent30 = weightMAData.slice(-30)
    recent30.forEach((d) => {
      chartData.push({
        date: d.date,
        actual: d.value,
        ma7: d.ma7,
        predicted: null,
      })
    })

    // 從最後一個 MA7 開始預測到比賽日
    const lastEntry = recent30[recent30.length - 1]
    // 把最後一個點也加到 predicted 讓線連接
    chartData[chartData.length - 1].predicted = lastEntry.ma7

    // 每 3 天加一個預測點（或到比賽日）；線從最後的 MA7 連到共用預測值，終點與作戰室一致
    const interval = Math.max(1, Math.min(3, Math.floor(daysToComp / 6)))
    for (let day = interval; day <= daysToComp; day += interval) {
      const predDate = new Date(now)
      predDate.setDate(now.getDate() + day)
      const predWeight = Math.round((lastMA + (predictedWeight - lastMA) * (day / daysToComp)) * 10) / 10
      chartData.push({
        date: predDate.toLocaleDateString('zh-TW', { month: '2-digit', day: '2-digit' }),
        actual: null,
        ma7: null,
        predicted: predWeight,
      })
    }

    // 確保比賽日那天有一個點
    const compDateStr = compDate.toLocaleDateString('zh-TW', { month: '2-digit', day: '2-digit' })
    const lastChartDate = chartData[chartData.length - 1]?.date
    if (lastChartDate !== compDateStr) {
      chartData.push({
        date: compDateStr,
        actual: null,
        ma7: null,
        predicted: predictedWeight,
      })
    }

    // 計算 Y 軸範圍
    const allValues = [
      ...chartData.map(d => d.actual).filter((v): v is number => v != null),
      ...chartData.map(d => d.ma7).filter((v): v is number => v != null),
      ...chartData.map(d => d.predicted).filter((v): v is number => v != null),
      targetWeight,
    ]
    const minY = Math.floor(Math.min(...allValues) - 1)
    const maxY = Math.ceil(Math.max(...allValues) + 1)

    const diff = Math.abs(verdict.gap)
    const onTrack = verdict.onTrack

    return { chartData, predictedWeight, daysToComp, slope, lastMA, minY, maxY, onTrack, diff, isComp: !!competitionDate }
  }, [competitionEnabled, targetWeight, competitionDate, targetDate, weightMAData, bodyData])

  // 記 InBody：只送體脂/肌肉/內臟 + InBody 體重(inbody_weight)，不送 weight → 不碰體重趨勢/引擎。
  const handleSubmitInbody = async () => {
    const hasAny = form.inbody_weight || form.body_fat || form.muscle_mass || form.visceral_fat
    if (!hasAny) { showToast('至少填一項 InBody 數據', 'error'); return }
    try {
      const res = await fetch('/api/body-composition', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId, date: form.date,
          inbodyWeight: form.inbody_weight ? parseFloat(form.inbody_weight) : null,
          bodyFat: form.body_fat ? parseFloat(form.body_fat) : null,
          muscleMass: form.muscle_mass ? parseFloat(form.muscle_mass) : null,
          visceralFat: form.visceral_fat ? parseFloat(form.visceral_fat) : null,
          height: form.height ? parseFloat(form.height) : null,
        })
      })
      if (!res.ok) throw new Error('保存失敗')
      setShowModal(false)
      setForm({ date: getLocalDateStr(), weight: '', body_fat: '', muscle_mass: '', height: '', visceral_fat: '', inbody_weight: '' })
      onMutate()
      showToast('InBody 數據已記錄（不影響每日體重趨勢）', 'success', '📊')
    } catch { showToast('儲存失敗，請重試', 'error') }
  }

  const handleSubmit = async () => {
    if (entryMode === 'inbody') return handleSubmitInbody()
    if (!form.weight || form.weight.trim() === '') { showToast('請輸入體重', 'error'); return }
    const weight = parseFloat(form.weight)
    if (isNaN(weight) || weight < 20 || weight > 300) { showToast('體重請輸入 20-300kg 之間的數值', 'error'); return }
    try {
      const res = await fetch('/api/body-composition', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId, date: form.date, weight })
      })
      if (!res.ok) throw new Error('保存失敗')
      const result = await res.json()
      const submittedDate = form.date
      setShowModal(false)
      setForm({ date: getLocalDateStr(), weight: '', body_fat: '', muscle_mass: '', height: '', visceral_fat: '', inbody_weight: '' })
      // 營養素引擎結果（只在有調整時顯示）
      const na = result?.data?.nutritionAdjusted
      if (na?.adjusted) {
        // Optimistic update: 引擎已寫入 DB，直接同步 SWR 快取
        onMutate({
          calories_target: na.calories,
          protein_target: na.protein,
          carbs_target: na.carbs,
          fat_target: na.fat,
        })
      } else {
        onMutate()
      }
      const isFirstRecord = bodyData.filter((r: any) => r.weight != null).length === 0
      if (isFirstRecord) {
        // First weight: show insight card instead of generic toast
        const h = height || 170
        const bmiCalc = (weight / ((h / 100) ** 2)).toFixed(1)
        const gap = targetWeight ? Math.abs(weight - targetWeight) : null
        const rate = goalType === 'bulk' ? 0.25 : 0.5
        const weeks = gap ? Math.ceil(gap / rate) : null
        setFirstRecordInsight({
          weight,
          bmiVal: bmiCalc,
          targetGap: gap ? Math.round(gap * 10) / 10 : null,
          weeksToGoal: weeks,
          calories: caloriesTarget ?? null,
          protein: proteinTarget ?? null,
        })
        showToast('第一筆體重記錄完成！', 'success', '🎉')
      } else {
        const feedback = getWeightFeedback(weight, bodyData, submittedDate, goalType, targetWeight, prepPhase, competitionDate, tier)
        showToast(feedback.message, 'success', feedback.emoji)
        if (feedback.teaser) {
          const t = setTimeout(() => showToast(feedback.teaser!, 'info', '🔒'), 2500)
          timerRefs.current.push(t)
        }
      }
      if (na?.adjusted) {
        const t1 = setTimeout(() => {
          setNutritionAdjusted({ message: na.message, calories: na.calories, protein: na.protein, carbs: na.carbs, fat: na.fat, adjusted: true })
          const t2 = setTimeout(() => setNutritionAdjusted(null), 5000)
          timerRefs.current.push(t2)
        }, 2200)
        timerRefs.current.push(t1)
      }
    } catch { showToast('儲存失敗，請重試', 'error') }
  }

  // 體重波動解釋：當日與前次差距在 0.3-1.5kg 時顯示科學解釋
  const weightFluctuationNote = useMemo(() => {
    const curr = latestBodyData?.weight
    const prev = prevBodyData?.weight
    if (curr == null || prev == null) return null
    const diff = curr - prev
    const absDiff = Math.abs(diff)
    if (absDiff < 0.3 || absDiff > 2.0) return null

    if (diff > 0) {
      // 體重上升
      if (absDiff <= 1.0) {
        return { text: `體重上升 ${absDiff.toFixed(1)}kg 屬正常日間波動，可能來自鈉攝取、碳水儲存、或水分滯留。建議觀察 7 日移動平均趨勢。`, color: 'blue' }
      }
      return { text: `體重上升 ${absDiff.toFixed(1)}kg，可能因高碳水餐後糖原+水分儲存（每 1g 糖原攜帶 3g 水）。若非持續上升趨勢，無需擔心。`, color: 'amber' }
    } else {
      // 體重下降
      if (absDiff <= 1.0) {
        return { text: `體重下降 ${absDiff.toFixed(1)}kg，可能包含水分流失。持續觀察週均趨勢更準確。`, color: 'green' }
      }
      return { text: `體重下降 ${absDiff.toFixed(1)}kg，短期快速下降通常以水分為主。確保飲水充足、蛋白質達標。`, color: 'amber' }
    }
  }, [latestBodyData, prevBodyData])

  return (
    <>
      {nutritionAdjusted && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[100] text-white px-5 py-3 rounded-xl shadow-lg max-w-sm animate-slide-in-down bg-primary-600">
          <div>
            <p className="text-sm font-medium">營養目標已自動調整</p>
            {nutritionAdjusted.calories && (
              <p className="text-xs text-primary-100 mt-0.5">
                {nutritionAdjusted.calories} kcal　P {nutritionAdjusted.protein || '--'}g　C {nutritionAdjusted.carbs || '--'}g　F {nutritionAdjusted.fat || '--'}g
              </p>
            )}
          </div>
        </div>
      )}

      {/* 第一筆體重洞察卡片 — 記完第一筆後立刻顯示有價值的分析 */}
      {firstRecordInsight && (
        <div className="bg-white border border-slate-200 rounded-2xl p-5 mb-4 animate-fade-in">
          <h3 className="text-base font-bold text-gray-900 mb-3">你的起點分析</h3>
          <div className="grid grid-cols-2 gap-3 mb-4">
            <div className="bg-slate-50 rounded-xl p-3 text-center">
              <p className="text-[11px] text-gray-500">目前體重</p>
              <p className="text-xl font-bold text-gray-900 tabular-nums">{firstRecordInsight.weight} <span className="text-sm font-normal">kg</span></p>
            </div>
            <div className="bg-slate-50 rounded-xl p-3 text-center">
              <p className="text-[11px] text-gray-500">BMI</p>
              <p className="text-xl font-bold text-gray-900 tabular-nums">{firstRecordInsight.bmiVal}</p>
            </div>
            {firstRecordInsight.calories && (
              <div className="bg-slate-50 rounded-xl p-3 text-center">
                <p className="text-[11px] text-gray-500">每日熱量預算</p>
                <p className="text-xl font-bold text-primary-600 tabular-nums">{firstRecordInsight.calories} <span className="text-sm font-normal">kcal</span></p>
              </div>
            )}
            {firstRecordInsight.protein && (
              <div className="bg-slate-50 rounded-xl p-3 text-center">
                <p className="text-[11px] text-gray-500">蛋白質目標</p>
                <p className="text-xl font-bold text-slate-900 tabular-nums">{firstRecordInsight.protein} <span className="text-sm font-normal">g</span></p>
              </div>
            )}
          </div>
          {firstRecordInsight.targetGap != null && firstRecordInsight.weeksToGoal != null && (
            <div className="bg-slate-50 rounded-xl p-3 mb-3">
              <p className="text-sm text-gray-700 leading-relaxed">
                距離目標還有 <span className="font-bold text-primary-600 tabular-nums">{firstRecordInsight.targetGap} kg</span>，
                以每週 {goalType === 'bulk' ? '0.25' : '0.5'} kg 的速度，
                預估 <span className="font-bold text-primary-600">{firstRecordInsight.weeksToGoal <= 4 ? `${firstRecordInsight.weeksToGoal} 週` : `約 ${Math.round(firstRecordInsight.weeksToGoal / 4.3)} 個月`}</span>可達成。
              </p>
            </div>
          )}
          <div className="bg-primary-600 text-white rounded-xl p-3 text-center">
            <p className="text-sm font-bold">明天再量一次，系統就能開始追蹤你的{goalType === 'bulk' ? '增肌' : '減脂'}進度</p>
          </div>

          {/* LINE 綁定 — 嵌入洞察卡片作為「下一步」 */}
          {!hasLineBinding && uniqueCode && (
            <div className="mt-3 bg-[#06C755]/10 border-2 border-[#06C755]/40 rounded-xl p-4">
              <p className="text-sm font-bold text-gray-800 mb-1">下一步：綁定 LINE</p>
              <p className="text-xs text-gray-600 mb-3">綁定後明天會自動提醒你量體重，用訊息就能記錄。</p>
              <div className="flex gap-2">
                {/* 稽核 P-08：改用帶代碼的深連結（同 OnboardingChecklist）——沒加好友會先導加好友，已加就直接開對話框帶好「綁定 代碼」 */}
                <a
                  href={lineBindDeeplink(uniqueCode)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex-1 bg-[#06C755] text-white text-sm font-bold py-2.5 rounded-lg text-center hover:bg-[#05a84a] transition-colors"
                >
                  1. 開 LINE 綁定
                </a>
                <button
                  onClick={async () => {
                    // 稽核 P-08：LINE 內建瀏覽器／非 https 可能沒有 navigator.clipboard，原本點了完全沒反應。
                    // 依序試 clipboard API → execCommand 備援 → 都不行就把指令秀出來請他手打。
                    const text = `綁定 ${uniqueCode}`
                    let copied = false
                    try {
                      if (navigator.clipboard) {
                        await navigator.clipboard.writeText(text)
                        copied = true
                      }
                    } catch { /* 走備援 */ }
                    if (!copied) {
                      try {
                        const ta = document.createElement('textarea')
                        ta.value = text
                        ta.setAttribute('readonly', '')
                        ta.style.position = 'fixed'
                        ta.style.opacity = '0'
                        document.body.appendChild(ta)
                        ta.select()
                        copied = document.execCommand('copy')
                        document.body.removeChild(ta)
                      } catch { /* 最後手段：直接告訴他要打什麼 */ }
                    }
                    if (copied) showToast('已複製！貼到 LINE 對話送出即可', 'success')
                    else showToast(`這裡沒辦法自動複製，請在 LINE 輸入：${text}`, 'info')
                  }}
                  className="flex-1 bg-white border-2 border-[#06C755] text-[#06C755] text-sm font-bold py-2.5 rounded-lg text-center hover:bg-[#06C755]/5 transition-colors"
                >
                  2. 複製指令
                </button>
              </div>
            </div>
          )}

          <button
            onClick={() => setFirstRecordInsight(null)}
            className="w-full mt-2 text-xs text-gray-400 hover:text-gray-600"
          >
            收起
          </button>
        </div>
      )}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 mb-6">
        <h2 className="text-2xl font-semibold text-gray-900 mb-4">身體數據追蹤</h2>

        <div className={`grid ${simpleMode ? 'grid-cols-2' : 'grid-cols-2 md:grid-cols-4'} gap-3 mb-6`}>
          {[
            { label: '體重', value: latestBodyData?.weight, prev: prevBodyData?.weight, unit: 'kg', lowerBetter: true },
            { label: '體脂', value: latestBodyData?.body_fat, prev: prevBodyData?.body_fat, unit: '%', lowerBetter: true },
            ...(!simpleMode ? [
              { label: 'BMI', value: bmi ? parseFloat(bmi) : null, prev: null, unit: '', lowerBetter: false },
              { label: '肌肉量', value: latestBodyData?.muscle_mass, prev: prevBodyData?.muscle_mass, unit: 'kg', lowerBetter: false },
            ] : []),
          ].map(({ label, value, prev, unit, lowerBetter }) => {
            // 每格各自取「最新有值的那筆」→ 不是同一天量的就把日期寫出來，別讓 7/2 的體脂看起來像今天的
            const field = label === '體重' ? 'weight' : label === '體脂' ? 'body_fat' : label === '肌肉量' ? 'muscle_mass' : null
            const fieldDate = field ? latestFieldDate(field) : null
            const weightDate = latestFieldDate('weight')
            const showDate = value != null && fieldDate && label !== '體重' && fieldDate !== weightDate
            return (
            <div key={label} className="bg-slate-50 rounded-xl p-4">
              <p className="text-xs text-gray-500 mb-1">
                {label}
                {showDate && <span className="ml-1 text-[11px] text-gray-400 tabular-nums">（{Number(fieldDate!.slice(5, 7))}/{Number(fieldDate!.slice(8, 10))} 量）</span>}
              </p>
              <p className="text-xl font-bold text-gray-900 tabular-nums">
                {value != null ? `${value}${unit ? ` ${unit}` : ''}` : '--'}
              </p>
              {value == null && label === 'BMI' && (
                <p className="text-[11px] text-gray-400 mt-0.5">還沒有身高資料，記一次身高就會算</p>
              )}
              {value == null && label === '肌肉量' && (
                <p className="text-[11px] text-gray-400 mt-0.5">記一次 InBody 就會顯示</p>
              )}
              {prev != null && value != null && prev !== value && (
                <p className={`text-xs mt-1 tabular-nums ${(lowerBetter ? value < prev : value > prev) ? 'text-emerald-600' : 'text-rose-500'}`}>
                  {(lowerBetter ? value < prev : value > prev) ? (lowerBetter ? '↓' : '↑') : (lowerBetter ? '↑' : '↓')}
                  {Math.abs(value - prev).toFixed(1)}{unit}
                </p>
              )}
            </div>
            )
          })}
        </div>

        {/* 跟上週比（體重） */}
        {(() => {
          // 跟首頁「7 天平均／比上週」同一個函式（近 7 天 vs 前 7 天）；資料不足就不顯示這張
          if (weightTrend.trend === 'insufficient' || weightTrend.avg7 == null || weightTrend.prevAvg7 == null || weightTrend.delta == null) return null
          const thisAvg = weightTrend.avg7
          const lastAvg = weightTrend.prevAvg7
          const change = weightTrend.delta
          // Lower weight is generally the goal (cut) — green for decrease
          const isPositive = targetWeight != null ? (change < 0 === targetWeight < lastAvg) : change < 0
          return (
            <div className={`rounded-xl px-4 py-3 mb-4 border ${isPositive ? 'bg-emerald-50 border-emerald-100' : 'bg-rose-50 border-rose-100'}`}>
              <p className="text-xs font-semibold text-gray-700 mb-2">跟上週比</p>
              <div className="flex items-center justify-between">
                <div className="text-center">
                  <p className="text-[11px] text-gray-400">前 7 天均值</p>
                  <p className="text-sm font-bold text-gray-700 tabular-nums">{lastAvg.toFixed(1)} kg</p>
                </div>
                <div className="text-center">
                  <p className="text-[11px] text-gray-400">近 7 天均值</p>
                  <p className="text-sm font-bold text-gray-700 tabular-nums">{thisAvg.toFixed(1)} kg</p>
                </div>
                <div className="text-center">
                  <p className="text-[11px] text-gray-400">變化</p>
                  <p className={`text-sm font-bold tabular-nums ${isPositive ? 'text-emerald-600' : 'text-rose-500'}`}>
                    {change > 0 ? '+' : ''}{change.toFixed(1)} kg
                  </p>
                </div>
              </div>
            </div>
          )
        })()}

        {/* 體重波動科學解釋（簡單模式隱藏） */}
        {!simpleMode && weightFluctuationNote && (
          <div className={`rounded-xl px-4 py-3 mb-4 flex items-start gap-2 ${
            weightFluctuationNote.color === 'blue' ? 'bg-primary-50 border border-primary-100' :
            weightFluctuationNote.color === 'green' ? 'bg-emerald-50 border border-emerald-100' :
            'bg-amber-50 border border-amber-100'
          }`}>
            <p className={`text-xs leading-relaxed ${
              weightFluctuationNote.color === 'blue' ? 'text-primary-700' :
              weightFluctuationNote.color === 'green' ? 'text-emerald-700' :
              'text-amber-700'
            }`}>
              {weightFluctuationNote.text}
            </p>
          </div>
        )}

        {/* 空白狀態引導 */}
        {bodyData.length < 7 && (
          <div className="bg-primary-50 border border-primary-100 rounded-xl px-4 py-3 mb-4">
            <p className="text-xs text-primary-700">
              {bodyData.length === 0
                ? '記錄你的第一筆身體數據，開始追蹤變化'
                : `再記錄 ${7 - bodyData.length} 天就能看到完整的趨勢線`}
            </p>
          </div>
        )}

        {/* 免費用戶情境升級提示 — 在痛點時刻出現，關掉後 7 天不再顯示 */}
        {tier === 'free' && (() => {
          if (nudgeDismissed) return null

          const weightRecords = bodyData.filter((r: any) => r.weight != null).sort((a: any, b: any) => b.date.localeCompare(a.date))
          if (weightRecords.length < 7) return null

          // 偵測停滯：最近 7 筆體重高低差 < 0.3kg
          const recent7 = weightRecords.slice(0, 7).map((r: any) => r.weight as number)
          const range = Math.max(...recent7) - Math.min(...recent7)
          const isPlateau = range <= 0.3

          // 偵測方向錯誤：目標減脂但週均在上升
          const thisWeek = weightRecords.filter((r: any) => {
            const daysAgo = Math.floor((Date.now() - new Date(r.date + 'T00:00:00').getTime()) / 86400000)
            return daysAgo < 7
          }).map((r: any) => r.weight as number)
          const lastWeek = weightRecords.filter((r: any) => {
            const daysAgo = Math.floor((Date.now() - new Date(r.date + 'T00:00:00').getTime()) / 86400000)
            return daysAgo >= 7 && daysAgo < 14
          }).map((r: any) => r.weight as number)
          const thisAvg = thisWeek.length > 0 ? thisWeek.reduce((a, b) => a + b, 0) / thisWeek.length : null
          const lastAvg = lastWeek.length > 0 ? lastWeek.reduce((a, b) => a + b, 0) / lastWeek.length : null
          const isWrongDirection = goalType === 'cut' && thisAvg != null && lastAvg != null && thisAvg > lastAvg + 0.1

          let nudgeTitle = ''
          let nudgeDesc = ''
          let nudgeFeature = 'weight_analysis'

          if (isPlateau) {
            nudgeTitle = `體重停滯中 — 最近 7 筆波動僅 ${range.toFixed(1)}kg`
            nudgeDesc = '升級後系統會自動偵測停滯，並調整你的每日熱量目標突破瓶頸'
            nudgeFeature = 'plateau_break'
          } else if (isWrongDirection) {
            nudgeTitle = '體重趨勢往上，跟減脂目標不一致'
            nudgeDesc = '升級後系統會根據你的真實 TDEE 自動校正熱量，不用自己猜該吃多少'
            nudgeFeature = 'auto_adjust'
          } else if (weightRecords.length >= 14) {
            nudgeTitle = `已累積 ${weightRecords.length} 筆數據，足夠啟動 AI 自動調整`
            nudgeDesc = '升級後系統每週自動分析趨勢、校正 TDEE、調整巨量營養素，你只需要繼續記錄'
            nudgeFeature = 'ai_engine'
          } else {
            return null
          }

          return (
            <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 mb-4">
              <div className="flex items-start gap-2">
                <div className="flex-1">
                  <p className="text-xs font-semibold text-gray-800">{nudgeTitle}</p>
                  <p className="text-xs text-primary-700 leading-relaxed mt-0.5">{nudgeDesc}</p>
                  <a href={`/join?tier=self_managed&from=free&trigger=${nudgeFeature}`} className="text-xs text-primary-600 font-semibold hover:underline mt-1.5 inline-block">
                    了解自主管理方案（$499/月）→
                  </a>
                </div>
                <button
                  onClick={() => { localStorage.setItem('hp_upgrade_nudge_dismissed', Date.now().toString()); setNudgeDismissed(true) }}
                  className="text-gray-400 hover:text-gray-600 text-xs p-1 shrink-0"
                  aria-label="關閉提示"
                >
                  ✕
                </button>
              </div>
            </div>
          )
        })()}

        {/* 趨勢切換（簡單模式只看體重，不顯示切換） */}
        {!simpleMode && (
          <div className="flex space-x-2 mb-4">
            {(['weight', 'body_fat'] as const).map(type => (
              <button
                key={type}
                onClick={() => setTrendType(type)}
                className={`px-4 py-2 rounded-lg text-sm font-medium ${
                  trendType === type ? 'bg-primary-600 text-white' : 'bg-gray-200 text-gray-700'
                }`}
              >
                {type === 'weight' ? '體重趨勢' : '體脂趨勢'}
              </button>
            ))}
          </div>
        )}

        <div className="h-64 w-full min-w-0">
          <LazyChart data={trendData[simpleMode ? 'weight' : trendType] || []} height={256} stroke="#3D6E9E" strokeWidth={2} />
        </div>

        {/* 體重軌跡 vs 目標體重（備賽模式） */}
        {trajectoryData && targetWeight && (
          <div className="mt-4 border-t border-slate-200 pt-4">
            <div className="flex items-center justify-between mb-3">
              <p className="text-sm font-medium text-gray-700">體重軌跡 vs 目標</p>
              <div className="flex items-center gap-3 text-[11px] text-gray-400">
                <span className="flex items-center gap-1"><span className="w-3 h-0.5 bg-primary-400 inline-block rounded" /> 實際</span>
                <span className="flex items-center gap-1"><span className="w-3 h-0.5 bg-orange-400 inline-block rounded" /> 7日均</span>
                <span className="flex items-center gap-1"><span className="w-3 h-0.5 bg-gray-400 inline-block rounded" style={{borderTop: '2px dashed #9ca3af', height: 0}} /> 預測</span>
                <span className="flex items-center gap-1"><span className="w-3 h-0.5 bg-red-400 inline-block rounded" style={{borderTop: '2px dashed #f87171', height: 0}} /> 目標</span>
              </div>
            </div>

            <div className="h-56 w-full min-w-0" ref={trajChartRef}>
              {trajChartMeasured && (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={trajectoryData.chartData} margin={{ top: 5, right: 10, left: -10, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
                  <XAxis dataKey="date" fontSize={10} tick={{ fill: '#9ca3af' }} interval="preserveStartEnd" />
                  <YAxis domain={[trajectoryData.minY, trajectoryData.maxY]} fontSize={10} tick={{ fill: '#9ca3af' }} />
                  <Tooltip
                    contentStyle={{ backgroundColor: 'rgba(0,0,0,0.85)', borderRadius: 8, border: 'none', fontSize: 12 }}
                    labelStyle={{ color: '#ccc' }}
                    formatter={(value: any, name: any) => {
                      const labels: Record<string, string> = { actual: '實際體重', ma7: '7日均值', predicted: '預測' }
                      return [`${value} kg`, labels[name as string] || name]
                    }}
                  />
                  <ReferenceLine
                    y={targetWeight}
                    stroke="#f87171"
                    strokeDasharray="6 3"
                    strokeWidth={1.5}
                    label={{ value: `目標 ${targetWeight}kg`, position: 'right', fontSize: 10, fill: '#f87171' }}
                  />
                  <Line type="monotone" dataKey="actual" stroke="#3D6E9E" strokeWidth={1.5} dot={{ r: 2, fill: '#3D6E9E' }} connectNulls={false} />
                  <Line type="monotone" dataKey="ma7" stroke="#f97316" strokeWidth={2} dot={{ r: 2, fill: '#f97316' }} connectNulls={false} />
                  <Line type="monotone" dataKey="predicted" stroke="#9ca3af" strokeWidth={1.5} strokeDasharray="4 3" dot={{ r: 2, fill: '#9ca3af' }} connectNulls={false} />
                </LineChart>
              </ResponsiveContainer>
              )}
            </div>

            {/* 資訊摘要 */}
            <div className="grid grid-cols-2 gap-3 mt-3">
              <div className="bg-gray-50 rounded-xl p-3">
                <p className="text-[11px] text-gray-400 mb-0.5">目前體重（7日均）</p>
                <p className="text-lg font-bold text-orange-600 tabular-nums">{trajectoryData.lastMA} kg</p>
              </div>
              <div className="bg-gray-50 rounded-xl p-3">
                <p className="text-[11px] text-gray-400 mb-0.5">目標體重</p>
                <p className="text-lg font-bold text-red-500 tabular-nums">{targetWeight} kg</p>
              </div>
              <div className="bg-gray-50 rounded-xl p-3">
                <p className="text-[11px] text-gray-400 mb-0.5">{trajectoryData.isComp ? '預測比賽日體重' : '預測目標日體重'}</p>
                <p className={`text-lg font-bold tabular-nums ${trajectoryData.onTrack ? 'text-emerald-600' : 'text-amber-600'}`}>
                  {trajectoryData.predictedWeight} kg
                </p>
              </div>
              <div className="bg-gray-50 rounded-xl p-3">
                <p className="text-[11px] text-gray-400 mb-0.5">{trajectoryData.isComp ? '距離比賽' : '距離目標日'}</p>
                <p className="text-lg font-bold text-gray-700 tabular-nums">{trajectoryData.daysToComp} 天</p>
              </div>
            </div>

            {/* 狀態判斷 */}
            <div className={`mt-3 rounded-xl px-4 py-3 text-sm font-medium ${
              trajectoryData.onTrack
                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                : trajectoryData.predictedWeight > targetWeight
                  ? 'bg-amber-50 text-amber-700 border border-amber-200'
                  : 'bg-primary-50 text-primary-700 border border-primary-200'
            }`}>
              {trajectoryData.onTrack
                ? `在軌道上！照目前趨勢，${trajectoryData.isComp ? '比賽日' : '目標日'}可以達到目標體重`
                : trajectoryData.predictedWeight > targetWeight
                  ? `預計比目標重 ${trajectoryData.diff.toFixed(1)} kg，需要加速減重`
                  : `預計比目標輕 ${trajectoryData.diff.toFixed(1)} kg，減重速度良好`
              }
            </div>

            {/* 每週掉重速率 */}
            {trajectoryData.slope !== 0 && (
              <p className="text-[11px] text-gray-400 mt-2 text-center">
                目前趨勢：每週 {trajectoryData.slope > 0 ? '+' : ''}{(trajectoryData.slope * 7).toFixed(1)} kg/週
              </p>
            )}
          </div>
        )}

        {/* 7 日移動平均線（備賽模式，無目標體重時 fallback） */}
        {competitionEnabled && !trajectoryData && weightMAData && weightMAData.length >= 3 && (
          <div className="mt-4 border-t border-slate-200 pt-4">
            <div className="flex items-center justify-between mb-2">
              <p className="text-sm font-medium text-gray-700">體重 7 日移動平均</p>
              <div className="flex items-center gap-3 text-xs text-gray-400">
                <span className="flex items-center gap-1"><span className="w-3 h-0.5 bg-primary-400 inline-block rounded" /> 實際</span>
                <span className="flex items-center gap-1"><span className="w-3 h-0.5 bg-orange-400 inline-block rounded border-dashed" style={{borderTop: '2px dashed #fb923c', height: 0}} /> 7日均</span>
              </div>
            </div>
            <div className="flex items-end gap-0.5 h-28">
              {weightMAData.slice(-14).map((d, i) => {
                const allValues = weightMAData.slice(-14)
                const minW = Math.min(...allValues.map(v => Math.min(v.value, v.ma7))) - 0.5
                const maxW = Math.max(...allValues.map(v => Math.max(v.value, v.ma7))) + 0.5
                const range = maxW - minW || 1
                const rawPct = ((d.value - minW) / range) * 100
                const maPct = ((d.ma7 - minW) / range) * 100
                return (
                  <div key={i} className="flex-1 flex flex-col items-center relative" style={{height: '100%'}}>
                    <div
                      className="absolute w-2 h-2 bg-orange-400 rounded-full z-10"
                      style={{ bottom: `${maPct}%`, transform: 'translateY(50%)' }}
                      title={`7日均: ${d.ma7}kg`}
                    />
                    <div
                      className="absolute w-2 h-2 bg-primary-500 rounded-full z-10"
                      style={{ bottom: `${rawPct}%`, transform: 'translateY(50%)' }}
                      title={`${d.value}kg`}
                    />
                    {i > 0 && d.gapBefore && (
                      <span className="absolute -left-1 top-1/2 -translate-y-1/2 text-[11px] text-gray-400 leading-none" aria-hidden="true">⋯</span>
                    )}
                    <span className="absolute bottom-0 translate-y-full text-[10px] text-gray-400 mt-1 tabular-nums whitespace-nowrap">{i === allValues.length - 1 || (i % 3 === 0 && i < allValues.length - 2) ? d.date : ''}</span>
                  </div>
                )
              })}
            </div>
            <div className="flex justify-between mt-4 text-xs text-gray-500">
              <span>近 7 天平均: <strong className="text-orange-600">{weightTrend.avg7 != null ? `${weightTrend.avg7}kg` : '—'}</strong></span>
              <span>
                vs 上週均: {weightTrend.delta != null
                  ? <strong className={`tabular-nums ${weightTrend.delta < 0 ? 'text-emerald-600' : weightTrend.delta > 0 ? 'text-rose-500' : 'text-gray-500'}`}>{weightTrend.delta > 0 ? '+' : ''}{weightTrend.delta.toFixed(1)}kg</strong>
                  : <strong className="text-gray-400">資料不足</strong>}
                </span>
            </div>
          </div>
        )}

        <div className="mt-4 flex gap-2">
          <button
            onClick={() => {
              const today = getLocalDateStr()
              const todayRecord = bodyData?.find((r: any) => r.date === today)
              setEntryMode('weight')
              setForm({
                date: today,
                weight: todayRecord?.weight != null ? String(todayRecord.weight) : '',
                body_fat: '', muscle_mass: '', height: '', visceral_fat: '', inbody_weight: '',
              })
              setShowModal(true)
            }}
            className="flex-1 bg-primary-600 text-white py-3 px-4 rounded-xl font-medium hover:bg-primary-700 transition-colors flex items-center justify-center"
          >
            <Scale size={18} className="mr-2" /> 記每日體重
          </button>
          {!simpleMode && (
            <button
              onClick={() => {
                const today = getLocalDateStr()
                const todayRecord = bodyData?.find((r: any) => r.date === today)
                setEntryMode('inbody')
                setForm({
                  date: today,
                  weight: '',
                  body_fat: todayRecord?.body_fat != null ? String(todayRecord.body_fat) : '',
                  muscle_mass: todayRecord?.muscle_mass != null ? String(todayRecord.muscle_mass) : '',
                  height: todayRecord?.height != null ? String(todayRecord.height) : '',
                  visceral_fat: todayRecord?.visceral_fat != null ? String(todayRecord.visceral_fat) : '',
                  inbody_weight: todayRecord?.inbody_weight != null ? String(todayRecord.inbody_weight) : '',
                })
                setShowModal(true)
              }}
              className="flex-1 bg-white border border-primary-600 text-primary-600 py-3 px-4 rounded-xl font-medium hover:bg-primary-50 transition-colors flex items-center justify-center"
            >
              <Activity size={18} className="mr-2" /> 記 InBody
            </button>
          )}
        </div>
      </div>


      {/* Modal */}
      {showModal && (
        <div className="fixed inset-0 bg-black bg-opacity-60 flex items-end justify-center z-[100] backdrop-blur-sm" onClick={() => setShowModal(false)}>
          <div className="bg-white w-full max-w-lg rounded-t-2xl p-6 animate-slide-up shadow-2xl max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-6">
              <div className="flex items-center">
                <div className="w-8 h-8 bg-primary-100 rounded-full flex items-center justify-center mr-3">
                  <Plus size={16} className="text-primary-600" />
                </div>
                <h3 className="text-xl font-semibold text-gray-900">{entryMode === 'inbody' ? '記錄 InBody' : (isUpdate ? '更新每日體重' : '記每日體重')}</h3>
              </div>
              <button onClick={() => setShowModal(false)} className="text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-full p-2 transition-all">
                <X size={20} />
              </button>
            </div>

            {entryMode === 'inbody' && (
              <div className="mb-4 bg-primary-50 border border-primary-100 rounded-xl px-4 py-3">
                <p className="text-xs text-primary-700 leading-relaxed">InBody 在晚上、吃飽量都沒關係——它只看自己跟上次 InBody 的趨勢，<b>不會影響你的每日體重趨勢</b>。每日體重請另外用「記每日體重」、固定早晨空腹量。</p>
              </div>
            )}

            <div className="space-y-4">
              {(entryMode === 'inbody' ? [
                { key: 'date', label: '日期', icon: Calendar, type: 'date', required: false, unit: '', min: '', max: new Date().toISOString().split('T')[0], step: '' },
                { key: 'inbody_weight', label: 'InBody 體重 (kg)', icon: Scale, type: 'number', required: false, unit: 'kg', min: '20', max: '300', step: '0.1' },
                { key: 'body_fat', label: '體脂 (%)', icon: Activity, type: 'number', required: false, unit: '%', min: '1', max: '60', step: '0.1' },
                { key: 'muscle_mass', label: '肌肉量 (kg)', icon: Dumbbell, type: 'number', required: false, unit: 'kg', min: '10', max: '100', step: '0.1' },
                { key: 'height', label: '身高 (cm)', icon: Ruler, type: 'number', required: false, unit: 'cm', min: '100', max: '250', step: '0.1' },
                { key: 'visceral_fat', label: '內臟脂肪', icon: Heart, type: 'number', required: false, unit: '', min: '1', max: '30', step: '0.1' },
              ] : [
                { key: 'date', label: '日期', icon: Calendar, type: 'date', required: false, unit: '', min: '', max: new Date().toISOString().split('T')[0], step: '' },
                { key: 'weight', label: '體重 (kg，早晨空腹)', icon: Scale, type: 'number', required: true, unit: 'kg', min: '20', max: '300', step: '0.1' },
              ]).map(({ key, label, icon: Icon, type, required, unit, min, max, step }) => (
                <div key={key}>
                  <label className="block text-sm font-medium text-gray-700 mb-2 flex items-center">
                    <Icon size={16} className="mr-1 text-gray-500" />
                    {label} {required && <span className="text-red-500 ml-1">*</span>}
                  </label>
                  <div className="relative">
                    <input
                      type={type}
                      step={step || undefined}
                      min={min || undefined}
                      max={max || undefined}
                      value={form[key as keyof typeof form]}
                      onChange={(e) => {
                        const val = e.target.value
                        if (key === 'date') {
                          const rec = bodyData?.find((r: any) => r.date === val)
                          if (rec) {
                            setForm({
                              date: val,
                              weight: rec.weight != null ? String(rec.weight) : '',
                              body_fat: rec.body_fat != null ? String(rec.body_fat) : '',
                              muscle_mass: rec.muscle_mass != null ? String(rec.muscle_mass) : '',
                              height: rec.height != null ? String(rec.height) : '',
                              visceral_fat: rec.visceral_fat != null ? String(rec.visceral_fat) : '',
                              inbody_weight: rec.inbody_weight != null ? String(rec.inbody_weight) : '',
                            })
                          } else {
                            setForm({ date: val, weight: '', body_fat: '', muscle_mass: '', height: '', visceral_fat: '', inbody_weight: '' })
                          }
                        } else {
                          setForm(prev => ({ ...prev, [key]: val }))
                        }
                      }}
                      className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-all"
                      placeholder={required ? `請輸入${label.split(' ')[0]}` : '選填'}
                    />
                    {unit && <span className="absolute right-3 top-3 text-gray-500 text-sm">{unit}</span>}
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-6 space-y-3">
              <button onClick={handleSubmit} className="w-full bg-primary-600 text-white py-4 px-6 rounded-xl font-medium hover:bg-primary-700 transition-all flex items-center justify-center shadow-lg">
                <Plus size={20} className="mr-2" /> {isUpdate ? '更新紀錄' : '儲存紀錄'}
              </button>
              <button onClick={() => setShowModal(false)} className="w-full bg-gray-100 text-gray-700 py-3 px-6 rounded-xl font-medium hover:bg-gray-200 transition-all">
                取消
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
