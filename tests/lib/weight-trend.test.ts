import { describe, it, expect } from 'vitest'
import { computeWeightTrend, reconcileEngineWithWeightTrend, WEIGHT_TREND_DISPLAY_STATUS } from '@/lib/weight-trend'

const TODAY = '2026-12-02'
const d = (ago: number) => {
  const t = new Date(Date.parse(TODAY + 'T00:00:00Z') - ago * 86400000)
  return t.toISOString().slice(0, 10)
}

describe('computeWeightTrend', () => {
  it('avg7 = 日曆 7 天內（含今天）平均，不是最近 7 筆', () => {
    const pts = [
      { date: d(0), weight: 87 }, { date: d(2), weight: 87 },
      // 很久以前的 85 不該被算進 7 天平均
      { date: d(40), weight: 85 }, { date: d(60), weight: 84 }, { date: d(80), weight: 84 },
    ]
    const t = computeWeightTrend(pts, TODAY)
    expect(t.avg7).toBe(87)
    expect(t.n7).toBe(2)
  })

  it('走查案例：近 7 天只有 2 筆、沒有前一週 → 資料不足，不下趨勢結論', () => {
    const t = computeWeightTrend([{ date: d(0), weight: 87 }, { date: d(2), weight: 87 }, { date: d(90), weight: 85 }], TODAY)
    expect(t.trend).toBe('insufficient')
    expect(t.delta).toBeNull()
    expect(t.label).toBe('資料不足')
  })

  it('近 7 天 ≥3 筆但前一週 <2 筆 → 資料不足', () => {
    const t = computeWeightTrend([{ date: d(0), weight: 87 }, { date: d(1), weight: 87 }, { date: d(2), weight: 87 }, { date: d(8), weight: 86 }], TODAY)
    expect(t.trend).toBe('insufficient')
  })

  it('up / down / flat', () => {
    const base = [{ date: d(8), weight: 85 }, { date: d(10), weight: 85 }]
    const up = computeWeightTrend([...base, { date: d(0), weight: 86 }, { date: d(1), weight: 86 }, { date: d(2), weight: 86 }], TODAY)
    expect(up.trend).toBe('up')
    expect(up.delta).toBe(1)
    expect(up.weeklyChangePct).toBeCloseTo(1.18, 1)
    const down = computeWeightTrend([...base, { date: d(0), weight: 84 }, { date: d(1), weight: 84 }, { date: d(2), weight: 84 }], TODAY)
    expect(down.trend).toBe('down')
    const flat = computeWeightTrend([...base, { date: d(0), weight: 85.1 }, { date: d(1), weight: 85 }, { date: d(2), weight: 85 }], TODAY)
    expect(flat.trend).toBe('flat')
  })

  it('同一天多筆取最後一筆；未來日期、null、字串數字處理', () => {
    const t = computeWeightTrend([
      { date: d(0), weight: 80 }, { date: d(0), weight: '81' },
      { date: d(-1), weight: 99 }, { date: d(1), weight: null }, { date: d(2), weight: '' },
    ], TODAY)
    expect(t.avg7).toBe(81)
    expect(t.n7).toBe(1)
  })

  it('空陣列', () => {
    const t = computeWeightTrend([], TODAY)
    expect(t.avg7).toBeNull()
    expect(t.trend).toBe('insufficient')
  })
})

describe('reconcileEngineWithWeightTrend', () => {
  const plateau = { status: 'plateau', statusLabel: '增長停滯', message: '+0.00%/週', suggestedCalories: 2810 }
  const flatTrend = computeWeightTrend([
    { date: d(8), weight: 85 }, { date: d(9), weight: 85 },
    { date: d(0), weight: 85 }, { date: d(1), weight: 85 }, { date: d(2), weight: 85 },
  ], TODAY)
  const upTrend = computeWeightTrend([
    { date: d(8), weight: 85 }, { date: d(9), weight: 85 },
    { date: d(0), weight: 87 }, { date: d(1), weight: 87 }, { date: d(2), weight: 87 },
  ], TODAY)
  const insufficient = computeWeightTrend([{ date: d(0), weight: 87 }], TODAY)

  it('共用趨勢也是持平 → 照引擎顯示（同一物件）', () => {
    expect(reconcileEngineWithWeightTrend(plateau, flatTrend)).toBe(plateau)
  })
  it('資料不足 → 改「資料不足」，不留「停滯」', () => {
    const r = reconcileEngineWithWeightTrend(plateau, insufficient)!
    expect(r.status).toBe(WEIGHT_TREND_DISPLAY_STATUS)
    expect(r.statusLabel).toBe('資料不足')
    expect(r.message).not.toContain('停滯')
  })
  it('共用趨勢上升 → 改顯示上升，不同時出現停滯', () => {
    const r = reconcileEngineWithWeightTrend(plateau, upTrend)!
    expect(r.statusLabel).toBe('體重上升中')
    expect(r.message).toContain('+2.0kg')
  })
  it('只改顯示欄位，不動引擎數字', () => {
    const r = reconcileEngineWithWeightTrend(plateau, upTrend)!
    expect(r.suggestedCalories).toBe(2810)
  })
  it('非 plateau 狀態、null 都原樣回傳', () => {
    const onTrack = { status: 'on_track', statusLabel: '進度正常', message: '' }
    expect(reconcileEngineWithWeightTrend(onTrack, upTrend)).toBe(onTrack)
    expect(reconcileEngineWithWeightTrend(null, upTrend)).toBeNull()
  })
})
