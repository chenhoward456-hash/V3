import { describe, it, expect } from 'vitest'
import { goalWeightGap } from '@/lib/goal-weight-gap'

describe('goalWeightGap', () => {
  it('減脂：正數 → 還需減，不帶號', () => {
    expect(goalWeightGap(2.5)).toEqual({ direction: 'lose', label: '還需減', valueText: '2.5', absKg: 2.5 })
  })
  it('增肌：負數 → 還需增 +N，不出現負號', () => {
    const g = goalWeightGap(-3)
    expect(g).toEqual({ direction: 'gain', label: '還需增', valueText: '+3', absKg: 3 })
    expect(g!.valueText).not.toContain('-')
  })
  it('已到目標 → 距目標 0', () => {
    expect(goalWeightGap(0.04)?.direction).toBe('reached')
    expect(goalWeightGap(-0.04)?.label).toBe('距目標')
  })
  it('飲食需減前綴（Peak Week 拆分）', () => {
    expect(goalWeightGap(1.2, '飲食需')?.label).toBe('飲食需減')
    expect(goalWeightGap(-1.2, '飲食需')?.label).toBe('飲食需增')
  })
  it('null / NaN → null', () => {
    expect(goalWeightGap(null)).toBeNull()
    expect(goalWeightGap(undefined)).toBeNull()
    expect(goalWeightGap(NaN)).toBeNull()
  })
})
