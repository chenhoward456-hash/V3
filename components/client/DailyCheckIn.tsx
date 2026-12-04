'use client'

import { useEffect, useMemo, useState } from 'react'
import dynamic from 'next/dynamic'
import { useMeasuredContainer } from '@/hooks/useMeasuredContainer'
import { Plus, X, Loader2 } from 'lucide-react'
import { Supplement } from './types'
import { getLocalDateStr } from '@/lib/date-utils'
import { supplementNote } from '@/lib/supplement-note'

interface DailyCheckInProps {
  supplements: Supplement[]
  todayLogs: any[]
  todayStats: { completed: number; total: number; rate: number }
  streakDays: number
  streakMessage: string
  isCoachMode: boolean
  togglingSupplements: Set<string>
  recentLogs: any[]
  selectedDate?: string
  clientId?: string
  onToggleSupplement: (id: string, completed: boolean) => void
  onMarkAllComplete?: () => void
  onManageSupplements: () => void
  onMutate?: () => void
}

// 圖表延後載入（recharts 不擋打卡按鈕）；loading 用同高度淡色佔位避免版面跳動
const SupplementRateChart = dynamic(() => import('./charts/SupplementRateChart'), {
  ssr: false,
  loading: () => <div className="h-[160px] w-full rounded-xl bg-slate-50" aria-hidden="true" />,
})


const rateColor = (rate: number) => rate >= 80 ? '#10b981' : rate >= 50 ? '#f59e0b' : '#f43f5e'

const TIMING_OPTIONS = [
  '早餐前', '早餐後', '午餐前', '午餐後',
  '晚餐前', '晚餐後', '睡前', '訓練前', '訓練後',
] as const

export default function DailyCheckIn({
  supplements, todayLogs, todayStats,
  streakDays, streakMessage,
  isCoachMode, togglingSupplements, recentLogs,
  selectedDate, clientId,
  onToggleSupplement, onMarkAllComplete, onManageSupplements, onMutate
}: DailyCheckInProps) {
  const { ref: trendChartRef, measured: trendChartMeasured } = useMeasuredContainer()
  const [showAddForm, setShowAddForm] = useState(false)
  const [addLoading, setAddLoading] = useState(false)
  const [addError, setAddError] = useState<string | null>(null)
  const [addForm, setAddForm] = useState({ name: '', dosage: '', timing: '早餐後' })
  // 「全部完成」兩段式：第一次按只進入確認狀態，3 秒內再按一次才真的寫入（避免手滑一次勾 10 筆）
  const [confirmAll, setConfirmAll] = useState(false)
  useEffect(() => {
    if (!confirmAll) return
    const t = setTimeout(() => setConfirmAll(false), 3000)
    return () => clearTimeout(t)
  }, [confirmAll])
  // 依時段排序（早→晚），同時段維持教練排的順序
  const orderedSupplements = useMemo(() => {
    // 時段文字是教練自由填的（「早餐」「早餐後」「晚餐」「睡前」…），用關鍵字排早→晚；認不得的放最後
    const rank = (t?: string | null) => {
      const s = t ?? ''
      if (/早/.test(s)) return 0
      if (/午/.test(s)) return 1
      if (/訓練/.test(s)) return 2
      if (/晚/.test(s)) return 3
      if (/睡/.test(s)) return 4
      return 5
    }
    return supplements.map((s, i) => ({ s, i })).sort((a, b) => rank(a.s.timing) - rank(b.s.timing) || a.i - b.i).map(x => x.s)
  }, [supplements])
  // 最近一次有打卡的日期（沒有趨勢圖時告訴學員實情，不要只寫「持續打卡後會顯示」）
  const lastCheckinDaysAgo = useMemo(() => {
    const dates = (recentLogs || []).filter((l: any) => l.completed && l.date).map((l: any) => String(l.date).slice(0, 10)).sort()
    const last = dates[dates.length - 1]
    if (!last) return null
    return Math.max(0, Math.round((Date.parse(getLocalDateStr() + 'T00:00:00Z') - Date.parse(last + 'T00:00:00Z')) / 86400000))
  }, [recentLogs])
  const trendData = useMemo(() => {
    const total = supplements.length
    if (!total || !recentLogs?.length) return []
    const now = new Date()
    const result: { date: string; rate: number }[] = []
    for (let i = 13; i >= 0; i--) {
      const d = new Date(now)
      d.setDate(d.getDate() - i)
      const dateStr = getLocalDateStr(d)
      const completed = recentLogs.filter((l: any) => l.date === dateStr && l.completed).length
      result.push({
        date: d.toLocaleDateString('zh-TW', { month: '2-digit', day: '2-digit' }),
        rate: Math.round((completed / total) * 100),
      })
    }
    return result
  }, [recentLogs, supplements.length])

  const hasEnoughData = useMemo(() => {
    if (!recentLogs?.length) return false
    const dates = new Set(recentLogs.filter((l: any) => l.completed).map((l: any) => l.date))
    return dates.size >= 2
  }, [recentLogs])

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-5 mb-6">
      <div className="flex items-center justify-between mb-4">
        <div>
          <h2 className="text-xl font-semibold text-gray-900">
            今日打卡
            <span className="ml-2 text-sm font-normal text-gray-500">{streakMessage}</span>
          </h2>
          <p className="text-sm text-gray-500">
            {selectedDate
              ? new Date(selectedDate + 'T12:00:00').toLocaleDateString('zh-TW', { month: 'long', day: 'numeric' })
              : new Date().toLocaleDateString('zh-TW', { month: 'long', day: 'numeric' })}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {isCoachMode && (
            <button onClick={onManageSupplements} className="bg-primary-600 text-white px-3 py-1.5 rounded-lg text-sm hover:bg-primary-700">
              管理補品
            </button>
          )}
          {streakDays > 0 && (
            <div className="bg-slate-100 text-slate-600 px-3 py-1 rounded-full text-sm font-medium tabular-nums">
              連續 {streakDays} 天
            </div>
          )}
        </div>
      </div>

      {supplements.length > 0 && (
        <div className="mb-4">
          <div className="flex items-center justify-between mb-1">
            <span className="text-sm text-gray-600">
              {todayStats.completed === todayStats.total && todayStats.total > 0
                ? '今日全數完成'
                : `${todayStats.completed}/${todayStats.total} 已完成`}
            </span>
            <span className="text-sm font-medium text-gray-700 tabular-nums">{todayStats.rate}%</span>
          </div>
          <div className="w-full bg-gray-200 rounded-full h-2.5">
            <div
              className={`h-2.5 rounded-full transition-all ${
                todayStats.completed === todayStats.total && todayStats.total > 0
                  ? 'bg-emerald-500'
                  : 'bg-primary-500'
              }`}
              style={{ width: `${todayStats.rate}%` }}
            />
          </div>
        </div>
      )}

      {/* 全部完成按鈕 */}
      {supplements.length > 0 && todayStats.completed < todayStats.total && onMarkAllComplete && (
        <div className="mb-4">
          <button
            onClick={() => {
              if (!confirmAll) { setConfirmAll(true); return }
              setConfirmAll(false)
              if (navigator.vibrate) navigator.vibrate([30, 50, 30])
              onMarkAllComplete()
            }}
            className={`w-full py-2.5 border-2 text-sm font-semibold rounded-2xl transition-all active:scale-[0.98] ${
              confirmAll
                ? 'bg-emerald-600 border-emerald-600 text-white'
                : 'bg-emerald-50 border-emerald-200 text-emerald-700 hover:bg-emerald-100'
            }`}
          >
            {confirmAll ? `再按一次確認（${todayStats.total - todayStats.completed} 項全部打勾）` : '全部完成'}
          </button>
        </div>
      )}

      {supplements.length > 0 && (
        <div className="mb-4">
          <h3 className="text-sm font-medium text-gray-600 mb-2">打卡率趨勢（近 14 天）</h3>
          {hasEnoughData ? (
            <div ref={trendChartRef} style={{ height: 160 }}>
            {trendChartMeasured && (
            <SupplementRateChart data={trendData} rateColor={rateColor} />
            )}
            </div>
          ) : (
            <div className="flex items-center justify-center h-24 text-text-3 text-sm text-center px-4">
              {lastCheckinDaysAgo == null
                ? '最近沒有打卡紀錄；打卡滿 2 天就會畫出趨勢'
                : lastCheckinDaysAgo === 0
                  ? '今天有打卡；再多打卡 1 天就會畫出趨勢'
                  : `上次打卡是 ${lastCheckinDaysAgo} 天前；打卡滿 2 天就會畫出趨勢`}
            </div>
          )}
        </div>
      )}

      {supplements.length > 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {orderedSupplements.map((supplement) => {
            const note = supplementNote(supplement.coach_rationale)
            const log = todayLogs?.find((l: any) => l.supplement_id === supplement.id)
            const isCompleted = log?.completed || false
            const isToggling = togglingSupplements.has(supplement.id)

            return (
              <button
                key={supplement.id}
                role="checkbox"
                aria-checked={isCompleted}
                onClick={() => {
                  if (!isCompleted && navigator.vibrate) {
                    navigator.vibrate(30)
                  }
                  onToggleSupplement(supplement.id, isCompleted)
                }}
                disabled={isToggling}
                className={`flex items-center p-4 rounded-xl border-2 transition-all text-left ${
                  isCompleted
                    ? 'border-emerald-300 bg-emerald-50'
                    : 'border-slate-200 bg-white hover:border-primary-300 active:scale-[0.97]'
                } ${isToggling ? 'opacity-50' : ''}`}
              >
                <div className={`w-6 h-6 rounded-full border-2 flex items-center justify-center mr-3 flex-shrink-0 transition-all ${
                  isCompleted ? 'border-emerald-500 bg-emerald-500 animate-check-pop' : 'border-gray-300'
                }`}>
                  {isCompleted && <span className="text-white text-xs font-bold">✓</span>}
                </div>
                <div className="min-w-0">
                  <p className={`font-medium ${isCompleted ? 'text-emerald-700 line-through' : 'text-gray-900'}`}>
                    {supplement.name}
                  </p>
                  <p className="text-xs text-gray-500">
                    {supplement.dosage}{supplement.timing ? ` · ${supplement.timing}` : ''}
                  </p>
                  {note && (
                    <p className={`text-xs mt-1 leading-snug ${note.warning ? 'text-amber-700' : 'text-gray-500'} line-clamp-2`}>
                      {note.warning ? '⚠️ ' : ''}{note.text}
                    </p>
                  )}
                </div>
              </button>
            )
          })}
        </div>
      ) : (
        <div className="text-center py-4">
          <p className="text-text-3">尚未設定補品清單</p>
          <p className="text-xs text-gray-300 mt-1">你可以自行新增，或由教練設定個人化補品方案</p>
        </div>
      )}

      {/* Client-side Add Supplement */}
      {clientId && (
        <div className="mt-4">
          {!showAddForm ? (
            <button
              onClick={() => { setShowAddForm(true); setAddError(null) }}
              className="w-full py-2.5 border-2 border-dashed border-gray-300 rounded-xl text-sm text-gray-500 hover:border-primary-400 hover:text-primary-600 flex items-center justify-center transition-colors"
            >
              <Plus size={16} className="mr-1" /> 新增補品
            </button>
          ) : (
            <div className="border border-slate-200 rounded-xl p-4 bg-gray-50/50">
              <div className="flex items-center justify-between mb-3">
                <h4 className="text-sm font-medium text-gray-700">新增補品</h4>
                <button
                  onClick={() => { setShowAddForm(false); setAddError(null) }}
                  className="p-1 text-text-3 hover:text-gray-600"
                >
                  <X size={16} />
                </button>
              </div>

              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">
                    補品名稱 <span className="text-red-400">*</span>
                  </label>
                  <input
                    type="text"
                    value={addForm.name}
                    onChange={(e) => setAddForm((p) => ({ ...p, name: e.target.value }))}
                    placeholder="例如：魚油"
                    className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary-500 bg-white"
                    maxLength={50}
                    autoFocus
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">劑量</label>
                  <input
                    type="text"
                    value={addForm.dosage}
                    onChange={(e) => setAddForm((p) => ({ ...p, dosage: e.target.value }))}
                    placeholder="例如：1000mg"
                    className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary-500 bg-white"
                    maxLength={30}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">
                    服用時間 <span className="text-red-400">*</span>
                  </label>
                  <select
                    value={addForm.timing}
                    onChange={(e) => setAddForm((p) => ({ ...p, timing: e.target.value }))}
                    className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary-500 bg-white"
                  >
                    {TIMING_OPTIONS.map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                </div>
              </div>

              {addError && (
                <p className="text-xs text-red-500 mt-2">{addError}</p>
              )}

              <div className="mt-3 flex gap-2">
                <button
                  onClick={() => { setShowAddForm(false); setAddError(null) }}
                  className="flex-1 py-2 text-sm border border-gray-300 rounded-lg hover:bg-gray-100 transition-colors"
                >
                  取消
                </button>
                <button
                  onClick={async () => {
                    if (!addForm.name.trim()) {
                      setAddError('請輸入補品名稱')
                      return
                    }
                    setAddLoading(true)
                    setAddError(null)
                    try {
                      const res = await fetch('/api/supplements/client', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          clientId,
                          name: addForm.name.trim(),
                          dosage: addForm.dosage.trim(),
                          timing: addForm.timing,
                        }),
                      })
                      const json = await res.json()
                      if (!res.ok) {
                        setAddError(json.error || '新增失敗')
                        return
                      }
                      // Reset form & close
                      setAddForm({ name: '', dosage: '', timing: '早餐後' })
                      setShowAddForm(false)
                      onMutate?.()
                    } catch {
                      setAddError('網路錯誤，請重試')
                    } finally {
                      setAddLoading(false)
                    }
                  }}
                  disabled={addLoading}
                  className="flex-1 py-2 text-sm bg-primary-600 text-white rounded-lg hover:bg-primary-700 transition-colors disabled:opacity-50 flex items-center justify-center gap-1"
                >
                  {addLoading && <Loader2 size={14} className="animate-spin" />}
                  {addLoading ? '新增中...' : '新增'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
