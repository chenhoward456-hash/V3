import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import NutritionToday from '@/components/client/nutrition/NutritionToday'
import { resolveDayTargets } from '@/lib/nutrition-day-targets'

// ④ 記一餐＋搜尋食物：加兩樣食物 → 三格數字正確；送出 POST /api/meal-entries 每樣一列、合計＝畫面

const mockShowToast = vi.fn()
vi.mock('@/components/ui/Toast', () => ({ useToast: () => ({ showToast: mockShowToast }) }))

type Call = { url: string; init?: RequestInit }
let calls: Call[] = []

const RICE = { id: 'A0550601', name: '白飯', kcal: 183, protein: 3.1, carbs: 41, fat: 0.3, needsReview: false }
const CHICKEN = { id: 'I0402402', name: '去皮清肉(肉雞)', kcal: 117, protein: 23.3, carbs: 0.6, fat: 1.9, needsReview: false }
const OYSTER = { id: 'J3100202', name: '帶殼真牡蠣(生蠔)', kcal: 59, protein: 9.8, carbs: 6.7, fat: 1.9, needsReview: true }

const targets = resolveDayTargets({
  peakDay: null, isTrainingDay: true, proteinTarget: 185, fatTarget: 65, carbsTarget: 200,
  carbsTrainingDay: 280, carbsRestDay: 150, caloriesTarget: 2300, waterTarget: 3000,
})

function renderCard() {
  const onMutate = vi.fn()
  render(
    <NutritionToday
      clientId="code-1"
      date="2026-11-30"
      isToday
      intake={{ date: '2026-11-30', compliant: null, note: null, protein_grams: 120, carbs_grams: 160, fat_grams: 40, calories: 1480, water_ml: 1800 }}
      nutritionLogs={[]}
      targets={targets}
      sodiumTarget={null}
      carbsTrainingDay={280}
      carbsRestDay={150}
      isTrainingDay
      trainingLogged
      onMutate={onMutate}
    />
  )
  fireEvent.click(screen.getByRole('button', { name: '＋ 記一餐' }))
  return { onMutate }
}

const input = (label: RegExp) => screen.getByLabelText(label, { selector: 'input' }) as HTMLInputElement

/** 送出的 POST /api/meal-entries body */
const mealPosts = () =>
  calls.filter(c => c.url === '/api/meal-entries' && c.init?.method === 'POST').map(c => JSON.parse(String(c.init!.body)))

function expectSumEquals(items: { protein_g: number; carb_g: number; fat_g: number }[], screenVals: { protein: number; carbs: number; fat: number }) {
  const s = items.reduce((a, it) => ({ p: a.p + it.protein_g, c: a.c + it.carb_g, f: a.f + it.fat_g }), { p: 0, c: 0, f: 0 })
  expect(s.p).toBeCloseTo(screenVals.protein, 5)
  expect(s.c).toBeCloseTo(screenVals.carbs, 5)
  expect(s.f).toBeCloseTo(screenVals.fat, 5)
}

async function addFood(q: string, pick: string, grams?: number) {
  fireEvent.change(screen.getByRole('searchbox', { name: '搜尋食物' }), { target: { value: q } })
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(pick.replace(/[()]/g, '\\$&')) }))
  if (grams != null) fireEvent.click(screen.getByRole('button', { name: `${grams}g` }))
  fireEvent.click(screen.getByRole('button', { name: '加入這餐' }))
}

describe('LogMealSheet 搜尋食物', () => {
  beforeEach(() => {
    calls = []
    mockShowToast.mockReset()
    globalThis.fetch = vi.fn(async (url: any, init?: RequestInit) => {
      const u = String(url)
      calls.push({ url: u, init })
      if (u.startsWith('/api/foods/search')) {
        const q = decodeURIComponent(u.split('q=')[1] ?? '')
        const foods = q.includes('白飯') ? [RICE] : q.includes('雞胸') ? [CHICKEN] : q.includes('牡蠣') ? [OYSTER] : []
        return { ok: true, json: async () => ({ foods }) } as any
      }
      return { ok: true, json: async () => ({ success: true }) } as any
    }) as any
  })

  it('加白飯 150g＋雞胸 100g → 三格是兩樣相加；POST 每樣一列', async () => {
    const { onMutate } = renderCard()
    expect(screen.getByText('營養資料來源：衛生福利部食品藥物管理署')).toHaveClass('text-xs')

    await addFood('白飯', '白飯', 150)
    expect(input(/蛋白質/).value).toBe('4.7')
    expect(input(/碳水/).value).toBe('61.5')
    expect(input(/脂肪/).value).toBe('0.5')

    await addFood('雞胸', '去皮清肉(肉雞)') // 預設 100g
    expect(input(/蛋白質/).value).toBe('28')
    expect(input(/碳水/).value).toBe('62.1')
    expect(input(/脂肪/).value).toBe('2.4')

    const list = screen.getByRole('list', { name: '這餐已加的食物' })
    expect(within(list).getByText('白飯 150g')).toBeInTheDocument()
    expect(within(list).getByText('去皮清肉(肉雞) 100g')).toBeInTheDocument()

    // 28*4 + 62.1*4 + 2.4*9 = 382
    expect(screen.getByText('382')).toBeInTheDocument()

    // 搜尋只打自家 API，debounce 後一個字串一次
    const searchCalls = calls.filter(c => c.url.startsWith('/api/foods/search'))
    expect(searchCalls.map(c => c.url)).toEqual([
      `/api/foods/search?q=${encodeURIComponent('白飯')}`,
      `/api/foods/search?q=${encodeURIComponent('雞胸')}`,
    ])

    fireEvent.click(screen.getByRole('button', { name: '記下這餐' }))
    await waitFor(() => expect(onMutate).toHaveBeenCalled())
    expect(calls.filter(c => c.init?.method === 'PATCH')).toHaveLength(0)
    const posts = mealPosts()
    expect(posts).toHaveLength(1)
    expect(posts[0]).toEqual({
      clientId: 'code-1', date: '2026-11-30', source: 'search',
      items: [
        { name: '白飯', grams: 150, protein_g: 4.7, carb_g: 61.5, fat_g: 0.5 },
        { name: '去皮清肉(肉雞)', grams: 100, protein_g: 23.3, carb_g: 0.6, fat_g: 1.9 },
      ],
    })
    expectSumEquals(posts[0].items, { protein: 28, carbs: 62.1, fat: 2.4 })
  })

  it('移除一樣食物＝從三格扣回去', async () => {
    renderCard()
    await addFood('白飯', '白飯', 150)
    await addFood('雞胸', '去皮清肉(肉雞)')
    fireEvent.click(screen.getByRole('button', { name: '移除 白飯' }))
    expect(input(/蛋白質/).value).toBe('23.3')
    expect(input(/碳水/).value).toBe('0.6')
    expect(input(/脂肪/).value).toBe('1.9')
    expect(screen.queryByText('白飯 150g')).not.toBeInTheDocument()
  })

  it('份量 −/＋10；needsReview 標「數值待確認」', async () => {
    renderCard()
    fireEvent.change(screen.getByRole('searchbox', { name: '搜尋食物' }), { target: { value: '牡蠣' } })
    const row = await screen.findByRole('button', { name: /帶殼真牡蠣/ })
    expect(within(row).getByText('數值待確認')).toBeInTheDocument()
    expect(within(row).getByText(/每 100g · 59 kcal · P 9.8 · C 6.7 · F 1.9/)).toBeInTheDocument()
    fireEvent.click(row)
    const grams = screen.getByLabelText('份量 g') as HTMLInputElement
    expect(grams.value).toBe('100')
    fireEvent.click(screen.getByRole('button', { name: '份量加 10' }))
    fireEvent.click(screen.getByRole('button', { name: '份量加 10' }))
    fireEvent.click(screen.getByRole('button', { name: '份量減 10' }))
    expect(grams.value).toBe('110')
    fireEvent.click(screen.getByRole('button', { name: '加入這餐' }))
    expect(input(/蛋白質/).value).toBe('10.8')
  })
})

// ── 份量單位＋自訂食物 ───────────────────────────────────────────
const RICE_U = {
  ...RICE, commonLabel: '白飯',
  units: [{ label: '1 碗', g: 160, src: '衛福部食物代換表' }, { label: '半碗', g: 80, src: '衛福部食物代換表' }],
}
const TOFU_U = {
  id: 'H0100101', name: '傳統豆腐', kcal: 88, protein: 8.5, carbs: 4.4, fat: 3.4, needsReview: false,
  units: [{ label: '1 盒', g: 300, src: 'V3 估計（市售盒裝約 300g）' }],
}

function mockLocalStorage() {
  const store = new Map<string, string>()
  const ls = {
    getItem: vi.fn((k: string) => store.get(k) ?? null),
    setItem: vi.fn((k: string, v: string) => { store.set(k, String(v)) }),
    removeItem: vi.fn((k: string) => { store.delete(k) }),
    clear: vi.fn(() => store.clear()),
    key: vi.fn(() => null),
    get length() { return store.size },
  }
  Object.defineProperty(window, 'localStorage', { value: ls, configurable: true })
  return { store, ls }
}

/** 假的 /api/custom-foods（DB 版）：GET 回清單、POST 新增（回 DB 欄位格式）、DELETE 刪 */
let serverFoods: Record<string, any>[] = []
let foodSeq = 0
function customFoodsApi(u: string, init?: RequestInit) {
  const method = init?.method ?? 'GET'
  if (method === 'GET') return { ok: true, json: async () => ({ success: true, data: { foods: serverFoods } }) }
  const body = JSON.parse(String(init!.body))
  if (method === 'POST') {
    const rows = body.foods.map((f: any) => ({
      id: `db-${++foodSeq}`, name: f.name, serving_g: f.servingG ?? null, protein_g: f.protein, carbs_g: f.carbs, fat_g: f.fat, kcal: f.kcal ?? null,
      created_at: new Date().toISOString(),
    }))
    serverFoods = [...rows, ...serverFoods]
    return { ok: true, json: async () => ({ success: true, data: { foods: rows } }) }
  }
  serverFoods = serverFoods.filter(f => f.id !== body.id)
  return { ok: true, json: async () => ({ success: true, data: { id: body.id } }) }
}

describe('LogMealSheet 份量單位與自訂食物', () => {
  let ls: ReturnType<typeof mockLocalStorage>
  beforeEach(() => {
    calls = []
    serverFoods = []
    foodSeq = 0
    mockShowToast.mockReset()
    ls = mockLocalStorage()
    globalThis.fetch = vi.fn(async (url: any, init?: RequestInit) => {
      const u = String(url)
      calls.push({ url: u, init })
      if (u.startsWith('/api/foods/search')) {
        const q = decodeURIComponent(u.split('q=')[1] ?? '')
        const foods = q.includes('白飯') ? [RICE_U] : q.includes('豆腐') ? [TOFU_U] : q.includes('雞胸') ? [CHICKEN] : []
        return { ok: true, json: async () => ({ foods }) } as any
      }
      if (u.startsWith('/api/custom-foods')) return customFoodsApi(u, init) as any
      return { ok: true, json: async () => ({ success: true }) } as any
    }) as any
  })

  const search = (q: string) => fireEvent.change(screen.getByRole('searchbox', { name: '搜尋食物' }), { target: { value: q } })

  it('白飯預設 1 碗 → ＋1 → 2 碗＝320g；加入後三格＝320g 換算；POST 一列 320g', async () => {
    const { onMutate } = renderCard()
    search('白飯')
    fireEvent.click(await screen.findByRole('button', { name: /^白飯/ }))
    expect(screen.getByRole('button', { name: '1 碗 160g' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '半碗 80g' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: '用克數' })).toBeInTheDocument()
    expect(screen.getByLabelText('數量')).toHaveTextContent('1')
    expect(screen.getByText('= 160g')).toBeInTheDocument()
    expect(screen.queryByText('約')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '數量增加' }))
    expect(screen.getByLabelText('數量')).toHaveTextContent('2')
    expect(screen.getByText('= 320g')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '加入這餐' }))

    // 320g：P 3.1×3.2=9.92 → 9.9、C 41×3.2=131.2、F 0.3×3.2=0.96 → 1
    expect(input(/蛋白質/).value).toBe('9.9')
    expect(input(/碳水/).value).toBe('131.2')
    expect(input(/脂肪/).value).toBe('1')
    const list = screen.getByRole('list', { name: '這餐已加的食物' })
    expect(within(list).getByText('白飯 2 碗（320g）')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '記下這餐' }))
    await waitFor(() => expect(onMutate).toHaveBeenCalled())
    const posts = mealPosts()
    expect(posts).toHaveLength(1)
    expect(posts[0].items).toEqual([{ name: '白飯', grams: 320, protein_g: 9.9, carb_g: 131.2, fat_g: 1 }])
    // 9.9*4 + 131.2*4 + 1*9 = 573.4 → kcalOf 四捨五入
    expect(mockShowToast).toHaveBeenCalledWith('記好了：這餐 573 kcal', 'success')
  })

  it('D5 數量：≥1 一次 ±1；1 往下才到 0.5、0.5 往上回 1（0.5→1→2→3，不會出現 1.5）', async () => {
    renderCard()
    search('白飯')
    fireEvent.click(await screen.findByRole('button', { name: /^白飯/ }))
    const qty = () => screen.getByLabelText('數量').textContent
    const plus = () => fireEvent.click(screen.getByRole('button', { name: '數量增加' }))
    const minus = () => fireEvent.click(screen.getByRole('button', { name: '數量減少' }))
    minus()
    expect(qty()).toBe('0.5')
    plus()
    expect(qty()).toBe('1')
    plus()
    expect(qty()).toBe('2')
    plus()
    expect(qty()).toBe('3')
    minus()
    expect(qty()).toBe('2')
    minus()
    minus()
    expect(qty()).toBe('0.5')
  })

  it('數量下限 0.5；切「用克數」仍是原本的克數輸入；清單顯示「白飯 120g」', async () => {
    renderCard()
    search('白飯')
    fireEvent.click(await screen.findByRole('button', { name: /^白飯/ }))
    fireEvent.click(screen.getByRole('button', { name: '數量減少' }))
    expect(screen.getByLabelText('數量')).toHaveTextContent('0.5')
    expect(screen.getByRole('button', { name: '數量減少' })).toBeDisabled()
    expect(screen.getByText('= 80g')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '用克數' }))
    const grams = screen.getByLabelText('份量 g') as HTMLInputElement
    expect(grams.value).toBe('100')
    fireEvent.click(screen.getByRole('button', { name: '份量加 10' }))
    fireEvent.click(screen.getByRole('button', { name: '份量加 10' }))
    expect(grams.value).toBe('120')
    fireEvent.click(screen.getByRole('button', { name: '加入這餐' }))
    expect(input(/碳水/).value).toBe('49.2')
    expect(within(screen.getByRole('list', { name: '這餐已加的食物' })).getByText('白飯 120g')).toBeInTheDocument()
  })

  it('沒有 units 的食物維持只有克數；V3 估計的單位標「約」', async () => {
    renderCard()
    search('雞胸')
    fireEvent.click(await screen.findByRole('button', { name: /去皮清肉/ }))
    expect(screen.queryByRole('button', { name: '用克數' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('份量 g')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '換一個' }))

    search('豆腐')
    fireEvent.click(await screen.findByRole('button', { name: /傳統豆腐/ }))
    expect(screen.getByText('= 300g')).toBeInTheDocument()
    expect(screen.getByText('約')).toHaveClass('text-xs')
  })

  it('D10 自訂食物：「存起來並加入這餐」一下就進這餐 → 再搜得到、排最前並標「我的」→ 2 份加入三格正確 → 送出合計＝畫面', async () => {
    const { onMutate } = renderCard()
    search('蛋白棒')
    fireEvent.click(await screen.findByRole('button', { name: '找不到？自己新增' }))
    expect(screen.getByText('存在你的帳號，換手機也找得到')).toHaveClass('text-xs')
    expect((screen.getByLabelText('名稱') as HTMLInputElement).value).toBe('蛋白棒')
    const save = screen.getByRole('button', { name: '存起來並加入這餐' })
    expect(save).toBeDisabled()
    fireEvent.change(screen.getByLabelText('蛋白 g'), { target: { value: '20' } })
    fireEvent.change(screen.getByLabelText('碳水 g'), { target: { value: '22.5' } })
    fireEvent.change(screen.getByLabelText('脂肪 g'), { target: { value: '7' } })
    expect(save).toBeEnabled()
    fireEvent.click(save)

    // 存完直接加進這餐（1 份），不用再按「加入這餐」
    const list = await screen.findByRole('list', { name: '這餐已加的食物' })
    expect(within(list).getByText('蛋白棒 1 份')).toBeInTheDocument()
    expect(input(/蛋白質/).value).toBe('20')
    expect(screen.queryByRole('button', { name: '加入這餐' })).not.toBeInTheDocument()
    const cfPosts = calls.filter(c => c.url === '/api/custom-foods' && c.init?.method === 'POST')
    expect(cfPosts).toHaveLength(1)
    expect(JSON.parse(String(cfPosts[0].init!.body))).toEqual({
      clientId: 'code-1', foods: [{ name: '蛋白棒', servingG: null, protein: 20, carbs: 22.5, fat: 7, kcal: null }],
    })
    // 不再寫手機 localStorage
    expect(ls.store.get('v3:customFoods:code-1')).toBeUndefined()

    // 再搜一次：本地結果排最前面、標「我的」；單位只有「1 份」，沒填克數就沒有「用克數」
    search('蛋白')
    const rows = await screen.findAllByRole('button', { name: /蛋白棒/ })
    const mine = rows.find(r => within(r).queryByText('我的'))!
    expect(mine).toBeInTheDocument()
    // kcal 留空 → 前端用 20*4 + 22.5*4 + 7*9 = 233 補
    expect(within(mine).getByText(/233 kcal/)).toBeInTheDocument()
    fireEvent.click(mine)
    expect(screen.getByRole('button', { name: '1 份' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByRole('button', { name: '用克數' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '數量增加' }))
    fireEvent.click(screen.getByRole('button', { name: '加入這餐' }))
    expect(input(/蛋白質/).value).toBe('60')
    expect(input(/碳水/).value).toBe('67.5')
    expect(input(/脂肪/).value).toBe('21')
    expect(within(list).getByText('蛋白棒 1 份')).toBeInTheDocument()
    expect(within(list).getByText('蛋白棒 2 份')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '記下這餐' }))
    await waitFor(() => expect(onMutate).toHaveBeenCalled())
    const posts = mealPosts()
    expect(posts).toHaveLength(1)
    expect(posts[0].items).toEqual([
      { name: '蛋白棒', grams: null, protein_g: 20, carb_g: 22.5, fat_g: 7 },
      { name: '蛋白棒', grams: null, protein_g: 40, carb_g: 45, fat_g: 14 },
    ])
    expectSumEquals(posts[0].items, { protein: 60, carbs: 67.5, fat: 21 })
    // 60*4 + 67.5*4 + 21*9 = 699
    expect(mockShowToast).toHaveBeenCalledWith('記好了：這餐 699 kcal', 'success')
  })

  it('D10＋D6 自訂食物有填每份克數 → 存了直接加 400g；點 chip 用原本克數重開、改 200g＝取代那一項；「⋯」刪除（就地確認）', async () => {
    renderCard()
    search('雞腿便當')
    fireEvent.click(await screen.findByRole('button', { name: '找不到？自己新增' }))
    fireEvent.click(screen.getByRole('button', { name: '填克數' }))
    fireEvent.change(screen.getByLabelText('每份克數'), { target: { value: '400' } })
    fireEvent.change(screen.getByLabelText('蛋白 g'), { target: { value: '40' } })
    fireEvent.change(screen.getByLabelText('碳水 g'), { target: { value: '100' } })
    fireEvent.change(screen.getByLabelText('脂肪 g'), { target: { value: '20' } })
    fireEvent.change(screen.getByLabelText('kcal'), { target: { value: '800' } })
    fireEvent.click(screen.getByRole('button', { name: '存起來並加入這餐' }))
    const list = await screen.findByRole('list', { name: '這餐已加的食物' })
    expect(within(list).getByText('雞腿便當 400g')).toBeInTheDocument()
    expect(input(/蛋白質/).value).toBe('40')

    // 點 chip 本體 → 用克數 400 重開
    fireEvent.click(within(list).getByRole('button', { name: '改 雞腿便當 400g' }))
    expect(screen.getByRole('button', { name: '用克數' })).toHaveAttribute('aria-pressed', 'true')
    expect((screen.getByLabelText('份量 g') as HTMLInputElement).value).toBe('400')
    fireEvent.click(screen.getByRole('button', { name: '200g' }))
    fireEvent.click(screen.getByRole('button', { name: '加入這餐' }))
    expect(input(/蛋白質/).value).toBe('20')
    expect(input(/碳水/).value).toBe('50')
    expect(within(list).getAllByRole('listitem')).toHaveLength(1)
    expect(within(list).getByText('雞腿便當 200g')).toBeInTheDocument()
    expect(within(list).queryByText('雞腿便當 400g')).not.toBeInTheDocument()

    // E4：「⋯」→ 那一列就地確認（不用 window.confirm）；取消不刪、紅色「刪除」才刪
    search('便當')
    const confirm = vi.spyOn(window, 'confirm')
    const deletes = () => calls.filter(c => c.url === '/api/custom-foods' && c.init?.method === 'DELETE')
    fireEvent.click(await screen.findByRole('button', { name: '刪除 雞腿便當' }))
    let row = screen.getByRole('group', { name: '確定刪除 雞腿便當' })
    expect(within(row).getByText('確定刪除？')).toBeInTheDocument()
    fireEvent.click(within(row).getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('group', { name: '確定刪除 雞腿便當' })).not.toBeInTheDocument()
    expect(deletes()).toHaveLength(0)
    expect(serverFoods).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: '刪除 雞腿便當' }))
    row = screen.getByRole('group', { name: '確定刪除 雞腿便當' })
    expect(deletes()).toHaveLength(0)
    const del = within(row).getByRole('button', { name: '刪除' })
    expect(del).toHaveClass('bg-bad')
    fireEvent.click(del)
    expect(confirm).not.toHaveBeenCalled()
    await waitFor(() => expect(deletes()).toHaveLength(1))
    expect(JSON.parse(String(deletes()[0].init!.body))).toEqual({ clientId: 'code-1', id: 'db-1' })
    expect(serverFoods).toHaveLength(0)
    expect(screen.queryByRole('button', { name: '刪除 雞腿便當' })).not.toBeInTheDocument()
    confirm.mockRestore()
  })

  it('開啟時從帳號 GET 自訂食物，搜得到；舊 localStorage JSON 壞掉 → 當空、不上傳、不會炸', async () => {
    serverFoods = [{ id: 'db-9', name: '燕麥奶', serving_g: 250, protein_g: 2.5, carbs_g: 16, fat_g: 3.8, kcal: null, created_at: '2026-11-29T00:00:00Z' }]
    ls.store.set('v3:customFoods:code-1', '{not json')
    renderCard()
    await waitFor(() => expect(calls.some(c => c.url === '/api/custom-foods?clientId=code-1')).toBe(true))
    search('燕麥')
    const row = await screen.findByRole('button', { name: /^燕麥奶/ })
    expect(within(row).getByText('我的')).toBeInTheDocument()
    expect(calls.filter(c => c.url === '/api/custom-foods' && c.init?.method === 'POST')).toHaveLength(0)
    search('白飯')
    expect(await screen.findByRole('button', { name: /^白飯/ })).toBeInTheDocument()
  })
})

// ── D4 預設單位／D6 改已加品項／D11 估算標 ───────────────────────────
const OATS = {
  id: 'A0810101', name: '即食燕麥片', kcal: 389, protein: 13.5, carbs: 67, fat: 7, needsReview: false,
  units: [{ label: '1 湯匙', g: 7, src: '衛福部食物代換表' }, { label: '1 份（3 湯匙）', g: 20, src: '衛福部食物代換表' }],
}
const EGG = {
  id: 'K01001', name: '雞蛋', kcal: 134, protein: 12.5, carbs: 1.8, fat: 8.8, needsReview: false,
  units: [{ label: '1 顆', g: 53.5, src: '食藥署每單位重' }],
}
const DANBING = {
  id: 'EO0001', name: '原味蛋餅', kcal: 202.6, protein: 6.9, carbs: 24.6, fat: 8.5, needsReview: false, estimated: true,
  units: [{ label: '1 份', g: 130, src: '常見外食估算' }],
}

describe('LogMealSheet D4／D6／D11', () => {
  beforeEach(() => {
    calls = []
    mockShowToast.mockReset()
    globalThis.fetch = vi.fn(async (url: any, init?: RequestInit) => {
      const u = String(url)
      calls.push({ url: u, init })
      if (u.startsWith('/api/foods/search')) {
        const q = decodeURIComponent(u.split('q=')[1] ?? '')
        const foods = q.includes('燕麥') ? [OATS] : q.includes('雞蛋') ? [EGG] : q.includes('蛋餅') ? [DANBING] : []
        return { ok: true, json: async () => ({ foods }) } as any
      }
      if (u.startsWith('/api/saved-meals')) {
        return { ok: true, json: async () => ({ success: true, data: { meals: [{ id: 's1', name: '早餐', items: [{ name: '雞蛋', grams: 107, protein_g: 13.4, carb_g: 1.9, fat_g: 9.4 }] }] } }) } as any
      }
      return { ok: true, json: async () => ({ success: true, data: { foods: [] } }) } as any
    }) as any
  })
  const search = (q: string) => fireEvent.change(screen.getByRole('searchbox', { name: '搜尋食物' }), { target: { value: q } })

  it('D4 即食燕麥預設「1 份（3 湯匙）20g」，不是「1 湯匙 7g」', async () => {
    renderCard()
    search('燕麥')
    fireEvent.click(await screen.findByRole('button', { name: /^即食燕麥片/ }))
    expect(screen.getByRole('button', { name: '1 份（3 湯匙） 20g' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '1 湯匙 7g' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByText('= 20g')).toBeInTheDocument()
  })

  it('D6 點已加的品項 → 用原本的單位／數量重開；改數量按「加入這餐」＝取代那一項，不重複加；× 仍是刪除', async () => {
    renderCard()
    search('雞蛋')
    fireEvent.click(await screen.findByRole('button', { name: /^雞蛋/ }))
    fireEvent.click(screen.getByRole('button', { name: '數量增加' }))
    fireEvent.click(screen.getByRole('button', { name: '加入這餐' }))
    const list = screen.getByRole('list', { name: '這餐已加的食物' })
    expect(within(list).getByText('雞蛋 2 顆（107g）')).toBeInTheDocument()
    expect(input(/蛋白質/).value).toBe('13.4')

    fireEvent.click(within(list).getByRole('button', { name: '改 雞蛋 2 顆（107g）' }))
    expect(screen.getByRole('button', { name: '1 顆 53.5g' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByLabelText('數量')).toHaveTextContent('2')
    fireEvent.click(screen.getByRole('button', { name: '數量增加' }))
    fireEvent.click(screen.getByRole('button', { name: '加入這餐' }))
    expect(within(list).getAllByRole('listitem')).toHaveLength(1)
    expect(within(list).getByText('雞蛋 3 顆（160.5g）')).toBeInTheDocument()
    // 160.5g：P 12.5×1.605=20.06 → 20.1
    expect(input(/蛋白質/).value).toBe('20.1')

    fireEvent.click(within(list).getByRole('button', { name: '移除 雞蛋' }))
    expect(screen.queryByRole('list', { name: '這餐已加的食物' })).not.toBeInTheDocument()
    expect(input(/蛋白質/).value).toBe('')
  })

  it('D6 常用餐帶進來的品項也能改：用克數重開（原本 107g），改 150g → 依比例換算、取代', async () => {
    renderCard()
    const group = await screen.findByRole('group', { name: '常用餐' })
    fireEvent.click(within(group).getByRole('button', { name: '早餐' }))
    const list = screen.getByRole('list', { name: '這餐已加的食物' })
    fireEvent.click(within(list).getByRole('button', { name: '改 雞蛋 107g' }))
    const grams = screen.getByLabelText('份量 g') as HTMLInputElement
    expect(grams.value).toBe('107')
    fireEvent.click(screen.getByRole('button', { name: '150g' }))
    fireEvent.click(screen.getByRole('button', { name: '加入這餐' }))
    expect(within(list).getAllByRole('listitem')).toHaveLength(1)
    expect(within(list).getByText('雞蛋 150g')).toBeInTheDocument()
    // 13.4 × 150/107 = 18.79 → 18.8
    expect(input(/蛋白質/).value).toBe('18.8')
    fireEvent.click(screen.getByRole('button', { name: '記下這餐' }))
    await waitFor(() => expect(mealPosts()).toHaveLength(1))
    expect(mealPosts()[0].source).toBe('saved')
  })

  it('D11 常見外食搜尋結果標灰色「估算」、顯示一份的數字；選了之後單位旁標「約」', async () => {
    renderCard()
    search('蛋餅')
    const row = await screen.findByRole('button', { name: /^原味蛋餅/ })
    expect(within(row).getByText('估算')).toHaveClass('text-text-3', 'bg-page')
    expect(within(row).getByText(/1 份 約 130g · 263 kcal/)).toBeInTheDocument()
    fireEvent.click(row)
    expect(screen.getByText('估算')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '1 份 130g' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('約')).toBeInTheDocument()
  })
})
