'use client'

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronLeft, MoreHorizontal, Trash2 } from 'lucide-react'
import RestTimer from './RestTimer'
import {
  type SessionSetRow,
  type SessionExerciseMeta,
  type ExerciseRecord,
  type SessionSummary,
  exerciseOrder,
  editSetValue,
  toggleSetDone,
  addSetToExercise,
  removeLastSet,
  removeExercise,
  moveExercise,
  addDropSet,
  fillFromPreviousSet,
  toggleWarmup,
  addWarmupSet,
  skipExercise,
  unskipExercise,
  remainingBreakdown,
  formatRemainingHeadline,
  formatRemainingItems,
  formatCollapsedLine,
  exerciseSetCounts,
  restScrollDelta,
  sessionStats,
  setKindOf,
  restSecondsFor,
  bestWorkingSet,
  isPrSet,
  exerciseSessionPr,
  formatRecordLine,
  formatWeightReps,
  formatElapsed,
  addExercise as addExerciseLocal,
} from '@/lib/workout-session'
import exercisesData from '@/data/libraries/exercises.json'
import { suggestExercises, type ExerciseItem } from '@/lib/food-search'

const EXERCISES = exercisesData as unknown as readonly ExerciseItem[]

/** 動作庫查肌群（名稱或別名完全相同才算）；自訂動作回 null（統計會用名稱推） */
function findInLibrary(name: string): ExerciseItem | undefined {
  const n = name.trim()
  return EXERCISES.find(x => x.name_zh === n || (x.aliases ?? []).includes(n))
}
function muscleOfName(name: string): string | null {
  return findInLibrary(name)?.muscle_group ?? null
}

/** 刪除後的「復原」提示（B-f）：6 秒內可回到刪除前 */
const UNDO_MS = 6000

/**
 * 記組畫面 ②（全螢幕）：每個動作一張卡，一組一列「組｜上次｜kg｜次數｜RPE｜✓」。
 * 計時動作（處方是分鐘／秒）一列只有「處方時間＋完成勾」；組號點一下可切熱身組（顯示「熱」）。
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
  /** 各動作 120 天內的「上次最佳／歷史最重／最佳推估 1RM」（卡片小字、PR 標籤用） */
  records: Record<string, ExerciseRecord>
  /** 換動作（父層改 rows＋meta：要用新名稱的上次紀錄重算）；keepDone=false → 已勾的組刪掉 */
  onReplaceExercise: (from: string, to: string, opts?: { keepDone?: boolean; muscle?: string | null }) => void
  /** 臨時加動作（父層用上次紀錄預填）；沒給就用本地 addExercise（不預填） */
  onAddExercise?: (name: string, muscle: string | null) => void
  /** 捨棄本機草稿（已在畫面內確認過） */
  onDiscardDraft?: () => void
  /** 目前有本機草稿（顯示「捨棄草稿」） */
  hasDraft?: boolean
  submitting: boolean
  onClose: () => void
  /** 確認過（全部勾完／略過，或學員按「沒做，直接存」）才呼叫 */
  onFinish: () => void
  /** 存檔成功後的總結；有值就顯示總結畫面 */
  summary?: SessionSummary | null
  /** 總結畫面按「完成」 */
  onSummaryDone?: () => void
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

/** 動作名稱輸入＋動作庫建議（加動作、換動作共用）；仍可自由輸入 */
function ExerciseNameInput({
  value, onChange, ariaLabel, placeholder, listId, autoFocus = false,
}: {
  value: string
  onChange: (v: string) => void
  ariaLabel: string
  placeholder: string
  listId: string
  autoFocus?: boolean
}) {
  const [open, setOpen] = useState(false)
  const suggestions = useMemo(() => {
    if (!open) return []
    const list = suggestExercises(EXERCISES, value)
    // 已經是完整動作名就收起來
    return list.length === 1 && list[0].name_zh === value.trim() ? [] : list
  }, [open, value])
  // B-d：動作庫沒有完全一樣的名字 → 最後一項明講「用你打的名稱」
  const typed = value.trim()
  const showCustom = open && typed.length > 0 && !findInLibrary(typed)
  const listOpen = suggestions.length > 0 || showCustom
  return (
    <>
      <input
        type="text"
        role="combobox"
        value={value}
        onChange={e => { onChange(e.target.value); setOpen(true) }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        placeholder={placeholder}
        aria-label={ariaLabel}
        aria-autocomplete="list"
        aria-expanded={listOpen}
        aria-controls={listId}
        autoComplete="off"
        autoFocus={autoFocus}
        className="flex-1 min-w-0 h-11 px-3 rounded-xl border border-slate-200 bg-white text-[15px] placeholder:text-text-3 focus:outline-none focus:ring-2 focus:ring-primary-500"
      />
      {listOpen && (
        <ul
          id={listId}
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
                onClick={() => { onChange(x.name_zh); setOpen(false) }}
                className="w-full text-left px-3 min-h-[44px] flex items-center justify-between gap-2"
              >
                <span className="text-[15px] text-slate-900 truncate">{x.name_zh}</span>
                {x.equipment_zh && x.equipment_zh !== '—' && <span className="text-xs text-text-3 shrink-0">{x.equipment_zh}</span>}
              </button>
            </li>
          ))}
          {showCustom && (
            <li role="option" aria-selected={false}>
              <button
                type="button"
                onMouseDown={e => e.preventDefault()}
                onClick={() => { onChange(typed); setOpen(false) }}
                className="w-full text-left px-3 min-h-[44px] flex items-center gap-2"
              >
                <span className="text-[15px] text-slate-900 truncate">用「{typed}」</span>
                <span className="text-xs text-text-3 shrink-0">動作庫沒有 · 自訂動作</span>
              </button>
            </li>
          )}
        </ul>
      )}
    </>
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

const fmtKg = (n: number) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10))

/** F8：存檔後的總結 */
function SummaryView({ summary }: { summary: SessionSummary }) {
  const tiles = [
    { l: '時間', v: summary.minutes != null ? String(summary.minutes) : '—', u: summary.minutes != null ? '分鐘' : '' },
    { l: '完成', v: String(summary.doneCount), u: summary.dropDone ? `組 · 遞減 ${summary.dropDone}` : '組' },
    { l: '訓練量', v: summary.tonnage.toLocaleString(), u: 'kg' },
    {
      l: '比上次同類型',
      v: summary.deltaPct == null ? '—' : `${summary.deltaPct > 0 ? '+' : summary.deltaPct < 0 ? '−' : '±'}${Math.abs(summary.deltaPct)}`,
      u: summary.deltaPct == null ? '' : '%',
    },
  ]
  return (
    <div className="px-4 pt-4 space-y-3" aria-label="訓練總結">
      <h2 className="text-[22px] font-extrabold tracking-tight text-slate-900 px-1">存好了</h2>
      <div className="grid grid-cols-2 gap-2.5">
        {tiles.map(t => (
          <div key={t.l} className="bg-white border border-slate-200 rounded-2xl px-3.5 py-3">
            <span className="text-[13px] font-medium text-text-3">{t.l}</span>
            <b className="block text-[22px] font-extrabold tracking-tight tabular-nums text-slate-900">
              {t.v}{t.u && <span className="text-[13px] font-semibold text-text-3"> {t.u}</span>}
            </b>
          </div>
        ))}
      </div>

      {summary.prs.length > 0 && (
        <section aria-label="這次的 PR" className="bg-white border border-slate-200 rounded-2xl p-4">
          <h3 className="text-[15px] font-bold text-slate-900 mb-2">這次的 PR</h3>
          <ul className="space-y-1.5">
            {summary.prs.map(p => (
              <li key={p.name} className="flex items-center gap-2 text-[15px]">
                <span className="bg-primary-600 text-white text-xs font-bold tracking-wider px-1.5 py-0.5 rounded-md shrink-0">PR</span>
                <span className="font-semibold text-slate-900 min-w-0 truncate">{p.name}</span>
                <span className="ml-auto shrink-0 tabular-nums text-slate-600">
                  {formatWeightReps(p.weight, p.reps)}
                  <span className="text-[13px] text-text-3">{p.by === 'e1rm' ? ' · 推估 1RM 新高' : ' · 最重新高'}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {summary.bestSets.length > 0 && (
        <section aria-label="每個動作最佳組" className="bg-white border border-slate-200 rounded-2xl p-4">
          <h3 className="text-[15px] font-bold text-slate-900 mb-2">每個動作最佳組</h3>
          <ul className="divide-y divide-slate-100">
            {summary.bestSets.map(b => (
              <li key={b.name} className="flex items-center gap-2 py-2 text-[15px]">
                <span className="text-slate-900 min-w-0 truncate">{b.name}</span>
                <span className="ml-auto shrink-0 tabular-nums text-slate-600">
                  {b.timed ? `完成 ${b.sets} 組` : `${formatWeightReps(b.weight, b.reps) ?? '—'}`}
                  {!b.timed && <span className="text-[13px] text-text-3"> · {b.sets} 組</span>}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

export default function SessionLogger({
  title, rows, onRowsChange, meta, startedAt, loadState, onRetryLoad, skeleton = [], records, onReplaceExercise,
  onAddExercise, onDiscardDraft, hasDraft = false,
  submitting, onClose, onFinish, summary = null, onSummaryDone,
}: SessionLoggerProps) {
  const isLoading = loadState === 'loading'
  const order = useMemo(() => exerciseOrder(rows), [rows])
  const stats = useMemo(() => sessionStats(rows), [rows])
  // 手動點開的動作；沒點 → 第一個還有「沒勾、沒略過」組的動作
  const [openName, setOpenName] = useState<string | null>(null)
  const firstIncomplete = order.find(n => rows.some(r => r.exercise_name === n && !r.done && !r.skipped)) ?? null
  const activeName = openName && order.includes(openName) ? openName : firstIncomplete
  const [newExercise, setNewExercise] = useState('')
  // 「⋯」選單／換動作輸入
  const [menuFor, setMenuFor] = useState<string | null>(null)
  // 選單往上開：按鈕離底部存檔列太近時（最後一個動作），往下開會被存檔列（z-61）蓋住「略過／刪除」
  const [menuUp, setMenuUp] = useState(false)
  const [replacing, setReplacing] = useState<{ from: string; to: string; keepDone: boolean } | null>(null)
  // B-f：刪除後可復原（保存刪除前的 rows）
  const [undo, setUndo] = useState<{ label: string; rows: SessionSetRow[]; at: number } | null>(null)
  useEffect(() => {
    if (!undo) return
    const t = window.setTimeout(() => setUndo(null), UNDO_MS)
    return () => window.clearTimeout(t)
  }, [undo])
  const withUndo = (label: string, next: SessionSetRow[]) => {
    setUndo({ label, rows, at: Date.now() })
    onRowsChange(next)
  }
  // B-h：捨棄草稿要先確認
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  // F7：還有沒勾的組 → 就地確認
  const [confirmSave, setConfirmSave] = useState(false)
  // N3：標題數字只算正式組（跟頂端「已完成 x / y 組」同一把尺），計時動作另外以「個動作」列
  const remaining = useMemo(() => remainingBreakdown(rows), [rows])
  const remainingCount = remaining.items.length
  const showConfirm = confirmSave && remainingCount > 0

  // 組間休息
  const [rest, setRest] = useState<{ endsAt: number; total: number } | null>(null)
  const finishRest = useCallback(() => setRest(null), [])

  // F3：底部列（倒數條＋完成按鈕）實際高度 → 捲動內容底部留一樣高，不蓋東西
  const scrollRef = useRef<HTMLDivElement>(null)
  const headerRef = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const [barH, setBarH] = useState(96)
  // 底部列每「長高」一次 +1（觸發重捲）；縮回去不加
  const [barGrowSeq, setBarGrowSeq] = useState(0)
  const lastBarH = useRef(0)
  useLayoutEffect(() => {
    const el = barRef.current
    if (!el) return
    // N1：確認卡出現／消失、倒數條出現／縮小 → ResizeObserver 重新量，捲動區底部 padding 跟著改
    const measure = () => {
      const h = Math.ceil(el.getBoundingClientRect().height)
      if (lastBarH.current > 0 && h > lastBarH.current) setBarGrowSeq(n => n + 1)
      lastBarH.current = h
      setBarH(h)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // 開著時鎖住後面頁面捲動
  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [])

  // N1：開始休息、確認卡出現、或底部列長高（padding 已跟著更新）時，
  //     把目前動作卡的「下一組那列＋卡片底部按鈕列」捲到底部列上方；空間夠時標題也留著。
  const restKey = rest?.endsAt ?? null
  useEffect(() => {
    if (restKey == null && !showConfirm) return
    const raf = window.requestAnimationFrame(() => {
      const box = scrollRef.current
      if (!box) return
      const card = box.querySelector<HTMLElement>('[data-active-card="true"]')
      if (!card) return
      const focus = (card.querySelector<HTMLElement>('[data-focus-row="true"]') ?? card).getBoundingClientRect()
      const heading = (card.querySelector<HTMLElement>('h3') ?? card).getBoundingClientRect()
      const cardRect = card.getBoundingClientRect()
      // 直接量底部列現在的上緣（比 state 的 barH 準：確認卡剛出現時 state 可能還沒更新）
      const barTop = barRef.current?.getBoundingClientRect().top ?? window.innerHeight - barH
      const delta = restScrollDelta({
        focusTop: focus.top,
        focusBottom: focus.bottom,
        cardBottom: cardRect.bottom,
        headingTop: heading.top,
        topLimit: (headerRef.current?.getBoundingClientRect().bottom ?? 0) + 8,
        bottomLimit: barTop - 8,
      })
      if (Math.abs(delta) > 1) box.scrollBy?.({ top: delta, behavior: 'smooth' })
    })
    return () => window.cancelAnimationFrame(raf)
    // barGrowSeq：底部列長高（確認卡出現／倒數條出現）才重捲；縮回去不動學員的位置
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restKey, showConfirm, barGrowSeq, activeName])

  const onToggle = (row: SessionSetRow) => {
    const next = toggleSetDone(rows, row.id)
    onRowsChange(next)
    if (!row.done) {
      // F2：計時動作不休息；熱身組／暖身動作／技術練習 60 秒；主項 180、輔助 120
      const secs = restSecondsFor(row, meta[row.exercise_name])
      if (secs != null) setRest({ endsAt: Date.now() + secs * 1000, total: secs })
      // 這個動作做完了 → 回到「自動跟著下一個動作」
      const exDone = next.filter(r => r.exercise_name === row.exercise_name && !r.skipped).every(r => r.done)
      if (exDone) setOpenName(null)
    }
  }

  // 跟總結「這次的 PR」同一個判斷
  const hasPr = (name: string) => exerciseSessionPr(rows, name, records[name]) != null

  // 打開「⋯」選單：量按鈕到存檔列上緣的距離，不夠放整個選單（5 項 × 44px ≈ 230px）就往上開
  const MENU_H = 236
  const toggleMenu = (name: string, isOpen: boolean, trigger: HTMLElement) => {
    if (isOpen) { setMenuFor(null); return }
    const r = trigger.getBoundingClientRect()
    const barTop = barRef.current?.getBoundingClientRect().top ?? window.innerHeight - barH
    const headerBottom = headerRef.current?.getBoundingClientRect().bottom ?? 0
    const below = barTop - r.bottom
    const above = r.top - headerBottom
    setMenuUp(below < MENU_H && above > below)
    setMenuFor(name)
  }

  // 「⋯」選單（展開卡與收起的未完成卡共用）
  const renderExerciseMenu = (name: string, doneLive: number, posClass: string) => {
    const idx = order.indexOf(name)
    const itemCls = 'w-full text-left px-3.5 min-h-[44px] text-[15px] text-slate-900 disabled:text-text-3'
    return (
    <>
      <button type="button" aria-label="關閉選單" className="fixed inset-0 z-10 cursor-default" onClick={() => setMenuFor(null)} />
      <div role="menu" aria-label={`${name} 選單`} className={`absolute ${posClass} z-20 w-44 bg-white border border-slate-200 rounded-xl shadow-[0_8px_24px_rgba(14,26,34,0.14)] py-1`}>
        {/* B-a：換順序，已記的組跟著動作走 */}
        <button type="button" role="menuitem" disabled={idx <= 0} onClick={() => { setMenuFor(null); onRowsChange(moveExercise(rows, name, -1)) }} className={itemCls}>
          往上移
        </button>
        <button type="button" role="menuitem" disabled={idx < 0 || idx >= order.length - 1} onClick={() => { setMenuFor(null); onRowsChange(moveExercise(rows, name, 1)) }} className={itemCls}>
          往下移
        </button>
        <button
          type="button"
          role="menuitem"
          // 換動作要輸入框 → 展開那張卡
          onClick={() => { setMenuFor(null); setOpenName(name); setReplacing({ from: name, to: '', keepDone: true }) }}
          className="w-full text-left px-3.5 min-h-[44px] text-[15px] text-slate-900"
        >
          換動作
        </button>
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            setMenuFor(null)
            onRowsChange(skipExercise(rows, name))
            if (activeName === name) setOpenName(null)
          }}
          className="w-full text-left px-3.5 min-h-[44px] text-[15px] text-slate-900"
        >
          略過{doneLive > 0 ? '剩下的組' : '這個動作'}
        </button>
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            setMenuFor(null)
            withUndo(`已刪除「${name}」`, removeExercise(rows, name))
            if (activeName === name) setOpenName(null)
          }}
          className="w-full text-left px-3.5 min-h-[44px] text-[15px] text-rose-700"
        >
          刪除這個動作
        </button>
      </div>
    </>
    )
  }

  const progressPct = stats.progressTotal > 0 ? Math.round((stats.progressDone / stats.progressTotal) * 100) : 0
  const canSave = loadState === 'ok' && stats.anyDone && !submitting

  const onFinishClick = () => {
    if (remainingCount > 0) { setConfirmSave(true); return }
    onFinish()
  }

  const submitReplace = () => {
    if (!replacing) return
    const to = replacing.to.trim()
    if (to && to !== replacing.from) {
      // B-c：選「刪掉已記的組」→ 可復原
      if (!replacing.keepDone) setUndo({ label: `已刪除「${replacing.from}」已記的組`, rows, at: Date.now() })
      onReplaceExercise(replacing.from, to, { keepDone: replacing.keepDone, muscle: muscleOfName(to) })
      setOpenName(to)
    }
    setReplacing(null)
  }

  // 掛到 body：避免被折疊區塊的 overflow／transition 裁掉
  if (typeof document === 'undefined') return null
  return createPortal(
    <div ref={scrollRef} role="dialog" aria-modal="true" aria-label={`記錄訓練：${title}`} className="fixed inset-0 z-[60] bg-page overflow-y-auto overscroll-contain">
      <div className="max-w-xl mx-auto" style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: barH + 16 }}>
        {/* 頂列 */}
        {/* z-20：選單打開時的透明遮罩是 z-10，頂列要在它上面，「收起」才不用先點空白處（第七輪 2-2） */}
        <div ref={headerRef} className="sticky top-0 z-20 bg-page">
          <div className="flex items-center justify-between px-4 pt-3 pb-2.5">
            <button type="button" onClick={summary ? onSummaryDone : onClose} className="flex items-center gap-0.5 text-sm font-medium text-primary-600 min-h-[44px] min-w-[56px]">
              <ChevronLeft size={18} aria-hidden="true" />收起
            </button>
            <span className="text-base font-bold text-slate-900 truncate px-2">{title}</span>
            {summary ? <span className="w-14" /> : <ElapsedClock startedAt={startedAt} />}
          </div>
          <div className="h-1 bg-macro-track mx-4 rounded" aria-hidden="true">
            <i className="block h-full bg-primary-600 rounded transition-[width] duration-200" style={{ width: `${summary ? 100 : progressPct}%` }} />
          </div>
        </div>

        {summary ? <SummaryView summary={summary} /> : (<>
        {/* KPI（只算正式組：不含熱身、計時、略過） */}
        <div className="flex gap-2.5 mx-4 mt-3.5 mb-3">
          <div className="flex-1 bg-white border border-slate-200 rounded-2xl px-3.5 py-3">
            <span className="text-[13px] font-medium text-text-3">已完成</span>
            <b className="block text-[22px] font-extrabold tracking-tight tabular-nums text-slate-900">
              {stats.doneCount}<span className="text-[15px] font-semibold text-text-3"> / {stats.total} 組</span>
            </b>
            {(stats.addonTotal > 0 || stats.dropDone > 0) && (
              <span className="text-xs font-medium text-text-3 tabular-nums">
                {[stats.addonTotal > 0 ? `加做 ${stats.addonDone}/${stats.addonTotal}` : null, stats.dropDone > 0 ? `遞減 ${stats.dropDone}` : null].filter(Boolean).join(' · ')}
              </span>
            )}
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
            const live = exRows.filter(r => !r.skipped)
            const skippedN = exRows.length - live.length
            const doneLive = live.filter(r => r.done).length
            const allDone = live.length > 0 && doneLive === live.length
            const m = meta[name]
            const isTimed = exRows.some(r => setKindOf(r) === 'timed')
            const isActive = name === activeName && live.length > 0

            // F4：整個動作都略過了 → 收起來顯示「已略過」，可再恢復
            if (live.length === 0) {
              return (
                <div key={name} className="bg-white border border-slate-200 rounded-2xl px-3.5 py-3 flex items-center gap-2.5 text-text-3">
                  <span className="w-6 h-6 rounded-[7px] bg-page text-xs font-bold flex items-center justify-center shrink-0 tabular-nums" aria-hidden="true">{exIdx + 1}</span>
                  <span className="min-w-0">
                    <span className="block text-[15px] font-semibold text-slate-600 truncate line-through decoration-slate-300">{name}</span>
                    <span className="block text-[13px]">已略過</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => onRowsChange(unskipExercise(rows, name))}
                    aria-label={`恢復 ${name}`}
                    className="ml-auto shrink-0 h-9 px-3 rounded-[10px] bg-page text-sm font-semibold text-primary-600"
                  >
                    恢復
                  </button>
                </div>
              )
            }

            if (!isActive) {
              if (allDone) {
                const best = bestWorkingSet(rows, name)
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
                      <span className="block text-[13px] text-text-3 tabular-nums">
                        {formatCollapsedLine(rows, name, { timed: isTimed, best: bestStr })}
                        {hasPr(name) && (
                          <>
                            {' · '}
                            <span className="bg-primary-600 text-white text-[11px] font-bold tracking-wider px-1.5 py-px rounded-md align-[1px]">PR</span>
                          </>
                        )}
                      </span>
                    </span>
                  </button>
                )
              }
              // 沒做完、也沒展開：做過幾組就顯示「正式組 x/y」（熱身不算進去）
              const cnt = exerciseSetCounts(rows, name)
              const partial = isTimed
                ? (doneLive > 0 ? `${doneLive}/${live.length} 組` : null)
                : (cnt.workDone > 0 || cnt.warmupDone > 0 ? `${cnt.workDone}/${cnt.workTotal} 組` : null)
              const collapsedMenuOpen = menuFor === name
              return (
                <div key={name} className="relative bg-white border border-slate-200 rounded-2xl flex items-center text-slate-600">
                  <button
                    type="button"
                    onClick={() => setOpenName(name)}
                    className="flex-1 min-w-0 text-left pl-3.5 pr-1 py-3 flex items-center gap-2.5"
                  >
                    <span className="w-6 h-6 rounded-[7px] bg-primary-50 text-primary-700 text-xs font-bold flex items-center justify-center shrink-0 tabular-nums">{exIdx + 1}</span>
                    <span className="font-semibold text-slate-900 min-w-0 truncate">{name}</span>
                    <span className="ml-auto text-[13px] shrink-0 tabular-nums">
                      {partial ?? (m?.timed || m?.rx || `${isTimed ? live.length : cnt.workTotal} 組`)}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={e => { e.stopPropagation(); toggleMenu(name, collapsedMenuOpen, e.currentTarget) }}
                    aria-label={`${name}：更多（略過／換動作）`}
                    aria-expanded={collapsedMenuOpen}
                    className="w-10 h-10 mr-1.5 shrink-0 rounded-[10px] inline-flex items-center justify-center text-slate-600 active:bg-page"
                  >
                    <MoreHorizontal size={20} aria-hidden="true" />
                  </button>
                  {collapsedMenuOpen && renderExerciseMenu(name, doneLive, menuUp ? 'right-2 bottom-full mb-1' : 'right-2 top-full mt-1')}
                </div>
              )
            }

            const recordLine = isTimed ? null : formatRecordLine(records[name])
            const firstUndoneId = live.find(r => !r.done)?.id
            const menuOpen = menuFor === name
            const isReplacing = replacing?.from === name
            let workNo = 0
            return (
              <section key={name} data-active-card="true" aria-label={name} className="relative bg-white rounded-2xl border-[1.5px] border-primary-600 shadow-[0_4px_18px_rgba(30,74,115,0.10)] px-3.5 pt-4 pb-3">
                <div className="flex justify-between items-start gap-2">
                  <h3 className="text-[19px] font-bold tracking-tight text-slate-900 min-w-0 break-words">
                    {name}
                    {m?.addon && <span className="ml-1.5 align-[3px] text-[11px] font-semibold text-slate-600 bg-page border border-slate-200 rounded-md px-1.5 py-px">加做</span>}
                  </h3>
                  <span className="flex items-center gap-1 shrink-0">
                    <span className="text-[13px] text-text-3 tabular-nums">{exIdx + 1} / {order.length}</span>
                    <button
                      type="button"
                      onClick={e => toggleMenu(name, menuOpen, e.currentTarget)}
                      aria-label={`${name}：更多（略過／換動作）`}
                      aria-expanded={menuOpen}
                      className="w-10 h-10 -my-2 -mr-1.5 rounded-[10px] inline-flex items-center justify-center text-slate-600 active:bg-page"
                    >
                      <MoreHorizontal size={20} aria-hidden="true" />
                    </button>
                  </span>
                </div>
                {menuOpen && renderExerciseMenu(name, doneLive, menuUp ? 'right-3 bottom-[calc(100%-12px)]' : 'right-3 top-12')}
                {(recordLine || m?.replacedFrom) && (
                  <p className="text-[13px] text-text-3 tabular-nums mt-0.5">
                    {[m?.replacedFrom ? `換自 ${m.replacedFrom}` : null, recordLine].filter(Boolean).join(' · ')}
                  </p>
                )}
                {(m?.rx || m?.rpe) && (
                  <p className="text-sm text-slate-600 mt-0.5 mb-2.5">
                    目標 {m?.rx}{m?.rpe ? ` · RPE ${m.rpe}` : ''}
                  </p>
                )}
                {isReplacing && (
                  <form
                    onSubmit={e => { e.preventDefault(); submitReplace() }}
                    className="relative flex gap-2 my-2"
                  >
                    <ExerciseNameInput
                      value={replacing.to}
                      onChange={v => setReplacing(rp => ({ from: name, to: v, keepDone: rp?.keepDone ?? true }))}
                      ariaLabel="換成哪個動作"
                      placeholder="換成…（輸入名稱）"
                      listId="exercise-replace-suggest"
                      autoFocus
                    />
                    <button type="submit" disabled={!replacing.to.trim() || replacing.to.trim() === name} className="h-11 px-3.5 rounded-xl bg-primary-600 text-white text-sm font-semibold disabled:opacity-50">換</button>
                    <button type="button" onClick={() => setReplacing(null)} className="h-11 px-3 rounded-xl bg-page text-sm font-semibold text-slate-600">取消</button>
                  </form>
                )}
                {isReplacing && doneLive > 0 && (
                  // B-c：已經勾了幾組 → 讓學員選保留還是刪掉
                  <fieldset className="mb-2 text-[14px] text-slate-700" aria-label="已記的組怎麼處理">
                    {[
                      { v: true, t: `保留已記的 ${doneLive} 組（記在「${name}」）` },
                      { v: false, t: `刪掉已記的 ${doneLive} 組，全部改記新動作` },
                    ].map(o => (
                      <label key={String(o.v)} className="flex items-center gap-2 min-h-[40px]">
                        <input
                          type="radio"
                          name={`replace-keep-${exIdx}`}
                          checked={replacing.keepDone === o.v}
                          onChange={() => setReplacing(rp => (rp ? { ...rp, keepDone: o.v } : rp))}
                          className="w-4 h-4 accent-primary-600"
                        />
                        <span className="min-w-0 break-words">{o.t}</span>
                      </label>
                    ))}
                  </fieldset>
                )}
                {m?.note && (
                  <div className="bg-page rounded-[10px] px-2.5 py-2 text-[13px] text-slate-600 mb-2.5 whitespace-pre-wrap break-words">
                    <b className="text-primary-700">教練：</b>{m.note}
                  </div>
                )}
                {!m?.note && m?.replacedFrom && m?.replacedNote && (
                  <div className="bg-page rounded-[10px] px-2.5 py-2 text-[13px] text-slate-600 mb-2.5 whitespace-pre-wrap break-words">
                    <b className="text-primary-700">原動作（{m.replacedFrom}）教練備註：</b>{m.replacedNote}
                  </div>
                )}

                {!isTimed && (
                  <button
                    type="button"
                    onClick={() => onRowsChange(addWarmupSet(rows, name))}
                    className="text-[13px] font-semibold text-primary-600 min-h-[32px]"
                  >
                    ＋ 加熱身組
                  </button>
                )}

                <table className="w-full border-separate border-spacing-y-1.5 table-fixed">
                  <thead>
                    {isTimed ? (
                      <tr className="text-xs font-medium text-text-3">
                        <th className="text-left pl-1.5 w-[38px] font-medium">組</th>
                        <th className="font-medium">時間</th>
                        <th className="w-[44px]"><span className="sr-only">完成</span></th>
                      </tr>
                    ) : (
                      <tr className="text-xs font-medium text-text-3">
                        <th className="text-left pl-1.5 w-[38px] font-medium">組</th>
                        <th className="w-[58px] font-medium">上次</th>
                        <th className="font-medium">kg</th>
                        <th className="font-medium">次數</th>
                        <th className="w-[46px] font-medium">RPE</th>
                        <th className="w-[44px]"><span className="sr-only">完成</span></th>
                      </tr>
                    )}
                  </thead>
                  <tbody>
                    {live.map(r => {
                      const kind = setKindOf(r)
                      const isWarm = kind === 'warmup'
                      const isDrop = kind === 'drop'
                      if (!isWarm && !isDrop) workNo += 1
                      const label = isWarm ? '熱身組' : isDrop ? '遞減組' : `第 ${workNo} 組`
                      const tone: 'done' | 'focus' | 'ghost' | 'normal' =
                        r.done ? 'done' : r.id === firstUndoneId ? 'focus' : r.touched ? 'normal' : 'ghost'
                      const cellBg = r.done ? 'bg-ok-bg' : isWarm || isDrop ? 'bg-page' : ''
                      const pr = isPrSet(r, records[name]?.bestE1rm)
                      const doneBtn = (
                        <button
                          type="button"
                          onClick={() => onToggle(r)}
                          aria-pressed={r.done}
                          aria-label={r.done ? `取消${label}完成` : `${label}完成`}
                          className="w-11 h-11 inline-flex items-center justify-center"
                        >
                          <span className={`w-[34px] h-[34px] rounded-[10px] inline-flex items-center justify-center ${r.done ? 'bg-ok text-white' : 'border-2 border-slate-300 bg-white'}`}>
                            {r.done && <Check size={18} strokeWidth={3} aria-hidden="true" />}
                          </span>
                        </button>
                      )
                      return (
                        <tr key={r.id} data-focus-row={r.id === firstUndoneId ? 'true' : undefined}>
                          <td className={`${cellBg} rounded-l-[10px] pl-1 h-12`}>
                            {isTimed ? (
                              <span className="pl-1.5 text-[15px] text-slate-600 tabular-nums">{workNo}</span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => onRowsChange(toggleWarmup(rows, r.id))}
                                aria-label={isWarm ? '熱身組：點一下改回正式組' : isDrop ? '遞減組：點一下改回正式組' : `${label}：點一下改成熱身組`}
                                className={`w-8 h-9 rounded-lg text-[15px] tabular-nums ${isWarm || isDrop ? 'font-bold text-slate-500 bg-slate-200/70' : 'text-slate-600'}`}
                              >
                                {isWarm ? '熱' : isDrop ? '遞' : workNo}
                              </button>
                            )}
                          </td>
                          {isTimed ? (
                            <td className={`${cellBg} text-center text-[15px] font-semibold text-slate-900 tabular-nums`}>
                              {m?.timed ?? '計時'}
                            </td>
                          ) : (<>
                            <td className={`${cellBg} text-center text-[13px] font-medium text-text-3 tabular-nums`}>
                              {pr ? (
                                <span className="bg-primary-600 text-white text-[11px] font-bold tracking-wider px-1.5 py-0.5 rounded-md">PR</span>
                              ) : isWarm || isDrop ? '' : (formatWeightReps(r.prevWeight, r.prevReps) ?? '—')}
                            </td>
                            <td className={`${cellBg} px-[3px]`}>
                              <NumCell value={r.weight} tone={tone} ariaLabel={`${label}重量（公斤）`} onCommit={v => onRowsChange(editSetValue(rows, r.id, 'weight', v))} />
                            </td>
                            <td className={`${cellBg} px-[3px]`}>
                              <NumCell value={r.reps} tone={tone} decimal={false} ariaLabel={`${label}次數`} onCommit={v => onRowsChange(editSetValue(rows, r.id, 'reps', v))} />
                            </td>
                            <td className={`${cellBg} px-[3px]`}>
                              <NumCell value={r.rpe} tone={tone === 'focus' ? 'normal' : tone} ariaLabel={`${label} RPE`} onCommit={v => onRowsChange(editSetValue(rows, r.id, 'rpe', v != null ? Math.min(10, v) : null))} />
                            </td>
                          </>)}
                          <td className={`${cellBg} rounded-r-[10px] text-center`}>{doneBtn}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>

                {skippedN > 0 && (
                  <p className="text-[13px] text-text-3 mt-1">
                    已略過 {skippedN} 組
                    <button type="button" onClick={() => onRowsChange(unskipExercise(rows, name))} className="ml-2 font-semibold text-primary-600 min-h-[32px]">恢復</button>
                  </p>
                )}

                {!isTimed && (
                  <button
                    type="button"
                    onClick={() => onRowsChange(addDropSet(rows, name))}
                    className="text-[13px] font-semibold text-primary-600 min-h-[32px]"
                  >
                    ＋ 遞減組<span className="font-normal text-text-3">（不算組數）</span>
                  </button>
                )}

                <div data-card-actions="true" className="flex gap-2 mt-1.5">
                  <button type="button" onClick={() => onRowsChange(addSetToExercise(rows, name))} className="flex-1 h-11 rounded-[10px] bg-page text-sm font-semibold text-primary-600">＋ 加一組</button>
                  {!isTimed && (
                    <button type="button" onClick={() => onRowsChange(fillFromPreviousSet(rows, name))} className="flex-1 h-11 rounded-[10px] bg-page text-sm font-semibold text-primary-600">照上一組填</button>
                  )}
                  <button
                    type="button"
                    onClick={() => withUndo(`已刪除「${name}」最後一組`, removeLastSet(rows, name))}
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
              onSubmit={e => {
                e.preventDefault()
                const n = newExercise.trim()
                if (!n) return
                // B-e／B-g：父層用上次紀錄預填；已在畫面上的動作就直接打開那張卡
                if (!order.includes(n)) {
                  if (onAddExercise) onAddExercise(n, muscleOfName(n))
                  else onRowsChange(addExerciseLocal(rows, n))
                }
                setOpenName(n)
                setNewExercise('')
              }}
              className="relative flex gap-2 pt-1"
            >
              <ExerciseNameInput
                value={newExercise}
                onChange={setNewExercise}
                ariaLabel="新增動作名稱"
                placeholder="加動作（輸入名稱）"
                listId="exercise-suggest"
              />
              <button type="submit" disabled={!newExercise.trim()} className="h-11 px-4 rounded-xl bg-white border border-slate-200 text-sm font-semibold text-primary-600 disabled:opacity-50">加入</button>
            </form>
          )}

          {/* B-h：本機草稿可以捨棄（就地確認；已存進 DB 的組不受影響） */}
          {loadState === 'ok' && hasDraft && onDiscardDraft && (
            <div className="pt-2 pb-1 text-center">
              {confirmDiscard ? (
                <div role="alertdialog" aria-label="捨棄草稿" className="bg-white border border-slate-200 rounded-2xl p-3.5 text-left">
                  <p className="text-[15px] font-semibold text-slate-900">捨棄這次還沒存的紀錄？</p>
                  <p className="text-[13px] text-slate-600 mt-0.5">只清掉這台手機上的草稿；之前已存檔的組不會刪。</p>
                  <div className="flex gap-2 mt-3">
                    <button type="button" onClick={() => setConfirmDiscard(false)} className="flex-1 h-11 rounded-xl bg-page text-sm font-semibold text-slate-700">不要</button>
                    <button type="button" onClick={() => { setConfirmDiscard(false); setUndo(null); onDiscardDraft() }} className="flex-1 h-11 rounded-xl bg-rose-600 text-white text-sm font-semibold">捨棄草稿</button>
                  </div>
                </div>
              ) : (
                <button type="button" onClick={() => setConfirmDiscard(true)} className="text-[13px] font-medium text-text-3 min-h-[44px] px-2">
                  捨棄草稿
                </button>
              )}
            </div>
          )}
        </div>
        </>)}
      </div>

      {/* 底部：組間休息＋完成存檔（固定）；高度量出來給上面留白 */}
      <div ref={barRef} className="fixed left-0 right-0 bottom-0 z-[61] pointer-events-none">
        {!summary && undo && (
          <div className="max-w-xl mx-auto px-3 mb-2 pointer-events-auto">
            <div role="status" className="flex items-center gap-2 bg-ink-900 text-on-ink rounded-xl pl-3.5 pr-1.5 py-1.5 text-sm">
              <span className="min-w-0 truncate">{undo.label}</span>
              <button
                type="button"
                onClick={() => { onRowsChange(undo.rows); setUndo(null) }}
                className="ml-auto shrink-0 h-10 px-3 rounded-lg font-semibold text-on-ink-accent"
              >
                復原
              </button>
            </div>
          </div>
        )}
        {!summary && (
          <div className="max-w-xl mx-auto px-3 pointer-events-auto">
            <RestTimer
              endsAt={rest?.endsAt ?? null}
              totalSeconds={rest?.total ?? 0}
              onAdjust={d => setRest(r => (r ? { endsAt: Math.max(Date.now(), r.endsAt + d * 1000), total: Math.max(15, r.total + d) } : r))}
              onSkip={finishRest}
              onFinish={finishRest}
              // N1：確認卡出現時縮成一行小條，不跟確認卡疊在一起
              compact={showConfirm}
              className="mb-2"
            />
          </div>
        )}
        <div className="pointer-events-auto bg-page px-4 pt-2 border-t border-slate-200/70" style={{ paddingBottom: 'calc(env(safe-area-inset-bottom) + 12px)' }}>
          <div className="max-w-xl mx-auto">
            {summary ? (
              <button
                type="button"
                onClick={onSummaryDone}
                className="w-full h-[52px] rounded-xl bg-primary-600 text-white text-base font-semibold"
              >
                完成
              </button>
            ) : showConfirm ? (
              // F7：就地確認（不用 window.confirm）
              <div role="alertdialog" aria-label="還有組沒勾" className="bg-white border border-slate-200 rounded-2xl p-3.5">
                <p className="text-[15px] font-semibold text-slate-900">{formatRemainingHeadline(remaining)}</p>
                <p className="text-[13px] text-slate-600 mt-0.5 break-words">
                  {formatRemainingItems(remaining)}
                </p>
                <div className="flex gap-2 mt-3">
                  <button
                    type="button"
                    onClick={() => setConfirmSave(false)}
                    className="flex-1 h-11 rounded-xl bg-page text-sm font-semibold text-slate-700"
                  >
                    回去繼續
                  </button>
                  <button
                    type="button"
                    onClick={() => { setConfirmSave(false); onFinish() }}
                    disabled={!canSave}
                    className="flex-1 h-11 rounded-xl bg-primary-600 text-white text-sm font-semibold disabled:opacity-50"
                  >
                    沒做，直接存
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={onFinishClick}
                disabled={!canSave}
                className="w-full h-[52px] rounded-xl bg-primary-600 text-white text-base font-semibold disabled:opacity-50"
              >
                {submitting ? '存檔中…' : !stats.anyDone ? '勾完至少一組才能存' : '完成訓練 · 存檔'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}
