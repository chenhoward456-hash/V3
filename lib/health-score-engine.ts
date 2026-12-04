import { calculateLabStatus } from '@/utils/labStatus'
import { DAY_MS } from '@/lib/date-utils'

/**
 * Health Score Engine
 * 健康分數引擎 — 健康模式（Health Mode）專用
 *
 * 計算邏輯（v2 — 2025 權重更新）：
 *   睡（睡眠品質）25% + 主觀健康 20% + 吃（飲食合規）20%
 *   + 練（訓練品質）25% + 補（補品依從）10%
 *
 * 血液指標：alert 每項 -10 分，attention 每項 -5 分（最多扣 20 分）
 * 正向獎勵：最多 +10 分（血檢全正常、睡眠卓越、完美飲食週、HRV 卓越、RHR 卓越）
 *
 * 文獻依據：
 *   - WHO Well-being Index（2012）
 *   - Bize et al. 2007 (Prev Med)：健康行為與主觀健康感受的相關性
 *   - Grandner 2024 (Sleep Med Rev)：睡眠是健康行為中對全因死亡率影響最大的單一因素
 *   - Walker 2017 + Svensson 2024：睡眠品質與代謝、認知、免疫功能的因果關係
 *   - Sesso 2024 (Br J Sports Med)：每週 1-2 天阻力訓練即可顯著降低全因死亡率
 *   - Palatini 2024 (Eur Heart J)：靜息心率上升是心血管風險與過度訓練的早期警訊
 */

export interface HealthPillarScore {
  pillar: 'sleep' | 'wellness' | 'nutrition' | 'training' | 'supplement'
  label: string
  score: number   // 0–100（hasData=false 時只是佔位，不要顯示成分數）
  emoji: string
  detail: string
  /** 這個支柱近 7 天有沒有真的資料。沒資料 → 不算進總分、畫面顯示「沒記錄」（第八輪走查 A3） */
  hasData: boolean
}

export interface HealthScore {
  total: number            // 0–100（加權合計）
  grade: 'A' | 'B' | 'C' | 'D'  // A≥80, B≥65, C≥50, D<50
  pillars: HealthPillarScore[]
  labPenalty: number       // 負值，血檢異常扣分
  labBonus: number         // 0-10，血檢全正常 / 優秀行為獎勵（不會為負值）
  daysInCycle: number | null     // 本季第幾天（1-90）
  daysUntilBloodTest: number | null  // 距下次血檢（季末）
  /** 有資料的支柱 ≥ 3 個才算得出有意義的總分；不足時畫面不顯示總分與等級 */
  enoughData: boolean
}

export interface HealthScoreInput {
  wellnessLast7: Array<{
    sleep_quality: number | null
    energy_level: number | null
    mood: number | null
    cognitive_clarity?: number | null
    stress_level?: number | null
    // 穿戴裝置數據
    wearable_sleep_score?: number | null
    device_recovery_score?: number | null
    hrv?: number | null
    resting_hr?: number | null
  }>
  /** compliant 為 null（新記餐流程不寫）的天不算進分母；呼叫端可先用熱量/蛋白自己補判 */
  nutritionLast7: Array<{ compliant: boolean | null }>
  trainingLast7: Array<{ training_type: string; rpe?: number | null }>
  /** 0–1（週平均補品打卡率）；null＝沒有任何打卡紀錄（不給預設分數） */
  supplementComplianceRate: number | null
  /** 有 test_name／value／date 時會「每項只取最新一筆＋calculateLabStatus 重算」（稽核 E24） */
  labResults: Array<{ status: 'normal' | 'attention' | 'alert' | string; test_name?: string; value?: number | string | null; date?: string }>
  gender?: string | null
  hrvBaseline?: number | null          // 個人 HRV 長期平均（ms），用來跟近 7 天比
  rhrBaseline?: number | null          // 個人靜息心率長期平均（bpm），用來跟近 7 天比
  quarterlyStart?: string | null     // ISO date string
}

function avg(nums: number[]): number {
  if (nums.length === 0) return 0
  return nums.reduce((a, b) => a + b, 0) / nums.length
}

export function calculateHealthScore(input: HealthScoreInput): HealthScore {
  const {
    wellnessLast7,
    nutritionLast7,
    trainingLast7,
    supplementComplianceRate,
    labResults,
    quarterlyStart,
  } = input

  // ── 1. 睡眠分數（25%）── Grandner 2024: 睡眠是健康行為中影響最大的單一因素
  // 優先使用穿戴裝置睡眠分數（0-100 客觀），fallback 到主觀睡眠品質（1-5）
  // 兩者都有時取加權平均（裝置 60% + 主觀 40%）
  const wearableSleepRaw = wellnessLast7.map(w => w.wearable_sleep_score).filter(v => v != null) as number[]
  const subjectiveSleepRaw = wellnessLast7.map(w => w.sleep_quality).filter(v => v != null) as number[]

  let sleepScore: number
  let sleepDetail: string

  if (wearableSleepRaw.length > 0 && subjectiveSleepRaw.length > 0) {
    // 兩者都有：裝置 60% + 主觀 40%（客觀優先）
    const wearableAvg = avg(wearableSleepRaw)
    const subjectiveAvg = (avg(subjectiveSleepRaw) / 5) * 100
    sleepScore = wearableAvg * 0.6 + subjectiveAvg * 0.4
    sleepDetail = `裝置 ${Math.round(wearableAvg)}/100 + 主觀 ${avg(subjectiveSleepRaw).toFixed(1)}/5`
  } else if (wearableSleepRaw.length > 0) {
    sleepScore = avg(wearableSleepRaw)
    sleepDetail = `裝置睡眠分數 ${Math.round(avg(wearableSleepRaw))}/100`
  } else if (subjectiveSleepRaw.length > 0) {
    sleepScore = (avg(subjectiveSleepRaw) / 5) * 100
    sleepDetail = `近7天平均 ${avg(subjectiveSleepRaw).toFixed(1)}/5`
  } else {
    sleepScore = 0
    sleepDetail = '沒記錄'
  }
  const sleepHasData = wearableSleepRaw.length > 0 || subjectiveSleepRaw.length > 0

  // ── 2. 主觀健康分數（20%）= 精力 + 心情 + 認知清晰 - 壓力 ──
  const energyRaw = wellnessLast7.map(w => w.energy_level).filter(v => v != null) as number[]
  const moodRaw = wellnessLast7.map(w => w.mood).filter(v => v != null) as number[]
  const cogRaw = wellnessLast7.map(w => w.cognitive_clarity).filter(v => v != null) as number[]
  const stressRaw = wellnessLast7.map(w => w.stress_level).filter(v => v != null) as number[]

  // 壓力反轉：壓力 5（高） → 貢獻 1 分（差），壓力 1（低） → 貢獻 5 分（好）
  const stressInverted = stressRaw.map(s => 6 - s)
  const allWellness = [...energyRaw, ...moodRaw, ...cogRaw, ...stressInverted]
  const subjectiveWellnessScore = allWellness.length > 0 ? (avg(allWellness) / 5) * 100 : 0

  // 整合穿戴裝置恢復分數：有裝置數據時做客觀+主觀融合
  const recoveryRaw = wellnessLast7.map(w => w.device_recovery_score).filter(v => v != null) as number[]
  let wellnessScore: number
  let wellnessDetail: string

  if (recoveryRaw.length > 0 && allWellness.length > 0) {
    // 裝置恢復 40% + 主觀 60%（主觀涵蓋更多面向所以權重較高）
    wellnessScore = avg(recoveryRaw) * 0.4 + subjectiveWellnessScore * 0.6
    wellnessDetail = `主觀 ${(avg(allWellness) / 5 * 10).toFixed(1)}/10 + 裝置恢復 ${Math.round(avg(recoveryRaw))}/100`
  } else if (recoveryRaw.length > 0) {
    wellnessScore = avg(recoveryRaw)
    wellnessDetail = `裝置恢復分數 ${Math.round(avg(recoveryRaw))}/100`
  } else {
    wellnessScore = subjectiveWellnessScore
    wellnessDetail = allWellness.length > 0
      ? `精力/情緒/認知 近7天均分 ${(avg(allWellness) / 5 * 10).toFixed(1)}/10`
      : '沒記錄'
  }
  const wellnessHasData = recoveryRaw.length > 0 || allWellness.length > 0

  // ── 3. 飲食分數（20%）──
  // compliant 為 null 的天（新記餐流程不寫「合規」）不算進分母——以前算成「沒合規」，飲食永遠 0 分
  const judgedNutrition = nutritionLast7.filter(n => n.compliant != null)
  const compliantDays = judgedNutrition.filter(n => n.compliant === true).length
  const nutritionHasData = judgedNutrition.length > 0
  const nutritionScore = nutritionHasData ? (compliantDays / judgedNutrition.length) * 100 : 0
  const nutritionDetail = nutritionHasData
    ? `近7天達標 ${compliantDays}/${judgedNutrition.length} 天`
    : '沒記錄'

  // ── 4. 訓練分數（25%）── 頻率 70% + 品質 30%
  // Sesso 2024: 每週 1-2 天阻力訓練即顯著降低全因死亡率，3+ 天為滿分
  const trainingDays = trainingLast7.filter(t => t.training_type !== 'rest').length
  const frequencyScore = Math.min(100, (trainingDays / 3) * 100)
  // 品質：有 RPE 記錄時，RPE 6-8 = 理想（100分），RPE 9-10 = 過度（80分），RPE <5 = 太輕（70分）
  const rpeValues = trainingLast7.map(t => t.rpe).filter(v => v != null) as number[]
  let qualityScore = 75 // 沒有 RPE 時預設中等
  if (rpeValues.length > 0) {
    const avgRpe = avg(rpeValues)
    qualityScore = avgRpe >= 6 && avgRpe <= 8 ? 100
      : avgRpe > 8 ? 80   // 過度訓練風險
      : 70                  // 強度偏低
  }
  const trainingScore = trainingDays === 0 ? 0 : frequencyScore * 0.7 + qualityScore * 0.3
  const trainingDetail = rpeValues.length > 0
    ? `近7天訓練 ${trainingDays} 天，平均 RPE ${avg(rpeValues).toFixed(1)}`
    : `近7天訓練 ${trainingDays} 天`

  // ── 5. 補品分數（10%）──
  const supplementHasData = supplementComplianceRate != null
  const supplementScore = supplementHasData ? Math.min(100, supplementComplianceRate * 100) : 0
  const supplementDetail = supplementHasData ? `近7天打卡率 ${Math.round(supplementComplianceRate * 100)}%` : '沒打卡紀錄'

  // ── 6. 血液指標懲罰（最多 -20 分）──
  // 稽核 E24：原本用 DB status（紅線 4：不是真相）、而且整季每一筆都算 → 同一季抽兩次血，同一項異常扣兩次。
  // 有名稱與數值時：每項只取最新一筆、用 calculateLabStatus 重算；舊呼叫端只給 status 的照舊。
  const g = input.gender === '女性' ? '女性' : input.gender === '男性' ? '男性' : undefined
  const latestByName = new Map<string, (typeof labResults)[number]>()
  const unnamed: typeof labResults = []
  for (const l of labResults) {
    if (!l.test_name) { unnamed.push(l); continue }
    const cur = latestByName.get(l.test_name)
    if (!cur || (l.date ?? '') > (cur.date ?? '')) latestByName.set(l.test_name, l)
  }
  const labsForScore = [...latestByName.values(), ...unnamed].map(l =>
    l.test_name && l.value != null && Number.isFinite(Number(l.value))
      ? { ...l, status: calculateLabStatus(l.test_name, Number(l.value), g) }
      : l)
  const alertCount = labsForScore.filter(l => l.status === 'alert').length
  const attentionCount = labsForScore.filter(l => l.status === 'attention').length
  const labPenalty = labsForScore.length > 0
    ? Math.max(-20, -(alertCount * 10 + attentionCount * 5))
    : 0

  // ── 7. 正向獎勵（最多 +10 分）──
  // 當行為和指標都優秀時，給予額外加分，而不只是「沒扣分」
  let labBonus = 0

  // 7a. 血檢全正常獎勵：有做血檢且全部 normal → +5 分
  if (labsForScore.length >= 3 && alertCount === 0 && attentionCount === 0) {
    labBonus += 5
  }

  // 7b. 睡眠卓越獎勵：7 天平均 >90 分 → +2 分
  if (sleepScore > 90) {
    labBonus += 2
  }

  // 7c. 飲食完美週獎勵：7/7 天合規 → +2 分
  if (compliantDays === 7 && judgedNutrition.length === 7) {
    labBonus += 2
  }

  // 7d/7e. HRV + RHR 獎懲 — 只在「沒有」裝置恢復分數時啟用
  // Garmin 身體能量指數 / Whoop Recovery 等已經把 HRV + RHR 算在裡面了，
  // 如果有 device_recovery_score 就已經反映在 wellness 支柱裡，不要重複計算。
  // 只有純手動用戶（沒穿戴裝置但有手動輸入 HRV/RHR）才用原始數值獎懲。
  const hasDeviceRecovery = wellnessLast7.some(w => w.device_recovery_score != null)

  if (!hasDeviceRecovery) {
    // 7d. HRV 卓越獎勵：近 7 天平均 HRV 高於個人 baseline 10% → +1 分
    const hrvRaw = wellnessLast7.map(w => w.hrv).filter(v => v != null) as number[]
    if (hrvRaw.length > 0 && input.hrvBaseline && input.hrvBaseline > 0) {
      const hrvWeekAvg = avg(hrvRaw)
      if (hrvWeekAvg > input.hrvBaseline * 1.1) {
        labBonus += 1
      }
    }

    // 7e. 靜息心率獎勵/懲罰（Palatini 2024）
    const rhrRaw = wellnessLast7.map(w => w.resting_hr).filter(v => v != null) as number[]
    if (rhrRaw.length > 0 && input.rhrBaseline && input.rhrBaseline > 0) {
      const rhrWeekAvg = avg(rhrRaw)
      if (rhrWeekAvg < input.rhrBaseline * 0.95) {
        labBonus += 1  // 心率偏低 = 心血管適應良好
      } else if (rhrWeekAvg > input.rhrBaseline * 1.10) {
        labBonus -= 2  // 心率顯著升高 = 過度訓練/壓力/生病警訊
      }
    }
  }

  // 上下限：0 ~ 10（labBonus 語義為「獎勵」，懲罰應歸入其他支柱扣分）
  labBonus = Math.max(0, Math.min(10, labBonus))

  // ── 加權合計（v2 權重：睡眠提升、補品降低、訓練含品質）──
  // 睡眠 25%（Grandner 2024：健康行為中影響最大）
  // 主觀健康 20% | 飲食 20% | 訓練 25%（含品質）| 補品 10%
  // 只用「有資料」的支柱，權重按比例放大（沒資料不再塞 50／80 這種看起來像真的分數）
  const parts: Array<[number, number, boolean]> = [
    [sleepScore, 0.25, sleepHasData],
    [wellnessScore, 0.20, wellnessHasData],
    [nutritionScore, 0.20, nutritionHasData],
    [trainingScore, 0.25, true],
    [supplementScore, 0.10, supplementHasData],
  ]
  const used = parts.filter(([, , has]) => has)
  const wSum = used.reduce((a, [, w]) => a + w, 0)
  const behaviour = wSum > 0 ? used.reduce((a, [sc, w]) => a + sc * w, 0) / wSum : 0
  const enoughData = used.length >= 3
  const weighted = behaviour + labPenalty + labBonus

  const total = Math.max(0, Math.min(100, Math.round(weighted)))

  const grade: 'A' | 'B' | 'C' | 'D' =
    total >= 80 ? 'A' : total >= 65 ? 'B' : total >= 50 ? 'C' : 'D'

  // ── 季度週期計算 ──
  let daysInCycle: number | null = null
  let daysUntilBloodTest: number | null = null

  if (quarterlyStart) {
    const start = new Date(quarterlyStart)
    const today = new Date()
    const elapsed = Math.floor((today.getTime() - start.getTime()) / DAY_MS) + 1
    daysInCycle = Math.min(90, Math.max(1, elapsed))
    daysUntilBloodTest = Math.max(0, 90 - daysInCycle)
  }

  return {
    total,
    grade,
    pillars: [
      { pillar: 'sleep',      label: '睡眠',   score: Math.round(sleepScore),       emoji: '😴', detail: sleepDetail, hasData: sleepHasData },
      { pillar: 'wellness',   label: '精力/情緒', score: Math.round(wellnessScore), emoji: '⚡', detail: wellnessDetail, hasData: wellnessHasData },
      { pillar: 'nutrition',  label: '飲食',   score: Math.round(nutritionScore),   emoji: '🥗', detail: nutritionDetail, hasData: nutritionHasData },
      { pillar: 'training',   label: '訓練',   score: Math.round(trainingScore),    emoji: '🏋️', detail: trainingDetail, hasData: true },
      { pillar: 'supplement', label: '補品',   score: Math.round(supplementScore),  emoji: '💊', detail: supplementDetail, hasData: supplementHasData },
    ],
    enoughData,
    labPenalty,
    labBonus,
    daysInCycle,
    daysUntilBloodTest,
  }
}

/**
 * 學員頁呼叫端共用：把 dashboard 撈回來的資料轉成「近 7 個日曆天」的輸入。
 * - 用日期篩，不用 slice(-7)（RPC 回傳是新→舊，slice(-7) 會拿到最舊的 7 筆；資料稀疏時還會混進上個月）
 * - 飲食 compliant 為 null（新記餐流程不寫）時，用跟記餐頁同一個標準補判：熱量在目標 ±10% 且蛋白 ≥ 目標 80%
 * - 補品沒有任何打卡紀錄 → null（不給預設 80%）
 */
export function healthScoreInputsLast7(args: {
  today: string
  wellness: Array<Record<string, any>>
  nutrition: Array<Record<string, any>>
  training: Array<Record<string, any>>
  supplementLogs: Array<Record<string, any>>
  caloriesTarget?: number | null
  proteinTarget?: number | null
}): Pick<HealthScoreInput, 'wellnessLast7' | 'nutritionLast7' | 'trainingLast7' | 'supplementComplianceRate'> {
  const from = new Date(Date.parse(args.today + 'T00:00:00Z') - 6 * DAY_MS).toISOString().slice(0, 10)
  const inWindow = (r: Record<string, any>) => {
    const d = typeof r?.date === 'string' ? r.date.slice(0, 10) : null
    return d != null && d >= from && d <= args.today
  }
  const nutritionLast7 = args.nutrition.filter(inWindow).map(n => {
    if (n.compliant === true || n.compliant === false) return { compliant: n.compliant as boolean }
    const cal = Number(n.calories)
    const pro = Number(n.protein_grams)
    if (!args.caloriesTarget || !Number.isFinite(cal) || cal <= 0) return { compliant: null }
    const calPct = cal / args.caloriesTarget
    const proteinOk = !args.proteinTarget || (Number.isFinite(pro) && pro / args.proteinTarget >= 0.8)
    return { compliant: calPct >= 0.9 && calPct <= 1.1 && proteinOk }
  })
  const supp = args.supplementLogs.filter(inWindow)
  return {
    wellnessLast7: args.wellness.filter(inWindow) as HealthScoreInput['wellnessLast7'],
    nutritionLast7,
    trainingLast7: args.training.filter(inWindow) as HealthScoreInput['trainingLast7'],
    supplementComplianceRate: supp.length > 0
      ? supp.filter(l => l.taken === true || l.completed === true).length / supp.length
      : null,
  }
}
