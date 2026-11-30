import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import TodayNutritionIntake from '@/components/client/TodayNutritionIntake'
import HomeMealEntry, { formatIntakeSummary } from '@/components/client/nutrition/HomeMealEntry'
import QuickActions from '@/components/client/QuickActions'
import NutritionStrategyCard, { caloriesLine } from '@/components/client/NutritionStrategyCard'

// D1 首頁營養卡「＋ 記一餐」＝LogMealSheet（POST /api/meal-entries，不再 PATCH add）
// D2 加分區外面那行「＋ 記一餐」
// D12 今天已有訓練紀錄 → 不再問主項重量，顯示「今天已記錄 · N 組」
// D16 飲食策略卡「每日基準 X（…今天目標 Y）」

const mockShowToast = vi.fn()
vi.mock('@/components/ui/Toast', () => ({ useToast: () => ({ showToast: mockShowToast }) }))

type Call = { url: string; init?: RequestInit }
let calls: Call[] = []
const TOTALS_AFTER = { protein_grams: 70, carbs_grams: 40, fat_grams: 10, calories: 530 }

beforeEach(() => {
  calls = []
  mockShowToast.mockReset()
  globalThis.fetch = vi.fn(async (url: any, init?: RequestInit) => {
    const u = String(url)
    calls.push({ url: u, init })
    const ok = (data: unknown) => ({ ok: true, status: 200, json: async () => ({ success: true, data }) }) as any
    if (u.startsWith('/api/meal-entries') && init?.method === 'POST') return ok({ entries: [], totals: TOTALS_AFTER })
    if (u.startsWith('/api/saved-meals')) return ok({ meals: [] })
    if (u.startsWith('/api/custom-foods')) return ok({ foods: [] })
    if (u.startsWith('/api/foods/search')) return { ok: true, json: async () => ({ foods: [] }) } as any
    return ok(null)
  }) as any
})

const posts = (path: string, method: string) =>
  calls.filter(c => c.url.startsWith(path) && c.init?.method === method).map(c => JSON.parse(String(c.init!.body)))

/** 開 sheet → 只填蛋白質 30 → 記下這餐 */
async function logProtein30() {
  const sheet = await screen.findByRole('dialog', { name: '記一餐' })
  // 打開時不會 autofocus 數字欄（D3）
  expect(document.activeElement?.tagName).not.toBe('INPUT')
  expect(within(sheet).getByRole('searchbox', { name: '搜尋食物' })).toBeInTheDocument()
  fireEvent.change(within(sheet).getByLabelText(/蛋白質/, { selector: 'input' }), { target: { value: '30' } })
  fireEvent.click(within(sheet).getByRole('button', { name: '記下這餐' }))
}

describe('D1 首頁「今日營養攝取」卡的＋ 記一餐', () => {
  it('開的是 LogMealSheet（搜尋食物＋常用餐），送出 POST /api/meal-entries、不打 PATCH add；記完卡片用回傳總數更新、onMutate', async () => {
    const onMutate = vi.fn()
    render(
      <TodayNutritionIntake
        clientCode="code-1" date="2026-11-30"
        caloriesTarget={2000} proteinTarget={150} carbsTarget={200} fatTarget={60}
        intake={{ protein_grams: 40, carbs_grams: 40, fat_grams: 10, calories: 410 }}
        onMutate={onMutate}
      />
    )
    // 拉桿與「達標／沒達標／全部達標」保留
    expect(screen.getAllByRole('slider')).toHaveLength(3)
    expect(screen.getByRole('button', { name: '今天照目標吃 · 全部達標' })).toBeInTheDocument()
    expect(screen.queryAllByRole('spinbutton')).toHaveLength(0) // 舊的三格 number 表單不見了

    fireEvent.click(screen.getByRole('button', { name: '＋ 記一餐' }))
    await logProtein30()
    await waitFor(() => expect(onMutate).toHaveBeenCalled())
    expect(posts('/api/meal-entries', 'POST')).toEqual([{
      clientId: 'code-1', date: '2026-11-30', source: 'manual',
      items: [{ name: '手動輸入', grams: null, protein_g: 30, carb_g: 0, fat_g: 0 }],
    }])
    expect(posts('/api/nutrition-logs', 'PATCH')).toHaveLength(0)
    expect(calls.some(c => c.url === '/api/saved-meals?clientId=code-1')).toBe(true)
    // 熱量條用伺服器回的總數 530
    expect(screen.getByText('530')).toBeInTheDocument()
    expect(mockShowToast).toHaveBeenCalledWith('記好了：這餐 120 kcal', 'success')
  })
})

describe('D2 首頁加分區外面的「＋ 記一餐」', () => {
  const target = { protein: 150, carbs: 200, fat: 60, calories: 1940 }

  it('顯示「今天吃了 X / Y kcal」＋按鈕；點了直接開 LogMealSheet，記完更新那行', async () => {
    const onMutate = vi.fn()
    render(<HomeMealEntry clientId="code-1" date="2026-11-30" intake={{ protein_grams: 40, carbs_grams: 40, fat_grams: 10, calories: 410 }} target={target} onMutate={onMutate} />)
    expect(screen.getByText(/今天吃了/)).toHaveTextContent('今天吃了 410 / 1,940 kcal')
    fireEvent.click(screen.getByRole('button', { name: '＋ 記一餐' }))
    await logProtein30()
    await waitFor(() => expect(onMutate).toHaveBeenCalled())
    expect(posts('/api/meal-entries', 'POST')).toHaveLength(1)
    expect(screen.getByText(/今天吃了/)).toHaveTextContent('今天吃了 530 / 1,940 kcal')
  })

  it('E1 按鈕在左、文字在右，卡片右邊留位給右下角浮動 AI 顧問鈕；按鈕高 44px（h-11）', () => {
    render(<HomeMealEntry clientId="code-1" date="2026-11-30" intake={{ protein_grams: 40, carbs_grams: 40, fat_grams: 10, calories: 1238 }} target={{ ...target, calories: 2525 }} />)
    const row = screen.getByTestId('home-meal-entry')
    const btn = screen.getByRole('button', { name: '＋ 記一餐' })
    const text = screen.getByText(/今天吃了/)
    expect(row.firstElementChild).toBe(btn)
    expect(btn.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(btn).toHaveClass('h-11', 'min-h-11', 'shrink-0')
    expect(row).toHaveClass('pr-14')
    expect(text).toHaveTextContent('今天吃了 1,238 / 2,525 kcal')
  })

  it('E3 加分區營養卡收起來那行也用千分位（跟上面那行一致）', () => {
    expect(formatIntakeSummary(1238, 2525)).toBe('今天吃了 1,238 / 2,525 kcal')
    expect(formatIntakeSummary(1238.4, null)).toBe('今天吃了 1,238 kcal')
    expect(formatIntakeSummary(980, 2005)).toBe('今天吃了 980 / 2,005 kcal')
    expect(formatIntakeSummary(null, 2525)).toBe('今天的飲食記過了')
  })

  it('還沒記 → 「今天還沒記吃的」', () => {
    render(<HomeMealEntry clientId="code-1" date="2026-11-30" intake={null} target={target} />)
    expect(screen.getByText('今天還沒記吃的')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '＋ 記一餐' })).toHaveClass('bg-primary-600')
  })

  it('送出失敗 → toast 錯誤、那行不變', async () => {
    globalThis.fetch = vi.fn(async (url: any, init?: RequestInit) => {
      calls.push({ url: String(url), init })
      if (String(url).startsWith('/api/meal-entries')) return { ok: false, status: 500, json: async () => ({}) } as any
      return { ok: true, json: async () => ({ success: true, data: { meals: [], foods: [] } }) } as any
    }) as any
    render(<HomeMealEntry clientId="code-1" date="2026-11-30" intake={{ protein_grams: 40, carbs_grams: 40, fat_grams: 10, calories: 410 }} target={target} />)
    fireEvent.click(screen.getByRole('button', { name: '＋ 記一餐' }))
    await logProtein30()
    await waitFor(() => expect(mockShowToast).toHaveBeenCalledWith('沒存進去，檢查一下網路再試一次', 'error'))
    expect(screen.getByText(/今天吃了/)).toHaveTextContent('今天吃了 410 / 1,940 kcal')
  })
})

describe('D12 首頁訓練：今天已經有紀錄就不再問主項重量', () => {
  const base = {
    enabledSections: [{ id: 'section-training', icon: '🏋️', label: '訓練', completed: true }],
    onNavigate: vi.fn(),
    showQuickTraining: true,
    onQuickTraining: vi.fn(async () => true),
    todayMainLift: '空槓抓舉第一拉（技術偷塞）',
    onQuickCompoundWeight: vi.fn(async () => true),
  }
  const openBonus = () => fireEvent.click(screen.getByText('加分（可選）'))

  it('記錄器記過（training_logs 有、組數 12、主項重量空）→「今天已記錄 · 12 組」，沒有 kg 輸入／跳過', () => {
    render(<QuickActions {...base} todayTrainingType="legs" todayCompoundWeight={null} todayLoggedSets={12} />)
    openBonus()
    expect(screen.getByText('今天已記錄 · 12 組')).toBeInTheDocument()
    expect(screen.queryByText(/主項 空槓抓舉/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '跳過' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/重量 \(kg\)/)).not.toBeInTheDocument()
  })

  it('有紀錄但沒有組數 → 「今天已記錄」；休息日 →「今天已記錄 · 休息」', () => {
    const { unmount } = render(<QuickActions {...base} todayTrainingType="push" todayLoggedSets={null} />)
    openBonus()
    expect(screen.getByText('今天已記錄')).toBeInTheDocument()
    unmount()
    render(<QuickActions {...base} todayTrainingType="rest" todayLoggedSets={null} />)
    openBonus()
    expect(screen.getByText('今天已記錄 · 休息')).toBeInTheDocument()
  })

  it('今天還沒記 → 選分化 → 仍就地問一格主項重量（這次剛點的才問）', async () => {
    render(<QuickActions {...base} todayTrainingType={null} />)
    openBonus()
    fireEvent.click(screen.getByRole('button', { name: '腿' }))
    expect(await screen.findByText(/主項 空槓抓舉第一拉/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '跳過' })).toBeInTheDocument()
  })
})

describe('D16 飲食策略卡的熱量那行', () => {
  const client = {
    goal_type: 'cut', calories_target: 2370, protein_target: 185, carbs_target: 200, fat_target: 65,
    carbs_training_day: 280, carbs_rest_day: 150, gene_depression_risk: null, subscription_tier: 'coached',
  }

  it('訓練日今天目標 2,525 ≠ 基準 2370 → 「每日基準 2370 kcal（訓練日碳水較高，今天目標 2,525）」', () => {
    render(<NutritionStrategyCard client={client} todayCalories={2525} isTrainingDay />)
    expect(screen.getByText('每日基準 2370 kcal（訓練日碳水較高，今天目標 2,525） · 蛋白質 185g')).toBeInTheDocument()
    expect(screen.queryByText(/每日熱量目標 2370/)).not.toBeInTheDocument()
  })

  it('休息日寫休息日；Peak Week 寫 Peak Week；跟基準一樣或沒給 → 維持「每日熱量目標」', () => {
    expect(caloriesLine(2370, 2005, false, null)).toBe('每日基準 2370 kcal（休息日碳水較低，今天目標 2,005）')
    expect(caloriesLine(2370, 2800, true, null, true)).toBe('每日基準 2370 kcal（照 Peak Week 當日計畫，今天目標 2,800）')
    expect(caloriesLine(2370, 2370, true, 185)).toBe('每日熱量目標 2370 kcal（蛋白質 185g）')
    expect(caloriesLine(2370, null, true, 185)).toBe('每日熱量目標 2370 kcal（蛋白質 185g）')
  })
})
