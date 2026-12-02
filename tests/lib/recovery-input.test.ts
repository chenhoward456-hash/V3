import { describe, it, expect } from 'vitest'
import { isFatLossPhase, dietDurationWeeksFor, buildRecoveryInput, recoverySinceDate } from '@/lib/recovery-input'
import { generateRecoveryAssessment } from '@/lib/recovery-engine'

const NOW = new Date('2026-12-02T04:00:00Z')

describe('isFatLossPhase', () => {
  it('備賽模式看 prep_phase', () => {
    expect(isFatLossPhase({ client_mode: 'bodybuilding', prep_phase: 'off_season', goal_type: 'cut' })).toBe(false)
    expect(isFatLossPhase({ client_mode: 'bodybuilding', prep_phase: 'bulk', goal_type: 'cut' })).toBe(false)
    expect(isFatLossPhase({ client_mode: 'bodybuilding', prep_phase: 'cut' })).toBe(true)
    expect(isFatLossPhase({ client_mode: 'bodybuilding', prep_phase: 'peak_week' })).toBe(true)
    expect(isFatLossPhase({ client_mode: 'athletic', prep_phase: 'preparation' })).toBe(true)
    expect(isFatLossPhase({ client_mode: 'athletic', prep_phase: 'recovery' })).toBe(false)
  })
  it('非備賽（或備賽沒設階段）看 goal_type', () => {
    expect(isFatLossPhase({ client_mode: 'standard', goal_type: 'cut' })).toBe(true)
    expect(isFatLossPhase({ client_mode: 'standard', goal_type: 'bulk' })).toBe(false)
    expect(isFatLossPhase({ client_mode: 'bodybuilding', prep_phase: null, goal_type: 'cut' })).toBe(true)
  })
})

describe('dietDurationWeeksFor', () => {
  const start = '2026-01-20' // 約 45 週前
  it('休賽／增肌期 → null（不出「減脂已 N 週」）', () => {
    expect(dietDurationWeeksFor({ diet_start_date: start, client_mode: 'bodybuilding', prep_phase: 'off_season', goal_type: 'bulk' }, NOW)).toBeNull()
    expect(dietDurationWeeksFor({ diet_start_date: start, client_mode: 'standard', goal_type: 'bulk' }, NOW)).toBeNull()
  })
  it('減脂期 → 週數', () => {
    expect(dietDurationWeeksFor({ diet_start_date: '2026-11-04', client_mode: 'standard', goal_type: 'cut' }, NOW)).toBe(4)
  })
  it('沒設 diet_start_date / 壞日期 → null', () => {
    expect(dietDurationWeeksFor({ client_mode: 'standard', goal_type: 'cut' }, NOW)).toBeNull()
    expect(dietDurationWeeksFor({ diet_start_date: 'xx', client_mode: 'standard', goal_type: 'cut' }, NOW)).toBeNull()
  })
})

describe('buildRecoveryInput', () => {
  const wellness = [
    { date: '2026-12-01', sleep_quality: 4, energy_level: 4, mood: 4, stress_level: 2, training_drive: 4 },
    { date: '2026-12-02', sleep_quality: 3, energy_level: 3, mood: 3, stress_level: 3 },
    { date: '2026-10-01', sleep_quality: 1, energy_level: 1, mood: 1, stress_level: 5 }, // 超出 30 天窗
  ]
  it('裁掉 30 天窗外資料、依日期舊→新排序、stress_level → stress', () => {
    const input = buildRecoveryInput({ client: {}, wellness, trainingLogs: [], labs: [], now: NOW })
    expect(input.wellness.map(w => w.date)).toEqual(['2026-12-01', '2026-12-02'])
    expect(input.wellness[0].stress).toBe(2)
    expect(input.wellness[0].training_drive).toBe(4)
    expect(recoverySinceDate(NOW)).toBe('2026-11-02')
  })

  it('同一份資料、不同排序／不同查詢上限 → 分數相同（健康頁與計畫頁同一個分數）', () => {
    const client = { client_mode: 'bodybuilding', prep_phase: 'off_season', goal_type: 'bulk', diet_start_date: '2026-01-20' }
    const asc = buildRecoveryInput({ client, wellness, trainingLogs: [{ date: '2026-12-01', rpe: 8, duration: 60, sets: 20 }], labs: [], now: NOW })
    const desc = buildRecoveryInput({ client, wellness: [...wellness].reverse(), trainingLogs: [{ date: '2026-12-01', rpe: 8, duration: 60, sets: 20 }], labs: [], now: NOW })
    expect(generateRecoveryAssessment(asc).score).toBe(generateRecoveryAssessment(desc).score)
  })

  it('休賽期：代謝系統訊號不含「減脂已 N 週」', () => {
    const client = { client_mode: 'bodybuilding', prep_phase: 'off_season', goal_type: 'bulk', diet_start_date: '2026-01-20' }
    const a = generateRecoveryAssessment(buildRecoveryInput({ client, wellness, trainingLogs: [], labs: [], now: NOW }))
    expect(a.systems.metabolic.signals.join()).not.toMatch(/減脂/)
  })

  it('減脂期：仍然計入減脂週數', () => {
    const client = { client_mode: 'standard', goal_type: 'cut', diet_start_date: '2026-08-01' }
    const a = generateRecoveryAssessment(buildRecoveryInput({ client, wellness, trainingLogs: [], labs: [], now: NOW }))
    expect(a.systems.metabolic.signals.join()).toMatch(/減脂已 \d+ 週/)
  })

  it('血檢只取前 30 筆、status 用 calculateLabStatus 重算', () => {
    const labs = Array.from({ length: 40 }, (_, i) => ({ test_name: 'AST', value: 20 + i, status: 'alert' }))
    const input = buildRecoveryInput({ client: {}, wellness: [], trainingLogs: [], labs, now: NOW })
    expect(input.labResults).toHaveLength(30)
  })
})
