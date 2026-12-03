import { describe, it, expect } from 'vitest'
import { recoveryLevel, recoveryLevelOf, recoveryLevelFromIntensity } from '@/lib/recovery-level'
import { getTrainingAdviceFromRecovery, generateRecoveryAssessment } from '@/lib/recovery-engine'

describe('recoveryLevel', () => {
  it('門檻 75 / 50 / 30', () => {
    expect(recoveryLevelOf(100)).toBe('optimal')
    expect(recoveryLevelOf(75)).toBe('optimal')
    expect(recoveryLevelOf(74)).toBe('good')
    expect(recoveryLevelOf(50)).toBe('good')
    expect(recoveryLevelOf(49)).toBe('struggling')
    expect(recoveryLevelOf(30)).toBe('struggling')
    expect(recoveryLevelOf(29)).toBe('critical')
    expect(recoveryLevelOf(0)).toBe('critical')
  })

  it('走查案例：71 與 62 都是「狀態一般」，不會一邊「良好」一邊「普通」', () => {
    for (const s of [71, 62]) {
      const l = recoveryLevel(s)
      expect(l.label).toBe('狀態一般')
      expect(l.intensity).toBe('moderate')
      expect(l.headline).toContain('恢復普通')
    }
  })

  it('標籤與 intensity 一一對應（TodayWorkout READINESS_UI／TrainingLog 用 intensity 反查同一組字）', () => {
    expect(recoveryLevel(80).label).toBe('狀態良好')
    expect(recoveryLevel(40).label).toBe('恢復偏差')
    expect(recoveryLevel(10).label).toBe('建議休息')
    for (const s of [90, 60, 40, 10]) {
      const l = recoveryLevel(s)
      expect(recoveryLevelFromIntensity(l.intensity).label).toBe(l.label)
    }
  })

  it('NaN 不炸、落在中間等級', () => {
    expect(recoveryLevelOf(NaN)).toBe('good')
  })

  it('getTrainingAdviceFromRecovery 的 recommendedIntensity 與 recoveryLevel 一致', () => {
    const a = generateRecoveryAssessment({ wellness: [], trainingLogs: [] })
    const adv = getTrainingAdviceFromRecovery(a)
    expect(adv.recommendedIntensity).toBe(recoveryLevel(a.score).intensity)
    // 過度訓練極高也不再把 intensity 硬降成跟分數等級不同的值
    const hot = { ...a, score: 60, overtrainingRisk: { ...a.overtrainingRisk, riskLevel: 'very_high' as const } }
    expect(getTrainingAdviceFromRecovery(hot).recommendedIntensity).toBe('moderate')
    expect(getTrainingAdviceFromRecovery(hot).suggestion).toContain('deload')
  })
})
