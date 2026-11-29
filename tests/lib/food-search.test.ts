import { describe, it, expect } from 'vitest'
import foodsData from '@/data/libraries/foods-tfda.json'
import exercisesData from '@/data/libraries/exercises.json'
import {
  searchFoods,
  suggestExercises,
  normalizeQuery,
  scaleFood,
  type FoodItem,
  type ExerciseItem,
} from '@/lib/food-search'

const FOODS = foodsData as unknown as FoodItem[]
const EXERCISES = exercisesData as unknown as ExerciseItem[]

const f = (id: string, name: string, extra: Partial<FoodItem> = {}): FoodItem => ({
  id, name, aliases: [], kcal: 100, protein: 10, carbs: 10, fat: 1, ...extra,
})

describe('靜態資料完整性', () => {
  it('食物 2,213 筆、needsReview 78 筆、id 不重複', () => {
    expect(FOODS).toHaveLength(2213)
    expect(FOODS.filter(x => x.needsReview)).toHaveLength(78)
    expect(new Set(FOODS.map(x => x.id)).size).toBe(2213)
  })
  it('動作 178 個、name_zh 不重複', () => {
    expect(EXERCISES).toHaveLength(178)
    expect(new Set(EXERCISES.map(x => x.name_zh)).size).toBe(178)
  })
})

describe('searchFoods', () => {
  it('雞胸：名稱或俗名含「雞胸」的都找得到（去皮雞胸肉是俗名）', () => {
    const r = searchFoods(FOODS, '雞胸')
    expect(r.length).toBeGreaterThan(0)
    expect(r.length).toBeLessThanOrEqual(20)
    for (const x of r) {
      expect([x.name, ...x.aliases].some(t => t.includes('雞胸'))).toBe(true)
    }
    expect(r.some(x => x.aliases.includes('去皮雞胸肉'))).toBe(true)
  })

  it('白飯：完全相符排第一', () => {
    const r = searchFoods(FOODS, '白飯')
    expect(r[0].name).toBe('白飯')
    expect(r[0].protein).toBe(3.1)
  })

  it('完全相符 ＞ 開頭相符 ＞ 包含', () => {
    const list = [f('3', '糙白飯'), f('2', '白飯糰'), f('1', '白飯')]
    expect(searchFoods(list, '白飯').map(x => x.id)).toEqual(['1', '2', '3'])
  })

  it('全形與空白正規化', () => {
    expect(normalizeQuery('　白 飯　')).toBe('白飯')
    expect(normalizeQuery('ＥＺ槓')).toBe('ez槓')
    expect(searchFoods(FOODS, '　白　飯 ')[0].name).toBe('白飯')
    const list = [f('1', 'ＡＢＣ 牛奶')]
    expect(searchFoods(list, 'abc牛奶').map(x => x.id)).toEqual(['1'])
  })

  it('同一級裡 needsReview 排後面', () => {
    const list = [f('bad', '雞蛋A', { needsReview: true }), f('ok', '雞蛋B')]
    expect(searchFoods(list, '雞蛋').map(x => x.id)).toEqual(['ok', 'bad'])
    // 但完全相符仍優先於其他級
    const list2 = [f('ok', '雞蛋捲'), f('bad', '雞蛋', { needsReview: true })]
    expect(searchFoods(list2, '雞蛋').map(x => x.id)).toEqual(['bad', 'ok'])
  })

  it('空字串、全空白、超過 30 字 → 空陣列', () => {
    expect(searchFoods(FOODS, '')).toEqual([])
    expect(searchFoods(FOODS, '   ')).toEqual([])
    expect(searchFoods(FOODS, '雞'.repeat(31))).toEqual([])
  })

  it('最多 20 筆', () => {
    expect(searchFoods(FOODS, '肉').length).toBe(20)
  })
})

describe('scaleFood', () => {
  it('每 100g 換算克數、null 當 0', () => {
    expect(scaleFood({ kcal: 183, protein: 3.1, carbs: 41, fat: 0.3 }, 150)).toEqual({ protein: 4.7, carbs: 61.5, fat: 0.5, kcal: 275 })
    expect(scaleFood({ kcal: 385, protein: null, carbs: 99.6, fat: null }, 10)).toEqual({ protein: 0, carbs: 10, fat: 0, kcal: 39 })
  })
})

describe('suggestExercises', () => {
  it('俗名「臥推」找得到槓鈴臥推，最多 8 筆', () => {
    const r = suggestExercises(EXERCISES, '臥推')
    expect(r.length).toBeLessThanOrEqual(8)
    expect(r.map(x => x.name_zh)).toContain('槓鈴臥推')
  })
  it('空字串 → 空陣列', () => {
    expect(suggestExercises(EXERCISES, '')).toEqual([])
  })
})
