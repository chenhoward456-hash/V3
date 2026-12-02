import { describe, it, expect } from 'vitest'
import {
  alternatePlanDayFor,
  parseLabelDays,
  planDayLabelParts,
  labelToTrainingType,
  splitDisplayLabel,
  scheduledTrainingType,
  isWeightliftingLabel,
} from '@/lib/training-split'
import { isWeightTraining } from '@/components/client/types'

// 2026-12-02 走查：課表寫「週三或週四」，週三卻顯示休息日；舉重日也被當成休息日碳水

const D3 = 'D3 舉重日 · 抓舉 + 挺舉（南屯：週三或週四）'
const plan = {
  days: [
    { dayOfWeek: 1, label: 'D1 下肢', exercises: [] },
    { dayOfWeek: 4, label: D3, exercises: [{ name: '抓舉' }] },
  ],
}

describe('parseLabelDays', () => {
  it.each([
    ['週三或週四', [3, 4]],
    ['週三／週四', [3, 4]],
    ['週三/週四', [3, 4]],
    ['週三、週四', [3, 4]],
    ['週三或週四都行', [3, 4]],
    ['週三或四', [3, 4]],
    ['星期三或星期四', [3, 4]],
    ['（週日）', [7]],
    [D3, [3, 4]],
  ])('%s → %j', (label, days) => {
    expect(parseLabelDays(label)).toEqual(days)
  })

  it('沒提到星期 → []；不把「週期」「2 組」當星期', () => {
    expect(parseLabelDays('Push Day')).toEqual([])
    expect(parseLabelDays('週期第 2 週')).toEqual([])
    expect(parseLabelDays('週三, 2 組')).toEqual([3])
    expect(parseLabelDays(null)).toEqual([])
  })
})

describe('alternatePlanDayFor', () => {
  it('週三沒排課、但 D3（週四）註明週三也可 → 回 D3 那堂', () => {
    expect(alternatePlanDayFor(plan, 3)?.label).toBe(D3)
  })
  it('週二 → null（沒人提到週二）', () => {
    expect(alternatePlanDayFor(plan, 2)).toBeNull()
  })
  it('週四本來就排 D3 → null（不是軟排程）', () => {
    expect(alternatePlanDayFor(plan, 4)).toBeNull()
  })
  it('當天已有排課，就算別堂提到當天也不換', () => {
    const p = { days: [{ dayOfWeek: 3, label: 'Pull' }, { dayOfWeek: 4, label: D3 }] }
    expect(alternatePlanDayFor(p, 3)).toBeNull()
  })
  it('沒課表 → null', () => {
    expect(alternatePlanDayFor(null, 3)).toBeNull()
    expect(alternatePlanDayFor({ days: [] }, 3)).toBeNull()
  })
})

describe('舉重日的 training_type 與顯示', () => {
  it('舉重日 label → 重訓日（type 借 full_body，在 CHECK 允許值內）', () => {
    expect(labelToTrainingType(D3)).toBe('full_body')
    expect(isWeightTraining(labelToTrainingType(D3))).toBe(true)
    for (const l of ['奧運舉重', 'Olympic lifting', 'Weightlifting', 'Snatch day', '挺舉技術']) {
      expect(isWeightTraining(labelToTrainingType(l))).toBe(true)
    }
  })

  it('顯示保留教練的名字「D3 舉重日」，不是「全身」', () => {
    const shown = splitDisplayLabel(D3)
    expect(shown).not.toBe('全身')
    expect(shown).toContain('舉重')
    expect(shown).toBe('D3 舉重日')
    expect(splitDisplayLabel(D3, true)).not.toContain('全身')
  })

  it('既有分化照舊', () => {
    expect(splitDisplayLabel('Pull Day')).toBe('拉')
    expect(splitDisplayLabel('Full Body')).toBe('全身')
  })

  it('碳水：週四（真的排在 dayOfWeek）→ 訓練日；週三（軟排程）→ 仍是休息日', () => {
    expect(isWeightTraining(scheduledTrainingType(plan, 4))).toBe(true)
    expect(scheduledTrainingType(plan, 3)).toBe('rest')
    expect(isWeightTraining(scheduledTrainingType(plan, 3))).toBe(false)
  })
})

describe('括號裡的註記不影響分化判斷（2026-12-02 正式站「D3 舉重日·週四」）', () => {
  const D2 = 'D2 推A 上胸 + 寬肩 + 三頭（週二·舉重日前一天刻意不練背）'
  it('推日 label 括號提到「舉重日前一天…不練背」→ 仍是 push，不是 full_body／pull', () => {
    expect(labelToTrainingType(D2)).toBe('push')
    expect(isWeightliftingLabel(D2)).toBe(false)
    expect(splitDisplayLabel(D2)).toBe('推')
  })
  it('D3 舉重日（括號是地點／星期）→ 仍是 full_body、仍是舉重日', () => {
    expect(labelToTrainingType(D3)).toBe('full_body')
    expect(isWeightliftingLabel(D3)).toBe(true)
  })
  it('整個 label 都在括號裡 → 退回看原文', () => {
    expect(labelToTrainingType('（拉）')).toBe('pull')
  })
})

describe('planDayLabelParts', () => {
  it('短名＋括號說明拆兩行', () => {
    expect(planDayLabelParts(D3)).toEqual({ name: 'D3 舉重日', hint: '南屯：週三或週四' })
  })
  it('沒括號 → hint null', () => {
    expect(planDayLabelParts('Pull Day')).toEqual({ name: 'Pull Day', hint: null })
  })
})
