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
