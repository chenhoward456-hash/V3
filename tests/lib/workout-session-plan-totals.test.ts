import { describe, it, expect } from 'vitest'
import { planSetTotals, rowsFromPlan, sessionStats } from '@/lib/workout-session'

// 2026-12-02 正式站：主卡「8 動作／28 組」、記組畫面「0 / 27 組」——
// 第一個動作「90/90 呼吸 1 組 × 5分鐘」是計時，記組畫面不算組，主卡卻算進去。
const D3 = [
  { name: '90/90 呼吸', sets: '1', reps: '5分鐘' },
  { name: '空槓抓舉第一拉', sets: '3', reps: '3' },
  { name: '抓舉', sets: '5', reps: '2' },
  { name: '挺舉', sets: '5', reps: '1' },
  { name: '前蹲舉', sets: '4', reps: '3' },
  { name: '抓舉拉', sets: '3', reps: '3' },
  { name: '保加利亞分腿蹲', sets: '3', reps: '8' },
  { name: '核心', sets: '4', reps: '10' },
]

describe('planSetTotals：主卡組數跟記組畫面同一把尺', () => {
  it('D3：正式組 27（計時不算）；含計時 28 列（給預估時間）', () => {
    expect(planSetTotals(D3)).toMatchObject({ workSets: 27, allSets: 28, mainExercises: 7 })
  })

  it('跟記組畫面 sessionStats(rowsFromPlan(...)).total 一樣', () => {
    const total = sessionStats(rowsFromPlan(D3, null, [], {})).total
    expect(planSetTotals(D3).workSets).toBe(total)
  })

  it('組數欄寫時間（「5分鐘」）也是計時、不算組', () => {
    expect(planSetTotals([{ name: 'Posing', sets: '5分鐘' }, { name: '臥推', sets: '3', reps: '5' }])).toMatchObject({ workSets: 3, allSets: 4, mainExercises: 1 })
  })

  it('沒動作 → 0', () => {
    expect(planSetTotals([])).toMatchObject({ workSets: 0, allSets: 0, mainExercises: 0 })
  })
})
