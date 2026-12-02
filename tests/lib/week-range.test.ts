import { describe, it, expect } from 'vitest'
import { thisWeekRange, mondayOf, weekLabelOf, inRange, shortMD, taipeiToday } from '@/lib/week-range'
import { computeTrainingProgress } from '@/lib/training-progress'

describe('week-range', () => {
  it('週三 12/2 → 本週 11/30（週一）～ 12/2', () => {
    const r = thisWeekRange('2026-12-02')
    expect(r.start).toBe('2026-11-30')
    expect(r.end).toBe('2026-12-02')
    expect(r.weekEnd).toBe('2026-12-06')
    expect(r.label).toBe('11/30–12/2')
  })
  it('週一當天只有一天', () => {
    expect(thisWeekRange('2026-11-30').label).toBe('11/30')
  })
  it('週日屬於同一週（週一起算）', () => {
    expect(mondayOf('2026-12-06')).toBe('2026-11-30')
    expect(mondayOf('2026-12-07')).toBe('2026-12-07')
  })
  it('跨年', () => {
    expect(mondayOf('2027-01-01')).toBe('2026-12-28')
    expect(weekLabelOf('2026-12-28')).toBe('12/28–1/3')
  })
  it('inRange 含頭尾', () => {
    const r = thisWeekRange('2026-12-02')
    expect(inRange('2026-11-30', r)).toBe(true)
    expect(inRange('2026-12-02', r)).toBe(true)
    expect(inRange('2026-11-29', r)).toBe(false)
    expect(inRange('2026-12-03', r)).toBe(false)
  })
  it('shortMD 不補零', () => {
    expect(shortMD('2026-08-03')).toBe('8/3')
  })
  it('taipeiToday 用台北時區（UTC 16:30 = 台北隔天 00:30）', () => {
    expect(taipeiToday(new Date('2026-12-01T16:30:00Z'))).toBe('2026-12-02')
  })
})

describe('computeTrainingProgress muscleGroupRange', () => {
  const sets = [
    { date: '2026-08-17', exercise_name: '槓鈴臥推', weight: 80, reps: 8, muscle_group: '胸' },
    { date: '2026-08-17', exercise_name: '槓鈴臥推', weight: 80, reps: 8, muscle_group: '胸' },
  ] as any[]
  it('給本週範圍 → 8 月的舊資料不算進「本週各肌群組數」', () => {
    const p = computeTrainingProgress(sets, { muscleGroupRange: thisWeekRange('2026-12-02') })
    expect(p.muscleGroupSets).toEqual([])
  })
  it('不給範圍 → 維持舊行為（資料最後一天往前 7 天）', () => {
    const p = computeTrainingProgress(sets)
    expect(p.muscleGroupSets.reduce((a, m) => a + m.sets, 0)).toBe(2)
  })
})
