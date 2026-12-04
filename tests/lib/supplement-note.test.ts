import { describe, it, expect } from 'vitest'
import { supplementNote } from '@/lib/supplement-note'

describe('supplementNote', () => {
  it('空的 → null', () => {
    expect(supplementNote(null)).toBeNull()
    expect(supplementNote('  ')).toBeNull()
  })
  it('有 ⚠️ → 只取注意事項那段', () => {
    const n = supplementNote('同半胱胺酸 9＋MTHFR 異型合子。⚠️ 早＋晚合計每天 <4 g（看瓶身）')
    expect(n).toEqual({ text: '早＋晚合計每天 <4 g（看瓶身）', warning: true })
  })
  it('「同上：」開頭會拿掉，寫了劑量上限也算注意事項', () => {
    expect(supplementNote('同上：早＋晚合計每天 <4 g（PMID 33764214）')).toEqual({
      text: '早＋晚合計每天 <4 g（PMID 33764214）',
      warning: true,
    })
  })
  it('一般理由 → 一般備註', () => {
    expect(supplementNote('睡眠/放鬆，安全性高，維持')).toEqual({ text: '睡眠/放鬆，安全性高，維持', warning: false })
  })
  it('血檢數字的 ≤ 不算劑量上限', () => {
    expect(supplementNote('同半胱胺酸 9（正常 ≤8、目標 <6）＋MTHFR → 活性 B 群')?.warning).toBe(false)
  })
})
