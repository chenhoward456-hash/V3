'use client'

import { useEffect, useState } from 'react'
import { formatClock } from '@/lib/workout-session'

/**
 * 組間休息倒數（純前端，不存 DB）。
 * 由父層控制：endsAt＝倒數結束的時間戳（ms），null＝不顯示。
 * 用「結束時間」而不是每秒遞減，手機鎖屏／切 app 回來時間仍然對。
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
}

export default function RestTimer({ endsAt, totalSeconds, onAdjust, onSkip, onFinish, className = '' }: RestTimerProps) {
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

  return (
    <div
      role="timer"
      aria-live="off"
      aria-label={`組間休息剩 ${formatClock(remaining)}`}
      className={`relative bg-ink-900 text-on-ink rounded-2xl px-3.5 pt-3 pb-4 flex items-center gap-3 shadow-[0_10px_30px_rgba(14,26,34,0.35)] ${className}`}
    >
      <div>
        <div className="text-xs text-on-ink-muted">組間休息</div>
        <div className="text-[26px] leading-tight font-extrabold tracking-tight tabular-nums">{formatClock(remaining)}</div>
      </div>
      <div className="ml-auto flex gap-1.5">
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
            className="h-11 min-w-[44px] px-2.5 rounded-[9px] border border-ink-600 text-[13px] font-semibold text-on-ink-accent tabular-nums active:bg-ink-700"
          >
            {b.label}
          </button>
        ))}
      </div>
      <div className="absolute left-3.5 right-3.5 bottom-1.5 h-[3px] rounded bg-ink-600 overflow-hidden" aria-hidden="true">
        <i className="block h-full rounded bg-on-ink-accent" style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}
