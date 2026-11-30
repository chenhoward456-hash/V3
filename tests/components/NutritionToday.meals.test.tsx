import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import NutritionToday from '@/components/client/nutrition/NutritionToday'
import { resolveDayTargets } from '@/lib/nutrition-day-targets'

// A1 「今天記了」清單＋「其他（未逐筆記錄）」差額列、刪除／存成常用；
// A2 常用 chip；LogMealSheet 送出 payload 合計＝畫面（手動調整列／三格比食物少）；A3 自訂食物搬家只發生一次

const mockShowToast = vi.fn()
vi.mock('@/components/ui/Toast', () => ({ useToast: () => ({ showToast: mockShowToast }) }))

type Call = { url: string; init?: RequestInit }
let calls: Call[] = []

const targets = resolveDayTargets({
  peakDay: null, isTrainingDay: true, proteinTarget: 185, fatTarget: 65, carbsTarget: 200,
  carbsTrainingDay: 280, carbsRestDay: 150, caloriesTarget: 2300, waterTarget: 3000,
})

const T1 = '2026-11-30T00:30:00.000Z'
const T2 = '2026-11-30T04:05:00.000Z'
const ENTRIES = [
  { id: 'e1', eaten_at: T1, name: '白飯', grams: 150, protein_g: 4.7, carb_g: 61.5, fat_g: 0.5, kcal: 269.3 },
  { id: 'e2', eaten_at: T1, name: '雞胸肉', grams: 100, protein_g: 23.3, carb_g: 0.6, fat_g: 1.9, kcal: 112.7 },
  { id: 'e3', eaten_at: T2, name: '手動輸入', grams: null, protein_g: 30, carb_g: 20, fat_g: 10, kcal: 290 },
]
const pad = (n: number) => String(n).padStart(2, '0')
const hhmm = (iso: string) => { const d = new Date(iso); return `${pad(d.getHours())}:${pad(d.getMinutes())}` }

const RICE = { id: 'A0550601', name: '白飯', kcal: 183, protein: 3.1, carbs: 41, fat: 0.3, needsReview: false }

type Server = {
  entries: any[] | 'fail'
  saved: any[]
  deleteTotals?: any
  customPostOk?: boolean
}
let server: Server

function installFetch() {
  globalThis.fetch = vi.fn(async (url: any, init?: RequestInit) => {
    const u = String(url)
    const method = init?.method ?? 'GET'
    calls.push({ url: u, init })
    const ok = (data: unknown) => ({ ok: true, status: 200, json: async () => ({ success: true, data }) }) as any
    if (u.startsWith('/api/meal-entries')) {
      if (method === 'GET') {
        if (server.entries === 'fail') return { ok: false, status: 500, json: async () => ({ error: 'x' }) } as any
        return ok({ entries: server.entries, totals: null })
      }
      if (method === 'DELETE') return ok({ totals: server.deleteTotals ?? null })
      return ok({ entries: [], totals: null })
    }
    if (u.startsWith('/api/saved-meals')) {
      if (method === 'GET') return ok({ meals: server.saved })
      return ok({ meal: { id: 'new' } })
    }
    if (u.startsWith('/api/custom-foods')) {
      if (method === 'POST' && server.customPostOk === false) return { ok: false, status: 500, json: async () => ({ error: 'x' }) } as any
      if (method === 'POST') return ok({ foods: [] })
      return ok({ foods: [] })
    }
    if (u.startsWith('/api/foods/search')) {
      return { ok: true, json: async () => ({ foods: u.includes(encodeURIComponent('白飯')) ? [RICE] : [] }) } as any
    }
    return ok(null)
  }) as any
}

const BASE_INTAKE = { date: '2026-11-30', compliant: null, note: null, protein_grams: 120, carbs_grams: 160, fat_grams: 40, calories: 1480, water_ml: 1800 }

function renderCard(extra: Record<string, any> = {}) {
  const onMutate = vi.fn()
  render(
    <NutritionToday
      clientId="code-1"
      date="2026-11-30"
      isToday
      intake={BASE_INTAKE}
      nutritionLogs={[]}
      targets={targets}
      sodiumTarget={null}
      carbsTrainingDay={280}
      carbsRestDay={150}
      isTrainingDay
      trainingLogged
      onMutate={onMutate}
      {...extra}
    />
  )
  return { onMutate }
}

const writes = (path: string, method: string) =>
  calls.filter(c => c.url.startsWith(path) && c.init?.method === method).map(c => JSON.parse(String(c.init!.body)))

beforeEach(() => {
  calls = []
  mockShowToast.mockReset()
  server = { entries: [], saved: [] }
  installFetch()
})

describe('NutritionToday「今天記了」', () => {
  it('一餐一張卡（時間、品項摘要、kcal、P/C/F）；總數比明細多 → 最後一列「其他（未逐筆記錄）」顯示差額', async () => {
    server.entries = ENTRIES
    renderCard()
    const section = await screen.findByRole('region', { name: '今天記了' })
    const items = within(section).getAllByRole('listitem')
    expect(items).toHaveLength(3)

    expect(within(items[0]).getByText(hhmm(T1))).toBeInTheDocument()
    expect(within(items[0]).getByText('白飯 150g、雞胸肉 100g')).toBeInTheDocument()
    expect(within(items[0]).getByText('382 kcal')).toBeInTheDocument()
    expect(within(items[0]).getByText('P 28 · C 62.1 · F 2.4')).toBeInTheDocument()
    expect(within(items[1]).getByText('手動輸入')).toBeInTheDocument()

    // 120-58=62、160-82.1=77.9→78、40-12.4=27.6→28、1480-672=808
    expect(within(items[2]).getByText('其他（未逐筆記錄）')).toHaveClass('text-sm')
    expect(within(items[2]).getByText('808 kcal')).toBeInTheDocument()
    expect(within(items[2]).getByText('P 62 · C 78 · F 28')).toBeInTheDocument()
    expect(calls[0].url).toBe('/api/meal-entries?clientId=code-1&date=2026-11-30')
  })

  it('舊資料只有總數（沒有明細）→ 只有一列「其他」＝整天總數', async () => {
    renderCard()
    const section = await screen.findByRole('region', { name: '今天記了' })
    const items = within(section).getAllByRole('listitem')
    expect(items).toHaveLength(1)
    expect(within(items[0]).getByText('1,480 kcal')).toBeInTheDocument()
    expect(within(items[0]).getByText('P 120 · C 160 · F 40')).toBeInTheDocument()
  })

  it('總數小於明細（例：之後被拉桿改小）→ 不出「其他」、不顯示負數', async () => {
    server.entries = ENTRIES
    renderCard({ intake: { ...BASE_INTAKE, protein_grams: 10, carbs_grams: 10, fat_grams: 5, calories: 125 } })
    const section = await screen.findByRole('region', { name: '今天記了' })
    expect(within(section).getAllByRole('listitem')).toHaveLength(2)
    expect(within(section).queryByText('其他（未逐筆記錄）')).not.toBeInTheDocument()
    expect(section.textContent).not.toMatch(/-\d/)
  })

  it('總數≈明細（差 ≤1g、≤10kcal）→ 不出「其他」', async () => {
    server.entries = ENTRIES
    renderCard({ intake: { ...BASE_INTAKE, protein_grams: 58.5, carbs_grams: 82.1, fat_grams: 12.4, calories: 680 } })
    const section = await screen.findByRole('region', { name: '今天記了' })
    expect(within(section).queryByText('其他（未逐筆記錄）')).not.toBeInTheDocument()
  })

  it('沒記任何東西 → 整段不顯示；GET 失敗 → 也不顯示（不把整天當成「其他」）', async () => {
    renderCard({ intake: null })
    await waitFor(() => expect(calls.length).toBeGreaterThan(0))
    expect(screen.queryByRole('region', { name: '今天記了' })).not.toBeInTheDocument()
  })

  it('GET 失敗 → 不顯示清單', async () => {
    server.entries = 'fail'
    renderCard()
    await waitFor(() => expect(calls.length).toBeGreaterThan(0))
    await new Promise(r => setTimeout(r, 0))
    expect(screen.queryByRole('region', { name: '今天記了' })).not.toBeInTheDocument()
  })

  it('「⋯」→ 刪除這餐（確認一次）→ DELETE {clientId,date,eatenAt}；主卡「還能吃」用回傳總數立即更新', async () => {
    server.entries = ENTRIES
    server.deleteTotals = { protein_grams: 92, carbs_grams: 97.9, fat_grams: 37.6, calories: 1098 }
    const { onMutate } = renderCard()
    expect(screen.getByText('965')).toBeInTheDocument() // 2445 − 1480
    const section = await screen.findByRole('region', { name: '今天記了' })
    fireEvent.click(within(section).getByRole('button', { name: `${hhmm(T1)} 這餐的選項` }))
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    fireEvent.click(screen.getByRole('button', { name: '刪除這餐' }))
    expect(writes('/api/meal-entries', 'DELETE')).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: '刪除這餐' }))
    await waitFor(() => expect(onMutate).toHaveBeenCalled())
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(writes('/api/meal-entries', 'DELETE')).toEqual([{ clientId: 'code-1', date: '2026-11-30', eatenAt: T1 }])
    expect(screen.getByText('1,347')).toBeInTheDocument() // 2445 − 1098
    expect(screen.queryByText('白飯 150g、雞胸肉 100g')).not.toBeInTheDocument()
    confirm.mockRestore()
  })

  it('「⋯」→ 存成常用：預設名稱＝第一個品項＋「等 N 樣」，可改，POST /api/saved-meals', async () => {
    server.entries = ENTRIES
    renderCard()
    const section = await screen.findByRole('region', { name: '今天記了' })
    fireEvent.click(within(section).getByRole('button', { name: `${hhmm(T1)} 這餐的選項` }))
    fireEvent.click(screen.getByRole('button', { name: '存成常用' }))
    const name = screen.getByLabelText('常用餐名稱') as HTMLInputElement
    expect(name.value).toBe('白飯等 2 樣')
    fireEvent.change(name, { target: { value: '午餐便當' } })
    fireEvent.click(screen.getByRole('button', { name: '存' }))
    await waitFor(() => expect(writes('/api/saved-meals', 'POST')).toHaveLength(1))
    expect(writes('/api/saved-meals', 'POST')[0]).toEqual({
      clientId: 'code-1',
      name: '午餐便當',
      items: [
        { name: '白飯', grams: 150, protein_g: 4.7, carb_g: 61.5, fat_g: 0.5, kcal: 269.3 },
        { name: '雞胸肉', grams: 100, protein_g: 23.3, carb_g: 0.6, fat_g: 1.9, kcal: 112.7 },
      ],
    })
    await waitFor(() => expect(mockShowToast).toHaveBeenCalledWith(expect.stringContaining('已存成常用「午餐便當」'), 'success'))
  })

  it('補記過去日期：GET 帶那天、標題「11/28記了」', async () => {
    server.entries = ENTRIES
    renderCard({ date: '2026-11-28', isToday: false, intake: { ...BASE_INTAKE, date: '2026-11-28' } })
    expect(await screen.findByRole('region', { name: '11/28記了' })).toBeInTheDocument()
    expect(calls[0].url).toBe('/api/meal-entries?clientId=code-1&date=2026-11-28')
  })
})

describe('LogMealSheet 送出 payload 合計＝畫面', () => {
  const open = () => fireEvent.click(screen.getByRole('button', { name: '＋ 記一餐' }))
  const input = (label: RegExp) => screen.getByLabelText(label, { selector: 'input' }) as HTMLInputElement
  const sum = (items: any[]) => items.reduce((a, it) => ({ p: a.p + it.protein_g, c: a.c + it.carb_g, f: a.f + it.fat_g }), { p: 0, c: 0, f: 0 })
  async function addRice150() {
    fireEvent.change(screen.getByRole('searchbox', { name: '搜尋食物' }), { target: { value: '白飯' } })
    fireEvent.click(await screen.findByRole('button', { name: /^白飯/ }))
    fireEvent.click(screen.getByRole('button', { name: '150g' }))
    fireEvent.click(screen.getByRole('button', { name: '加入這餐' }))
  }

  it('三格被手動改大 → 多一列「手動調整」補差，合計＝畫面', async () => {
    const { onMutate } = renderCard()
    open()
    await addRice150()
    fireEvent.change(input(/蛋白質/), { target: { value: '30' } })
    fireEvent.change(input(/脂肪/), { target: { value: '5' } })
    fireEvent.click(screen.getByRole('button', { name: '記下這餐' }))
    await waitFor(() => expect(onMutate).toHaveBeenCalled())
    const [body] = writes('/api/meal-entries', 'POST')
    expect(body.source).toBe('search')
    expect(body.items).toEqual([
      { name: '白飯', grams: 150, protein_g: 4.7, carb_g: 61.5, fat_g: 0.5 },
      { name: '手動調整', grams: null, protein_g: 25.3, carb_g: 0, fat_g: 4.5 },
    ])
    const s = sum(body.items)
    expect(s.p).toBeCloseTo(30, 5)
    expect(s.c).toBeCloseTo(61.5, 5)
    expect(s.f).toBeCloseTo(5, 5)
  })

  it('三格比已加食物少 → 不能送、提示；「改回食物合計」後可送且只有食物列', async () => {
    const { onMutate } = renderCard()
    open()
    await addRice150()
    fireEvent.change(input(/碳水/), { target: { value: '50' } })
    expect(screen.getByRole('alert')).toHaveTextContent('三格比已加的食物合計還少')
    expect(screen.getByRole('button', { name: '記下這餐' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '改回食物合計' }))
    expect(input(/碳水/).value).toBe('61.5')
    fireEvent.click(screen.getByRole('button', { name: '記下這餐' }))
    await waitFor(() => expect(onMutate).toHaveBeenCalled())
    expect(writes('/api/meal-entries', 'POST')[0].items).toEqual([{ name: '白飯', grams: 150, protein_g: 4.7, carb_g: 61.5, fat_g: 0.5 }])
  })
})

describe('LogMealSheet 常用 chip', () => {
  const SAVED = {
    id: 's1', name: '午餐便當', items: [
      { name: '白飯', grams: 150, protein_g: 4.7, carb_g: 61.5, fat_g: 0.5, kcal: 269.3 },
      { name: '雞胸肉', grams: 100, protein_g: 23.3, carb_g: 0.6, fat_g: 1.9, kcal: 112.7 },
    ],
  }
  const input = (label: RegExp) => screen.getByLabelText(label, { selector: 'input' }) as HTMLInputElement

  it('沒有常用餐 → 不顯示那排', async () => {
    renderCard()
    fireEvent.click(screen.getByRole('button', { name: '＋ 記一餐' }))
    await waitFor(() => expect(calls.some(c => c.url === '/api/saved-meals?clientId=code-1')).toBe(true))
    expect(screen.queryByRole('group', { name: '常用餐' })).not.toBeInTheDocument()
  })

  it('點 chip → 品項帶進這餐（可再改）→ 記下這餐 source=saved；「管理」→ 刪除（確認）', async () => {
    server.saved = [SAVED]
    const { onMutate } = renderCard()
    fireEvent.click(screen.getByRole('button', { name: '＋ 記一餐' }))
    const group = await screen.findByRole('group', { name: '常用餐' })
    fireEvent.click(within(group).getByRole('button', { name: '午餐便當' }))
    const list = screen.getByRole('list', { name: '這餐已加的食物' })
    expect(within(list).getByText('白飯 150g')).toBeInTheDocument()
    expect(within(list).getByText('雞胸肉 100g')).toBeInTheDocument()
    expect(input(/蛋白質/).value).toBe('28')
    expect(input(/碳水/).value).toBe('62.1')
    expect(input(/脂肪/).value).toBe('2.4')
    // 可再改：拿掉雞胸
    fireEvent.click(screen.getByRole('button', { name: '移除 雞胸肉' }))
    expect(input(/蛋白質/).value).toBe('4.7')

    fireEvent.click(screen.getByRole('button', { name: '管理' }))
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(true)
    fireEvent.click(screen.getByRole('button', { name: '刪除常用 午餐便當' }))
    await waitFor(() => expect(writes('/api/saved-meals', 'DELETE')).toEqual([{ clientId: 'code-1', id: 's1' }]))
    expect(screen.queryByRole('group', { name: '常用餐' })).not.toBeInTheDocument()
    confirm.mockRestore()

    fireEvent.click(screen.getByRole('button', { name: '記下這餐' }))
    await waitFor(() => expect(onMutate).toHaveBeenCalled())
    const [body] = writes('/api/meal-entries', 'POST')
    expect(body.source).toBe('saved')
    expect(body.items).toEqual([{ name: '白飯', grams: 150, protein_g: 4.7, carb_g: 61.5, fat_g: 0.5 }])
  })
})

describe('自訂食物搬家（localStorage → /api/custom-foods）', () => {
  function mockLocalStorage() {
    const store = new Map<string, string>()
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, String(v)) },
        removeItem: (k: string) => { store.delete(k) },
        clear: () => store.clear(),
        key: () => null,
        get length() { return store.size },
      },
    })
    return store
  }
  const LEGACY = [
    { id: 'c1', name: '蛋白棒', servingG: null, protein: 20, carbs: 22.5, fat: 7, kcal: 233, createdAt: 2 },
    { id: 'c2', name: '雞腿便當', servingG: 400, protein: 40, carbs: 100, fat: 20, kcal: 800, createdAt: 1 },
  ]
  const openSheet = () => fireEvent.click(screen.getByRole('button', { name: '＋ 記一餐' }))
  const closeSheet = () => fireEvent.click(screen.getByRole('button', { name: '取消' }))
  const posts = () => writes('/api/custom-foods', 'POST')

  it('第一次開啟：批次上傳 → 寫標記、刪舊 key；再開不會重複上傳', async () => {
    const store = mockLocalStorage()
    store.set('v3:customFoods:code-1', JSON.stringify(LEGACY))
    renderCard()
    openSheet()
    await waitFor(() => expect(store.get('v3:customFoods:migrated:code-1')).toBeTruthy())
    expect(posts()).toEqual([{
      clientId: 'code-1',
      foods: [
        { name: '蛋白棒', servingG: null, protein: 20, carbs: 22.5, fat: 7, kcal: 233 },
        { name: '雞腿便當', servingG: 400, protein: 40, carbs: 100, fat: 20, kcal: 800 },
      ],
    }])
    expect(store.has('v3:customFoods:code-1')).toBe(false)
    // 上傳完才 GET
    const iPost = calls.findIndex(c => c.url === '/api/custom-foods' && c.init?.method === 'POST')
    const iGet = calls.findIndex(c => c.url === '/api/custom-foods?clientId=code-1')
    expect(iPost).toBeLessThan(iGet)

    closeSheet()
    openSheet()
    await waitFor(() => expect(calls.filter(c => c.url === '/api/custom-foods?clientId=code-1')).toHaveLength(2))
    expect(posts()).toHaveLength(1)
  })

  it('上傳失敗 → 舊 key 保留、不寫標記；下次開啟再試', async () => {
    const store = mockLocalStorage()
    store.set('v3:customFoods:code-1', JSON.stringify(LEGACY))
    server.customPostOk = false
    renderCard()
    openSheet()
    await waitFor(() => expect(posts()).toHaveLength(1))
    await waitFor(() => expect(calls.some(c => c.url === '/api/custom-foods?clientId=code-1')).toBe(true))
    expect(store.has('v3:customFoods:code-1')).toBe(true)
    expect(store.has('v3:customFoods:migrated:code-1')).toBe(false)

    server.customPostOk = true
    closeSheet()
    openSheet()
    await waitFor(() => expect(store.get('v3:customFoods:migrated:code-1')).toBeTruthy())
    expect(posts()).toHaveLength(2)
    expect(store.has('v3:customFoods:code-1')).toBe(false)
  })

  it('沒有舊資料 → 不打 POST', async () => {
    mockLocalStorage()
    renderCard()
    openSheet()
    await waitFor(() => expect(calls.some(c => c.url === '/api/custom-foods?clientId=code-1')).toBe(true))
    expect(posts()).toHaveLength(0)
  })
})
