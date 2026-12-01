import React from 'react'
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import TodayHeadline from '@/components/client/TodayHeadline'
import { hasRecentActivity } from '@/lib/recent-activity'

// 2026-12-02 走查：兩天前量過體重（streak 因昨天沒記歸零），主線卻寫「還沒開始追蹤你的進度」

const TODAY = '2026-12-02'

describe('hasRecentActivity（首頁 recentlyActive 傳參）', () => {
  it('2 天前有體重 → true（不看連續 streak）', () => {
    expect(hasRecentActivity(TODAY, [[{ date: '2026-11-30' }], [], [], []])).toBe(true)
  })
  it('任一種紀錄在 14 天內都算（飲食／訓練／感受）', () => {
    expect(hasRecentActivity(TODAY, [[], [{ date: '2026-11-20' }]])).toBe(true)
    expect(hasRecentActivity(TODAY, [null, undefined, [{ date: '2026-11-18' }]])).toBe(true)
  })
  it('從沒記過、或最後一筆超過 14 天 → false', () => {
    expect(hasRecentActivity(TODAY, [[], [], [], []])).toBe(false)
    expect(hasRecentActivity(TODAY, [[{ date: '2026-11-01' }]])).toBe(false)
    expect(hasRecentActivity(TODAY, [[{ date: null }]])).toBe(false)
  })
})

function renderHeadline(recentlyActive: boolean, daysSinceLastWeight: number | null) {
  return render(
    <TodayHeadline
      goalType={null}
      prepPhase={null}
      competitionDate={null}
      isCompetition={false}
      targetWeight={null}
      isTrainingDay={false}
      carbsTrainingDay={450}
      carbsRestDay={250}
      carbsTarget={null}
      weeklyTasks={null}
      hasAttention={false}
      recentlyActive={recentlyActive}
      hideVerdictNumbers
      daysSinceLastWeight={daysSinceLastWeight}
    />
  )
}

describe('TodayHeadline 主線：有近況 vs 真的還沒開始', () => {
  it('2 天前有體重、沒有 weekly_tasks、streak=0 → 不出現「還沒開始追蹤」，動作句是休息日碳水', () => {
    const recentlyActive = hasRecentActivity(TODAY, [[{ date: '2026-11-30' }]])
    renderHeadline(recentlyActive, 2)
    expect(screen.queryByText(/還沒開始追蹤/)).not.toBeInTheDocument()
    expect(screen.queryByText(/先從今天記一項開始/)).not.toBeInTheDocument()
    expect(screen.getByText(/休息日，碳水吃滿 250g，好好恢復/)).toBeInTheDocument()
  })

  it('從沒量過、什麼都沒記 → 才出現「還沒開始追蹤你的進度」', () => {
    const recentlyActive = hasRecentActivity(TODAY, [[], [], [], []])
    renderHeadline(recentlyActive, null)
    expect(screen.getByText('還沒開始追蹤你的進度')).toBeInTheDocument()
    expect(screen.getByText(/先從今天記一項開始/)).toBeInTheDocument()
  })
})
