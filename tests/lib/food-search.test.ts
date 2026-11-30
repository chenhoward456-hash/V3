import { describe, it, expect } from 'vitest'
import foodsData from '@/data/libraries/foods-tfda.json'
import exercisesData from '@/data/libraries/exercises.json'
import commonData from '@/data/libraries/food-common.json'
import unitsData from '@/data/libraries/food-units.json'
import { normalizeFoodText,
  searchFoods,
  type CommonFoodGroup,
  type FoodUnit,
  isEstimatedUnit,
  suggestExercises,
  normalizeQuery,
  scaleFood,
  type FoodItem,
  type ExerciseItem,
  unitPriority,
  defaultUnitIndex,
  stepQty,
} from '@/lib/food-search'
import { EATOUT_FOODS, EATOUT_UNITS, EATOUT_SRC } from '@/data/libraries/food-eatout'

describe('D4 預設份量單位（最像一餐一份的優先）', () => {
  it('份／碗／杯／顆／個／片／根／條 ＞ 其他 ＞ 湯匙／茶匙／小匙／大匙；括號說明不算', () => {
    for (const l of ['1 份', '1 碗', '半碗', '1 杯', '1 顆', '1 個', '1 片', '1 根', '1 條', '1 份（3 湯匙）', '1 小碗', '1 大杯']) expect(unitPriority(l), l).toBe(0)
    for (const l of ['1 匙', '1 盒', '1 包']) expect(unitPriority(l), l).toBe(1)
    for (const l of ['1 湯匙', '1 茶匙', '1 小匙', '1 大匙']) expect(unitPriority(l), l).toBe(2)
  })

  it('即食燕麥 [1 湯匙 7g, 1 份（3 湯匙）20g] → 預設 1 份；同級照原順序；沒有單位 → null', () => {
    expect(defaultUnitIndex([{ label: '1 湯匙' }, { label: '1 份（3 湯匙）' }])).toBe(1)
    expect(defaultUnitIndex([{ label: '1 碗' }, { label: '半碗' }])).toBe(0)
    expect(defaultUnitIndex([{ label: '1 湯匙' }, { label: '1 盒' }])).toBe(1)
    expect(defaultUnitIndex([{ label: '1 湯匙' }])).toBe(0)
    expect(defaultUnitIndex([])).toBeNull()
  })

  it('food-units.json 裡食藥署的即食燕麥（A0810101）預設不再是 1 湯匙', () => {
    const u = UNITS['A0810101']
    expect(u[0].label).toBe('1 湯匙')
    expect(u[defaultUnitIndex(u)!].label).toBe('1 份（3 湯匙）')
  })
})

describe('D5 數量 ±', () => {
  it('≥1 一次 1；1 往下＝0.5；0.5 往上＝1；最小 0.5', () => {
    expect(stepQty(1, 1)).toBe(2)
    expect(stepQty(2, 1)).toBe(3)
    expect(stepQty(0.5, 1)).toBe(1)
    expect(stepQty(3, -1)).toBe(2)
    expect(stepQty(1, -1)).toBe(0.5)
    expect(stepQty(0.5, -1)).toBe(0.5)
    expect(stepQty(1.5, -1)).toBe(1) // 舊資料的 1.5 往下回整數
  })
})

describe('D11 常見外食（估算）', () => {
  it('15 筆、id 不跟食藥署撞、每筆都有一個「常見外食估算」單位；kcal＝P4C4F9（不會被標待確認）', () => {
    expect(EATOUT_FOODS).toHaveLength(119)
    const tfdaIds = new Set(FOODS.map(x => x.id))
    for (const e of EATOUT_FOODS) {
      expect(tfdaIds.has(e.id), e.id).toBe(false)
      expect(e.estimated).toBe(true)
      expect(e.needsReview).toBe(false)
      expect(EATOUT_UNITS[e.id]).toHaveLength(1)
      expect(EATOUT_UNITS[e.id][0].src).toBe(EATOUT_SRC)
      expect(isEstimatedUnit(EATOUT_UNITS[e.id][0])).toBe(true)
      expect(e.kcal!).toBeCloseTo(e.protein! * 4 + e.carbs! * 4 + e.fat! * 9, 0)
    }
  })

  it('一份換算回來接近原本估的數字：原味蛋餅 1 份 130g、乳清 1 匙 30g ≈ P24 C3 F1.5', () => {
    const egg = EATOUT_FOODS.find(x => x.name === '原味蛋餅')!
    expect(EATOUT_UNITS[egg.id][0]).toMatchObject({ label: '1 份', g: 130 })
    const whey = EATOUT_FOODS.find(x => x.name === '乳清蛋白')!
    const s = scaleFood(whey, 30)
    expect(s.protein).toBeCloseTo(24, 0)
    expect(s.carbs).toBeCloseTo(3, 0)
    expect(s.fat).toBeCloseTo(1.5, 0)
  })

  it('搜尋（合併食藥署）：蛋餅／便當／乳清 第一筆是常見外食；飯糰在前 3 筆（食藥署「糯米飯糰」也完全相符）', () => {
    const all = [...FOODS, ...EATOUT_FOODS]
    for (const q of ['蛋餅', '便當', '乳清']) {
      expect(searchFoods(all, q, undefined, COMMON)[0].estimated, q).toBe(true)
    }
    expect(searchFoods(all, '飯糰', undefined, COMMON).slice(0, 3).some(x => x.name === '御飯糰（鮪魚）')).toBe(true)
  })
})

const FOODS = foodsData as unknown as FoodItem[]
const EXERCISES = exercisesData as unknown as ExerciseItem[]
const COMMON = commonData as unknown as CommonFoodGroup[]
const UNITS = unitsData as unknown as Record<string, FoodUnit[]>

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

describe('常用名對照置頂（food-common.json）', () => {
  const s = (q: string) => searchFoods(FOODS, q, undefined, COMMON)

  it('116 組、ids 都存在於食物庫', () => {
    expect(COMMON).toHaveLength(116)
    const ids = new Set(FOODS.map(x => x.id))
    for (const g of COMMON) for (const id of g.ids) expect(ids.has(id)).toBe(true)
  })

  it('日常用語第一筆是對的品項，且帶 commonLabel', () => {
    expect(s('蛋')[0]).toMatchObject({ name: '雞蛋平均值', commonLabel: '雞蛋' })
    expect(s('地瓜')[0]).toMatchObject({ name: '黃肉甘藷', commonLabel: '地瓜' })
    expect(s('雞胸')[0]).toMatchObject({ name: '去皮清肉(肉雞)', commonLabel: '雞胸肉' })
    expect(s('牛肉')[0]).toMatchObject({ name: '腓力牛排', commonLabel: '牛肉' })
    expect(s('白飯')[0]).toMatchObject({ name: '白飯', commonLabel: '白飯' })
  })

  it('term 的開頭也觸發（「雞胸」組的 term「雞胸肉」→ 打「雞胸」）；置頂後不重複、總數仍 ≤ 20', () => {
    const r = s('雞胸')
    expect(new Set(r.map(x => x.id)).size).toBe(r.length)
    expect(r.length).toBeLessThanOrEqual(20)
    expect(s('肉').length).toBe(20)
  })

  it('2026-12-01 擴充：貝果、厚片、低脂鮮奶、粿條、黑輪都搜得到', () => {
    const all = [...FOODS, ...EATOUT_FOODS]
    const s2 = (q: string) => searchFoods(all, q, undefined, COMMON)
    expect(s2('貝果')[0]).toMatchObject({ name: '原味貝果', estimated: true })
    expect(s2('bagel')[0]).toMatchObject({ name: '原味貝果' })
    expect(s2('厚片').map(x => x.name)).toContain('奶油厚片')
    expect(s2('低脂鮮奶')[0]).toMatchObject({ id: 'L0106101', commonLabel: '低脂鮮奶' })
    expect(s2('粿條')[0]).toMatchObject({ id: 'R1100701' })
    expect(s2('黑輪')[0]).toMatchObject({ id: 'R6700401' })
    // 俗名是一個一個的字串（不是整串黏在一起）
    for (const e of EATOUT_FOODS) for (const x of e.aliases) expect(x).not.toMatch(/["',]/)
    expect(s2('珍奶')[0]).toMatchObject({ commonLabel: '珍珠奶茶' })
    // 不產生重複 id
    expect(new Set(all.map(x => x.id)).size).toBe(all.length)
  })

  it('同義字雙向比對：奶／乳、吐司／土司、起司／起士／乾酪、番／蕃（不改資料原名）', () => {
    const all = [...FOODS, ...EATOUT_FOODS]
    const s2 = (q: string) => searchFoods(all, q, undefined, COMMON)
    expect(normalizeFoodText('低脂鮮奶')).toBe(normalizeFoodText('低脂鮮乳'))
    expect(normalizeFoodText('起士')).toBe(normalizeFoodText('乾酪'))
    expect(searchFoods(FOODS, '低脂鮮奶').map(x => x.name)).toContain('低脂鮮乳')
    expect(searchFoods(FOODS, '全脂鮮奶').map(x => x.name)).toContain('全脂鮮乳平均值')
    expect(s2('土司').map(x => x.name)).toEqual(expect.arrayContaining(['土司', '鮪魚蛋吐司']))
    expect(s2('吐司').map(x => x.name)).toEqual(expect.arrayContaining(['土司', '鮪魚蛋吐司']))
    expect(searchFoods(FOODS, '起士').map(x => x.name)).toContain('切片乾酪')
    expect(s2('起士蛋吐司')[0]).toMatchObject({ name: '起司蛋吐司' })
    expect(searchFoods(FOODS, '蕃茄').map(x => x.name).some(n => n.includes('番茄'))).toBe(true)
    expect(searchFoods(FOODS, '番薯餅').map(x => x.name)).toContain('蕃薯餅')
    // 回傳的名稱維持資料原名
    expect(searchFoods(FOODS, '低脂鮮奶')[0].name).toBe('低脂鮮乳')
  })

  it('同樣靠俗名命中時，常見外食估算排在食藥署前面：青菜→燙青菜、壽司→握壽司', () => {
    const all = [...FOODS, ...EATOUT_FOODS]
    const s2 = (q: string) => searchFoods(all, q, undefined, COMMON)
    expect(s2('青菜').slice(0, 2).map(x => x.name)).toEqual(['燙青菜', '炒青菜'])
    expect(s2('壽司')[0].name).toContain('握壽司')
    // 名稱本身完全相符的食藥署品項仍在前（鬆餅 不被 格子鬆餅 搶走）
    expect(s2('鬆餅')[0].name).toBe('鬆餅')
  })

  it('擴充後的日常用語：吐司、麵、蚵仔、台灣鯛、核桃、豆漿', () => {
    expect(s('吐司')[0]).toMatchObject({ name: '土司' })
    expect(s('麵')[0]).toMatchObject({ name: '乾麵條' })
    expect(s('蚵仔')[0]).toMatchObject({ name: '真牡蠣平均值' })
    expect(s('台灣鯛')[0]).toMatchObject({ name: '尼羅口孵非鯽(去皮)' })
    // 「核桃」完全相符核桃組，不能被「堅果」組（腰果在前）搶走
    expect(s('核桃')[0]).toMatchObject({ name: '生核桃', commonLabel: '核桃' })
    expect(s('核桃')[0].name).not.toBe('原味腰果')
    expect(s('豆漿')[0]).toMatchObject({ id: 'H1150201', name: '豆漿(無糖)' })
  })

  it('芋頭：第一筆是「芋頭」本身、不重複、≤ 20 筆', () => {
    const r = s('芋頭')
    expect(r[0]).toMatchObject({ name: '芋頭' })
    expect(new Set(r.map(x => x.id)).size).toBe(r.length)
    expect(r.length).toBeLessThanOrEqual(20)
    expect(r.every(x => [x.name, ...x.aliases].some(t => t.includes('芋')) || x.commonLabel)).toBe(true)
  })

  it('沒命中對照的查詢：結果與不帶對照相同、沒有 commonLabel', () => {
    const r = s('檳榔心芋')
    expect(r.map(x => x.id)).toEqual(searchFoods(FOODS, '檳榔心芋').map(x => x.id))
    expect(r.every(x => x.commonLabel === undefined)).toBe(true)
  })

  it('同分時「平均值」品項優先、再來名稱短的', () => {
    const list = [f('long', '芒果甲乙'), f('short', '芒果甲'), f('avg', '芒果平均值')]
    expect(searchFoods(list, '芒').map(x => x.id)).toEqual(['avg', 'short', 'long'])
  })
})

describe('food-units.json', () => {
  it('key 都存在於食物庫、每個單位 g > 0、src 是三種來源之一', () => {
    const ids = new Set(FOODS.map(x => x.id))
    for (const [id, list] of Object.entries(UNITS)) {
      expect(ids.has(id)).toBe(true)
      expect(list.length).toBeGreaterThan(0)
      for (const u of list) {
        expect(u.g).toBeGreaterThan(0)
        expect(u.label.length).toBeGreaterThan(0)
        expect(/^(衛福部食物代換表|食藥署每單位重|V3 估計)/.test(u.src)).toBe(true)
      }
    }
    expect(UNITS['A0550601'][0]).toEqual({ label: '1 碗', g: 160, src: '衛福部食物代換表' })
  })
  it('isEstimatedUnit：V3 估計開頭（含括號說明）才算', () => {
    expect(isEstimatedUnit({ src: 'V3 估計' })).toBe(true)
    expect(isEstimatedUnit({ src: 'V3 估計（市售盒裝約 300g）' })).toBe(true)
    expect(isEstimatedUnit({ src: '衛福部食物代換表' })).toBe(false)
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
