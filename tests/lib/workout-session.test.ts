import { describe, it, expect } from 'vitest'
import {
  firstInt,
  formatWeightReps,
  formatPrescription,
  estimateSessionMinutes,
  defaultRestSeconds,
  formatClock,
  formatElapsed,
} from '@/lib/workout-session'

describe('workout-session 格式化', () => {
  it('firstInt 取第一個整數', () => {
    expect(firstInt('4')).toBe(4)
    expect(firstInt('10-12')).toBe(10)
    expect(firstInt('力竭前 2 下')).toBe(2)
    expect(firstInt('')).toBeNull()
    expect(firstInt(undefined)).toBeNull()
    expect(firstInt(3.6)).toBe(4)
  })

  it('formatWeightReps：有重量 W×R、沒重量 BW×R、都沒有 null', () => {
    expect(formatWeightReps(140, 6)).toBe('140×6')
    expect(formatWeightReps(82.5, 8)).toBe('82.5×8')
    expect(formatWeightReps(null, 9)).toBe('BW×9')
    expect(formatWeightReps(0, 9)).toBe('BW×9')
    expect(formatWeightReps(null, null)).toBeNull()
  })

  it('formatPrescription', () => {
    expect(formatPrescription('4', '6')).toBe('4 組 × 6')
    expect(formatPrescription('3', '力竭前 2 下')).toBe('3 組 × 力竭前 2 下')
    expect(formatPrescription('3', '')).toBe('3 組')
    expect(formatPrescription(undefined, '8')).toBe('8')
  })

  it('estimateSessionMinutes：17 組 ≈ 55 分鐘', () => {
    expect(estimateSessionMinutes(17)).toBe(55)
    expect(estimateSessionMinutes(0)).toBe(0)
    expect(estimateSessionMinutes(1)).toBe(5)
  })

  it('休息秒數：主項 180、其他 120', () => {
    expect(defaultRestSeconds(true)).toBe(180)
    expect(defaultRestSeconds(false)).toBe(120)
  })

  it('formatClock / formatElapsed', () => {
    expect(formatClock(84)).toBe('1:24')
    expect(formatClock(-3)).toBe('0:00')
    expect(formatElapsed(32 * 60 + 14)).toBe('32:14')
    expect(formatElapsed(3600 + 65)).toBe('1:01:05')
  })
})
