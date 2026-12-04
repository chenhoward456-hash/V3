'use client'

import { memo, useState } from 'react'
import { ChevronDown } from 'lucide-react'

/**
 * 身體檔案 — 這個人的身體「已經被他自己的資料驗證過」的事實。
 *
 * 跟引擎建議的分界：引擎算的是公式（誰都算得出來），這裡放的是實測（只有時間買得到）。
 * 所以每一條都攤出 evidence / sample / confidence，讓學員自己判斷可信度——
 * 沒有證據的條目不該出現在這張卡上。
 *
 * 資料來源 clients.body_profile（教練端寫入，刻意不自動餵回引擎公式）。
 */

interface ProfileEntry {
  key: string
  label: string
  value: string
  detail?: string | null
  evidence?: string | null
  sample?: string | null
  confidence?: 'high' | 'medium' | 'low' | null
  caveat?: string | null
  measured_on?: string | null
  /** 教練 pin 到首頁定錨的那一條 */
  pinned?: boolean
}

export interface BodyProfile {
  updated_at?: string
  entries?: ProfileEntry[]
  gaps?: string[]
}

/** 超過這麼多天的條目要標「可能過時」（第八輪走查 A4：9/30 寫的條目到 12 月還寫「已驗證」，內容跟現況衝突） */
export const BODY_PROFILE_STALE_DAYS = 60

/** 距今幾天；日期格式不是 YYYY-MM-DD 開頭就回 null（不亂猜） */
export function profileAgeDays(d?: string | null, now: number = Date.now()): number | null {
  if (!d || !/^\d{4}-\d{2}-\d{2}/.test(d)) return null
  const t = Date.parse(d.slice(0, 10) + 'T00:00:00+08:00')
  if (!Number.isFinite(t)) return null
  return Math.max(0, Math.floor((now - t) / 86400000))
}

const CONFIDENCE_LABEL: Record<string, string> = {
  high: '證據充分',
  medium: '參考',
  low: '初步',
}

function BodyProfileCardInner({ data }: { data: BodyProfile | null }) {
  const entries = data?.entries
  const [openKey, setOpenKey] = useState<string | null>(null)

  if (!entries || entries.length === 0) return null

  const staleCount = entries.filter(e => (profileAgeDays(e.measured_on) ?? 0) > BODY_PROFILE_STALE_DAYS).length

  return (
    <section className="student-profile-panel bg-white border border-slate-200 rounded-2xl p-5 mb-4">
      <div className="flex items-center gap-2 mb-1">
        <h2 className="text-sm font-semibold text-slate-900">你的身體檔案</h2>
        <span className="ml-auto text-[11px] text-slate-400 tabular-nums">
          {entries.length} 條{data?.updated_at ? ` · 更新於 ${data.updated_at}` : ''}
        </span>
      </div>
      <p className="text-[11px] text-slate-400 mb-3">
        全部由你自己的紀錄算出來，不是公式估的 — 點開看依據
      </p>
      {staleCount > 0 && (
        <p className="text-[11px] text-amber-700 bg-amber-50 rounded-lg px-3 py-2 mb-2 leading-relaxed">
          有 {staleCount} 條是 {BODY_PROFILE_STALE_DAYS} 天以前的資料算的，你的狀況可能已經變了，先當參考、等教練重算。
        </p>
      )}

      <ul className="divide-y divide-slate-100">
        {entries.map((e) => {
          const isOpen = openKey === e.key
          return (
            <li key={e.key}>
              <button
                type="button"
                onClick={() => setOpenKey(isOpen ? null : e.key)}
                className="w-full flex items-start gap-2 py-3 text-left"
                aria-expanded={isOpen}
              >
                <span className="flex-1 min-w-0">
                  <span className="block text-xs text-slate-500">{e.label}</span>
                  <span className="block text-sm font-semibold text-slate-900 mt-0.5 tabular-nums">{e.value}</span>
                  {(() => {
                    const age = profileAgeDays(e.measured_on)
                    return age != null && age > BODY_PROFILE_STALE_DAYS ? (
                      <span className="block text-[11px] text-amber-700 mt-0.5 tabular-nums">{e.measured_on} 的資料（{age} 天前），可能已經過時</span>
                    ) : null
                  })()}
                </span>
                <ChevronDown
                  className={`w-4 h-4 text-slate-400 shrink-0 mt-1 transition-transform ${isOpen ? 'rotate-180' : ''}`}
                />
              </button>

              {isOpen && (
                <div className="pb-3 space-y-2">
                  {e.detail && (
                    <p className="text-xs text-slate-600 leading-relaxed whitespace-pre-line">{e.detail}</p>
                  )}
                  {e.evidence && (
                    <div className="bg-slate-50 rounded-lg px-3 py-2">
                      <p className="text-[10px] text-slate-400 mb-0.5">依據</p>
                      <p className="text-[11px] text-slate-600 leading-relaxed">{e.evidence}</p>
                    </div>
                  )}
                  {e.caveat && (
                    <p className="text-[11px] text-slate-500 leading-relaxed">※ {e.caveat}</p>
                  )}
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-slate-400">
                    {e.sample && <span>樣本 {e.sample}</span>}
                    {e.confidence && <span>{CONFIDENCE_LABEL[e.confidence] ?? e.confidence}</span>}
                    {e.measured_on && <span>算於 {e.measured_on}</span>}
                  </div>
                </div>
              )}
            </li>
          )
        })}
      </ul>

      {data?.gaps && data.gaps.length > 0 && (
        <div className="mt-3 pt-3 border-t border-slate-100">
          <p className="text-[11px] text-slate-400 mb-1.5">還說不出來的（資料不夠）</p>
          <ul className="space-y-1">
            {data.gaps.map((g, i) => (
              <li key={i} className="text-[11px] text-slate-500 leading-relaxed">・{g}</li>
            ))}
          </ul>
        </div>
      )}

    </section>
  )
}

export default memo(BodyProfileCardInner)
