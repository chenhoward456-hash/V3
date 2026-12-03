import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import TodayWorkout from '@/components/client/TodayWorkout'

// 2026-12-02 走查：課表 D3 排週四、label 寫「週三或週四」→ 週三主卡要帶出這堂課，不寫「今天是休息日」

vi.mock('@/lib/periodization', async (orig) => ({
  ...(await orig<typeof import('@/lib/periodization')>()),
  getTaipeiDayOfWeek: () => 3,
}))

const D3 = 'D3 舉重日 · 抓舉 + 挺舉（南屯：週三或週四）'
const plan: any = {
  name: '舉重',
  days: [
    { dayOfWeek: 1, label: 'D1 下肢', exercises: [{ name: '深蹲', sets: '5', reps: '5' }] },
    { dayOfWeek: 4, label: D3, exercises: [{ name: '抓舉', sets: '5', reps: '2' }, { name: '挺舉', sets: '4', reps: '1' }] },
  ],
}

function renderOn(date: string, extra: Record<string, any> = {}) {
  vi.setSystemTime(new Date(date + 'T10:00:00+08:00'))
  return render(<TodayWorkout trainingPlan={plan} clientId="c1" date={date} onStartSession={vi.fn()} {...extra} />)
}

describe('TodayWorkout 軟排程（教練註明週三或週四）', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    window.localStorage.clear()
    globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({}) })) as any
  })
  afterEach(() => { vi.useRealTimers() })

  it('週三：主卡帶出 D3、有「開始訓練」，不寫「今天是休息日」', () => {
    const onType = vi.fn()
    renderOn('2026-12-02', { onOverrideTypeChange: onType })
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('D3 舉重日')
    expect(screen.queryByText(/今天是休息日/)).not.toBeInTheDocument()
    expect(screen.queryByText(/今天原定休息/)).not.toBeInTheDocument()
    expect(screen.getByText('教練註明今天或週四都可以練。')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /開始訓練/ })).toBeInTheDocument()
    expect(screen.getByText('今天要做的')).toBeInTheDocument()
    expect(screen.getByText('抓舉')).toBeInTheDocument()
    // 記錄表單預選這堂的類型（不然按開始訓練會存成「休息」）
    expect(onType).toHaveBeenLastCalledWith('full_body')
  })

  it('chip 兩行：短名「D3 舉重日 · 今天」＋「南屯：週三或週四」，不截字、不寫「全身」', () => {
    renderOn('2026-12-02')
    const chip = screen.getByRole('button', { name: /D3 舉重日/ })
    expect(chip).toHaveTextContent('D3 舉重日 · 今天')
    expect(chip).toHaveTextContent('南屯：週三或週四')
    expect(chip.className).not.toContain('whitespace-nowrap')
    expect(screen.queryByText(/全身/)).not.toBeInTheDocument()
  })

  it('週二：沒人提到週二 → 照舊休息日、沒有開始訓練', () => {
    renderOn('2026-12-01')
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('今天是休息日')
    expect(screen.queryByRole('button', { name: /開始訓練/ })).not.toBeInTheDocument()
  })

  it('週四（真的排在這天）→ 照舊「教練排的」', () => {
    renderOn('2026-12-03')
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('D3 舉重日')
    expect(screen.getByText(/教練排的/)).toBeInTheDocument()
  })

  it('動作列表右邊留空間給浮動 AI 鈕', () => {
    renderOn('2026-12-02')
    expect(screen.getByTestId('today-exercise-list').className).toContain('pr-14')
  })
})

// 2026-12-02 正式站（/c/nfV43jIV）：週二推日括號寫「舉重日前一天刻意不練背」→ 被當成第二個舉重日，
// 主卡變「D3 舉重日·週四」；主卡 28 組、記組畫面 0 / 27 組（90/90 呼吸是計時，不算組）。
describe('TodayWorkout 正式站課表（週三軟排程 D3）', () => {
  const D3_EXERCISES = [
    { name: '90/90 呼吸', sets: '1', reps: '5分鐘' },
    { name: '空槓抓舉第一拉', sets: '3', reps: '3', rpe: '4' },
    { name: '抓舉', sets: '5', reps: '2' },
    { name: '挺舉', sets: '5', reps: '1' },
    { name: '前蹲舉', sets: '4', reps: '3' },
    { name: '抓舉拉', sets: '3', reps: '3' },
    { name: '保加利亞分腿蹲', sets: '3', reps: '8' },
    { name: '核心', sets: '4', reps: '10' },
  ]
  const prodPlan: any = {
    name: '舉重週期',
    days: [
      { dayOfWeek: 1, label: 'D1 拉A 背厚度', exercises: [{ name: '槓鈴划船', sets: '4', reps: '8' }] },
      { dayOfWeek: 2, label: 'D2 推A 上胸 + 寬肩 + 三頭（週二·舉重日前一天刻意不練背）', exercises: [{ name: '上斜臥推', sets: '4', reps: '8' }] },
      { dayOfWeek: 4, label: D3, exercises: D3_EXERCISES },
      { dayOfWeek: 5, label: 'D4 拉B 背寬度', exercises: [{ name: '加重引體', sets: '4', reps: '6' }] },
    ],
  }
  const renderProd = (date: string) => {
    vi.setSystemTime(new Date(date + 'T10:00:00+08:00'))
    return render(<TodayWorkout trainingPlan={prodPlan} clientId="c1" date={date} onStartSession={vi.fn()} />)
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    window.localStorage.clear()
    globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({}) })) as any
  })
  afterEach(() => { vi.useRealTimers() })

  it('週三主卡標題是「D3 舉重日」，不帶「週四」；副標照舊', () => {
    renderProd('2026-12-02')
    const h2 = screen.getByRole('heading', { level: 2 })
    expect(h2).toHaveTextContent(/^D3 舉重日$/)
    expect(h2).not.toHaveTextContent('週四')
    expect(screen.getByText('教練註明今天或週四都可以練。')).toBeInTheDocument()
  })

  it('chip：D3 第一行「D3 舉重日 · 今天」、不是「D3 舉重日·週四」；推日不補「·週二」；兩個拉日仍補星期', () => {
    renderProd('2026-12-02')
    const d3 = screen.getByRole('button', { name: /D3 舉重日/ })
    expect(d3.firstElementChild).toHaveTextContent(/^D3 舉重日 · 今天$/)
    expect(d3).not.toHaveTextContent('D3 舉重日·週四')
    const push = screen.getByRole('button', { name: /^推/ })
    expect(push.firstElementChild).toHaveTextContent(/^推$/)
    expect(screen.queryByText(/推·週二/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '拉·週一' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '拉·週五' })).toBeInTheDocument()
  })

  it('主卡組數 27（計時的 90/90 呼吸不算組），跟記組畫面「0 / 27 組」一致；動作數也排除計時暖身 → 7 個', () => {
    renderProd('2026-12-02')
    const stat = (label: string) => screen.getByText(label, { selector: 'span' }).previousElementSibling
    expect(stat('動作')).toHaveTextContent(/^7$/)
    expect(stat('組')).toHaveTextContent(/^27$/)
    // 預估時間仍把那 5 分鐘呼吸算進去（28 列 × 3.2 ≈ 90）
    expect(stat('分鐘')).toHaveTextContent(/^~90$/)
  })
})
