import { describe, it, expect } from 'vitest'
import { resolveDayTargets, kcalOf, dayAdherence } from '@/lib/nutrition-day-targets'

describe('resolveDayTargets（跟首頁同一套）', () => {
  const base = { proteinTarget: 185, fatTarget: 65, carbsTarget: 200, caloriesTarget: 2300, waterTarget: 3000 }

  it('碳循環：訓練日用訓練日碳水，熱量＝巨量加總', () => {
    const t = resolveDayTargets({ ...base, peakDay: null, isTrainingDay: true, carbsTrainingDay: 280, carbsRestDay: 150 })
    expect(t).toMatchObject({ carbs: 280, calories: 185 * 4 + 280 * 4 + 65 * 9, carbCycling: true, isPeak: false, dayLabel: '訓練日' })
    const r = resolveDayTargets({ ...base, peakDay: null, isTrainingDay: false, carbsTrainingDay: 280, carbsRestDay: 150 })
    expect(r).toMatchObject({ carbs: 150, dayLabel: '休息日' })
  })

  it('Peak Week 當日計畫優先', () => {
    const t = resolveDayTargets({ ...base, peakDay: { carbs: 440, protein: 160, fat: 40, water: 6000, label: 'Day 2 - 灌碳' }, isTrainingDay: false, carbsTrainingDay: 280, carbsRestDay: 150 })
    expect(t).toMatchObject({ carbs: 440, protein: 160, fat: 40, water: 6000, isPeak: true, dayLabel: 'Day 2 - 灌碳' })
    expect(t.calories).toBe(kcalOf(160, 440, 40))
  })

  it('巨量不齊 → fallback calories_target；沒碳循環 → 固定碳水', () => {
    const t = resolveDayTargets({ peakDay: null, isTrainingDay: true, proteinTarget: 150, caloriesTarget: 2000, carbsTarget: null, fatTarget: null })
    expect(t).toMatchObject({ calories: 2000, carbs: null, carbCycling: false, dayLabel: null })
  })
})

describe('dayAdherence', () => {
  const target = { calories: 2000, protein: 150 }
  it('ok / warn / bad / null', () => {
    expect(dayAdherence({ calories: 2050, protein_grams: 140 }, target)).toBe('ok')
    expect(dayAdherence({ calories: 2050, protein_grams: 90 }, target)).toBe('warn')
    expect(dayAdherence({ calories: 2300, protein_grams: 150 }, target)).toBe('warn')
    expect(dayAdherence({ calories: 2500, protein_grams: 150 }, target)).toBe('bad')
    expect(dayAdherence({ calories: null }, target)).toBeNull()
    expect(dayAdherence(null, target)).toBeNull()
  })
})
