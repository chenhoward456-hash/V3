'use client'

import { useState, useEffect, useMemo, useRef } from 'react'
import dynamic from 'next/dynamic'
import { useMeasuredContainer } from '@/hooks/useMeasuredContainer'
import { TRAINING_TYPES, isWeightTraining } from './types'
import { getLocalDateStr } from '@/lib/date-utils'
import { useToast } from '@/components/ui/Toast'
import { getCycleState, applyDeloadToDay } from '@/lib/periodization'
import { DEFAULT_COMPOUND_LIFT, compoundLiftOf, mainLiftOfPlanDay, labelToTrainingType, splitDisplayLabel } from '@/lib/training-split'
import {
  type SessionSetRow,
  type SessionExerciseMeta,
  type ExerciseRecord,
  type SessionSummary,
  rowsForSavedDay,
  savedToPlanNames,
  mergeDraftWithSaved,
  reconcileLoadedIds,
  savedSetIds,
  rowsFromPlan,
  rowsFromLastSession,
  sessionRowsToPayload,
  sessionStats,
  exerciseRecords,
  replaceExercise,
  pickCompoundLift,
  sessionDurationMinutes,
  buildSessionSummary,
  previousSessionTonnage,
  metaForReplacement,
  timedPrescription,
  formatPrescription,
  readSessionDraft,
  writeSessionDraft,
  clearSessionDraft,
  isAddonExercise,
  markAddonRows,
  addExercise,
} from '@/lib/workout-session'
import { studentFacingNote } from '@/lib/coach-note-filter'
import { workingSetsOnly } from '@/lib/training-set-kind'
import SessionLogger from './workout/SessionLogger'
import { useSessionDraftCount } from './workout/useSessionDraftCount'

// RPE 趨勢圖延後載入：recharts 不進 TrainingLog chunk，記組／勾選不必等圖表套件；
// loading 用同高度淡色佔位避免版面跳動
const RpeTrendChart = dynamic(() => import('./charts/RpeTrendChart'), {
  ssr: false,
  loading: () => <div className="h-[200px] w-full rounded-xl bg-slate-50" aria-hidden="true" />,
})

interface ModeReason {
  signal: string
  emoji: string
  description: string
}

interface GeneticCorrection {
  gene: string
  variant: string
  effect: string
  emoji: string
}

interface ModeRecommendation {
  recommendedMode: string
  modeLabel: string
  modeEmoji: string
  modeColor: string
  volumeAdjustment: number
  targetRpeRange: [number, number]
  suggestedSets: string
  clientMessage: string
  suggestions: string[]
  focusAreas: string[]
  reasons: ModeReason[]
  geneticTrainingCorrections: GeneticCorrection[]
  confidence: 'high' | 'medium' | 'low'
  sameSplitWarning?: string | null
}

interface TrainingReadiness {
  recommendedIntensity: 'high' | 'moderate' | 'low' | 'rest'
  recoveryScore: number
  reasons: string[]
  suggestion: string
  modeRecommendation?: ModeRecommendation
}


interface TrainingLogProps {
  todayTraining: any
  trainingLogs: any[]
  wellness: any[]
  clientId: string
  date?: string
  onMutate: () => void
  carbsTrainingDay?: number | null
  carbsRestDay?: number | null
  simpleMode?: boolean
  todayPlanType?: string | null
  overrideType?: string | null  // 上方課表卡手動切分化時同步預選訓練類型
  planDayOfWeek?: number | null  // 上方課表卡目前顯示的是課表哪一天（拉A/拉B 同類型，靠這個分辨）
  trainingPlan?: any
  tier?: string
  /** 上方課表卡按「開始訓練」→ true；打開記組畫面後呼叫 onSessionRequestHandled */
  openSessionRequest?: boolean
  onSessionRequestHandled?: () => void
}

export default function TrainingLog({ todayTraining, trainingLogs, wellness, clientId, date, onMutate, carbsTrainingDay, carbsRestDay, simpleMode, todayPlanType, overrideType, planDayOfWeek, trainingPlan, tier, openSessionRequest = false, onSessionRequestHandled }: TrainingLogProps) {
  const { ref: rpeChartRef, measured: rpeChartMeasured } = useMeasuredContainer()
  const today = date || getLocalDateStr()
  const [submitting, setSubmitting] = useState(false)
  const { showToast } = useToast()
  const [readiness, setReadiness] = useState<TrainingReadiness | null>(null)
  const [showTrainingAdvanced, setShowTrainingAdvanced] = useState(false)
  const [showRestForm, setShowRestForm] = useState(false)
  // 課表週期化：本週是否為排定的減量週（純日曆，沒 mesocycle = false）
  const isPlannedDeloadWeek = useMemo(() => getCycleState(trainingPlan)?.isDeloadWeek ?? false, [trainingPlan])

  // 載入今日訓練準備度
  useEffect(() => {
    const controller = new AbortController()
    async function fetchReadiness() {
      try {
        const res = await fetch(`/api/training-readiness?clientId=${clientId}`, { signal: controller.signal })
        if (res.ok) {
          const data = await res.json()
          setReadiness(data)
        }
      } catch {
        // 靜默失敗（含 AbortError）
      }
    }
    fetchReadiness()
    return () => controller.abort()
  }, [clientId])

  const [form, setForm] = useState({
    training_type: todayTraining?.training_type ?? todayPlanType ?? null as string | null,
    duration: todayTraining?.duration ?? null as number | null,
    sets: todayTraining?.sets ?? null as number | null,
    rpe: todayTraining?.rpe ?? null as number | null,
    compound_weight: todayTraining?.compound_weight ?? null as number | null,
    compound_reps: todayTraining?.compound_reps ?? null as number | null,
    note: todayTraining?.note || ''
  })

  // ===== 記組畫面 ②（一組一列）=====
  // DB training_sets 本來就一組一列；畫面也一組一列，只有「勾了」的組會存。
  const [sessionRows, setSessionRows] = useState<SessionSetRow[]>([])
  const [sessionMeta, setSessionMeta] = useState<Record<string, SessionExerciseMeta>>({})
  const [sessionOpen, setSessionOpen] = useState(false)
  // ok 之前不准存檔：沒讀到今天已存的組就送，畫面上就少了它們（存檔只取代 loadedIds，但學員會以為沒記到）
  const [sessionLoadState, setSessionLoadState] = useState<'idle' | 'loading' | 'ok' | 'error'>('idle')
  // 畫面載入過的 DB 組（training_sets.id）。存檔送 replaceIds＝這些 → 只取代它們；
  // 畫面開著時別處（AI 助理經 MCP）追加的組不在裡面，不會被刪。存檔成功後換成剛寫入的新列 id。
  const [sessionLoadedIds, setSessionLoadedIds] = useState<string[]>([])
  const [sessionStartedAt, setSessionStartedAt] = useState<number | null>(null)
  // 學員動過（勾組／改數字）才寫草稿，避免「只是打開看」也跳「接著記」
  const [sessionDirty, setSessionDirty] = useState(false)
  // 各動作「上次最佳／歷史最重／最佳推估 1RM」（卡片小字、PR 用；近 120 天，只讀）
  const [records, setRecords] = useState<Record<string, ExerciseRecord>>({})
  // 上次同類型那天的逐組（總結／toast 比訓練量用）
  const [lastTypeRows, setLastTypeRows] = useState<Array<{ exercise_name: string; set_number?: number | null; weight?: number | null; reps?: number | null; note?: string | null }>>([])
  // 每個動作自己的上一次（換動作時重算「上次」用）
  const [lastByExercise, setLastByExercise] = useState<Record<string, any>>({})
  // F8：存檔成功後的總結（有值 → 記組畫面顯示總結，按「完成」才關）
  const [sessionSummary, setSessionSummary] = useState<SessionSummary | null>(null)
  // F9：學員自己在表單改過時長 → 用學員的；沒改 → 用記組畫面開著的時間
  const durationEditedRef = useRef(false)
  // F12：有教練課表時，下面的表單收成一行「沒照課表練？快速打卡」
  const [quickFormOpen, setQuickFormOpen] = useState(false)
  const [reloadSeq, setReloadSeq] = useState(0)
  // 目前已載入的組合（類型|課表哪一天|日期|重試次數），換組合才重抓
  const loadKeyRef = useRef('')
  const draftDone = useSessionDraftCount(clientId, today)

  // 課表裡「現在要看的那一天」：上方課表卡有切分化就跟著切，沒切就用今天星期。
  // 用 dayOfWeek 而不是訓練類型——拉A / 拉B 同類型，只看類型會固定抓到排在前面的那天。
  const selectedPlanDay = useMemo(() => {
    if (!trainingPlan?.days?.length) return null
    const now = new Date()
    const taipeiStr = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' })
    const taipeiDate = new Date(taipeiStr + 'T12:00:00')
    const jsDay = taipeiDate.getDay()
    const dow = planDayOfWeek ?? (jsDay === 0 ? 7 : jsDay)
    return trainingPlan.days.find((d: any) => d.dayOfWeek === dow) ?? null
  }, [trainingPlan, planDayOfWeek])

  // 課表那一天（減量週照課表卡同一套換算：主項 RPE 上限 6、組數 −2）
  const sessionPlanDay = useMemo(
    () => (selectedPlanDay && isPlannedDeloadWeek ? applyDeloadToDay(selectedPlanDay) : selectedPlanDay),
    [selectedPlanDay, isPlannedDeloadWeek]
  )

  // 打開記組畫面：載入今天已存的組＋上次同類型＋每個動作的上一次，再疊上草稿
  // 用 key（類型＋課表哪一天＋日期＋重試）擋重複請求，而不是用「載入過就不再載」的旗標。
  // 舊寫法有競態：非同步抓完之後，另一個「重置」effect 會把剛帶進來的清空 → 明細變空的。
  useEffect(() => {
    if (!sessionOpen) return
    // key 要把「課表是哪一天」算進去：課表是非同步來的，第一次跑到這裡時
    // trainingPlan 可能還沒到（selectedPlanDay = null）。不放進 key 的話，
    // 課表到了之後 key 沒變 → 被下面那行擋掉 → 明細永遠空的。
    const key = `${form.training_type ?? ''}|${sessionPlanDay?.dayOfWeek ?? planDayOfWeek ?? ''}|${today}|${reloadSeq}`
    if (loadKeyRef.current === key) return
    loadKeyRef.current = key
    setSessionLoadState('loading')
    const controller = new AbortController()
    const loadSets = async () => {
      try {
        const params = new URLSearchParams({ clientId, date: today })
        if (form.training_type) params.set('trainingType', form.training_type)
        const res = await fetch(`/api/training-sets?${params}`, { signal: controller.signal })
        if (!res.ok) throw new Error('load failed')
        const data = await res.json()
        const saved: any[] = data.data?.sets || []
        const prevRows: any[] = data.data?.lastSameType?.sets || []
        const byExercise: Record<string, any> = data.data?.lastByExercise || {}
        const planExercises: any[] = sessionPlanDay?.exercises || []
        const mainLift = mainLiftOfPlanDay(sessionPlanDay)

        // 每個動作的處方與教練備註
        const meta: Record<string, SessionExerciseMeta> = {}
        for (const ex of planExercises) {
          if (!ex?.name) continue
          meta[ex.name.trim()] = {
            rx: formatPrescription(ex.sets, ex.reps),
            rpe: ex.rpe || null,
            // 學員端不顯示教練內部備註（「Howard…」「待確認」），DB 原文不動
            note: studentFacingNote(ex.note),
            addon: isAddonExercise(ex),
            // 處方是「5分鐘」「呼氣縮15-20秒」→ 計時動作
            timed: timedPrescription(ex.sets, ex.reps),
          }
        }

        // 已存的動作名稱是課表動作的同義詞（例：已存「器械側飛鳥」、課表「器械側平舉」）→ 沿用課表那格的處方／備註
        const aliasOf = savedToPlanNames([...new Set(saved.map(s => String(s.exercise_name ?? '')))], Object.keys(meta))
        for (const [savedName, planName] of Object.entries(aliasOf)) {
          if (!meta[savedName] && meta[planName]) meta[savedName] = meta[planName]
        }

        const draft = readSessionDraft(clientId, today)
        let rows: SessionSetRow[]
        const loadedIds = savedSetIds(saved)
        if (draft && draft.rows.length > 0) {
          // ⓪ 有草稿 → 接著記。草稿之後才進 DB 的組（例：AI 助理追加）接在後面顯示（見 mergeDraftWithSaved）
          rows = mergeDraftWithSaved(draft, saved, prevRows, byExercise).rows
          // 逐動作合併：舊草稿的 meta 沒有 timed 等新欄位，不能整個蓋掉課表算出來的
          for (const [k, v] of Object.entries(draft.meta || {})) meta[k] = { ...meta[k], ...v }
          setSessionStartedAt(draft.startedAt)
          setSessionDirty(true)
        } else if (saved.length > 0) {
          // ① 今天已經存過 → 照存的（全部算已完成）；課表上沒對應已存組的動作接在後面
          //   這天有 AI 助理經 MCP 寫入的組（API 的 mcpSetsToday）→ 預設「已略過」（可恢復）；學員自己存的 → 照常帶出
          // 名稱比對含同義詞（見 rowsForSavedDay／lib/exercise-synonyms.ts）
          rows = rowsForSavedDay(saved, planExercises, mainLift, prevRows, byExercise, { skipRest: data.data?.mcpSetsToday === true })
        } else if (planExercises.length > 0) {
          // ② 課表當骨架（動作與組數照課表），kg／次數先帶上次同位置那組
          rows = rowsFromPlan(planExercises, mainLift, prevRows, byExercise)
        } else {
          // ③ 沒課表才退回「上次同類型」；都沒有就空白，學員自己加動作
          rows = rowsFromLastSession(prevRows)
        }

        // 加做動作（選配／每天都做）：DB 讀回的列不知道是不是加做 → 依課表標
        rows = markAddonRows(rows, new Set(Object.keys(meta).filter(k => meta[k]?.addon)))
        setSessionRows(rows)
        setSessionLoadedIds(loadedIds)
        setSessionMeta(meta)
        setLastTypeRows(prevRows)
        setLastByExercise(byExercise)
        setSessionLoadState('ok')
      } catch (err: any) {
        if (err?.name === 'AbortError') return
        loadKeyRef.current = ''
        setSessionLoadState('error')
      }
    }
    loadSets()
    // 「上次最佳 · 紀錄」與 PR 判斷用：近 120 天逐組（只讀；失敗就不顯示）
    fetch(`/api/training-sets-range?clientId=${encodeURIComponent(clientId)}&days=120`, { signal: controller.signal })
      .then(r => (r.ok ? r.json() : null))
      .then(json => { if (Array.isArray(json?.data)) setRecords(exerciseRecords(json.data, today)) })
      .catch(() => { /* 靜默 */ })
    return () => controller.abort()
  }, [sessionOpen, form.training_type, planDayOfWeek, clientId, today, sessionPlanDay, reloadSeq])

  // 草稿：學員動過才寫（每次勾組／改數字）
  useEffect(() => {
    if (!sessionDirty || sessionLoadState !== 'ok') return
    writeSessionDraft(clientId, {
      v: 1,
      date: today,
      trainingType: form.training_type,
      planDow: sessionPlanDay?.dayOfWeek ?? planDayOfWeek ?? null,
      startedAt: sessionStartedAt ?? Date.now(),
      updatedAt: Date.now(),
      rows: sessionRows,
      meta: sessionMeta,
      loadedIds: sessionLoadedIds,
    })
  }, [sessionRows, sessionDirty, sessionLoadState, clientId, today, form.training_type, sessionPlanDay, planDayOfWeek, sessionStartedAt, sessionMeta, sessionLoadedIds])

  const openSession = () => {
    // 沒選類型時，用課表那一天推（記組存檔要有 training_type）
    if (!form.training_type && selectedPlanDay) {
      const t = labelToTrainingType(selectedPlanDay.label)
      if (t) setForm(prev => ({ ...prev, training_type: t }))
    }
    setShowTrainingAdvanced(true)
    setSessionStartedAt(prev => prev ?? Date.now())
    setSessionOpen(true)
  }

  // 課表卡「開始訓練」→ 打開記組畫面
  useEffect(() => {
    if (!openSessionRequest) return
    openSession()
    onSessionRequestHandled?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openSessionRequest])

  const onSessionRowsChange = (rows: SessionSetRow[]) => {
    setSessionRows(rows)
    setSessionDirty(true)
  }

  // F5：換動作。沒勾的組改新名稱（已勾的保留原名）、用新名稱的上次紀錄重算；處方沿用原本那格
  const onReplaceExercise = (from: string, to: string, opts: { keepDone?: boolean; muscle?: string | null } = {}) => {
    setSessionRows(rows => replaceExercise(rows, from, to, lastTypeRows, lastByExercise, { keepDone: opts.keepDone, muscleOf: () => opts.muscle ?? null }))
    setSessionMeta(m => {
      const src = m[from]
      if (!src || m[to]) return m
      return { ...m, [to]: metaForReplacement(src, from) }
    })
    setSessionDirty(true)
  }

  // B-e／B-g：臨時加動作 → 組數、kg／次數帶這個動作上次的（預填、沒勾），肌群從上次或動作庫帶
  const onAddExercise = (name: string, muscle: string | null) => {
    setSessionRows(rows => addExercise(rows, name, { lastSameTypeSets: lastTypeRows, lastByExercise, muscleOf: () => muscle }))
    setSessionDirty(true)
  }

  // B-h：捨棄草稿（記組畫面裡已經確認過）→ 清本機草稿、重新從 DB 讀
  const onDiscardDraft = () => {
    clearSessionDraft(clientId, today)
    setSessionDirty(false)
    setSessionStartedAt(Date.now())
    loadKeyRef.current = ''
    setReloadSeq(n => n + 1)
  }

  // F8：總結畫面按「完成」→ 關掉；下次打開重新讀 DB（剛存的組才會出現）
  const onSummaryDone = () => {
    setSessionSummary(null)
    setSessionOpen(false)
    setSessionRows([])
    setSessionStartedAt(null)
    loadKeyRef.current = ''
    setSessionLoadState('idle')
  }

  const sessionDoneCount = sessionRows.filter(r => r.done).length

  // 讀取中先畫的骨架：課表那天的動作＋處方（純顯示，不進 rows）
  const sessionSkeleton = useMemo(
    () => ((sessionPlanDay?.exercises || []) as any[])
      .filter(ex => ex?.name?.trim())
      .map(ex => ({ name: ex.name.trim(), rx: formatPrescription(ex.sets, ex.reps), rpe: ex.rpe || null })),
    [sessionPlanDay]
  )

  useEffect(() => {
    if (todayTraining) {
      const rawNote = todayTraining.note || ''
      const cardioMatch = rawNote.match(/^\[有氧:(.*?)\]\s*/)
      setCardioSubtype(cardioMatch ? cardioMatch[1] : null)
      setForm({
        training_type: todayTraining.training_type ?? null,
        duration: todayTraining.duration ?? null,
        sets: todayTraining.sets ?? null,
        rpe: todayTraining.rpe ?? null,
        compound_weight: todayTraining.compound_weight ?? null,
        compound_reps: todayTraining.compound_reps ?? null,
        note: cardioMatch ? rawNote.replace(cardioMatch[0], '') : rawNote,
      })
    } else {
      setCardioSubtype(null)
      setForm({ training_type: todayPlanType ?? null, duration: null, sets: null, rpe: null, compound_weight: null, compound_reps: null, note: '' })
    }
  }, [todayTraining, todayPlanType])

  // 上方課表卡手動切分化 → 只改訓練類型，其他已填欄位不動；已有今日記錄則不覆蓋
  useEffect(() => {
    if (todayTraining || overrideType == null) return
    setForm(f => f.training_type === overrideType ? f : { ...f, training_type: overrideType })
  }, [overrideType, todayTraining])

  const isRest = form.training_type === 'rest'
  const isCardio = form.training_type === 'cardio'
  // F12：有教練課表、今天（看的這天）排了訓練 → 唯一入口是上方課表卡的主按鈕；
  //      這裡的表單收成一行「沒照課表練？快速打卡」。休息日／有氧／沒課表照舊顯示表單。
  const hasPlanCard = !!trainingPlan?.days?.length
  const planGated = hasPlanCard && !!selectedPlanDay && !isRest && !isCardio && !quickFormOpen
  const hasCarbCycling = !!(carbsTrainingDay && carbsRestDay)

  // 有氧子類型
  const CARDIO_SUBTYPES = [
    { value: '登階機' },
    { value: '走路' },
    { value: '跑步' },
    { value: '單車' },
    { value: '其他' },
  ]
  const [cardioSubtype, setCardioSubtype] = useState<string | null>(() => {
    // 從 note 裡解析已存的有氧類型
    const note = todayTraining?.note || ''
    const match = note.match(/^\[有氧:(.*?)\]/)
    return match ? match[1] : null
  })

  // 主項名稱對應（根據訓練類型）——共用定義見 lib/training-split
  const COMPOUND_LIFT = DEFAULT_COMPOUND_LIFT
  // 課表當天的主項＝第一個正式動作（暖身／posing／真空不算）。
  // 同一個分化可能排兩天（拉A 槓鈴划船 / 拉B 加重引體），主項不同——
  // 所以優先用課表那天的，抓不到才退回「一個類型配一個固定主項」的舊對照表。
  const planMainLift = useMemo(() => mainLiftOfPlanDay(selectedPlanDay), [selectedPlanDay])

  const compoundLiftName = planMainLift ?? (form.training_type ? COMPOUND_LIFT[form.training_type] : null)

  // 主項歷史紀錄（最近 5 次「同一個動作」，有填 compound_weight 的）
  // 舊資料沒有 compound_lift → 視為該 type 的預設主項，才不會把兩個不同動作的重量混成一條曲線
  const compoundHistory = useMemo(() => {
    if (!form.training_type || !compoundLiftName) return []
    return (trainingLogs || [])
      .filter((l: any) =>
        l.training_type === form.training_type &&
        l.compound_weight != null &&
        l.date !== today &&
        compoundLiftOf(l) === compoundLiftName)
      .sort((a: any, b: any) => b.date.localeCompare(a.date))
      .slice(0, 5)
  }, [form.training_type, trainingLogs, today, compoundLiftName])

  // ===== 上次同類型訓練 =====
  const lastSameType = useMemo(() => {
    if (!form.training_type || form.training_type === 'rest') return null
    const sorted = (trainingLogs || [])
      .filter((l: any) => l.training_type === form.training_type && l.date !== today)
      .sort((a: any, b: any) => b.date.localeCompare(a.date))
    if (!sorted.length) return null
    const last = sorted[0]
    const [yr, mo, dy] = last.date.split('-').map(Number)
    const daysAgo = Math.floor((Date.now() - new Date(yr, mo - 1, dy).getTime()) / (1000 * 60 * 60 * 24))
    return { ...last, daysAgo }
  }, [form.training_type, trainingLogs, today])

  /** 存檔結果不明時：重讀今天的組，算出下次存檔要取代哪些（見 reconcileLoadedIds）。讀不到就維持原樣 */
  // 回傳 true＝對好了。對不上（讀不到）→ 記在 pendingResyncRef，下次存檔前先重讀，讀到才准送（不然可能再寫一份）
  const pendingResyncRef = useRef<{ sentIds: string[]; sent: ReturnType<typeof sessionRowsToPayload> } | null>(null)
  const resyncLoadedIds = async (sentIds: string[], sent: ReturnType<typeof sessionRowsToPayload>): Promise<boolean> => {
    try {
      const res = await fetch(`/api/training-sets?${new URLSearchParams({ clientId, date: today })}`)
      if (res.ok) {
        const json = await res.json()
        const dbRows = json?.data?.sets
        if (Array.isArray(dbRows)) {
          setSessionLoadedIds(reconcileLoadedIds(dbRows, sentIds, sent))
          pendingResyncRef.current = null
          return true
        }
      }
    } catch { /* 讀不到 → 下面記著 */ }
    pendingResyncRef.current = { sentIds, sent }
    return false
  }

  // 連點兩下：state 的 submitting 要等重畫才擋得住按鈕 → 用 ref 同步擋（兩次送同一批 replaceIds 會變兩份）
  const submittingRef = useRef(false)

  /** fromSession = 從記組畫面按「完成訓練 · 存檔」（成功後顯示總結，不收起） */
  const handleSubmit = async (opts?: { fromSession?: boolean }) => {
    const fromSession = opts?.fromSession === true
    if (!form.training_type) {
      showToast('請選擇訓練類型', 'error')
      return
    }
    if (submittingRef.current) return
    submittingRef.current = true
    // duration 和 RPE 不強制必填 — 有填更準，沒填不擋送出
    // 引擎有 fallback（duration 預設 45min、RPE 預設 6）
    setSubmitting(true)
    try {
      const now = Date.now()
      // 逐組：只送勾了的組（含進畫面前已存的組、熱身組 note='熱身'、計時 note='計時'），set_number 以動作為單位連續編號
      const filledSets = sessionLoadState === 'ok' ? sessionRowsToPayload(sessionRows) : []
      // 組數只算正式組（熱身／計時不算）
      const workingCount = workingSetsOnly(filledSets).length
      const autoSets = fromSession
        ? (workingCount > 0 ? workingCount : null)
        : form.sets ?? (workingCount > 0 ? workingCount : null)
      // F9：時長。學員在表單改過 → 用學員的；記組畫面 → round((現在 − 開始)/60000)，上限 240；
      //     今天之前已存過較長的時長（補記）→ 不縮短
      const manualDuration = durationEditedRef.current ? form.duration : null
      let autoDuration: number | null
      if (fromSession) {
        const m = sessionDurationMinutes(sessionStartedAt, now, manualDuration)
        autoDuration = manualDuration ?? (Math.max(m ?? 0, Number(todayTraining?.duration) || 0) || null)
      } else {
        // 快速打卡：表單填的優先；沒填又有動過記組畫面 → 畫面開著的時間（10–180 分鐘才算，避免開著忘了關）
        const sessionMinutes = sessionStartedAt && sessionDirty ? Math.round((now - sessionStartedAt) / 60000) : null
        autoDuration = form.duration ?? (sessionMinutes != null && sessionMinutes >= 10 && sessionMinutes <= 180 ? sessionMinutes : null)
      }
      // F10：主項＝is_main_lift 的正式組優先，否則 e1RM 最高的正式組（排除熱身／計時／RPE≤5 技術練習）
      const picked = filledSets.length > 0 ? pickCompoundLift(sessionRows, sessionMeta) : null

      const response = await fetch('/api/training-logs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId, date: today,
          training_type: form.training_type,
          duration: isRest ? null : autoDuration,
          sets: isRest ? null : autoSets,
          rpe: isRest ? null : (form.rpe || null),
          compound_weight: isRest || isCardio ? null : picked ? picked.weight : (form.compound_weight || null),
          compound_reps: isRest || isCardio ? null : picked ? picked.reps : (form.compound_reps || null),
          // 記下這個重量是哪個動作的，之後才比得出「同一個動作」的進步
          compound_lift: isRest || isCardio ? null : picked ? picked.name : (compoundLiftName || null),
          note: (isCardio && cardioSubtype ? `[有氧:${cardioSubtype}] ` : '') + (form.note || '') || null
        })
      })
      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}))
        throw new Error(errBody.error || '提交失敗')
      }
      const result = await response.json()

      // 儲存動作明細（如果有填）
      if (filledSets.length > 0) {
        let sentIds = sessionLoadedIds
        // 上次存檔結果不明、也還沒對回 DB → 先對；對不到就不送（伺服器可能已經有這批，再送會變兩份）
        const pending = pendingResyncRef.current
        if (pending) {
          const res = await fetch(`/api/training-sets?${new URLSearchParams({ clientId, date: today })}`).catch(() => null)
          const json = res?.ok ? await res.json().catch(() => null) : null
          if (!Array.isArray(json?.data?.sets)) {
            onMutate()
            showToast('網路不穩，沒辦法確認上次各組有沒有存進去，請稍後再按一次儲存', 'error')
            return
          }
          sentIds = reconcileLoadedIds(json.data.sets, pending.sentIds, pending.sent)
          setSessionLoadedIds(sentIds)
          pendingResyncRef.current = null
        }
        let setsRes: Response | null = null
        try {
          setsRes = await fetch('/api/training-sets', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientId, date: today,
              // 稽核 D5：set_number 以動作為單位連續編號（同動作兩列時不再各自從 1 開始）
              // filledSets 含進畫面前已存的組；replaceIds＝畫面載入過的組 → 只取代這些，別處追加的組保留
              sets: filledSets,
              replaceIds: sentIds,
            }),
          })
        } catch { setsRes = null /* 網路斷：結果不明，下面重讀 DB */ }
        const setsJson = setsRes ? await setsRes.json().catch(() => null) : null
        if (setsRes?.ok && Array.isArray(setsJson?.data)) {
          // 存檔成功：畫面上的組現在對應剛寫入的新列（舊列已刪）→ 再存一次要取代的是這批
          setSessionLoadedIds(savedSetIds(setsJson.data))
        } else if (setsRes?.status === 409 && setsJson?.code === 'STALE_SETS') {
          // 別的分頁／裝置在這之後存過檔：伺服器什麼都沒寫。重讀今天的組（草稿留著，同名動作以草稿為準），學員確認後再存
          onMutate()
          showToast('今天的組在別的地方更新過，已重新載入，確認後再按一次儲存', 'error')
          setReloadSeq(n => n + 1)
          return
        } else if (setsRes && !setsRes.ok && Array.isArray(setsJson?.insertedIds)) {
          // 新組寫進去了、舊組沒刪掉 → 下次存檔要連這批一起取代，不然會重複
          setSessionLoadedIds([...sentIds, ...savedSetIds(setsJson.insertedIds.map((id: unknown) => ({ id })))])
        } else {
          // 結果不明（沒收到回應／回應讀不到）：重讀今天的組，找出自己剛寫的，避免重存時重複
          await resyncLoadedIds(sentIds, filledSets)
        }
        if (!setsRes?.ok) {
          console.warn('training-sets save failed:', setsJson?.error)
          // 主紀錄存了、逐組明細沒存 → 要讓學員知道，不然組數對帳和進步追蹤少一天沒人發現（稽核 P-03）
          // 草稿留著，學員再按一次就好
          onMutate()
          showToast('訓練已記錄，但各組重量次數沒存進去，請再按一次儲存', 'error')
          return
        }
      }

      onMutate()
      // 存檔成功 → 清草稿
      if (filledSets.length > 0 || sessionDirty) {
        clearSessionDraft(clientId, today)
        setSessionDirty(false)
      }

      // F8：從記組畫面存的 → 畫面內顯示總結（按「完成」才關），不另跳 toast
      if (fromSession) {
        setSessionSummary(buildSessionSummary(sessionRows, {
          startedAt: sessionStartedAt,
          now,
          manualMinutes: autoDuration,
          lastTypeRows,
          lastByExercise,
          records,
        }))
        if (result.recoveryWarning) setTimeout(() => showToast(result.recoveryWarning, 'error'), 500)
        return
      }
      if (filledSets.length > 0 || sessionDirty) setSessionOpen(false)

      // ── 提交後回饋：進步提示（只算正式組） ──
      const tonnage = workingSetsOnly(filledSets).reduce((sum, s) => sum + (s.weight || 0) * (s.reps || 0), 0)
      const weekActiveDays = (trainingLogs || []).filter((l: any) => {
        const targetDate = new Date(today + 'T12:00:00')
        const dow = targetDate.getDay()
        const mondayOffset = dow === 0 ? 6 : dow - 1
        const monday = new Date(targetDate)
        monday.setDate(targetDate.getDate() - mondayOffset)
        const mondayStr = getLocalDateStr(monday)
        return l.date >= mondayStr && l.date <= today && l.training_type !== 'rest'
      }).length + (isRest ? 0 : 1) // +1 for today's submission

      // 跟上次同類型比較訓練量
      let progressMsg = ''
      if (tonnage > 0 && lastSameType) {
        // 取上次同類型的動作明細計算 tonnage
        // 跟總結畫面同一套：上次同類型那天為主，沒有的動作補它自己的上一次
        const prevTonnage = previousSessionTonnage(workingSetsOnly(filledSets).map(s => s.exercise_name), lastTypeRows, lastByExercise)
        if (prevTonnage > 0) {
          const diff = tonnage - prevTonnage
          const pct = Math.round((diff / prevTonnage) * 100)
          if (diff > 0) {
            progressMsg = ` 比上次多 ${Math.round(diff).toLocaleString()}kg（+${pct}%）`
          } else if (diff === 0) {
            progressMsg = ' 跟上次一樣穩'
          }
        }
      }

      const streakMsg = weekActiveDays >= 2 ? ` 本週第 ${weekActiveDays} 天` : ''
      const tonnageMsg = tonnage > 0 ? ` · ${Math.round(tonnage).toLocaleString()}kg` : ''

      showToast(`訓練已記錄！${tonnageMsg}${progressMsg}${streakMsg}`, 'success')

      // 顯示恢復警告（如果有）
      if (result.recoveryWarning) {
        setTimeout(() => showToast(result.recoveryWarning, 'error'), 500)
      }
    } catch (err: any) {
      showToast(err?.message || '提交失敗，請重試', 'error')
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  // ===== 本週摘要 =====
  const weeklySummary = useMemo(() => {
    const now = new Date()
    const dayOfWeek = now.getDay()
    const mondayOffset = dayOfWeek === 0 ? 6 : dayOfWeek - 1
    const monday = new Date(now)
    monday.setDate(now.getDate() - mondayOffset)
    const mondayStr = getLocalDateStr(monday)

    const weekLogs = (trainingLogs || []).filter((l: any) => l.date >= mondayStr && l.date <= today)

    const days: { date: string; label: string; log: any }[] = []
    for (let i = 0; i < 7; i++) {
      const d = new Date(monday)
      d.setDate(monday.getDate() + i)
      const dateStr = getLocalDateStr(d)
      const dayLabels = ['一', '二', '三', '四', '五', '六', '日']
      days.push({
        date: dateStr,
        label: dayLabels[i],
        log: weekLogs.find((l: any) => l.date === dateStr) || null
      })
    }

    const activeLogs = weekLogs.filter((l: any) => l.training_type !== 'rest')
    const weightLogs = weekLogs.filter((l: any) => isWeightTraining(l.training_type))
    const cardioLogs = weekLogs.filter((l: any) => l.training_type === 'cardio')
    const trainingDays = activeLogs.length
    const weightDays = weightLogs.length
    const cardioDays = cardioLogs.length
    const totalDuration = activeLogs.reduce((sum: number, l: any) => sum + (l.duration || 0), 0)
    const totalSets = weightLogs.reduce((sum: number, l: any) => sum + (l.sets || 0), 0)
    const weightLogsWithRpe = weightLogs.filter((l: any) => l.rpe != null)
    const avgRpe = weightLogsWithRpe.length > 0
      ? (weightLogsWithRpe.reduce((sum: number, l: any) => sum + l.rpe, 0) / weightLogsWithRpe.length).toFixed(1)
      : '--'

    return { days, trainingDays, weightDays, cardioDays, totalDuration, totalSets, avgRpe }
  }, [trainingLogs, today])

  const getTypeLabel = (type: string) => {
    return TRAINING_TYPES.find(t => t.value === type)?.label || type
  }

  // ===== RPE 趨勢圖 =====
  const rpeChartData = useMemo(() => {
    if (!trainingLogs?.length) return []
    return [...trainingLogs]
      .filter((l: any) => l.rpe != null && l.training_type !== 'rest')
      .sort((a: any, b: any) => new Date(a.date).getTime() - new Date(b.date).getTime())
      .map((l: any) => ({
        date: new Date(l.date).toLocaleDateString('zh-TW', { month: '2-digit', day: '2-digit' }),
        RPE: l.rpe,
        type: getTypeLabel(l.training_type),
      }))
  }, [trainingLogs])

  // ===== 訓練洞察：交叉分析訓練 × 恢復 =====
  const insights = useMemo(() => {
    if (!trainingLogs?.length || !wellness?.length) return null

    const wellnessMap: Record<string, any> = {}
    for (const w of wellness) {
      wellnessMap[w.date] = w
    }

    // 取得隔天日期
    const nextDay = (dateStr: string) => {
      const d = new Date(dateStr)
      d.setDate(d.getDate() + 1)
      return getLocalDateStr(d)
    }

    // 每種訓練類型 → 隔天恢復數據
    const typeStats: Record<string, {
      count: number
      avgRpe: number
      avgDuration: number
      totalSets: number
      nextDaySleep: number[]
      nextDayEnergy: number[]
      nextDayMood: number[]
    }> = {}

    const activeLogs = trainingLogs.filter((l: any) => l.training_type !== 'rest')

    for (const log of activeLogs) {
      const type = log.training_type
      if (!typeStats[type]) {
        typeStats[type] = { count: 0, avgRpe: 0, avgDuration: 0, totalSets: 0, nextDaySleep: [], nextDayEnergy: [], nextDayMood: [] }
      }
      const s = typeStats[type]
      s.count++
      s.avgRpe += log.rpe || 0
      s.avgDuration += log.duration || 0
      s.totalSets += log.sets || 0

      // 隔天恢復
      const nextW = wellnessMap[nextDay(log.date)]
      if (nextW) {
        if (nextW.sleep_quality != null) s.nextDaySleep.push(nextW.sleep_quality)
        if (nextW.energy_level != null) s.nextDayEnergy.push(nextW.energy_level)
        if (nextW.mood != null) s.nextDayMood.push(nextW.mood)
      }
    }

    // 計算平均
    const typeAnalysis = Object.entries(typeStats)
      .map(([type, s]) => {
        const avg = (arr: number[]) => arr.length > 0 ? (arr.reduce((a, b) => a + b, 0) / arr.length) : null
        return {
          type,
          label: getTypeLabel(type),
          count: s.count,
          avgRpe: s.count > 0 ? (s.avgRpe / s.count).toFixed(1) : '--',
          avgDuration: s.count > 0 ? Math.round(s.avgDuration / s.count) : 0,
          avgNextSleep: avg(s.nextDaySleep),
          avgNextEnergy: avg(s.nextDayEnergy),
          avgNextMood: avg(s.nextDayMood),
        }
      })
      .sort((a, b) => b.count - a.count)

    // 找出恢復最差的訓練類型
    const withRecovery = typeAnalysis.filter(t => t.avgNextEnergy != null)
    let worstRecovery: typeof typeAnalysis[0] | null = null
    let bestRecovery: typeof typeAnalysis[0] | null = null
    if (withRecovery.length >= 2) {
      worstRecovery = withRecovery.reduce((worst, t) =>
        (t.avgNextEnergy ?? 5) < (worst.avgNextEnergy ?? 5) ? t : worst
      )
      bestRecovery = withRecovery.reduce((best, t) =>
        (t.avgNextEnergy ?? 0) > (best.avgNextEnergy ?? 0) ? t : best
      )
    }

    // 低潮日：RPE >= 9 或隔天精力 <= 2
    const roughDays: { date: string; type: string; reason: string }[] = []
    for (const log of activeLogs) {
      const nextW = wellnessMap[nextDay(log.date)]
      if (log.rpe >= 9) {
        roughDays.push({
          date: log.date,
          type: log.training_type,
          reason: `RPE ${log.rpe}`
        })
      }
      if (nextW && nextW.energy_level != null && nextW.energy_level <= 2) {
        roughDays.push({
          date: log.date,
          type: log.training_type,
          reason: `隔天精力 ${nextW.energy_level}/5`
        })
      }
    }
    // 去重同一天
    const uniqueRoughDays = roughDays.filter((d, i, arr) =>
      arr.findIndex(x => x.date === d.date) === i
    ).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5)

    return { typeAnalysis, worstRecovery, bestRecovery, roughDays: uniqueRoughDays }
  }, [trainingLogs, wellness])

  const [showInsights, setShowInsights] = useState(false)

  const formatDate = (dateStr: string) => {
    const d = new Date(dateStr)
    return `${d.getMonth() + 1}/${d.getDate()}`
  }

  const scoreBar = (value: number | null, max: number = 5) => {
    if (value == null) return <span className="text-text-3 text-xs">--</span>
    const pct = (value / max) * 100
    const color = value >= 4 ? 'bg-emerald-500' : value >= 3 ? 'bg-amber-400' : 'bg-rose-500'
    return (
      <div className="flex items-center gap-1.5">
        <div className="flex-1 bg-gray-200 rounded-full h-1.5">
          <div className={`${color} h-1.5 rounded-full`} style={{ width: `${pct}%` }} />
        </div>
        <span className="text-xs text-gray-600 w-6 text-right">{value.toFixed(1)}</span>
      </div>
    )
  }

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-5 mb-6">
      <h2 className="text-xl font-semibold text-gray-900 mb-4">訓練紀錄</h2>
      <div className="space-y-4">
        {/* 今日訓練準備度（簡單模式隱藏）— 中性卡 + 狀態色點，去除整片底色 */}
        {!simpleMode && readiness && readiness.recoveryScore != null && (() => {
          const intensity = readiness.recommendedIntensity
          const dot = intensity === 'high' ? 'bg-emerald-500' : intensity === 'moderate' ? 'bg-primary-500' : intensity === 'low' ? 'bg-amber-500' : 'bg-rose-500'
          const label = intensity === 'high' ? '狀態良好' : intensity === 'moderate' ? '狀態一般' : intensity === 'low' ? '恢復偏差' : '建議休息'
          return (
            <div className="rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm">
              <div className="flex items-center justify-between mb-1">
                <span className="flex items-center gap-2 font-medium text-gray-900">
                  <span className={`inline-block w-2 h-2 rounded-full ${dot}`} />
                  {label}
                </span>
                <span className="text-xs text-text-3">恢復分數 {readiness.recoveryScore}/100</span>
              </div>
              <p className="text-xs text-gray-500 leading-relaxed">{readiness.suggestion}</p>
              {readiness.reasons.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {readiness.reasons.map((r, i) => (
                    <span key={i} className="text-xs text-gray-500 bg-gray-50 border border-gray-100 rounded px-1.5 py-0.5">{r}</span>
                  ))}
                </div>
              )}
            </div>
          )
        })()}

        {/* ===== 訓練模式建議（簡單模式隱藏） ===== */}
        {/* 課表排定的減量週：模式建議讓位（單一真相 = 課表），不跑投票 */}
        {!simpleMode && readiness?.modeRecommendation && isPlannedDeloadWeek && (
          <div className="rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm">
            <div className="flex items-center gap-2">
              <span className="inline-block w-2 h-2 rounded-full shrink-0 bg-slate-400" />
              <p className="font-medium text-gray-900">本週是課表排定的減量週</p>
            </div>
            <p className="text-xs text-gray-500 mt-1">照上方調整後的課表練就好（主項降強度，附屬照舊）。</p>
          </div>
        )}
        {!simpleMode && readiness?.modeRecommendation && !isPlannedDeloadWeek && (() => {
          const mode = readiness.modeRecommendation
          const dotColor = ({ purple: 'bg-slate-400', red: 'bg-rose-500', blue: 'bg-primary-500', amber: 'bg-amber-500', teal: 'bg-slate-400', green: 'bg-emerald-500' } as Record<string, string>)[mode.modeColor] || 'bg-primary-500'
          const totalReasons = mode.reasons.length + mode.geneticTrainingCorrections.length
          return (
            <div className="rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm">
              {/* 主訊息：一句話告訴學員今天怎麼練 */}
              <div className="flex items-center gap-2 mb-2">
                <span className={`inline-block w-2 h-2 rounded-full shrink-0 ${dotColor}`} />
                <span className="text-base">{mode.modeEmoji}</span>
                <p className="font-medium text-gray-900">{mode.clientMessage}</p>
              </div>

              {/* 建議組數 */}
              <div className="flex flex-wrap gap-1 mb-2">
                <span className="text-xs text-gray-600 bg-gray-50 border border-gray-100 rounded px-1.5 py-0.5">建議 {mode.suggestedSets}</span>
                {mode.focusAreas.map((area, i) => (
                  <span key={i} className="text-xs text-gray-600 bg-gray-50 border border-gray-100 rounded px-1.5 py-0.5">{area}</span>
                ))}
              </div>

              {tier === 'self_managed' && (
                <p className="text-xs text-primary-500 mb-2">
                  <a href="/upgrade?from=self_managed&feature=personalized_sets" className="hover:underline">升級教練指導，獲得根據你的經驗、恢復和基因計算的個人化建議 →</a>
                </p>
              )}

              {mode.sameSplitWarning && (
                <div className="text-xs bg-amber-50 text-amber-800 border border-amber-200 rounded-lg px-3 py-2 mb-2">
                  {mode.sameSplitWarning}
                </div>
              )}
              <details className="text-xs">
                <summary className="cursor-pointer opacity-70 hover:opacity-100 transition-opacity">
                  ▶ 查看分析依據（{totalReasons} 項信號）
                </summary>
                <div className="mt-2 space-y-2">
                  {/* 技術參數 */}
                  <div className="flex flex-wrap gap-x-3 gap-y-0.5 opacity-70">
                    <span>RPE {mode.targetRpeRange[0]}-{mode.targetRpeRange[1]}</span>
                    {mode.volumeAdjustment !== 0 && (
                      <span>容量 {mode.volumeAdjustment > 0 ? '+' : ''}{mode.volumeAdjustment}%</span>
                    )}
                  </div>
                  {/* 技術建議 */}
                  {mode.suggestions.map((s, i) => (
                    <div key={i} className="opacity-80">- {s}</div>
                  ))}
                  {/* 信號依據 */}
                  {mode.reasons.map((r, i) => (
                    <div key={`r-${i}`} className="opacity-80">
                      {r.description}
                    </div>
                  ))}
                  {mode.geneticTrainingCorrections.map((g, i) => (
                    <div key={`g-${i}`} className="text-slate-700">
                      {g.gene} {g.variant}：{g.effect}
                    </div>
                  ))}
                </div>
              </details>
            </div>
          )
        })()}

        {planGated ? (
          <button
            type="button"
            onClick={() => setQuickFormOpen(true)}
            className="w-full min-h-[44px] text-left text-sm font-medium text-primary-600"
          >
            沒照課表練？快速打卡 ›
          </button>
        ) : (<>

        {/* 訓練類型 */}
        <div>
          <p className="text-sm font-medium text-gray-700 mb-2">重訓</p>
          <div className="grid grid-cols-4 gap-2">
            {TRAINING_TYPES.filter(t => isWeightTraining(t.value)).map(({ value, label }) => (
              <button
                key={value}
                onClick={() => setForm(prev => ({ ...prev, training_type: value }))}
                className={`min-h-[44px] py-2 rounded-lg text-sm font-medium transition-all ${
                  form.training_type === value
                    ? 'bg-primary-600 text-white'
                    : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-2 mt-2">
            {TRAINING_TYPES.filter(t => !isWeightTraining(t.value)).map(({ value, label }) => (
              <button
                key={value}
                onClick={() => setForm(prev => ({ ...prev, training_type: value }))}
                className={`min-h-[44px] py-2 rounded-lg text-sm font-medium transition-all ${
                  form.training_type === value
                    ? value === 'rest' ? 'bg-gray-600 text-white' : 'bg-primary-600 text-white'
                    : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* 休息日已儲存：顯示簡潔訊息 */}
        {isRest && todayTraining && todayTraining.training_type === 'rest' && !showRestForm ? (
          <div className="flex items-center justify-between bg-gray-50 rounded-xl px-4 py-3">
            <span className="text-gray-600">今天休息</span>
            <button
              onClick={() => setShowRestForm(true)}
              className="text-xs text-primary-500 hover:text-primary-700 transition-colors"
            >
              修改
            </button>
          </div>
        ) : (<>

        {/* 有氧子類型選擇 */}
        {isCardio && (
          <div>
            <p className="text-sm font-medium text-gray-700 mb-2">有氧類型</p>
            <div className="flex gap-2 flex-wrap">
              {CARDIO_SUBTYPES.map(({ value }) => (
                <button
                  key={value}
                  onClick={() => setCardioSubtype(cardioSubtype === value ? null : value)}
                  className={`px-3 py-2 rounded-lg text-sm font-medium transition-all ${
                    cardioSubtype === value
                      ? 'bg-primary-600 text-white'
                      : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                  }`}
                >
                  {value}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* 碳循環提示（簡單模式隱藏） */}
        {!simpleMode && hasCarbCycling && form.training_type && (
          <div className="rounded-xl px-4 py-2.5 text-sm font-medium bg-slate-50 border border-slate-100 text-slate-700">
            今日碳水：{isWeightTraining(form.training_type) ? `${carbsTrainingDay}g（訓練日）` : `${carbsRestDay}g（休息日）`}
          </div>
        )}

        {/* 上次同類型提示（簡單模式隱藏） */}
        {!simpleMode && lastSameType && (
          <div className="bg-slate-50 border border-slate-100 rounded-xl px-4 py-3 text-sm text-slate-600">
            上次{getTypeLabel(lastSameType.training_type)}：{lastSameType.daysAgo} 天前
            {lastSameType.duration && `，${lastSameType.duration} 分鐘`}
            {lastSameType.sets && `，${lastSameType.sets} 組`}
            {lastSameType.rpe && `，RPE ${lastSameType.rpe}`}
          </div>
        )}

        {/* 時長/組數/RPE/備註（簡單模式下收合） */}
        {(!simpleMode || showTrainingAdvanced) && !isRest && (
          <div className="grid grid-cols-2 gap-3">
            <div>
              <p className="text-sm font-medium text-gray-700 mb-2">時長（分鐘）</p>
              <input
                type="number"
                inputMode="numeric"
                value={form.duration ?? ''}
                onChange={(e) => { durationEditedRef.current = true; setForm(prev => ({ ...prev, duration: e.target.value ? Number(e.target.value) : null })) }}
                className="w-full px-4 py-3 border border-gray-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-primary-500"
                placeholder="60"
                min={1}
              />
            </div>
            <div>
              <p className="text-sm font-medium text-gray-700 mb-2">組數（選填）</p>
              <input
                type="number"
                inputMode="numeric"
                value={form.sets ?? ''}
                onChange={(e) => setForm(prev => ({ ...prev, sets: e.target.value ? Number(e.target.value) : null }))}
                className="w-full px-4 py-3 border border-gray-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-primary-500"
                placeholder="20"
                min={1}
              />
            </div>
          </div>
        )}

        {(!simpleMode || showTrainingAdvanced) && !isRest && (
          <div>
            <p className="text-sm font-medium text-gray-700 mb-2">RPE（自覺強度 1-10）{isCardio && <span className="text-text-3 font-normal">（選填）</span>}</p>
            <div className="space-y-2">
              <div className="flex gap-2">
                {[1, 2, 3, 4, 5].map(score => (
                  <button
                    key={score}
                    onClick={() => setForm(prev => ({ ...prev, rpe: score }))}
                    className={`flex-1 min-h-[44px] py-2 rounded-lg text-sm font-medium transition-all ${
                      form.rpe === score
                        ? 'bg-primary-600 text-white'
                        : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                    }`}
                  >
                    {score}
                  </button>
                ))}
              </div>
              <div className="flex gap-2">
                {[6, 7, 8, 9, 10].map(score => (
                  <button
                    key={score}
                    onClick={() => setForm(prev => ({ ...prev, rpe: score }))}
                    className={`flex-1 min-h-[44px] py-2 rounded-lg text-sm font-medium transition-all ${
                      form.rpe === score
                        ? 'bg-primary-600 text-white'
                        : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                    }`}
                  >
                    {score}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* 主項重量追蹤（已用記組畫面逐組記時隱藏，避免重複填） */}
        {(!simpleMode || showTrainingAdvanced) && !isRest && !isCardio && compoundLiftName && sessionDoneCount === 0 && (
          <div className="bg-white border border-slate-200 rounded-xl p-3">
            <p className="text-sm font-semibold text-gray-900 mb-2">主項：{compoundLiftName}</p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-gray-500 mb-1 block">重量（kg）</label>
                <input
                  type="number"
                  inputMode="decimal"
                  step="2.5"
                  value={form.compound_weight ?? ''}
                  onChange={(e) => setForm(prev => ({ ...prev, compound_weight: e.target.value ? Number(e.target.value) : null }))}
                  className="w-full px-3 py-2.5 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary-500 bg-white"
                  placeholder="100"
                />
              </div>
              <div>
                <label className="text-xs text-gray-500 mb-1 block">次數</label>
                <input
                  type="number"
                  inputMode="numeric"
                  value={form.compound_reps ?? ''}
                  onChange={(e) => setForm(prev => ({ ...prev, compound_reps: e.target.value ? Number(e.target.value) : null }))}
                  className="w-full px-3 py-2.5 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary-500 bg-white"
                  placeholder="8"
                />
              </div>
            </div>
            {compoundHistory.length > 0 && (
              <div className="mt-2 pt-2 border-t border-gray-100">
                <p className="text-xs text-text-3 mb-1">最近紀錄</p>
                <div className="flex flex-wrap gap-x-3 gap-y-0.5">
                  {compoundHistory.map((h: any, i: number) => (
                    <span key={i} className="text-xs text-gray-600">
                      {h.date.slice(5)} <span className="font-medium">{h.compound_weight}kg×{h.compound_reps}</span>
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* 逐組記錄：入口（記組畫面 ② 是全螢幕，存檔沿用下面同一個 handleSubmit 兩段寫入）。
            F12：有教練課表 → 入口只在上方課表卡（「開始訓練／接著記」），這裡不再放第二顆 */}
        {!hasPlanCard && (!simpleMode || showTrainingAdvanced) && !isRest && !isCardio && (
          <div>
            {draftDone > 0 && !sessionOpen && (
              <p className="text-[13px] text-slate-600 mb-1.5">有一場還沒存的訓練（已勾 {draftDone} 組），點下面接著記。</p>
            )}
            <button
              type="button"
              onClick={openSession}
              className="w-full min-h-[48px] py-3 bg-primary-50 border border-primary-200 rounded-xl text-sm font-semibold text-primary-700 hover:bg-primary-100 transition-colors"
            >
              {draftDone > 0 || sessionDoneCount > 0
                ? `接著記每一組（已勾 ${Math.max(draftDone, sessionDoneCount)} 組）`
                : '記錄每一組（重量／次數／RPE）'}
            </button>
          </div>
        )}

        {(!simpleMode || showTrainingAdvanced) && (
          <div>
            <p className="text-sm font-medium text-gray-700 mb-2">備註</p>
            <textarea
              value={form.note}
              onChange={(e) => setForm(prev => ({ ...prev, note: e.target.value }))}
              className="w-full px-4 py-3 border border-gray-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-primary-500 resize-none"
              rows={2}
              placeholder={isRest ? '今天好好休息！' : '訓練內容、感受...'}
            />
          </div>
        )}

        {/* 簡單模式：展開進階按鈕 */}
        {simpleMode && !showTrainingAdvanced && !isRest && (
          <button
            onClick={() => setShowTrainingAdvanced(true)}
            className="w-full text-center text-xs text-text-3 hover:text-gray-600 py-2 transition-colors"
          >
            展開時長/組數/RPE ▾
          </button>
        )}

        <button
          onClick={() => handleSubmit()}
          disabled={submitting}
          className="w-full bg-primary-600 text-white py-3 rounded-xl font-medium hover:bg-primary-700 transition-colors disabled:opacity-50"
        >
          {submitting ? '提交中...' : todayTraining ? '更新訓練' : '記錄訓練'}
        </button>

        </>)}
        </>)}

        {sessionOpen && (
          <SessionLogger
            title={sessionPlanDay ? splitDisplayLabel(sessionPlanDay.label) || '今天的訓練' : (form.training_type ? getTypeLabel(form.training_type) : '今天的訓練')}
            rows={sessionRows}
            onRowsChange={onSessionRowsChange}
            meta={sessionMeta}
            startedAt={sessionStartedAt}
            loadState={sessionLoadState === 'idle' ? 'loading' : sessionLoadState}
            onRetryLoad={() => setReloadSeq(n => n + 1)}
            skeleton={sessionSkeleton}
            records={records}
            onReplaceExercise={onReplaceExercise}
            onAddExercise={onAddExercise}
            onDiscardDraft={onDiscardDraft}
            hasDraft={sessionDirty}
            submitting={submitting}
            onClose={() => setSessionOpen(false)}
            onFinish={() => handleSubmit({ fromSession: true })}
            summary={sessionSummary}
            onSummaryDone={onSummaryDone}
          />
        )}

        {/* ===== 本週摘要 ===== */}
        <div className="pt-4 border-t border-gray-100">
          <p className="text-sm font-medium text-gray-700 mb-3">本週訓練</p>
          <div className="flex gap-1 mb-3">
            {weeklySummary.days.map(({ date, label, log }) => (
              <div
                key={date}
                className={`flex-1 text-center py-2 rounded-lg text-xs ${
                  date === today ? 'ring-2 ring-primary-400' : ''
                } ${
                  log
                    ? log.training_type === 'rest'
                      ? 'bg-gray-100 text-gray-500'
                      : 'bg-primary-50 text-primary-700'
                    : 'bg-gray-50 text-text-3'
                }`}
              >
                <div className="font-medium">{label}</div>
                <div className="text-xs font-medium mt-0.5">{log ? getTypeLabel(log.training_type) : '·'}</div>
              </div>
            ))}
          </div>
          {!simpleMode && (
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-gray-600">
              <span>重訓 {weeklySummary.weightDays} 天</span>
              {weeklySummary.cardioDays > 0 && <span>有氧 {weeklySummary.cardioDays} 天</span>}
              <span>{weeklySummary.totalDuration} 分鐘</span>
              {weeklySummary.totalSets > 0 && <span>{weeklySummary.totalSets} 組</span>}
              <span>RPE {weeklySummary.avgRpe}</span>
            </div>
          )}
        </div>

        {/* 訓練歷史日曆已移除（雞肋：純出席方塊、無 takeaway。出席率看「本週訓練」、進步看訓練進步卡）*/}

        {/* ===== RPE 趨勢圖（簡單模式隱藏） ===== */}
        {!simpleMode && rpeChartData.length >= 2 && (
          <div className="pt-4 border-t border-gray-100">
            <p className="text-sm font-medium text-gray-700 mb-3">RPE 趨勢</p>
            <div ref={rpeChartRef} style={{ height: 200 }}>
            {rpeChartMeasured && (
            <RpeTrendChart data={rpeChartData} />
            )}
            </div>
          </div>
        )}

        {/* ===== 訓練洞察頂部摘要（不需展開即可看到） ===== */}
        {!simpleMode && insights && insights.bestRecovery && insights.bestRecovery.avgNextEnergy != null && (
          <div className="rounded-xl border border-gray-200 bg-white px-4 py-3">
            <p className="text-xs font-medium text-gray-500 mb-2">Sleep x Training Insight</p>
            <p className="flex items-center gap-2 text-sm text-gray-900">
              <span className="inline-block w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
              <span>{insights.bestRecovery.label}日後恢復最好（隔天精力 {insights.bestRecovery.avgNextEnergy.toFixed(1)}/5）</span>
            </p>
            {/* Mini bar chart: 各訓練類型的隔天精力 */}
            {insights.typeAnalysis.filter(t => t.avgNextEnergy != null).length >= 2 && (
              <div className="mt-2 space-y-1">
                {insights.typeAnalysis
                  .filter(t => t.avgNextEnergy != null)
                  .map(t => (
                    <div key={t.type} className="flex items-center gap-2">
                      <span className="text-xs text-gray-500 w-12 text-right truncate">{t.label}</span>
                      <div className="flex-1 bg-gray-200 rounded-full h-2">
                        <div
                          className={`h-2 rounded-full transition-all ${(t.avgNextEnergy ?? 0) >= 4 ? 'bg-emerald-500' : (t.avgNextEnergy ?? 0) >= 3 ? 'bg-amber-400' : 'bg-rose-500'}`}
                          style={{ width: `${((t.avgNextEnergy ?? 0) / 5) * 100}%` }}
                        />
                      </div>
                      <span className="text-xs text-gray-600 w-6">{t.avgNextEnergy?.toFixed(1)}</span>
                    </div>
                  ))}
              </div>
            )}
          </div>
        )}

        {/* ===== 訓練洞察（簡單模式隱藏） ===== */}
        {!simpleMode && insights && insights.typeAnalysis.length > 0 && (
          <div className="pt-4 border-t border-gray-100">
            <button
              onClick={() => setShowInsights(!showInsights)}
              className="w-full flex items-center justify-between text-sm font-medium text-gray-700"
            >
              <span>訓練洞察</span>
              <span className="text-text-3 text-xs">{showInsights ? '收起' : '展開'}</span>
            </button>

            {showInsights && (
              <div className="mt-3 space-y-4">
                {/* 自動洞察文字 */}
                {(insights.worstRecovery || insights.bestRecovery) && (
                  <div className="space-y-2">
                    {insights.bestRecovery && insights.bestRecovery.avgNextEnergy != null && (
                      <div className="flex items-center gap-2 rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm text-gray-700">
                        <span className="inline-block w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                        <span>{insights.bestRecovery.label}日後恢復最好（隔天精力 {insights.bestRecovery.avgNextEnergy.toFixed(1)}/5）</span>
                      </div>
                    )}
                    {insights.worstRecovery && insights.worstRecovery.avgNextEnergy != null && (
                      <div className="flex items-center gap-2 rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm text-gray-700">
                        <span className="inline-block w-2 h-2 rounded-full bg-rose-500 shrink-0" />
                        <span>{insights.worstRecovery.label}日後恢復最差（隔天精力 {insights.worstRecovery.avgNextEnergy.toFixed(1)}/5）</span>
                      </div>
                    )}
                  </div>
                )}

                {/* 各類型分析表 */}
                <div>
                  <p className="text-xs text-gray-500 mb-2">各類型統計（含隔天恢復）</p>
                  <div className="space-y-2">
                    {insights.typeAnalysis.map((t) => (
                      <div key={t.type} className="bg-gray-50 rounded-xl px-4 py-3">
                        <div className="flex items-center justify-between mb-2">
                          <span className="text-sm font-medium">{t.label}</span>
                          <span className="text-xs text-gray-500">{t.count} 次 · 均 RPE {t.avgRpe} · {t.avgDuration} 分鐘</span>
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                          <div>
                            <span className="text-xs text-text-3">隔天睡眠</span>
                            {scoreBar(t.avgNextSleep)}
                          </div>
                          <div>
                            <span className="text-xs text-text-3">隔天精力</span>
                            {scoreBar(t.avgNextEnergy)}
                          </div>
                          <div>
                            <span className="text-xs text-text-3">隔天心情</span>
                            {scoreBar(t.avgNextMood)}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* 低潮日 */}
                {insights.roughDays.length > 0 && (
                  <div>
                    <p className="text-xs text-gray-500 mb-2">需注意的訓練日</p>
                    <div className="space-y-1">
                      {insights.roughDays.map((d, i) => (
                        <div key={i} className="flex items-center justify-between rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm">
                          <span className="flex items-center gap-2 text-gray-700">
                            <span className="inline-block w-2 h-2 rounded-full bg-rose-500 shrink-0" />
                            {formatDate(d.date)} {getTypeLabel(d.type)}
                          </span>
                          <span className="text-gray-500 text-xs">{d.reason}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
