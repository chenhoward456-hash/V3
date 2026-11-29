import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import NutritionToday from '@/components/client/nutrition/NutritionToday'
import { resolveDayTargets } from '@/lib/nutrition-day-targets'

// ④ 記一餐＋搜尋食物：加兩樣食物 → 三格數字正確；送出的 PATCH payload 欄位跟改版前一樣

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

  it('加白飯 150g＋雞胸 100g → 三格是兩樣相加；PATCH payload 欄位不變', async () => {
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
    const patches = calls.filter(c => c.init?.method === 'PATCH')
    expect(patches).toHaveLength(1)
    expect(patches[0].url).toBe('/api/nutrition-logs')
    expect(JSON.parse(String(patches[0].init!.body))).toEqual({
      clientId: 'code-1', date: '2026-11-30', mode: 'add', protein_grams: 28, carbs_grams: 62.1, fat_grams: 2.4, calories: 382,
    })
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
