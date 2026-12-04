import { describe, it, expect } from 'vitest'
import { computeWeightTrend, rollingWeightAvg7 } from '@/lib/weight-trend'

describe('rollingWeightAvg7：進度頁 7 日均圖跟「近 7 天平均」文字同一個算法（第八輪走查 A7）', () => {
  // 10 月記了幾筆 85，12 月才又開始記：舊算法（最近 7 筆）會把 10 月的 85 混進 12/3 的平均
  const data = [
    { date: '2026-10-10', weight: 85.0 },
    { date: '2026-10-12', weight: 85.1 },
    { date: '2026-10-15', weight: 85.0 },
    { date: '2026-10-19', weight: 85.2 },
    { date: '2026-11-30', weight: 87.0 },
    { date: '2026-12-02', weight: 87.5 },
    { date: '2026-12-03', weight: 87.2 },
  ]

  it('每個點只用日曆上含當天往前 7 天的紀錄', () => {
    const last = rollingWeightAvg7(data).at(-1)!
    expect(last.date).toBe('2026-12-03')
    expect(last.n7).toBe(3)
    expect(last.avg7).toBe(87.2) // (87.0+87.5+87.2)/3 = 87.23
  })

  it('最後一點＝當天的 computeWeightTrend().avg7', () => {
    const last = rollingWeightAvg7(data).at(-1)!
    expect(computeWeightTrend(data, '2026-12-03').avg7).toBe(last.avg7)
  })

  it('同一天多筆取最後一筆、無效體重略過、照日期排序', () => {
    const out = rollingWeightAvg7([
      { date: '2026-12-02', weight: 80 },
      { date: '2026-12-01', weight: 81 },
      { date: '2026-12-02', weight: 82 },
      { date: '2026-12-03', weight: null },
    ])
    expect(out.map(d => d.date)).toEqual(['2026-12-01', '2026-12-02'])
    expect(out[1].weight).toBe(82)
    expect(out[1].avg7).toBe(81.5)
  })
})
