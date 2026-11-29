import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import TodayWorkout from '@/components/client/TodayWorkout'

// 切到過去日期補記：課表卡要用「正在看的那天」的星期，不是今天星期。
// 今天假裝是 2026-11-30（週一，課表排 Push）；看 2026-11-29（週日，課表沒排 = 休息）。

const TODAY = '2026-11-30' // 週一
const SUNDAY = '2026-11-29'
const plan: any = {
  name: 'PPL',
  days: [
    { dayOfWeek: 1, label: 'Push Day', exercises: [{ name: '臥推', sets: '4', reps: '6-8', rpe: '8' }] },
    { dayOfWeek: 3, label: 'Pull Day', exercises: [{ name: '槓鈴划船', sets: '4', reps: '8-10' }] },
  ],
}

function renderCard(date: string, extra: Record<string, any> = {}) {
  return render(<TodayWorkout trainingPlan={plan} clientId="c1" date={date} onStartSession={vi.fn()} {...extra} />)
}

describe('TodayWorkout 看過去日期', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(TODAY + 'T10:00:00+08:00'))
    window.localStorage.clear()
    globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({}) })) as any
  })
  afterEach(() => { vi.useRealTimers() })

  it('看週日（休息）→ 顯示休息＋當天文案，不帶今天的 Push', () => {
    renderCard(SUNDAY)
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('當天是休息日')
    expect(screen.getByText('11/29（日）的課表')).toBeInTheDocument()
    expect(screen.getByText(/當天原定休息/)).toBeInTheDocument()
    expect(screen.queryByText(/今天/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /開始訓練/ })).not.toBeInTheDocument()
  })

  it('看週日 → 整週課表：週一標（今天）、週日標（這天）', () => {
    renderCard(SUNDAY)
    fireEvent.click(screen.getByRole('button', { name: /整週課表/ }))
    expect(screen.getByText(/週一 — 推/)).toHaveTextContent('（今天）')
    expect(screen.getByText(/週日 — 休息日/)).toHaveTextContent('（這天）')
  })

  it('看週日、當天記了 pull → 這天已記錄＋當天原定', () => {
    renderCard(SUNDAY, { todayTrainingType: 'pull', todayLogged: true, todayLoggedSets: 12 })
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('拉')
    expect(screen.getByText('當天原定：休息。')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('這天已記錄 · 12 組')
    expect(screen.getByText('這天要做的')).toBeInTheDocument()
  })

  it('看今天 → 文案照舊（今天的課表／今天要做的／Push · 今天）', () => {
    renderCard(TODAY)
    const card = screen.getByRole('region', { name: '今天的課表' })
    expect(within(card).getByText('今天的課表')).toBeInTheDocument()
    expect(within(card).getByRole('heading', { level: 2 })).toHaveTextContent('推')
    expect(screen.getByText('教練排的。今天想換，下面點一下就好。')).toBeInTheDocument()
    expect(screen.getByText('今天要做的')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '推 · 今天' })).toBeInTheDocument()
  })

  it('看今天、記了休息 → 今天休息', () => {
    renderCard(TODAY, { todayTrainingType: 'rest', todayLogged: true })
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('今天休息')
  })
})
