import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import NutritionToday from '@/components/client/nutrition/NutritionToday'
import { resolveDayTargets } from '@/lib/nutrition-day-targets'

const mockShowToast = vi.fn()
vi.mock('@/components/ui/Toast', () => ({ useToast: () => ({ showToast: mockShowToast }) }))

type Call = { url: string; init: RequestInit }
let calls: Call[] = []

const targets = resolveDayTargets({
  peakDay: null, isTrainingDay: true, proteinTarget: 185, fatTarget: 65, carbsTarget: 200,
  carbsTrainingDay: 280, carbsRestDay: 150, caloriesTarget: 2300, waterTarget: 3000,
})

function renderCard(extra: Record<string, any> = {}) {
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
      {...extra}
    />
  )
  return { onMutate }
}

describe('NutritionToday ③', () => {
  beforeEach(() => {
    calls = []
    mockShowToast.mockReset()
    globalThis.fetch = vi.fn(async (url: any, init: any) => {
      calls.push({ url: String(url), init })
      return { ok: true, json: async () => ({ success: true }) } as any
    }) as any
  })

  it('主數字是「還能吃」＝目標 − 已吃；碳循環標籤', () => {
    renderCard()
    // 目標 185*4+280*4+65*9 = 2445；已吃 1480 → 965
    expect(screen.getByText('965')).toBeInTheDocument()
    expect(screen.getByText(/目標 2,445/)).toBeInTheDocument()
    expect(screen.getByText('訓練日 · 碳水用高的量')).toBeInTheDocument()
    // 已記了數字 → 不出「一鍵記成目標值」（那顆是整天覆蓋，會蓋掉已記的餐）
    expect(screen.queryByRole('button', { name: /照目標吃完了？/ })).not.toBeInTheDocument()
  })

  it('今天還沒記任何數字（只喝水也算沒記）→ 才出「一鍵記成目標值」次要連結', () => {
    renderCard({ intake: { date: '2026-11-30', compliant: null, note: null, protein_grams: null, carbs_grams: null, fat_grams: null, calories: null, water_ml: 500 } })
    expect(screen.getByRole('button', { name: /照目標吃完了？/ })).toHaveClass('underline')
  })

  it('沒有 intake → 出「一鍵記成目標值」', () => {
    renderCard({ intake: null })
    expect(screen.getByRole('button', { name: /照目標吃完了？/ })).toBeInTheDocument()
  })

  // GET（每餐明細、常用餐、自訂食物）不算寫入
  const writes = () => calls.filter(c => c.init?.method && c.init.method !== 'GET')

  it('記一餐（只打三格）：POST /api/meal-entries 一列「手動輸入」，合計＝畫面', async () => {
    const { onMutate } = renderCard()
    fireEvent.click(screen.getByRole('button', { name: '＋ 記一餐' }))
    fireEvent.change(screen.getByLabelText(/蛋白質/, { selector: 'input' }), { target: { value: '45' } })
    fireEvent.change(screen.getByLabelText(/碳水/, { selector: 'input' }), { target: { value: '80' } })
    fireEvent.click(screen.getByRole('button', { name: '脂肪加 2' }))
    expect(screen.getByText('518')).toBeInTheDocument() // 45*4+80*4+2*9
    fireEvent.click(screen.getByRole('button', { name: '記下這餐' }))
    await waitFor(() => expect(onMutate).toHaveBeenCalled())
    const [w] = writes()
    expect(w.url).toBe('/api/meal-entries')
    expect(w.init.method).toBe('POST')
    expect(JSON.parse(String(w.init.body))).toEqual({
      clientId: 'code-1', date: '2026-11-30', source: 'manual',
      items: [{ name: '手動輸入', grams: null, protein_g: 45, carb_g: 80, fat_g: 2 }],
    })
    expect(mockShowToast).toHaveBeenCalledWith('記好了：這餐 518 kcal', 'success')
  })

  it('compliant 一鍵回答：POST，沒照計畫＋原因寫進 note 前綴（同 NutritionLog）', async () => {
    renderCard()
    fireEvent.click(screen.getByRole('button', { name: '沒有' }))
    fireEvent.click(screen.getByRole('button', { name: '外食' }))
    await waitFor(() => expect(writes().length).toBe(1))
    expect(writes()[0].init.method).toBe('POST')
    expect(JSON.parse(String(writes()[0].init.body))).toEqual({ clientId: 'code-1', date: '2026-11-30', compliant: false, note: '[外食] ' })
  })

  it('補記過去日子：送出的 date 是那天；飲水 +250 走 PATCH add', async () => {
    renderCard({ date: '2026-11-28', isToday: false })
    expect(screen.getByText('11/28還能吃')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '＋ 250 ml' }))
    await waitFor(() => expect(writes().length).toBe(1))
    expect(JSON.parse(String(writes()[0].init.body))).toEqual({ clientId: 'code-1', date: '2026-11-28', mode: 'add', water_ml: 250 })
  })

  it('simple_mode：只看熱量＋記一餐（不畫三大營養素）', () => {
    renderCard({ simpleMode: true })
    expect(screen.queryByText(/蛋白質 還差/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '＋ 記一餐' })).toBeInTheDocument()
  })
})
