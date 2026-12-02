'use client'

import { useState, useMemo, useEffect, useRef } from 'react'
import { Check, ChevronRight } from 'lucide-react'
import type { TrainingPlan, TrainingPlanExercise } from '@/hooks/useClientData'
import { getCycleState, applyDeloadToDay, getTaipeiDayOfWeek, getTaipeiDayOfWeekOf, getTaipeiDateStr } from '@/lib/periodization'
import { formatTaiwanMonthDayWeekday } from '@/lib/date-utils'
import { labelToTrainingType, splitDisplayLabel, mainLiftOfPlanDay, alternatePlanDayFor, planDayLabelParts, isWeightliftingLabel } from '@/lib/training-split'
import {
  planSetTotals,
  isAddonExercise,
  formatWeightReps,
  formatPrescription,
  estimateSessionMinutes,
} from '@/lib/workout-session'
import { useSessionDraftCount } from './workout/useSessionDraftCount'
import { workingSetsOnly } from '@/lib/training-set-kind'
import { studentFacingNote } from '@/lib/coach-note-filter'

interface TodayWorkoutProps {
  trainingPlan: TrainingPlan
  todayTrainingType?: string | null  // 今天實際記錄的訓練類型（有記錄時覆蓋課表）
  /** 這天（selectedDate）已有訓練紀錄 */
  todayLogged?: boolean
  /** 這天紀錄的組數（training_logs.sets，可能沒填） */
  todayLoggedSets?: number | null
  onOverrideTypeChange?: (type: string | null) => void  // 手動切分化時通知父層同步記錄表單
  // 目前顯示的是課表裡哪一天（dayOfWeek）。同一個分化可能有兩天（拉A/拉B），
  // 只傳 type 沒辦法讓下方記錄表單分辨，所以要一起傳 dayOfWeek。
  onSelectedDayChange?: (dayOfWeek: number | null) => void
  /** 學員碼（route 上的 clientId）。有給才去讀「上次 W×R」與準備度（都是 GET，只讀） */
  clientId?: string
  /** 目前看的日期（YYYY-MM-DD），「上次」以這天之前為準 */
  date?: string
  /** 按「開始訓練」：父層打開記組畫面 */
  onStartSession?: () => void
}

const DAY_LABELS: Record<number, string> = {
  1: '週一', 2: '週二', 3: '週三', 4: '週四', 5: '週五', 6: '週六', 7: '週日',
}

// 「同一分化排兩天要補星期」的比對 key。
// 舉重日顯示的是教練取的名字（「D3 舉重日」），不是「全身」→ 用名字比，不跟真的全身日算成重複。
const dupKeyOf = (label?: string | null) =>
  isWeightliftingLabel(label) ? `wl:${planDayLabelParts(label).name}` : labelToTrainingType(label) || label || ''

type LastByExercise = Record<string, { weight: number | null; reps: number | null; date: string }>
type Readiness = {
  recommendedIntensity: 'high' | 'moderate' | 'low' | 'rest'
  recoveryScore: number | null
  modeRecommendation?: { targetRpeRange?: [number, number] } | null
}

const READINESS_UI: Record<Readiness['recommendedIntensity'], { dot: string; label: string }> = {
  high: { dot: 'bg-ok-dot', label: '狀態良好' },
  moderate: { dot: 'bg-primary-400', label: '狀態一般' },
  low: { dot: 'bg-amber-500', label: '恢復偏差' },
  rest: { dot: 'bg-rose-500', label: '建議休息' },
}

export default function TodayWorkout({
  trainingPlan, todayTrainingType, todayLogged = false, todayLoggedSets = null,
  onOverrideTypeChange, onSelectedDayChange,
  clientId, date, onStartSession,
}: TodayWorkoutProps) {
  // 進行中的記組草稿（localStorage）：有勾過組 → 按鈕改「接著記」
  const draftDoneSets = useSessionDraftCount(clientId, date)
  const [showFullPlan, setShowFullPlan] = useState(false)

  // 真正的今天（只拿來在整週課表標「（今天）」）
  const realToday = useMemo(() => getTaipeiDateStr(), [])
  const realTodayDow = useMemo(() => getTaipeiDayOfWeek(), [])
  // 正在看的那天（date；沒給 = 今天）。預設分化、原定、週期都跟這天走——
  // 學員切到昨天補記時，不能帶今天星期的課表。
  const viewDate = date ?? realToday
  const isViewingToday = viewDate === realToday
  const todayDow = useMemo(() => getTaipeiDayOfWeekOf(viewDate), [viewDate])
  // 手動切換的分化（null = 沿用預設）。點分化 chip 才會設值。
  // 綁在切換當下看的那天：換日期就回預設，不把昨天手動切的分化帶到別天。
  const [override, setOverride] = useState<{ date: string; dow: number } | null>(null)
  const overrideDow = override && override.date === viewDate ? override.dow : null
  const setOverrideDow = (dow: number | null) => setOverride(dow == null ? null : { date: viewDate, dow })
  // 文案：看今天時完全照舊；看別天改「當天／這天」
  const dayWord = isViewingToday ? '今天' : '當天'
  const cardTitle = isViewingToday ? '今天的課表' : `${formatTaiwanMonthDayWeekday(viewDate)}的課表`
  // 週期狀態（沒 mesocycle = null，UI 完全不出現，現狀不變）
  const cycle = useMemo(() => getCycleState(trainingPlan, viewDate), [trainingPlan, viewDate])

  // 課表裡有排的訓練日（休息日不在 days 裡），依星期排序當作可切換的分化清單
  const trainingDays = useMemo(
    () => [...trainingPlan.days].sort((a, b) => a.dayOfWeek - b.dayOfWeek),
    [trainingPlan]
  )

  // 今天實際記錄的類型 → 對應到課表裡哪一天的分化（例：記錄 pull → Pull Day）
  const recordedDow = useMemo(() => {
    if (!todayTrainingType || todayTrainingType === 'rest') return null
    // 同一個類型可能排兩天（例：拉A 背厚度 / 拉B 背寬度）。
    // 今天星期原本就排這個類型 → 直接用今天，不要退回去抓排在最前面的那一天。
    const todayDay = trainingDays.find(d => d.dayOfWeek === todayDow)
    if (todayDay && labelToTrainingType(todayDay.label) === todayTrainingType) return todayDow
    const match = trainingDays.find(d => labelToTrainingType(d.label) === todayTrainingType)
    return match?.dayOfWeek ?? null
  }, [todayTrainingType, trainingDays, todayDow])

  const hasScheduledToday = trainingDays.some(d => d.dayOfWeek === todayDow)

  // 同一個分化排兩天時（拉A / 拉B），只顯示「拉」分不出切到哪一天 → 有重複的類型才補星期。
  const duplicatedTypes = useMemo(() => {
    const count: Record<string, number> = {}
    for (const d of trainingDays) {
      const key = dupKeyOf(d.label)
      count[key] = (count[key] || 0) + 1
    }
    return new Set(Object.keys(count).filter(k => count[k] > 1))
  }, [trainingDays])

  const dayLabelOf = (
    day: { label?: string; dayOfWeek: number } | null | undefined,
    withEmoji = false,
    opts: { noWeekday?: boolean } = {}
  ) => {
    if (!day) return ''
    const base = splitDisplayLabel(day.label, withEmoji)
    if (opts.noWeekday) return base
    return duplicatedTypes.has(dupKeyOf(day.label)) ? `${base}·${DAY_LABELS[day.dayOfWeek] ?? ''}` : base
  }

  // 軟排程：今天原定休息，但教練在某堂課 label 註明「週三或週四」→ 今天也帶那堂課。
  // 只換顯示的課，碳水仍是休息日（學員真的記了重訓才換，見 StudentDashboard isTrainingDayResolved）。
  const altDay = useMemo(() => alternatePlanDayFor(trainingPlan, todayDow), [trainingPlan, todayDow])

  // 預設選哪個分化：①已記錄 → 記錄對應的分化 ②今天星期排定的分化 ③教練註明今天也可以練的那堂
  const defaultDow = recordedDow ?? (hasScheduledToday ? todayDow : altDay?.dayOfWeek ?? null)
  // 實際顯示的分化：手動切換優先
  const effectiveDow = overrideDow ?? defaultDow

  const todayPlan = useMemo(() => {
    const raw = effectiveDow != null
      ? trainingDays.find(d => d.dayOfWeek === effectiveDow) ?? null
      : null
    // 減量週：只換算主項顯示（RPE 上限 6、組數 -2 下限 2），附屬照舊
    if (raw && cycle?.isDeloadWeek) return applyDeloadToDay(raw)
    return raw
  }, [trainingDays, effectiveDow, cycle])

  // 今天已記錄為「休息」且沒手動切分化 → 顯示休息
  const isActualRest = todayTrainingType === 'rest' && overrideDow == null

  // 選中的分化 chip 捲進橫向列可見範圍（2026-12-02 驗收 390 寬：今天那堂「D3 舉重日」排在第 3 顆，
  // 一進來被切在右邊只露一半）。只捲 chip 列本身的 scrollLeft，不動整頁。
  const chipRowRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const row = chipRowRef.current
    if (!row) return
    const el = row.querySelector<HTMLElement>('button[aria-pressed="true"]')
    if (!el) return
    const rowRect = row.getBoundingClientRect()
    const elRect = el.getBoundingClientRect()
    if (elRect.left >= rowRect.left && elRect.right <= rowRect.right) return
    row.scrollLeft = Math.max(0, row.scrollLeft + (elRect.left - rowRect.left) - (rowRect.width - elRect.width) / 2)
  }, [effectiveDow, trainingDays.length])
  const showPlan = !!todayPlan && !isActualRest
  // 這天已記過訓練（不是休息）→ 主卡標「今天已記錄 ✓」、按鈕改「查看／補記」
  const hasLoggedSession = todayLogged && !!todayTrainingType && todayTrainingType !== 'rest'

  // 正在顯示的就是軟排程那堂（不算「換練」）
  const isSoftScheduled = !!altDay && effectiveDow === altDay.dayOfWeek
  // 顯示的分化 ≠ 今天星期原定 → 提示（不管是自動跟記錄還是手動切）
  const isSwitched = effectiveDow != null && effectiveDow !== todayDow && !isSoftScheduled
  const scheduledDay = trainingDays.find(d => d.dayOfWeek === todayDow)
  const scheduledLabel = scheduledDay ? dayLabelOf(scheduledDay) : '休息'
  const defaultDay = defaultDow != null ? trainingDays.find(d => d.dayOfWeek === defaultDow) : null
  const defaultLabel = defaultDay ? dayLabelOf(defaultDay) : '休息'

  // 手動切分化 → 通知父層把下方記錄的訓練類型也預選好（沒切=null，父層沿用預設）
  // 軟排程那堂也要通知：否則記錄表單沿用課表的「休息」，按「開始訓練」記完會存成休息。
  // （只影響表單預選；macros 看的是 todayPlanType／實際紀錄，不受這裡影響）
  const softDow = recordedDow == null && overrideDow == null && altDay ? altDay.dayOfWeek : null
  useEffect(() => {
    if (!onOverrideTypeChange) return
    const dow = overrideDow ?? softDow
    const day = dow != null ? trainingDays.find(d => d.dayOfWeek === dow) : null
    onOverrideTypeChange(day ? labelToTrainingType(day.label) : null)
  }, [overrideDow, softDow, trainingDays, onOverrideTypeChange])

  // 一併把「目前是課表哪一天」告訴父層——拉A / 拉B 同類型，靠 dayOfWeek 才分得出來
  useEffect(() => {
    onSelectedDayChange?.(effectiveDow)
  }, [effectiveDow, onSelectedDayChange])

  // ── 只讀資料：每個動作「上次」、上次同類型總量、準備度（全部 GET） ──
  const planType = todayPlan ? labelToTrainingType(todayPlan.label) : null
  const [lastByExercise, setLastByExercise] = useState<LastByExercise>({})
  const [lastSameType, setLastSameType] = useState<{ date: string; tonnage: number } | null>(null)
  useEffect(() => {
    if (!clientId || !date) return
    const controller = new AbortController()
    const params = new URLSearchParams({ clientId, date })
    if (planType) params.set('trainingType', planType)
    fetch(`/api/training-sets?${params}`, { signal: controller.signal })
      .then(r => (r.ok ? r.json() : null))
      .then(json => {
        if (!json?.data) return
        setLastByExercise(json.data.lastByExercise || {})
        const prev = json.data.lastSameType
        if (prev?.date && Array.isArray(prev.sets)) {
          // 熱身組／計時動作不算總量
          const tonnage = workingSetsOnly(prev.sets as Array<{ weight?: number | null; reps?: number | null; note?: string | null }>).reduce(
            (sum: number, s) => sum + (Number(s.weight) || 0) * (Number(s.reps) || 0),
            0
          )
          setLastSameType({ date: prev.date, tonnage })
        } else {
          setLastSameType(null)
        }
      })
      .catch(() => { /* 靜默：拿不到就不顯示「上次」 */ })
    return () => controller.abort()
  }, [clientId, date, planType])

  const [readiness, setReadiness] = useState<Readiness | null>(null)
  useEffect(() => {
    if (!clientId) return
    const controller = new AbortController()
    fetch(`/api/training-readiness?clientId=${encodeURIComponent(clientId)}`, { signal: controller.signal })
      .then(r => (r.ok ? r.json() : null))
      .then(json => { if (json) setReadiness(json) })
      .catch(() => { /* 靜默 */ })
    return () => controller.abort()
  }, [clientId])

  const exercises = (todayPlan?.exercises ?? []) as Array<TrainingPlanExercise & {
    deloadAdjusted?: boolean
    originalSets?: string
    originalRpe?: string
  }>
  // 組數跟記組畫面「0 / N 組」同一把尺（計時動作不算組）；預估時間仍含計時動作
  // 動作數也排除計時暖身與加做（2026-12-02 走查：「8 動作／21 組」同卡兩種口徑）
  const { workSets: totalSets, allSets, mainExercises, addonExercises, addonSets } = planSetTotals(exercises)
  const minutes = estimateSessionMinutes(allSets)
  const mainLift = mainLiftOfPlanDay(todayPlan)
  const readinessUi = readiness?.recommendedIntensity ? READINESS_UI[readiness.recommendedIntensity] : null
  const rpeRange = readiness?.modeRecommendation?.targetRpeRange
  const daysSinceLast = (() => {
    if (!lastSameType?.date || !date) return null
    const a = new Date(lastSameType.date + 'T12:00:00').getTime()
    const b = new Date(date + 'T12:00:00').getTime()
    return Math.round((b - a) / 86400000)
  })()

  return (
    <div className="mb-3">
      {/* ── 墨色主卡：今天的課表 ── */}
      <section aria-label={cardTitle} className="bg-ink-900 text-on-ink rounded-[20px] p-5">
        <div className="flex justify-between gap-3 text-[13px] text-on-ink-muted">
          <span>{isSwitched && showPlan ? '換練的課表' : cardTitle}</span>
          {cycle && !cycle.ended && (
            <span className="text-right tabular-nums">
              第 {cycle.week} 週 / {cycle.totalWeeks}{cycle.blockLabel ? ` · ${cycle.blockLabel}` : ''}
            </span>
          )}
          {cycle?.ended && <span className="text-right">週期已結束，等教練排下一塊</span>}
          {!cycle && <span>{DAY_LABELS[todayDow]}</span>}
        </div>

        <h2 className="text-[30px] font-extrabold tracking-[-0.04em] leading-tight mt-1.5 mb-0.5 text-on-ink">
          {/* 軟排程那堂不補星期：週三標題寫「D3 舉重日·週四」會讓人以為日期錯了；副標已講「今天或週四都可以練」 */}
          {isActualRest ? `${dayWord}休息` : showPlan ? dayLabelOf(todayPlan, false, { noWeekday: isSoftScheduled }) : `${dayWord}是休息日`}
        </h2>
        <p className="text-sm text-on-ink-muted">
          {isActualRest
            ? `原定：${scheduledLabel}。想練的話，下面點一個分化。`
            : showPlan
            ? (isSwitched
              ? `${dayWord}原定：${scheduledLabel}。`
              : isSoftScheduled
              ? `教練註明${dayWord}或${DAY_LABELS[altDay!.dayOfWeek]}都可以練。`
              : `教練排的。${dayWord}想換，下面點一下就好。`)
            : `${dayWord}原定休息。想練別的？點下面的分化就會跳出對應動作。`}
        </p>

        {showPlan && cycle?.isDeloadWeek && (
          <p className="mt-2 text-[13px] text-on-ink-accent">
            本週減量週：主項已自動換算（RPE 上限 6、組數 −2），附屬照舊。
          </p>
        )}

        {showPlan && (
          <>
            <div className="flex mt-[18px] mb-4 border-y border-ink-600">
              {[
                { v: String(mainExercises || '—'), l: '動作' },
                { v: String(totalSets || '—'), l: '組' },
                { v: minutes ? `~${minutes}` : '—', l: '分鐘' },
              ].map((s, i) => (
                <div key={s.l} className={`flex-1 py-3 ${i > 0 ? 'border-l border-ink-600 pl-3.5' : ''}`}>
                  <b className="block text-2xl font-extrabold tracking-tight tabular-nums">{s.v}</b>
                  <span className="text-xs text-on-ink-muted">{s.l}</span>
                </div>
              ))}
            </div>
            {addonExercises > 0 && (
              <p className="-mt-2 mb-4 text-[13px] text-on-ink-muted tabular-nums">
                另有加做 {addonExercises} 個（{addonSets} 組），不算在上面
              </p>
            )}

            {readinessUi && (
              <div className="flex items-center gap-2 text-sm mb-4">
                <span className={`inline-block w-2 h-2 rounded-full ${readinessUi.dot}`} aria-hidden="true" />
                <span>準備度：{readinessUi.label}</span>
                {rpeRange && (
                  <span className="ml-auto text-[13px] text-on-ink-accent border border-ink-600 rounded-full px-2.5 py-0.5 tabular-nums">
                    主項 RPE {rpeRange[0]}–{rpeRange[1]}
                  </span>
                )}
              </div>
            )}

            {onStartSession && hasLoggedSession && draftDoneSets === 0 && (
              <p className="flex items-center gap-1.5 text-sm font-semibold mb-2.5" role="status">
                <Check size={16} strokeWidth={3} aria-hidden="true" />
                {isViewingToday ? '今天' : '這天'}已記錄{todayLoggedSets && todayLoggedSets > 0 ? ` · ${todayLoggedSets} 組` : ''}
              </p>
            )}
            {onStartSession && (
              <button
                type="button"
                onClick={onStartSession}
                className="w-full h-[54px] rounded-[14px] bg-white text-primary-700 font-bold text-[17px] flex items-center justify-center gap-1.5 active:bg-primary-50"
              >
                {draftDoneSets > 0
                  ? `接著記（已完成 ${draftDoneSets} 組）`
                  : hasLoggedSession ? '查看／補記這一場' : '開始訓練'}
                <ChevronRight size={20} aria-hidden="true" />
              </button>
            )}
          </>
        )}
      </section>

      {/* ── 分化切換 chip ── */}
      {trainingDays.length > 0 && (
        <div className="mt-4">
          <div ref={chipRowRef} data-testid="split-chip-row" className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1">
            {trainingDays.map(d => {
              const active = d.dayOfWeek === effectiveDow && !isActualRest
              const isScheduled = d.dayOfWeek === todayDow || d.dayOfWeek === altDay?.dayOfWeek
              // 括號裡的補充（「南屯：週三或週四」）放第二行，不跟名字擠一行被切掉
              const hint = planDayLabelParts(d.label).hint
              return (
                <button
                  key={d.dayOfWeek}
                  type="button"
                  onClick={() => setOverrideDow(d.dayOfWeek)}
                  aria-pressed={active}
                  className={`shrink-0 min-h-8 max-w-[16rem] px-3 flex flex-col justify-center text-[13px] font-medium border transition-colors ${
                    hint ? 'py-1 rounded-2xl text-left leading-tight' : 'rounded-full whitespace-nowrap'
                  } ${
                    active
                      ? 'bg-primary-600 border-primary-600 text-white'
                      : 'bg-white border-slate-200 text-slate-600'
                  }`}
                >
                  <span className="block whitespace-nowrap">
                    {dayLabelOf(d, false, { noWeekday: d.dayOfWeek === altDay?.dayOfWeek })}{isScheduled ? ` · ${dayWord}` : ''}
                  </span>
                  {hint && (
                    <span className={`block text-[12px] font-normal break-words ${active ? 'text-white/80' : 'text-text-3'}`}>{hint}</span>
                  )}
                </button>
              )
            })}
            {/* 尾端留 56px：滑到底時最後一顆 chip 不會躲在右下 AI 顧問鈕底下（375 寬走查 #1） */}
            <span aria-hidden="true" data-testid="split-chip-tail" className="shrink-0 w-14" />
          </div>
          {overrideDow != null && overrideDow !== defaultDow && (
            <button
              type="button"
              onClick={() => setOverrideDow(null)}
              className="mt-1 min-h-[32px] text-[13px] text-primary-600"
            >
              回預設（{defaultLabel}）
            </button>
          )}
        </div>
      )}

      {/* ── 今天（這天）要做的 ── */}
      <div className="flex justify-between items-baseline mt-[22px] mb-2.5 mx-1">
        <h3 className="text-[17px] font-bold text-slate-900">{showPlan ? (isViewingToday ? '今天要做的' : '這天要做的') : '週課表'}</h3>
        <button
          type="button"
          onClick={() => setShowFullPlan(v => !v)}
          aria-expanded={showFullPlan}
          className="text-sm font-medium text-primary-600 min-h-[32px]"
        >
          {showFullPlan ? '收起整週課表' : '整週課表 ›'}
        </button>
      </div>

      {/* 右邊留 pr-14（56px）：右下角 AI 顧問浮動鈕（right 16px、寬 48px）會壓在卡片右緣，
          「上次 BW×5」跟組數就是被它蓋住（2026-12-02 走查）。同 HomeMealEntry 的做法。 */}
      {showPlan && (
        <div data-testid="today-exercise-list" className="bg-white border border-slate-200 rounded-2xl pl-4 pr-14 py-3.5">
          {exercises.map((ex, i) => {
            const isMain = ex.name === mainLift
            const last = lastByExercise[ex.name]
            const lastStr = last ? formatWeightReps(last.weight, last.reps) : null
            // 學員端不顯示教練內部備註（「Howard…」「待確認」「暫掛」），教練端照舊看完整版
            const shownNote = studentFacingNote(ex.note)
            const isAddon = isAddonExercise(ex)
            return (
              <div key={i} className={`flex gap-3 py-3.5 first:pt-0.5 last:pb-0.5 ${i < exercises.length - 1 ? 'border-b border-slate-100' : ''}`}>
                <span
                  className={`w-7 h-7 rounded-lg flex items-center justify-center text-[13px] font-bold shrink-0 tabular-nums ${
                    isMain ? 'bg-primary-600 text-white' : 'bg-primary-50 text-primary-700'
                  }`}
                  aria-label={isMain ? `第 ${i + 1} 個動作（主項）` : `第 ${i + 1} 個動作`}
                >
                  {i + 1}
                </span>
                <div className="flex-1 min-w-0">
                  <div className="flex justify-between gap-2">
                    <span className="text-base font-semibold text-slate-900 break-words min-w-0">
                      {ex.name}
                      {isAddon && (
                        <span className="ml-1.5 align-[2px] text-[11px] font-semibold text-slate-600 bg-page border border-slate-200 rounded-md px-1.5 py-px whitespace-nowrap">加做</span>
                      )}
                    </span>
                    {lastStr && <span className="shrink-0 text-[13px] font-medium text-text-3 tabular-nums">上次 {lastStr}</span>}
                  </div>
                  <p className="text-sm text-slate-600 mt-0.5">
                    {ex.originalSets && <span className="line-through text-text-3 mr-1">{ex.originalSets}</span>}
                    <b className="font-semibold text-slate-900">{formatPrescription(ex.sets, ex.reps) || '—'}</b>
                    {ex.rpe && (
                      <>
                        {' · '}
                        {ex.originalRpe && <span className="line-through text-text-3 mr-1">RPE {ex.originalRpe}</span>}
                        RPE {ex.rpe}
                      </>
                    )}
                  </p>
                  {/* 教練備註：灰底框、不截字、可換行 */}
                  {shownNote && (
                    <div className="mt-2 bg-page rounded-[10px] px-2.5 py-2 text-[13px] leading-relaxed text-slate-600 whitespace-pre-wrap break-words">
                      <b className="text-primary-700 font-semibold">教練：</b>{shownNote}
                    </div>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* 整週課表 */}
      {showFullPlan && (
        <div className="mt-3 space-y-2">
          {[1, 2, 3, 4, 5, 6, 7].map(dow => {
            const day = trainingPlan.days.find(d => d.dayOfWeek === dow)
            // 「（今天）」永遠標真正的今天；看別天時，被看的那天另標「（這天）」並拿走高亮
            const isToday = dow === realTodayDow
            const isViewed = !isViewingToday && dow === todayDow
            const highlight = dow === todayDow
            // 看的是 7 天前（同星期）→ 兩個都標
            const tag = isToday && isViewed ? '（這天／今天）' : isToday ? '（今天）' : isViewed ? '（這天）' : null
            if (!day) {
              return (
                <div key={dow} className={`rounded-xl px-3 py-2.5 text-[13px] ${highlight ? 'bg-white border border-primary-200' : 'bg-white border border-slate-200'}`}>
                  <span className="text-text-3">
                    {DAY_LABELS[dow]} — 休息日
                    {tag && <span className="ml-1 text-primary-600 font-medium">{tag}</span>}
                  </span>
                </div>
              )
            }
            return (
              <div key={dow} className={`rounded-xl p-3 pr-14 border ${highlight ? 'bg-primary-50 border-primary-200' : 'bg-white border-slate-200'}`}>
                <p className={`text-[13px] font-semibold mb-1.5 ${highlight ? 'text-primary-700' : 'text-slate-700'}`}>
                  {DAY_LABELS[dow]} — {dayLabelOf(day)}
                  {(() => { const h = planDayLabelParts(day.label).hint; return h ? `（${h}）` : '' })()}
                  {tag && <span className="ml-1 text-primary-600">{tag}</span>}
                </p>
                <div className="space-y-0.5">
                  {day.exercises.map((ex, i) => (
                    <div key={i} className="flex items-center gap-2 text-[13px] text-slate-600">
                      <span className="font-medium text-slate-700 min-w-0 flex-1 break-words">
                        {ex.name}{isAddonExercise(ex) && <span className="text-text-3 font-normal">（加做）</span>}
                      </span>
                      <span className="text-text-3 shrink-0 tabular-nums">
                        {formatPrescription(ex.sets, ex.reps)}
                        {ex.rpe ? ` · RPE ${ex.rpe}` : ''}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {showPlan && (
        <p className="mt-3.5 mx-1 text-[13px] text-text-3">
          {daysSinceLast != null && lastSameType && daysSinceLast > 0 && (
            <>上次{splitDisplayLabel(todayPlan?.label)}是 {daysSinceLast} 天前{lastSameType.tonnage > 0 ? ` · 總量 ${Math.round(lastSameType.tonnage).toLocaleString()} kg` : ''}。</>
          )}
          想長期改課表，LINE 跟教練說。
        </p>
      )}
    </div>
  )
}
