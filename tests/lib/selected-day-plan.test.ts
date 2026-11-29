import { describe, it, expect, vi, afterEach } from 'vitest'
import { getTaipeiDayOfWeekOf } from '@/lib/periodization'
import { scheduledTrainingType, planDayOf } from '@/lib/training-split'
import { formatTaiwanMonthDayWeekday } from '@/lib/date-utils'

// 學員頁 todayPlanType / quickMainLift：用 selectedDate 的星期，不是今天

const plan = {
  days: [
    { dayOfWeek: 1, label: 'Push Day', exercises: [{ name: '臥推' }] },
    { dayOfWeek: 6, label: '有氧', exercises: [{ name: '慢跑' }] },
  ],
}

describe('getTaipeiDayOfWeekOf', () => {
  afterEach(() => { vi.useRealTimers() })
  it('照日期字串算，不看現在時間', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-30T23:30:00+08:00')) // 週一深夜
    expect(getTaipeiDayOfWeekOf('2026-11-29')).toBe(7) // 週日
    expect(getTaipeiDayOfWeekOf('2026-11-30')).toBe(1)
    expect(getTaipeiDayOfWeekOf('2026-11-28')).toBe(6)
  })
})

describe('scheduledTrainingType（todayPlanType）', () => {
  it('過去週日（沒排）→ rest；週一 → push；週六 → cardio', () => {
    expect(scheduledTrainingType(plan, getTaipeiDayOfWeekOf('2026-11-29'))).toBe('rest')
    expect(scheduledTrainingType(plan, getTaipeiDayOfWeekOf('2026-11-30'))).toBe('push')
    expect(scheduledTrainingType(plan, getTaipeiDayOfWeekOf('2026-11-28'))).toBe('cardio')
  })
  it('沒課表 → null', () => {
    expect(scheduledTrainingType(null, 1)).toBeNull()
    expect(scheduledTrainingType({ days: [] }, 1)).toBeNull()
  })
  it('planDayOf 取對應那天', () => {
    expect(planDayOf(plan, 1)?.exercises[0].name).toBe('臥推')
    expect(planDayOf(plan, 7)).toBeNull()
  })
})

describe('formatTaiwanMonthDayWeekday', () => {
  it('11/29（日）', () => {
    expect(formatTaiwanMonthDayWeekday('2026-11-29')).toBe('11/29（日）')
    expect(formatTaiwanMonthDayWeekday('2026-01-05')).toBe('1/5（一）')
  })
})
