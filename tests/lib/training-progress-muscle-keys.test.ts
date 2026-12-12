import { describe, it, expect } from 'vitest'
import { computeTrainingProgress } from '@/lib/training-progress'

// 2026-12-12 UI 稽核：AI 助理（MCP）記組會把 volume-audit 的細分 key 寫進 muscle_group，
// 學員計畫頁露出 quads／delts_front，還跟關鍵字推斷的「腿」分成兩格。
describe('computeTrainingProgress 肌群 key 轉中文', () => {
  it('細分 key 併回大肌群、不露英文', () => {
    const row = (exercise_name: string, muscle_group: string | null) => ({
      date: '2026-12-10', exercise_name, muscle_group, weight: 40, reps: 10, set_type: null,
    })
    const p = computeTrainingProgress([
      row('腿推', 'quads'), row('腿彎舉', 'hamstrings'), row('內收機', 'adductors'),
      row('深蹲', null), row('側平舉', 'delts_side'), row('啞鈴肩推', 'delts_front'),
    ] as never, { muscleGroupRange: { start: '2026-12-08', end: '2026-12-14' } })
    const groups = Object.fromEntries(p.muscleGroupSets.map(m => [m.group, m.sets]))
    expect(groups['腿']).toBe(4)
    expect(groups['肩']).toBe(2)
    expect(p.muscleGroupSets.some(m => /[a-z]/.test(m.group))).toBe(false)
  })
})
