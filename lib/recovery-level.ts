/**
 * 恢復等級：全站唯一的「分數 → 等級 → 中文標籤／文案」對照表。
 *
 * 唯一分數來源 = recovery-engine 的 generateRecoveryAssessment().score
 *（/api/recovery-assessment 與 /api/training-readiness 都用 lib/recovery-input.ts 組同一份輸入）。
 *
 * 所有學員端顯示（健康頁 badge／判決句、計畫頁準備度 badge、TrainingLog 準備度、
 * 訓練模式建議的組數方向）都從這裡推，不要再各自寫 if (score >= 75) …。
 *
 * 門檻沿用 recovery-engine 既有的 scoreToState（75 / 50 / 30），不改分數本身。
 */

export type RecoveryLevel = 'optimal' | 'good' | 'struggling' | 'critical'
export type RecoveryIntensity = 'high' | 'moderate' | 'low' | 'rest'

export interface RecoveryLevelInfo {
  level: RecoveryLevel
  /** badge 用短標籤 */
  label: '狀態良好' | '狀態一般' | '恢復偏差' | '建議休息'
  /** 對應的訓練強度（/api/training-readiness 的 recommendedIntensity） */
  intensity: RecoveryIntensity
  /** 一句話判決（健康頁「今天的恢復」） */
  headline: string
  /** 具體訓練處方 */
  trainRx: string
  /** 給 TrainingLog 等顯示的建議句 */
  suggestion: string
  /** 語意色：ok 綠／neutral 藍／warn 黃／bad 紅 */
  tone: 'ok' | 'neutral' | 'warn' | 'bad'
}

export const RECOVERY_LEVEL_THRESHOLDS = { optimal: 75, good: 50, struggling: 30 } as const

const LEVELS: Record<RecoveryLevel, Omit<RecoveryLevelInfo, 'level'>> = {
  optimal: {
    label: '狀態良好',
    intensity: 'high',
    headline: '恢復好 → 照表全力練',
    trainRx: '可挑戰 PR、加重量；今天身體準備好了',
    suggestion: '恢復狀態良好，可以進行高強度訓練。建議挑戰新的 PR 或增加訓練量。',
    tone: 'ok',
  },
  good: {
    label: '狀態一般',
    intensity: 'moderate',
    headline: '恢復普通 → 照練但別逞強',
    trainRx: '主項照常、先別追 PR；輔助組數收一點',
    suggestion: '恢復狀態一般，建議維持正常訓練強度。避免過度追求 PR，專注在動作品質。',
    tone: 'neutral',
  },
  struggling: {
    label: '恢復偏差',
    intensity: 'low',
    headline: '恢復偏低 → 今天降量',
    trainRx: '主項降到 7-8 成重量、每項少 1-2 組',
    suggestion: '恢復狀態偏差，建議降低訓練強度。可以做輕量訓練或主動恢復（散步、伸展）。',
    tone: 'warn',
  },
  critical: {
    label: '建議休息',
    intensity: 'rest',
    headline: '恢復差 → 今天別硬上',
    trainRx: '改輕鬆有氧／活動度，或直接休一天',
    suggestion: '身體需要休息。建議今天安排完全休息日，專注睡眠和營養補充。',
    tone: 'bad',
  },
}

export function recoveryLevelOf(score: number): RecoveryLevel {
  if (!Number.isFinite(score)) return 'good'
  if (score >= RECOVERY_LEVEL_THRESHOLDS.optimal) return 'optimal'
  if (score >= RECOVERY_LEVEL_THRESHOLDS.good) return 'good'
  if (score >= RECOVERY_LEVEL_THRESHOLDS.struggling) return 'struggling'
  return 'critical'
}

export function recoveryLevel(score: number): RecoveryLevelInfo {
  const level = recoveryLevelOf(score)
  return { level, ...LEVELS[level] }
}

/** 由 recommendedIntensity 反查等級資訊（給只拿得到 intensity 的舊元件用） */
export function recoveryLevelFromIntensity(intensity: RecoveryIntensity): RecoveryLevelInfo {
  const level = (Object.keys(LEVELS) as RecoveryLevel[]).find(l => LEVELS[l].intensity === intensity) ?? 'good'
  return { level, ...LEVELS[level] }
}
