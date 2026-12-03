/**
 * 目標體重差距的顯示口徑（純顯示，不碰引擎計算）。
 *
 * 引擎的 deadlineInfo.weightToLose = 現在體重 − 目標體重（可正可負）：
 *   > 0 → 要減（減脂）
 *   < 0 → 要增（增肌期，目標 > 現在）
 * 以前 UI 一律寫「還需減 {weightToLose}」，增肌期就變成「還需減 -3 kg」。
 */
export interface GoalWeightGap {
  /** 'lose' 要減、'gain' 要增、'reached' 已到目標（|差| < 0.1kg） */
  direction: 'lose' | 'gain' | 'reached'
  /** 卡片小標：還需減／還需增／距目標 */
  label: string
  /** 顯示用數字（絕對值、1 位小數、不帶負號；增肌帶 +） */
  valueText: string
  /** 絕對值（kg） */
  absKg: number
}

export function goalWeightGap(weightToLose: number | null | undefined, prefix: '還需' | '飲食需' = '還需'): GoalWeightGap | null {
  if (weightToLose == null || !Number.isFinite(weightToLose)) return null
  const absKg = Math.round(Math.abs(weightToLose) * 10) / 10
  if (absKg < 0.1) return { direction: 'reached', label: '距目標', valueText: '0', absKg: 0 }
  if (weightToLose > 0) return { direction: 'lose', label: `${prefix}減`, valueText: String(absKg), absKg }
  return { direction: 'gain', label: `${prefix}增`, valueText: `+${absKg}`, absKg }
}
