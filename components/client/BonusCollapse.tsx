'use client'

import { useState } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'

/**
 * 首頁「加分（可選）」區：飲食／補品／感受／訓練全收在這，預設收起來。
 *
 * ## 為什麼（2026-11-29）
 * 體重是唯一必做（見 page.tsx「今天只有一件必做」那張卡）。其他四件攤在首頁 + 一條
 * 「今天完成 x/5」進度條，等於每天給學員四個失敗理由。功能一個都沒刪，只是預設收起來，
 * 點一下就跟原本一樣能記。
 *
 * 刻意不存 localStorage：每次打開首頁都回到「只看到體重」。
 */
export default function BonusCollapse({
  defaultOpen = false,
  children,
}: {
  defaultOpen?: boolean
  children: React.ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)

  return (
    <div className="mb-4">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        className="w-full flex items-center gap-2 bg-white border border-slate-200 rounded-2xl px-4 py-2.5 text-left hover:border-slate-300 transition-colors"
      >
        <span className="text-sm font-medium text-slate-700 shrink-0">加分（可選）</span>
        <span className="text-[11px] text-slate-400 flex-1 min-w-0 truncate">飲食・補品・感受・訓練，沒空就跳過</span>
        {open
          ? <ChevronUp size={14} className="text-slate-400 shrink-0" />
          : <ChevronDown size={14} className="text-slate-400 shrink-0" />}
      </button>
      {open && <div className="mt-3">{children}</div>}
    </div>
  )
}
