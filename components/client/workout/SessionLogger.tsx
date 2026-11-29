'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronLeft, Trash2 } from 'lucide-react'
import RestTimer from './RestTimer'
import {
  type SessionSetRow,
  type SessionExerciseMeta,
  exerciseOrder,
  editSetValue,
  toggleSetDone,
  addSetToExercise,
  removeLastSet,
  fillFromPreviousSet,
  addExercise,
  sessionStats,
  e1rm,
  formatWeightReps,
  formatElapsed,
  defaultRestSeconds,
} from '@/lib/workout-session'
import exercisesData from '@/data/libraries/exercises.json'
import { suggestExercises, type ExerciseItem } from '@/lib/food-search'

const EXERCISES = exercisesData as unknown as readonly ExerciseItem[]

/**
 * 記組畫面 ②（全螢幕）：每個動作一張卡，一組一列「組｜上次｜kg｜次數｜RPE｜✓」。
 * 純畫面＋本地 state；載入、草稿、存檔都在父層（TrainingLog）——存檔沿用它的兩段寫入。
 */
interface SessionLoggerProps {
  title: string
  rows: SessionSetRow[]
  onRowsChange: (rows: SessionSetRow[]) => void
  meta: Record<string, SessionExerciseMeta>
  startedAt: number | null
  loadState: 'loading' | 'ok' | 'error'
  onRetryLoad: () => void
  /** 讀取中先畫的骨架：課表那天的動作清單（只看、不可勾） */
  skeleton?: Array<{ name: string; rx: string; rpe: string | null }>
  /** 各動作 120 天內最佳推估 1RM（破紀錄標 PR 用） */
  bestE1rm: Record<string, number>
  submitting: boolean
  onClose: () => void
  onFinish: () => void
}

/** 數字格：打字時保留「82.」這種中間狀態，離開或打完整數字才回寫 */
function NumCell({
  value, onCommit, ariaLabel, decimal = true, tone, className = '',
}: {
  value: number | null
  onCommit: (v: number | null) => void
  ariaLabel: string
  decimal?: boolean
  tone: 'done' | 'focus' | 'ghost' | 'normal'
  className?: string
}) {
  const [text, setText] = useState<string | null>(null)
  const shown = text ?? (value == null ? '' : String(value))
  const commit = (raw: string) => {
    const t = raw.trim()
    if (t === '') return onCommit(null)
    const n = Number(t)
    if (Number.isFinite(n) && n >= 0) onCommit(n)
  }
  const toneCls =
    tone === 'done' ? 'bg-transparent border-transparent text-slate-900'
    : tone === 'focus' ? 'bg-white border-2 border-primary-600 text-slate-900'
    : tone === 'ghost' ? 'bg-page border border-slate-200 text-text-3 font-medium'
    : 'bg-page border border-slate-200 text-slate-900'
  return (
    <input
      type="text"
      inputMode={decimal ? 'decimal' : 'numeric'}
      enterKeyHint="next"
      aria-label={ariaLabel}
      placeholder="–"
      value={shown}
      onFocus={e => { setText(shown); e.currentTarget.select() }}
      onChange={e => {
        const v = e.target.value.replace(/[^\d.]/g, '')
        setText(v)
        if (v === '' || /^\d+(\.\d+)?$/.test(v)) commit(v)
      }}
      onBlur={e => { commit(e.target.value); setText(null) }}
      className={`w-full h-[42px] rounded-[10px] text-center text-[17px] font-semibold tabular-nums placeholder:text-text-3 focus:outline-none ${toneCls} ${className}`}
    />
  )
}

function ElapsedClock({ startedAt }: { startedAt: number | null }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [])
  if (!startedAt) return <span className="w-14" />
  return <span className="text-[15px] font-bold text-slate-600 tabular-nums w-14 text-right">{formatElapsed((now - startedAt) / 1000)}</span>
}

export default function SessionLogger({
  title, rows, onRowsChange, meta, startedAt, loadState, onRetryLoad, skeleton = [], bestE1rm, submitting, onClose, onFinish,
}: SessionLoggerProps) {
  const isLoading = loadState === 'loading'
  const order = useMemo(() => exerciseOrder(rows), [rows])
  const stats = useMemo(() => sessionStats(rows), [rows])
  // 手動點開的動作；沒點 → 第一個還有沒勾組的動作
  const [openName, setOpenName] = useState<string | null>(null)
  const firstIncomplete = order.find(n => rows.some(r => r.exercise_name === n && !r.done)) ?? null
  const activeName = openName && order.includes(openName) ? openName : firstIncomplete
  const [newExercise, setNewExercise] = useState('')
  // 「加動作」本地自動完成（動作庫 data/libraries/exercises.json）；仍可自由輸入，存檔照樣寫名稱字串
  const [suggestOpen, setSuggestOpen] = useState(false)
  const suggestions = useMemo(() => {
    if (!suggestOpen) return []
    const list = suggestExercises(EXERCISES, newExercise)
    // 已經是完整動作名就收起來
    return list.length === 1 && list[0].name_zh === newExercise.trim() ? [] : list
  }, [suggestOpen, newExercise])

  // 組間休息
  const [rest, setRest] = useState<{ endsAt: number; total: number } | null>(null)
  const finishRest = useCallback(() => setRest(null), [])

  // 開著時鎖住後面頁面捲動
  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [])

  const onToggle = (row: SessionSetRow) => {
    const next = toggleSetDone(rows, row.id)
    onRowsChange(next)
    if (!row.done) {
      const secs = defaultRestSeconds(row.is_main_lift)
      setRest({ endsAt: Date.now() + secs * 1000, total: secs })
      // 這個動作做完了 → 回到「自動跟著下一個動作」
      const exDone = next.filter(r => r.exercise_name === row.exercise_name).every(r => r.done)
      if (exDone) setOpenName(null)
    }
  }

  const pr = (name: string) => {
    const best = bestE1rm[name]
    if (best == null) return false
    return rows.some(r => r.exercise_name === name && r.done && (e1rm(r.weight, r.reps) ?? 0) > best + 0.01)
  }

  const progressPct = stats.total > 0 ? Math.round((stats.doneCount / stats.total) * 100) : 0
  const canSave = loadState === 'ok' && stats.doneCount > 0 && !submitting

  // 掛到 body：避免被折疊區塊的 overflow／transition 裁掉
  if (typeof document === 'undefined') return null
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={`記錄訓練：${title}`} className="fixed inset-0 z-[60] bg-page overflow-y-auto overscroll-contain">
      <div className="max-w-xl mx-auto pb-[200px]" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
        {/* 頂列 */}
        <div className="sticky top-0 z-10 bg-page">
          <div className="flex items-center justify-between px-4 pt-3 pb-2.5">
            <button type="button" onClick={onClose} className="flex items-center gap-0.5 text-sm font-medium text-primary-600 min-h-[44px] min-w-[56px]">
              <ChevronLeft size={18} aria-hidden="true" />收起
            </button>
            <span className="text-base font-bold text-slate-900 truncate px-2">{title}</span>
            <ElapsedClock startedAt={startedAt} />
          </div>
          <div className="h-1 bg-macro-track mx-4 rounded" aria-hidden="true">
            <i className="block h-full bg-primary-600 rounded transition-[width] duration-200" style={{ width: `${progressPct}%` }} />
          </div>
        </div>

        {/* KPI */}
        <div className="flex gap-2.5 mx-4 mt-3.5 mb-3">
          <div className="flex-1 bg-white border border-slate-200 rounded-2xl px-3.5 py-3">
            <span className="text-[13px] font-medium text-text-3">已完成</span>
            <b className="block text-[22px] font-extrabold tracking-tight tabular-nums text-slate-900">
              {stats.doneCount}<span className="text-[15px] font-semibold text-text-3"> / {stats.total} 組</span>
            </b>
          </div>
          <div className="flex-1 bg-white border border-slate-200 rounded-2xl px-3.5 py-3">
            <span className="text-[13px] font-medium text-text-3">訓練量</span>
            <b className="block text-[22px] font-extrabold tracking-tight tabular-nums text-slate-900">
              {stats.tonnage.toLocaleString()}<span className="text-[13px] font-semibold text-text-3"> kg</span>
            </b>
            {stats.deltaPct != null && stats.deltaPct !== 0 && (
              <span className={`text-xs font-semibold ${stats.deltaPct > 0 ? 'text-ok' : 'text-text-3'}`}>
                比上次同一進度 {stats.deltaPct > 0 ? '+' : '−'}{Math.abs(stats.deltaPct)}%
              </span>
            )}
          </div>
        </div>

        <div className="px-4 space-y-2.5">
          {isLoading && (
            <>
              <p className={`text-[13px] text-text-3 ${skeleton.length > 0 ? 'px-1' : 'text-center py-6'}`} role="status">讀取今天已記的組…</p>
              {skeleton.length > 0 && (
                <ul aria-label="今天的動作（讀取中）" className="space-y-2.5">
                  {skeleton.map((ex, i) => (
                    <li key={`${ex.name}-${i}`} className="bg-white border border-slate-200 rounded-2xl px-3.5 py-3 flex items-center gap-2.5 text-text-3">
                      <span className="w-6 h-6 rounded-[7px] bg-page text-xs font-bold flex items-center justify-center shrink-0 tabular-nums" aria-hidden="true">{i + 1}</span>
                      <span className="min-w-0">
                        <span className="block text-[15px] font-semibold text-slate-600 truncate">{ex.name}</span>
                        <span className="block text-[13px] tabular-nums">{[ex.rx, ex.rpe ? `RPE ${ex.rpe}` : null].filter(Boolean).join(' · ') || '—'}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
          {loadState === 'error' && (
            <div className="bg-white border border-slate-200 rounded-2xl p-4 text-sm text-slate-700">
              還沒讀到今天已存的組，為了不蓋掉它們，先不能存檔。
              <button type="button" onClick={onRetryLoad} className="ml-1 font-semibold text-primary-600 min-h-[44px]">重新讀取</button>
            </div>
          )}

          {!isLoading && order.map((name, exIdx) => {
            const exRows = rows.filter(r => r.exercise_name === name)
            const doneCount = exRows.filter(r => r.done).length
            const allDone = doneCount === exRows.length && exRows.length > 0
            const m = meta[name]
            const isActive = name === activeName

            if (!isActive) {
              if (allDone) {
                const best = exRows.reduce<SessionSetRow | null>((b, r) => ((e1rm(r.weight, r.reps) ?? -1) > (e1rm(b?.weight, b?.reps) ?? -1) ? r : b), null)
                const bestStr = best ? formatWeightReps(best.weight, best.reps) : null
                return (
                  <button
                    key={name}
                    type="button"
                    onClick={() => setOpenName(name)}
                    className="w-full text-left bg-white border border-slate-200 rounded-2xl px-3.5 py-3 flex items-center gap-2.5"
                  >
                    <span className="w-6 h-6 rounded-full bg-ok text-white flex items-center justify-center shrink-0" aria-hidden="true"><Check size={14} strokeWidth={3} /></span>
                    <span className="min-w-0">
                      <span className="block text-[15px] font-semibold text-slate-900 truncate">{name}</span>
                      <span className="block text-[13px] text-text-3 tabular-nums">{doneCount}/{exRows.length} 組{bestStr ? ` · 最佳 ${bestStr}` : ''}</span>
                    </span>
                    {pr(name) && <span className="ml-auto bg-primary-600 text-white text-xs font-bold tracking-wider px-2 py-0.5 rounded-md">PR</span>}
                  </button>
                )
              }
              return (
                <button
                  key={name}
                  type="button"
                  onClick={() => setOpenName(name)}
                  className="w-full text-left bg-white border border-slate-200 rounded-2xl px-3.5 py-3 flex items-center gap-2.5 text-slate-600"
                >
                  <span className="w-6 h-6 rounded-[7px] bg-primary-50 text-primary-700 text-xs font-bold flex items-center justify-center shrink-0 tabular-nums">{exIdx + 1}</span>
                  <span className="font-semibold text-slate-900 min-w-0 truncate">{name}</span>
                  <span className="ml-auto text-[13px] shrink-0 tabular-nums">
                    {doneCount > 0 ? `${doneCount}/${exRows.length} 組` : (m?.rx || `${exRows.length} 組`)}
                  </span>
                </button>
              )
            }

            const firstUndoneId = exRows.find(r => !r.done)?.id
            return (
              <section key={name} aria-label={name} className="bg-white rounded-2xl border-[1.5px] border-primary-600 shadow-[0_4px_18px_rgba(30,74,115,0.10)] px-3.5 pt-4 pb-3">
                <div className="flex justify-between items-baseline gap-2">
                  <h3 className="text-[19px] font-bold tracking-tight text-slate-900 min-w-0 break-words">{name}</h3>
                  <span className="text-[13px] text-text-3 shrink-0 tabular-nums">{exIdx + 1} / {order.length}</span>
                </div>
                {(m?.rx || m?.rpe) && (
                  <p className="text-sm text-slate-600 mt-0.5 mb-2.5">
                    目標 {m?.rx}{m?.rpe ? ` · RPE ${m.rpe}` : ''}
                  </p>
                )}
                {m?.note && (
                  <div className="bg-page rounded-[10px] px-2.5 py-2 text-[13px] text-slate-600 mb-2.5 whitespace-pre-wrap break-words">
                    <b className="text-primary-700">教練：</b>{m.note}
                  </div>
                )}

                <table className="w-full border-separate border-spacing-y-1.5 table-fixed">
                  <thead>
                    <tr className="text-xs font-medium text-text-3">
                      <th className="text-left pl-1.5 w-[30px] font-medium">組</th>
                      <th className="w-[62px] font-medium">上次</th>
                      <th className="font-medium">kg</th>
                      <th className="font-medium">次數</th>
                      <th className="w-[46px] font-medium">RPE</th>
                      <th className="w-[44px]"><span className="sr-only">完成</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {exRows.map((r, i) => {
                      const tone: 'done' | 'focus' | 'ghost' | 'normal' =
                        r.done ? 'done' : r.id === firstUndoneId ? 'focus' : r.touched ? 'normal' : 'ghost'
                      const cellBg = r.done ? 'bg-ok-bg' : ''
                      return (
                        <tr key={r.id}>
                          <td className={`${cellBg} rounded-l-[10px] pl-2.5 text-[15px] text-slate-600 tabular-nums h-12`}>{i + 1}</td>
                          <td className={`${cellBg} text-center text-[13px] font-medium text-text-3 tabular-nums`}>{formatWeightReps(r.prevWeight, r.prevReps) ?? '—'}</td>
                          <td className={`${cellBg} px-[3px]`}>
                            <NumCell value={r.weight} tone={tone} ariaLabel={`第 ${i + 1} 組重量（公斤）`} onCommit={v => onRowsChange(editSetValue(rows, r.id, 'weight', v))} />
                          </td>
                          <td className={`${cellBg} px-[3px]`}>
                            <NumCell value={r.reps} tone={tone} decimal={false} ariaLabel={`第 ${i + 1} 組次數`} onCommit={v => onRowsChange(editSetValue(rows, r.id, 'reps', v))} />
                          </td>
                          <td className={`${cellBg} px-[3px]`}>
                            <NumCell value={r.rpe} tone={tone === 'focus' ? 'normal' : tone} ariaLabel={`第 ${i + 1} 組 RPE`} onCommit={v => onRowsChange(editSetValue(rows, r.id, 'rpe', v != null ? Math.min(10, v) : null))} />
                          </td>
                          <td className={`${cellBg} rounded-r-[10px] text-center`}>
                            <button
                              type="button"
                              onClick={() => onToggle(r)}
                              aria-pressed={r.done}
                              aria-label={r.done ? `取消第 ${i + 1} 組完成` : `第 ${i + 1} 組完成`}
                              className="w-11 h-11 inline-flex items-center justify-center"
                            >
                              <span className={`w-[34px] h-[34px] rounded-[10px] inline-flex items-center justify-center ${r.done ? 'bg-ok text-white' : 'border-2 border-slate-300'}`}>
                                {r.done && <Check size={18} strokeWidth={3} aria-hidden="true" />}
                              </span>
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>

                <div className="flex gap-2 mt-1.5">
                  <button type="button" onClick={() => onRowsChange(addSetToExercise(rows, name))} className="flex-1 h-11 rounded-[10px] bg-page text-sm font-semibold text-primary-600">＋ 加一組</button>
                  <button type="button" onClick={() => onRowsChange(fillFromPreviousSet(rows, name))} className="flex-1 h-11 rounded-[10px] bg-page text-sm font-semibold text-primary-600">照上一組填</button>
                  <button
                    type="button"
                    onClick={() => onRowsChange(removeLastSet(rows, name))}
                    aria-label="刪掉最後一組"
                    className="w-11 h-11 rounded-[10px] bg-page text-text-3 inline-flex items-center justify-center"
                  >
                    <Trash2 size={16} aria-hidden="true" />
                  </button>
                </div>
              </section>
            )
          })}

          {loadState === 'ok' && (
            <form
              onSubmit={e => { e.preventDefault(); onRowsChange(addExercise(rows, newExercise)); setOpenName(newExercise.trim() || null); setNewExercise(''); setSuggestOpen(false) }}
              className="relative flex gap-2 pt-1"
            >
              <input
                type="text"
                role="combobox"
                value={newExercise}
                onChange={e => { setNewExercise(e.target.value); setSuggestOpen(true) }}
                onFocus={() => setSuggestOpen(true)}
                onBlur={() => setSuggestOpen(false)}
                placeholder="加動作（輸入名稱）"
                aria-label="新增動作名稱"
                aria-autocomplete="list"
                aria-expanded={suggestions.length > 0}
                aria-controls="exercise-suggest"
                autoComplete="off"
                className="flex-1 h-11 px-3 rounded-xl border border-slate-200 bg-white text-[15px] placeholder:text-text-3 focus:outline-none focus:ring-2 focus:ring-primary-500"
              />
              <button type="submit" disabled={!newExercise.trim()} className="h-11 px-4 rounded-xl bg-white border border-slate-200 text-sm font-semibold text-primary-600 disabled:opacity-50">加入</button>
              {suggestions.length > 0 && (
                <ul
                  id="exercise-suggest"
                  role="listbox"
                  aria-label="動作建議"
                  className="absolute left-0 right-0 bottom-full mb-1 z-10 bg-white border border-slate-200 rounded-xl shadow-sm max-h-[280px] overflow-y-auto divide-y divide-slate-100"
                >
                  {suggestions.map(x => (
                    <li key={x.name_zh} role="option" aria-selected={false}>
                      <button
                        type="button"
                        // mousedown 先擋掉 input blur，點得到選項
                        onMouseDown={e => e.preventDefault()}
                        onClick={() => { setNewExercise(x.name_zh); setSuggestOpen(false) }}
                        className="w-full text-left px-3 min-h-[44px] flex items-center justify-between gap-2"
                      >
                        <span className="text-[15px] text-slate-900 truncate">{x.name_zh}</span>
                        {x.equipment_zh && x.equipment_zh !== '—' && <span className="text-xs text-text-3 shrink-0">{x.equipment_zh}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </form>
          )}
        </div>
      </div>

      {/* 底部：組間休息＋完成存檔（固定） */}
      <div className="fixed left-0 right-0 bottom-0 z-[61] pointer-events-none">
        <div className="max-w-xl mx-auto px-3 pointer-events-auto">
          <RestTimer
            endsAt={rest?.endsAt ?? null}
            totalSeconds={rest?.total ?? 0}
            onAdjust={d => setRest(r => (r ? { endsAt: Math.max(Date.now(), r.endsAt + d * 1000), total: Math.max(15, r.total + d) } : r))}
            onSkip={finishRest}
            onFinish={finishRest}
            className="mb-2"
          />
        </div>
        <div className="pointer-events-auto bg-gradient-to-b from-transparent to-page to-30% px-4 pt-3" style={{ paddingBottom: 'calc(env(safe-area-inset-bottom) + 16px)' }}>
          <div className="max-w-xl mx-auto">
            <button
              type="button"
              onClick={onFinish}
              disabled={!canSave}
              className="w-full h-[52px] rounded-xl bg-primary-600 text-white text-base font-semibold disabled:opacity-50"
            >
              {submitting ? '存檔中…' : stats.doneCount === 0 ? '勾完至少一組才能存' : '完成訓練 · 存檔'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}
