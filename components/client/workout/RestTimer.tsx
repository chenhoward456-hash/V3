'use client'

import { useEffect, useState } from 'react'
import { formatClock } from '@/lib/workout-session'

/**
 * 組間休息倒數（純前端，不存 DB）。
 * 由父層控制：endsAt＝倒數結束的時間戳（ms），null＝不顯示。
 * 用「結束時間」而不是每秒遞減，手機鎖屏／切 app 回來時間仍然對。
 * 單行精簡（高 52px）：「休息 1:55 　−15 +15 跳過」，底下一條細進度線。
 */
interface RestTimerProps {
  endsAt: number | null
  /** 這次休息的總秒數（畫進度條用；+15/−15 會一起調） */
  totalSeconds: number
  onAdjust: (deltaSeconds: number) => void
  onSkip: () => void
  /** 倒數到 0 時呼叫一次（父層把 endsAt 設回 null） */
  onFinish: () => void
  className?: string
  /** 縮成一行小條（底部列還有確認卡時用） */
  compact?: boolean
}

export default function RestTimer({ endsAt, totalSeconds, onAdjust, onSkip, onFinish, className = '', compact = false }: RestTimerProps) {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (endsAt == null) return
    const tick = () => setNow(Date.now())
    tick()
    const id = window.setInterval(tick, 250)
    return () => window.clearInterval(id)
  }, [endsAt])

  const remaining = endsAt == null ? 0 : Math.max(0, (endsAt - now) / 1000)

  useEffect(() => {
    if (endsAt == null) return
    if (now >= endsAt) {
      try { navigator.vibrate?.(200) } catch { /* 不支援就算了 */ }
      onFinish()
    }
  }, [now, endsAt, onFinish])

  if (endsAt == null) return null
  const pct = totalSeconds > 0 ? Math.min(100, Math.max(0, (remaining / totalSeconds) * 100)) : 0

  // 底部有確認卡時：縮成一行小條（高 36px），只留時間＋跳過，不跟確認卡疊
  if (compact) {
    return (
      <div
        role="timer"
        aria-live="off"
        aria-label={`組間休息剩 ${formatClock(remaining)}`}
        className={`relative h-9 bg-ink-900 text-on-ink rounded-xl pl-3 pr-1 flex items-center gap-2 overflow-hidden ${className}`}
      >
        <span className="text-xs text-on-ink-muted shrink-0">休息</span>
        <span className="text-[15px] leading-none font-bold tabular-nums">{formatClock(remaining)}</span>
        <button
          type="button"
          onClick={onSkip}
          aria-label="跳過休息"
          className="ml-auto h-7 px-2.5 rounded-lg text-xs font-semibold text-on-ink-accent active:bg-ink-700"
        >
          跳過
        </button>
        <div className="absolute left-0 right-0 bottom-0 h-[2px] bg-ink-600" aria-hidden="true">
          <i className="block h-full bg-on-ink-accent" style={{ width: `${pct}%` }} />
        </div>
      </div>
    )
  }

  return (
    <div
      role="timer"
      aria-live="off"
      aria-label={`組間休息剩 ${formatClock(remaining)}`}
      className={`relative h-[52px] bg-ink-900 text-on-ink rounded-2xl pl-4 pr-1.5 flex items-center gap-2 overflow-hidden shadow-[0_6px_20px_rgba(14,26,34,0.30)] ${className}`}
    >
      <span className="text-[13px] text-on-ink-muted shrink-0">休息</span>
      <span className="text-[22px] leading-none font-extrabold tracking-tight tabular-nums">{formatClock(remaining)}</span>
      <div className="ml-auto flex gap-1">
        {[
          { label: '−15', onClick: () => onAdjust(-15), aria: '少休 15 秒' },
          { label: '+15', onClick: () => onAdjust(15), aria: '多休 15 秒' },
          { label: '跳過', onClick: onSkip, aria: '跳過休息' },
        ].map(b => (
          <button
            key={b.label}
            type="button"
            onClick={b.onClick}
            aria-label={b.aria}
            className="h-10 min-w-[44px] px-2.5 rounded-[9px] border border-ink-600 text-[13px] font-semibold text-on-ink-accent tabular-nums active:bg-ink-700"
          >
            {b.label}
          </button>
        ))}
      </div>
      <div className="absolute left-0 right-0 bottom-0 h-[3px] bg-ink-600" aria-hidden="true">
        <i className="block h-full bg-on-ink-accent" style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}
