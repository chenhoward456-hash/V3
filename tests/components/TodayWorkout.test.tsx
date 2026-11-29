import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import TodayWorkout from '@/components/client/TodayWorkout'
import { sessionDraftKey } from '@/lib/workout-session'

// 主卡按鈕：今天已記過 → 「今天已記錄 ✓」＋「查看／補記這一場」；有草稿仍優先「接著記」

vi.mock('@/lib/periodization', async (orig) => ({
  ...(await orig<typeof import('@/lib/periodization')>()),
  getTaipeiDayOfWeek: () => 1,
}))

const DATE = '2026-11-30'
const plan: any = {
  name: 'PPL',
  days: [{ dayOfWeek: 1, label: 'Pull Day', exercises: [{ name: '槓鈴划船', sets: '4', reps: '6-10', rpe: '8' }] }],
}

function renderCard(extra: Record<string, any> = {}) {
  return render(
    <TodayWorkout trainingPlan={plan} clientId="test-client" date={DATE} onStartSession={vi.fn()} {...extra} />
  )
}

describe('TodayWorkout 主卡按鈕', () => {
  beforeEach(() => {
    // 「今天」固定成 DATE，文案才是今天版（不受跑測試那天影響）
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(DATE + 'T10:00:00+08:00'))
    window.localStorage.clear()
    globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({}) })) as any
  })
  afterEach(() => { vi.useRealTimers() })

  it('沒記錄 → 開始訓練', () => {
    renderCard()
    expect(screen.getByRole('button', { name: /開始訓練/ })).toBeInTheDocument()
    expect(screen.queryByText(/今天已記錄/)).not.toBeInTheDocument()
  })

  it('已記錄（非休息）→ 今天已記錄 · N 組＋查看／補記這一場', () => {
    renderCard({ todayTrainingType: 'pull', todayLogged: true, todayLoggedSets: 16 })
    expect(screen.getByText(/今天已記錄 · 16 組/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /查看／補記這一場/ })).toBeInTheDocument()
  })

  it('已記錄但沒填組數 → 只顯示今天已記錄', () => {
    renderCard({ todayTrainingType: 'pull', todayLogged: true, todayLoggedSets: null })
    expect(screen.getByRole('status')).toHaveTextContent(/^今天已記錄$/)
  })

  it('有草稿 → 接著記優先', () => {
    window.localStorage.setItem(sessionDraftKey('test-client', DATE), JSON.stringify({
      v: 1, date: DATE, trainingType: 'pull', planDow: 1, startedAt: Date.now(), updatedAt: Date.now(), meta: {},
      rows: [{ id: 'a', exercise_name: '槓鈴划船', weight: 80, reps: 8, rpe: null, done: true, touched: true, is_main_lift: false, muscle_group: null, prevWeight: null, prevReps: null }],
    }))
    renderCard({ todayTrainingType: 'pull', todayLogged: true, todayLoggedSets: 16 })
    expect(screen.getByRole('button', { name: /接著記（已完成 1 組）/ })).toBeInTheDocument()
    expect(screen.queryByText(/今天已記錄/)).not.toBeInTheDocument()
  })
})
