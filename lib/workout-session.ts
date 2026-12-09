/**
 * 學員端訓練（課表卡 ① ／記組畫面 ②）共用的純函式。
 * 不碰網路、不碰 DB；localStorage 存取都包 try/catch（隱私模式／SSR 不炸）。
 */

import { WARMUP_SET_NOTE, TIMED_SET_NOTE, DROP_SET_NOTE, isWorkingSet } from './training-set-kind'
import { exerciseKey, findSameExercise } from './exercise-synonyms'

/** 取字串裡第一個整數（"4"→4、"10-12"→10、"力竭前 2 下"→2）；沒有回 null */
export function firstInt(s: string | number | null | undefined): number | null {
  if (s == null) return null
  if (typeof s === 'number') return Number.isFinite(s) ? Math.round(s) : null
  const m = String(s).match(/\d+/)
  return m ? parseInt(m[0], 10) : null
}

/** 「上次 140×6」的數字部分。沒重量（自體重）顯示 BW×次數；兩個都沒有回 null */
export function formatWeightReps(weight: number | null | undefined, reps: number | null | undefined): string | null {
  const w = weight == null ? null : Number(weight)
  const r = reps == null ? null : Number(reps)
  if ((w == null || w === 0) && r == null) return null
  const wStr = w == null || w === 0 ? 'BW' : String(Number.isInteger(w) ? w : Math.round(w * 10) / 10)
  return r == null ? `${wStr}` : `${wStr}×${r}`
}

/** 課表一個動作的處方文字：「4 組 × 6」。只有其中一個時照有的顯示 */
export function formatPrescription(sets?: string | null, reps?: string | null): string {
  const s = (sets || '').trim()
  const r = (reps || '').trim()
  if (s && r) return `${s} 組 × ${r}`
  if (s) return `${s} 組`
  return r
}

/** 預估時間（分鐘）：每組含休息約 3.2 分鐘，取 5 的倍數 */
export function estimateSessionMinutes(totalSets: number): number {
  if (totalSets <= 0) return 0
  return Math.max(5, Math.round((totalSets * 3.2) / 5) * 5)
}

/** 組間休息預設秒數：主項 180、其他 120 */
export function defaultRestSeconds(isMainLift: boolean): number {
  return isMainLift ? 180 : 120
}

/** 秒數 → m:ss */
export function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds))
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${m}:${String(r).padStart(2, '0')}`
}

// ─────────────────────────────────────────────
// 計時動作／技術練習／暖身動作的判定
// ─────────────────────────────────────────────

// 處方裡的時間：「5分鐘」「10-15分鐘」「呼氣縮15-20秒」「30s」「2 min」
const TIME_RX = /(\d+(?:\.\d+)?(?:\s*[-~～–]\s*\d+(?:\.\d+)?)?)\s*(分鐘|分|秒鐘|秒|min(?:ute)?s?(?![a-z])|sec(?:ond)?s?(?![a-z])|s(?![a-z]))/i

/**
 * 處方含「分鐘／秒」→ 計時動作，回顯示用的時間（「5 分鐘」「15-20 秒」）；不是回 null。
 * 先看次數欄、再看組數欄（教練有時把時間寫在組數那格）。
 */
export function timedPrescription(sets?: string | null, reps?: string | null): string | null {
  for (const raw of [reps, sets]) {
    const m = String(raw ?? '').match(TIME_RX)
    if (!m) continue
    const unit = /秒|sec|^s$/i.test(m[2]) ? '秒' : '分鐘'
    return `${m[1].replace(/\s+/g, '').replace(/[~～–]/g, '-')} ${unit}`
  }
  return null
}

/** 處方 RPE 的上限（「4」→4、「6-7」→7、「≤5」→5）；沒有數字回 null */
export function rpeCeiling(rpe: string | number | null | undefined): number | null {
  if (rpe == null) return null
  const nums = (String(rpe).match(/\d+(?:\.\d+)?/g) || []).map(Number).filter(n => n > 0 && n <= 10)
  return nums.length > 0 ? Math.max(...nums) : null
}

/** 處方 RPE ≤5 = 技術練習（例「空槓抓舉第一拉 RPE 4」）：休息 60 秒、不當主項 */
export function isTechniqueRpe(rpe: string | number | null | undefined): boolean {
  const c = rpeCeiling(rpe)
  return c != null && c <= 5
}

/** 動作名稱看得出是暖身／活動度 */
export const WARMUP_EXERCISE_NAME = /暖身|熱身|warm[\s-]?up|活動度|mobility/i

// ─────────────────────────────────────────────
// 記組畫面 ②：一組一列
// ─────────────────────────────────────────────

/** 組的種類：正式組／熱身組（組號顯示「熱」）／計時動作（沒有 kg，只有完成勾）／遞減組（組號顯示「遞」） */
export type SetKind = 'work' | 'warmup' | 'timed' | 'drop'

/**
 * 加做動作（選配、每天都做的腹肌）：不算主卡「動作數／組數」、不算記組畫面「x / N 組」與進度，
 * 但勾了照樣存成正式組（算訓練量、歷史、肌群統計）。
 * 規則：課表有 optional:true，或備註含「選配／加做／可略過／每天都做」，或名稱含「選配／加做」。
 * ⚠️ 唯一判斷點；主卡（planSetTotals）跟記組畫面（sessionStats）都靠 row.addon。
 */
export const ADDON_NOTE_RX = /選配|加做|可略過|每天都做/
export function isAddonExercise(ex: { name?: string | null; note?: string | null; optional?: boolean | null } | null | undefined): boolean {
  if (!ex) return false
  if (ex.optional === true) return true
  if (ADDON_NOTE_RX.test(String(ex.note ?? ''))) return true
  return /選配|加做/.test(String(ex.name ?? ''))
}

/** 舊草稿沒有 kind → 當正式組 */
export const setKindOf = (r: { kind?: SetKind | null }): SetKind => r.kind ?? 'work'

/** 記組畫面的一列＝一組（DB training_sets 本來就一組一列） */
export interface SessionSetRow {
  /** 前端用的 key（不送 API） */
  id: string
  exercise_name: string
  muscle_group: string
  weight: number | null
  reps: number | null
  rpe: number | null
  is_main_lift: boolean
  /** 勾了＝這組做完（只有勾了的組會存） */
  done: boolean
  /** 學員自己改過 kg／次數 → 不再被「自動帶入」覆蓋 */
  touched: boolean
  /** 「上次」欄：同一動作上次同位置那組 */
  prevWeight: number | null
  prevReps: number | null
  /** 以下為第五輪新增，全部可選（舊草稿沒有 → 視為正式組、沒略過） */
  kind?: SetKind
  /** 略過這個動作：不存、不算剩餘組數 */
  skipped?: boolean
  /** DB 原本的 note（熱身／計時以外的其他備註，重存時原樣帶回去） */
  note?: string | null
  /** 加做動作的組（見 isAddonExercise）：不算 x / N 組與進度，但算訓練量 */
  addon?: boolean
}

/** 算進訓練量／PR 的組：正式組、沒略過（含加做） */
const isCountable = (r: SessionSetRow) => !r.skipped && setKindOf(r) === 'work'
/** 算進「x / N 組」的組：正式組、沒略過、不是加做 */
const isPlanned = (r: SessionSetRow) => isCountable(r) && !r.addon

/** 每個動作的處方與教練備註（畫卡片標題用，不送 API） */
export interface SessionExerciseMeta {
  rx: string
  rpe: string | null
  note: string | null
  /** 計時動作的處方時間（「5 分鐘」）；null／沒有 = 一般動作 */
  timed?: string | null
  /** 換動作：原本課表上的名稱 */
  replacedFrom?: string | null
  /** 換動作：原動作的教練備註（換了之後照樣顯示「原動作（面拉）教練備註：…」） */
  replacedNote?: string | null
  /** 加做動作（見 isAddonExercise） */
  addon?: boolean
}

/** 換動作後新動作的 meta：處方沿用原本那格；教練備註保留成「原動作備註」（連換兩次也追回最初那個） */
export function metaForReplacement(src: SessionExerciseMeta, from: string): SessionExerciseMeta {
  return {
    rx: src.rx,
    rpe: src.rpe,
    note: null,
    timed: src.timed ?? null,
    replacedFrom: src.replacedFrom ?? from,
    replacedNote: src.replacedFrom ? (src.replacedNote ?? null) : (src.note ?? null),
    addon: src.addon ?? false,
  }
}

export interface SessionDraft {
  v: 1
  date: string
  trainingType: string | null
  planDow: number | null
  startedAt: number
  updatedAt: number
  rows: SessionSetRow[]
  meta: Record<string, SessionExerciseMeta>
  /**
   * 這份草稿建立時，畫面載入過的 DB 組（training_sets.id）。存檔只取代這些組。
   * 舊草稿沒有 → 退回舊規則（見 mergeDraftWithSaved）。
   */
  loadedIds?: string[]
}

type DbSet = {
  exercise_name: string
  muscle_group?: string | null
  set_number?: number | null
  weight?: number | string | null
  reps?: number | null
  rpe?: number | string | null
  is_main_lift?: boolean | null
  note?: string | null
}
export type LastByExercise = Record<string, {
  weight?: number | string | null
  reps?: number | null
  num_sets?: number | null
  muscle_group?: string | null
  /** 那一天這個動作的每一組正式組（API 新欄位；舊回應沒有 → 用 weight×reps×num_sets 估） */
  sets?: Array<{ weight?: number | string | null; reps?: number | null }> | null
}>

const toNum = (v: number | string | null | undefined): number | null => {
  if (v == null || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

let idSeq = 0
const newId = () => `s${Date.now().toString(36)}${(idSeq++).toString(36)}`

/**
 * 勾完一組之後休息幾秒；null = 不休息（計時動作做完直接下一個）。
 * 規則（F2）：計時 → 不休息；熱身組 → 60；暖身／活動度動作 → 60；處方 RPE ≤5（技術練習）→ 60；
 * 其餘主項 180、輔助 120。
 */
export function restSecondsFor(
  row: Pick<SessionSetRow, 'exercise_name' | 'is_main_lift' | 'kind'>,
  meta?: Pick<SessionExerciseMeta, 'rpe' | 'timed'> | null
): number | null {
  const kind = setKindOf(row)
  if (kind === 'timed' || meta?.timed) return null
  if (kind === 'warmup') return 60
  if (WARMUP_EXERCISE_NAME.test(row.exercise_name)) return 60
  if (isTechniqueRpe(meta?.rpe)) return 60
  return defaultRestSeconds(row.is_main_lift)
}

/** 同一動作上次「第 index 組」（只看正式組）：先找上次同類型那天的逐組，沒有再用該動作自己的上一次 */
export function prevForSet(
  exercise: string,
  index: number,
  lastSameTypeSets: DbSet[],
  lastByExercise: LastByExercise
): { weight: number | null; reps: number | null } {
  const same = lastSameTypeSets
    .filter(s => s.exercise_name === exercise && isWorkingSet(s))
    .sort((a, b) => (a.set_number ?? 0) - (b.set_number ?? 0))
  const hit = same[index] ?? same[same.length - 1]
  if (hit) return { weight: toNum(hit.weight), reps: hit.reps ?? null }
  const last = lastByExercise[exercise]
  if (last) return { weight: toNum(last.weight), reps: last.reps ?? null }
  return { weight: null, reps: null }
}

/** DB 列的 id（只收字串；GET 回的是 training_sets.id） */
export function savedSetIds(saved: Array<{ id?: unknown }>): string[] {
  return saved.map(s => s.id).filter((id): id is string => typeof id === 'string' && id.length > 0)
}

/**
 * 有草稿時，草稿列＋DB 今天已存的組要怎麼合：
 * - 草稿有 loadedIds（新版）：草稿當時載入過的組已經在草稿裡 → 只把「之後才出現」的組（例：AI 助理經 MCP 追加）接在後面顯示。
 * - 舊草稿（沒 loadedIds）或過期草稿（loadedIds 有的已不在 DB）：照舊規則，草稿沒有的動作才從 DB 補（同名動作以草稿為準）。
 * 回傳的 loadedIds ＝ 這次畫面載入的全部 DB 組 → 存檔時只取代這些，之後再進來的組不會被刪。
 */
export function mergeDraftWithSaved(
  draft: Pick<SessionDraft, 'rows' | 'loadedIds'>,
  saved: Array<DbSet & { id?: unknown }>,
  lastSameTypeSets: DbSet[],
  lastByExercise: LastByExercise,
): { rows: SessionSetRow[]; loadedIds: string[] } {
  let extra: typeof saved
  const savedIdSet = new Set(savedSetIds(saved))
  // 草稿記得的組有的已經不在 DB → 別的分頁／裝置在草稿之後存過檔，DB 裡是它換上的新列。
  // 這時照 id 合會把同一批組顯示兩份（草稿一份＋DB 新列一份）→ 退回舊規則：同名動作以草稿為準。
  const stale = Array.isArray(draft.loadedIds) && draft.loadedIds.some(id => !savedIdSet.has(id))
  if (Array.isArray(draft.loadedIds) && !stale) {
    const known = new Set(draft.loadedIds)
    extra = saved.filter(s => !(typeof s.id === 'string' && known.has(s.id)))
  } else {
    const inDraft = new Set(draft.rows.map(r => r.exercise_name))
    extra = saved.filter(s => !inDraft.has(s.exercise_name))
  }
  return {
    rows: [...draft.rows, ...rowsFromSaved(extra, lastSameTypeSets, lastByExercise)],
    loadedIds: savedSetIds(saved),
  }
}

/**
 * 存檔結果不明（網路斷、回應讀不到）時，重讀 DB 後算出「下次存檔要取代哪些組」：
 * - 上次送出的 replaceIds 裡還在 DB 的（存檔沒成功 → 舊列還在）
 * - 加上 DB 裡跟這次送出內容一模一樣的新列（存檔其實成功 → 那些是自己剛寫的）
 * 其他列（例：AI 助理經 MCP 追加）不算進去 → 下次存檔不會刪它們；剛寫的也不會重複一份。
 */
export function reconcileLoadedIds(
  dbRows: Array<DbSet & { id?: unknown }>,
  sentIds: readonly string[],
  sent: ReadonlyArray<{ exercise_name: string; set_number: number; weight: number | null; reps: number | null; rpe: number | null; note: string | null }>,
): string[] {
  const key = (r: { exercise_name: string; set_number?: number | null; weight?: number | string | null; reps?: number | null; rpe?: number | string | null; note?: string | null }) =>
    // note 不放進比對：伺服器存檔時會清掉 < > 等字元，送出的 note 跟 DB 的不一定一樣
    [r.exercise_name, r.set_number ?? '', toNum(r.weight) ?? '', r.reps ?? '', toNum(r.rpe) ?? ''].join('|')
  const pending = new Map<string, number>()
  for (const s of sent) pending.set(key(s), (pending.get(key(s)) ?? 0) + 1)
  const prev = new Set(sentIds)
  const out: string[] = []
  for (const r of dbRows) {
    if (typeof r.id !== 'string' || !r.id) continue
    if (prev.has(r.id)) { out.push(r.id); continue }
    const k = key(r)
    const n = pending.get(k) ?? 0
    if (n > 0) { out.push(r.id); pending.set(k, n - 1) }
  }
  return out
}

/** 今天已存的組（DB）→ 記組列，全部算「已完成」（重新存檔時一起送，不會被整天覆蓋刪掉） */
export function rowsFromSaved(saved: DbSet[], lastSameTypeSets: DbSet[], lastByExercise: LastByExercise): SessionSetRow[] {
  const order: string[] = []
  const byEx: Record<string, DbSet[]> = {}
  for (const s of saved) {
    if (!byEx[s.exercise_name]) { byEx[s.exercise_name] = []; order.push(s.exercise_name) }
    byEx[s.exercise_name].push(s)
  }
  return order.flatMap(name => {
    let workIdx = 0
    return [...byEx[name]]
      .sort((a, b) => (a.set_number ?? 0) - (b.set_number ?? 0))
      .map((s): SessionSetRow => {
        const note = s.note?.trim() || null
        const kind: SetKind = note === WARMUP_SET_NOTE ? 'warmup' : note === TIMED_SET_NOTE ? 'timed' : note === DROP_SET_NOTE ? 'drop' : 'work'
        // 「上次」只對正式組（熱身／計時不跟上次比）
        const prev = kind === 'work' ? prevForSet(name, workIdx++, lastSameTypeSets, lastByExercise) : { weight: null, reps: null }
        return {
          id: newId(),
          exercise_name: name,
          muscle_group: s.muscle_group || '',
          weight: kind === 'timed' ? null : toNum(s.weight),
          reps: s.reps ?? null,
          rpe: toNum(s.rpe),
          is_main_lift: !!s.is_main_lift,
          done: true,
          touched: true,
          prevWeight: prev.weight,
          prevReps: prev.reps,
          kind,
          note: kind === 'work' ? note : null,
        }
      })
  })
}

/**
 * 課表當骨架：每個動作照處方組數開列，kg／次數先帶「上次同位置」的數字（沒有就帶處方次數）。
 * 學員數字跟上次一樣時只要點 ✓。
 * 處方是時間（「5分鐘」「呼氣縮15-20秒」）→ 計時動作：沒有 kg，次數欄存處方第一個數字，不帶上次。
 */
export function rowsFromPlan(
  exercises: { name: string; sets?: string; reps?: string; note?: string; optional?: boolean }[],
  mainLift: string | null,
  lastSameTypeSets: DbSet[],
  lastByExercise: LastByExercise
): SessionSetRow[] {
  return exercises
    .filter(ex => ex?.name && ex.name.trim())
    .flatMap(ex => {
      const name = ex.name.trim()
      const prevCount = lastByExercise[name]?.num_sets ?? null
      const timed = timedPrescription(ex.sets, ex.reps)
      // 組數欄本身寫的是時間（「5分鐘」）→ 那不是組數，當 1 組
      const setsIsTime = timed != null && timedPrescription(ex.sets, null) != null
      const count = Math.min(20, Math.max(1, (setsIsTime ? null : firstInt(ex.sets)) ?? (timed ? 1 : prevCount) ?? 3))
      const planReps = firstInt(ex.reps) ?? (setsIsTime ? firstInt(ex.sets) : null)
      const addon = isAddonExercise(ex)
      if (timed) {
        return Array.from({ length: count }, (): SessionSetRow => ({
          id: newId(),
          exercise_name: name,
          muscle_group: lastByExercise[name]?.muscle_group || '',
          weight: null,
          reps: planReps,
          rpe: null,
          is_main_lift: false,
          done: false,
          touched: false,
          prevWeight: null,
          prevReps: null,
          kind: 'timed',
          addon,
        }))
      }
      return Array.from({ length: count }, (_, i): SessionSetRow => {
        const prev = prevForSet(name, i, lastSameTypeSets, lastByExercise)
        return {
          id: newId(),
          exercise_name: name,
          muscle_group: lastByExercise[name]?.muscle_group || '',
          weight: prev.weight,
          reps: prev.reps ?? planReps,
          rpe: null,
          is_main_lift: name === mainLift,
          done: false,
          touched: false,
          prevWeight: prev.weight,
          prevReps: prev.reps,
          kind: 'work',
          addon,
        }
      })
    })
}

/**
 * 今天 DB 已經存過組、又沒有草稿時，記組畫面要開的列：
 * - 已存的組照原樣（全部算已完成）
 * - 課表上「沒有對應已存組」的動作照課表接在後面
 *   - opts.skipRest＝true（這天有 AI 助理經 MCP 寫入的組，見 lib/mcp/set-source.ts）→ 預設標成「已略過」（摺疊顯示，可恢復），
 *     按「完成訓練」不會因為這些動作跳「還有 N 組沒勾」確認卡。例：AI 助理補登了一整天，沒做的暖身不該被當成「還沒勾」。
 *   - 否則（學員自己在網頁存過，例如練到一半先存檔）→ 照常帶出、可接著勾，沒勾按完成照樣確認（原行為）。
 * 名稱比對用同義詞表（lib/exercise-synonyms.ts）：「器械側飛鳥」已存＝課表的「器械側平舉」做過了，不重複補。
 * ⚠️ 今天還沒存過任何組 → 不走這支（照 rowsFromPlan 開課表、沒勾照樣確認）。
 */
export function rowsForSavedDay(
  saved: DbSet[],
  planExercises: { name: string; sets?: string; reps?: string; note?: string; optional?: boolean }[],
  mainLift: string | null,
  lastSameTypeSets: DbSet[],
  lastByExercise: LastByExercise,
  opts: { skipRest?: boolean } = {}
): SessionSetRow[] {
  const savedKeys = new Set(saved.map(s => exerciseKey(s.exercise_name)))
  const rest = planExercises.filter(ex => ex?.name?.trim() && !savedKeys.has(exerciseKey(ex.name)))
  const restRows = rowsFromPlan(rest, mainLift, lastSameTypeSets, lastByExercise)
  return [
    ...rowsFromSaved(saved, lastSameTypeSets, lastByExercise),
    ...(opts.skipRest ? restRows.map(r => ({ ...r, skipped: true })) : restRows),
  ]
}

/**
 * 已存的動作名稱跟課表寫法不同但是同一個動作（同義詞）→ 回 { 已存名稱: 課表名稱 }，
 * 讓畫面沿用課表那格的處方／教練備註／加做標記。名稱一字不差的不列。
 */
export function savedToPlanNames(savedNames: readonly string[], planNames: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const n of savedNames) {
    if (!n || planNames.includes(n)) continue
    const hit = findSameExercise(n, planNames)
    if (hit && hit !== n) out[n] = hit
  }
  return out
}

/**
 * 課表卡（主卡「N 組／~M 分鐘」）用的組數，跟記組畫面同一套規則：
 * 照 rowsFromPlan 開列，再用 sessionStats 數正式組（計時動作不算進組數）。
 * allSets 含計時動作——給預估時間用（那 5 分鐘呼吸人還是要做）。
 * ⚠️ 別在元件裡再用 firstInt(ex.sets) 自己加總，會跟記組畫面「0 / N 組」對不上（2026-12-02 走查 28 vs 27）。
 */
export function planSetTotals(
  exercises: { name: string; sets?: string; reps?: string; note?: string; optional?: boolean }[]
): { workSets: number; allSets: number; mainExercises: number; addonExercises: number; addonSets: number } {
  const rows = rowsFromPlan(exercises, null, [], {})
  const st = sessionStats(rows)
  // 動作數：排除計時暖身與加做（跟組數同一把尺；2026-12-02 走查「8 動作／21 組」兩種口徑）
  const names = exerciseOrder(rows)
  const kindOfEx = (n: string) => rows.filter(r => r.exercise_name === n)
  const mainExercises = names.filter(n => kindOfEx(n).some(r => setKindOf(r) === 'work' && !r.addon)).length
  const addonExercises = names.filter(n => kindOfEx(n).some(r => setKindOf(r) === 'work' && r.addon)).length
  return { workSets: st.total, allSets: rows.length, mainExercises, addonExercises, addonSets: st.addonTotal }
}

/** 依課表把列標成加做（DB 讀回來的列不知道是不是加做） */
export function markAddonRows(rows: SessionSetRow[], addonNames: ReadonlySet<string>): SessionSetRow[] {
  if (addonNames.size === 0) return rows
  return rows.map(r => (addonNames.has(r.exercise_name) && !r.addon ? { ...r, addon: true } : r))
}

/** 沒課表：用上次同類型那天的逐組當骨架（熱身／計時照原樣） */
export function rowsFromLastSession(lastSameTypeSets: DbSet[]): SessionSetRow[] {
  return rowsFromSaved(lastSameTypeSets, lastSameTypeSets, {}).map(r => ({ ...r, rpe: null, done: false, touched: false, note: null }))
}

/** 動作依第一次出現的順序 */
export function exerciseOrder(rows: SessionSetRow[]): string[] {
  const seen: string[] = []
  for (const r of rows) if (!seen.includes(r.exercise_name)) seen.push(r.exercise_name)
  return seen
}

/**
 * 改某組的 kg／次數：這組標 touched；同動作「後面、還沒勾、沒手動改過」的組自動帶同一個數字。
 * （改一次重量，後面每組都跟著改 → 改重量 ≤3 下）
 * F6：熱身組改數字不往後帶；正式組改數字也不會帶到熱身組。略過的組不動。
 */
export function editSetValue(
  rows: SessionSetRow[],
  id: string,
  field: 'weight' | 'reps' | 'rpe',
  value: number | null
): SessionSetRow[] {
  const idx = rows.findIndex(r => r.id === id)
  if (idx < 0) return rows
  const target = rows[idx]
  const propagate = field !== 'rpe' && setKindOf(target) === 'work'
  return rows.map((r, i) => {
    if (i === idx) return { ...r, [field]: value, touched: field === 'rpe' ? r.touched : true }
    if (
      propagate && i > idx && r.exercise_name === target.exercise_name &&
      !r.done && !r.touched && !r.skipped && setKindOf(r) === 'work'
    ) {
      return { ...r, [field]: value }
    }
    return r
  })
}

export function toggleSetDone(rows: SessionSetRow[], id: string): SessionSetRow[] {
  return rows.map(r => (r.id === id ? { ...r, done: !r.done, touched: true } : r))
}

/** ＋加一組：複製這個動作最後一組的數字，接在它後面（未完成） */
export function addSetToExercise(rows: SessionSetRow[], exercise: string): SessionSetRow[] {
  let lastIdx = -1
  rows.forEach((r, i) => { if (r.exercise_name === exercise) lastIdx = i })
  if (lastIdx < 0) return rows
  const src = rows[lastIdx]
  // 加出來的組在上次沒有對應位置 →「上次」欄留空；從熱身組複製的算正式組，計時動作還是計時
  const copy: SessionSetRow = {
    ...src, id: newId(), done: false, touched: false, rpe: null, prevWeight: null, prevReps: null,
    kind: setKindOf(src) === 'timed' ? 'timed' : 'work', skipped: false, note: null,
  }
  return [...rows.slice(0, lastIdx + 1), copy, ...rows.slice(lastIdx + 1)]
}

/** 遞減組（drop set）：接在這個動作最後一列後面；不算組數、不算訓練量（note='遞減'） */
export function addDropSet(rows: SessionSetRow[], exercise: string): SessionSetRow[] {
  let lastIdx = -1
  rows.forEach((r, i) => { if (r.exercise_name === exercise) lastIdx = i })
  if (lastIdx < 0) return rows
  const src = rows[lastIdx]
  if (setKindOf(src) === 'timed') return rows
  const drop: SessionSetRow = {
    id: newId(), exercise_name: exercise, muscle_group: src.muscle_group, weight: null, reps: null, rpe: null,
    is_main_lift: src.is_main_lift, done: false, touched: false, prevWeight: null, prevReps: null, kind: 'drop',
    addon: src.addon,
  }
  return [...rows.slice(0, lastIdx + 1), drop, ...rows.slice(lastIdx + 1)]
}

/**
 * B-a 換順序：把這個動作「所有列」整塊跟上一個／下一個動作對調。
 * 組的 id、勾選、數字全部原樣跟著動作走（不丟組、不錯位）。到頂／到底不動。
 */
export function moveExercise(rows: SessionSetRow[], exercise: string, dir: -1 | 1): SessionSetRow[] {
  const order = exerciseOrder(rows)
  const i = order.indexOf(exercise)
  const j = i + dir
  if (i < 0 || j < 0 || j >= order.length) return rows
  const next = [...order]
  ;[next[i], next[j]] = [next[j], next[i]]
  return applyExerciseOrder(rows, next)
}

/** 依動作名單重排（名單沒列到的動作照原順序接在後面）；同一動作內各列順序不變 */
export function applyExerciseOrder(rows: SessionSetRow[], order: readonly string[]): SessionSetRow[] {
  const cur = exerciseOrder(rows)
  const final: string[] = []
  for (const n of [...order, ...cur]) if (cur.includes(n) && !final.includes(n)) final.push(n)
  return final.flatMap(n => rows.filter(r => r.exercise_name === n))
}

/** 刪掉整個動作（所有列）。元件那邊配「復原」 */
export function removeExercise(rows: SessionSetRow[], exercise: string): SessionSetRow[] {
  return rows.filter(r => r.exercise_name !== exercise)
}

/** 刪掉這個動作最後一組 */
export function removeLastSet(rows: SessionSetRow[], exercise: string): SessionSetRow[] {
  let lastIdx = -1
  rows.forEach((r, i) => { if (r.exercise_name === exercise) lastIdx = i })
  if (lastIdx < 0) return rows
  return rows.filter((_, i) => i !== lastIdx)
}

/** 照上一組填：這個動作第一組沒勾的，填入「前一個同種類的組」的 kg／次數／RPE（正式組不拿熱身組的數字） */
export function fillFromPreviousSet(rows: SessionSetRow[], exercise: string): SessionSetRow[] {
  const exRows = rows.filter(r => r.exercise_name === exercise && !r.skipped)
  const nextIdx = exRows.findIndex(r => !r.done)
  if (nextIdx <= 0) return rows
  const wantKind = setKindOf(exRows[nextIdx])
  const from = exRows.slice(0, nextIdx).reverse().find(r => setKindOf(r) === wantKind)
  if (!from) return rows
  const targetId = exRows[nextIdx].id
  return rows.map(r => (r.id === targetId ? { ...r, weight: from.weight, reps: from.reps, rpe: from.rpe, touched: true } : r))
}

/**
 * 加一個新動作（B-e／B-g）：組數＝上次做這個動作的組數（沒有就 3）；kg／次數預填上次同位置（ghost、沒勾）；
 * 肌群從上次紀錄或動作庫帶（原本存空字串）。已經在畫面上的動作 → 不重複加，回原 rows。
 * 自訂名稱（動作庫找不到）照樣可以加。
 */
export function addExercise(
  rows: SessionSetRow[],
  name: string,
  opts: { sets?: number; lastSameTypeSets?: DbSet[]; lastByExercise?: LastByExercise; muscleOf?: (name: string) => string | null } | number = {}
): SessionSetRow[] {
  const o = typeof opts === 'number' ? { sets: opts } : opts
  const n = name.trim()
  if (!n || rows.some(r => r.exercise_name === n)) return rows
  const lastSame = o.lastSameTypeSets ?? []
  const byEx = o.lastByExercise ?? {}
  const count = Math.min(20, Math.max(1, o.sets ?? byEx[n]?.num_sets ?? 3))
  const muscle = byEx[n]?.muscle_group || o.muscleOf?.(n) || ''
  const fresh = Array.from({ length: count }, (_, i): SessionSetRow => {
    const prev = prevForSet(n, i, lastSame, byEx)
    return {
      id: newId(), exercise_name: n, muscle_group: muscle, weight: prev.weight, reps: prev.reps, rpe: null,
      is_main_lift: false, done: false, touched: false, prevWeight: prev.weight, prevReps: prev.reps, kind: 'work',
    }
  })
  return [...rows, ...fresh]
}

/** F6：點組號切換「正式組 ↔ 熱身組」（計時動作不能切） */
export function toggleWarmup(rows: SessionSetRow[], id: string): SessionSetRow[] {
  return rows.map((r): SessionSetRow => {
    if (r.id !== id) return r
    const k = setKindOf(r)
    if (k === 'timed') return r
    return k === 'warmup' || k === 'drop' ? { ...r, kind: 'work' } : { ...r, kind: 'warmup', prevWeight: null, prevReps: null }
  })
}

/** F6：「＋ 加熱身組」：在這個動作第 1 組前面插一組熱身（數字空白，學員自己填） */
export function addWarmupSet(rows: SessionSetRow[], exercise: string): SessionSetRow[] {
  const firstIdx = rows.findIndex(r => r.exercise_name === exercise)
  if (firstIdx < 0) return rows
  const src = rows[firstIdx]
  if (setKindOf(src) === 'timed') return rows
  const warm: SessionSetRow = {
    id: newId(), exercise_name: exercise, muscle_group: src.muscle_group, weight: null, reps: null, rpe: null,
    is_main_lift: src.is_main_lift, done: false, touched: false, prevWeight: null, prevReps: null, kind: 'warmup',
  }
  return [...rows.slice(0, firstIdx), warm, ...rows.slice(firstIdx)]
}

/** F4：略過這個動作＝沒勾的組全部標略過（不存、不算剩餘）；已勾的保留 */
export function skipExercise(rows: SessionSetRow[], exercise: string): SessionSetRow[] {
  return rows.map(r => (r.exercise_name === exercise && !r.done ? { ...r, skipped: true } : r))
}

/** F4：恢復略過的組 */
export function unskipExercise(rows: SessionSetRow[], exercise: string): SessionSetRow[] {
  return rows.map(r => (r.exercise_name === exercise && r.skipped ? { ...r, skipped: false } : r))
}

/**
 * F5：換動作。這個動作「還沒勾、沒略過」的組改成新名稱（已勾的保留原名），位置不變、總組數不變；
 * 「上次」欄與預填重新用新名稱的上次紀錄算。
 */
export function replaceExercise(
  rows: SessionSetRow[],
  from: string,
  to: string,
  lastSameTypeSets: DbSet[],
  lastByExercise: LastByExercise,
  /** B-c：true（預設）＝已勾的組留在原動作名下；false＝已勾的組刪掉（那幾格改成新動作、取消勾選，組數不變） */
  opts: { keepDone?: boolean; muscleOf?: (name: string) => string | null } = {}
): SessionSetRow[] {
  const name = to.trim()
  if (!name || name === from) return rows
  const keepDone = opts.keepDone !== false
  const muscle = lastByExercise[name]?.muscle_group || opts.muscleOf?.(name) || ''
  let workIdx = 0
  return rows.map((r): SessionSetRow => {
    if (r.exercise_name !== from || r.skipped || (r.done && keepDone)) return r
    const kind = setKindOf(r)
    const base: SessionSetRow = { ...r, exercise_name: name, muscle_group: muscle, is_main_lift: false, rpe: null, done: false, touched: false, note: null }
    if (kind !== 'work') return base
    const prev = prevForSet(name, workIdx++, lastSameTypeSets, lastByExercise)
    return { ...base, weight: prev.weight, reps: prev.reps ?? r.reps, prevWeight: prev.weight, prevReps: prev.reps }
  })
}

/** F7：還沒勾、也沒略過的組（依動作順序）：[{ name: '面拉', count: 2 }, …] */
export function remainingSets(rows: SessionSetRow[]): Array<{ name: string; count: number }> {
  const out: Array<{ name: string; count: number }> = []
  for (const r of rows) {
    if (r.done || r.skipped || r.addon || setKindOf(r) === 'drop') continue
    const hit = out.find(x => x.name === r.exercise_name)
    if (hit) hit.count += 1
    else out.push({ name: r.exercise_name, count: 1 })
  }
  return out
}

/**
 * N3：確認卡用的「還沒勾」明細。組數只算正式組（跟頂端「已完成 x / y 組」同一把尺）；
 * 計時動作另外以「個動作」計；熱身組只在清單裡提，不進標題數字。
 */
export interface RemainingBreakdown {
  /** 還沒勾的正式組數 */
  workSets: number
  /** 還有沒做的計時動作「個數」（不是組數） */
  timedExercises: number
  /** 還沒勾的熱身組數 */
  warmupSets: number
  items: Array<{ name: string; work: number; warmup: number; timed: number }>
}

export function remainingBreakdown(rows: SessionSetRow[]): RemainingBreakdown {
  const items: RemainingBreakdown['items'] = []
  for (const r of rows) {
    // 加做、遞減組是可做可不做的，不擋存檔確認
    if (r.done || r.skipped || r.addon || setKindOf(r) === 'drop') continue
    let hit = items.find(x => x.name === r.exercise_name)
    if (!hit) { hit = { name: r.exercise_name, work: 0, warmup: 0, timed: 0 }; items.push(hit) }
    const k = setKindOf(r)
    if (k === 'timed') hit.timed += 1
    else if (k === 'warmup') hit.warmup += 1
    else hit.work += 1
  }
  return {
    workSets: items.reduce((s, x) => s + x.work, 0),
    timedExercises: items.filter(x => x.timed > 0).length,
    warmupSets: items.reduce((s, x) => s + x.warmup, 0),
    items,
  }
}

/** 確認卡標題：「還有 7 組沒勾（另外 2 個計時動作沒做）」 */
export function formatRemainingHeadline(b: RemainingBreakdown): string {
  const timedStr = b.timedExercises > 0 ? `${b.timedExercises} 個計時動作沒做` : ''
  if (b.workSets > 0) return `還有 ${b.workSets} 組沒勾${timedStr ? `（另外 ${timedStr}）` : ''}`
  if (timedStr) return `還有 ${timedStr}${b.warmupSets > 0 ? `（另外熱身 ${b.warmupSets} 組沒勾）` : ''}`
  if (b.warmupSets > 0) return `還有熱身 ${b.warmupSets} 組沒勾`
  return ''
}

/** 確認卡清單：「槓鈴划船 2 組、面拉 1 組＋熱身 1 組、真空（計時）」 */
export function formatRemainingItems(b: RemainingBreakdown): string {
  return b.items.map(x => {
    if (x.timed > 0) return `${x.name}（計時）`
    if (x.work > 0) return `${x.name} ${x.work} 組${x.warmup > 0 ? `＋熱身 ${x.warmup} 組` : ''}`
    return `${x.name} 熱身 ${x.warmup} 組`
  }).join('、')
}

/** N2：一個動作的組數拆分（略過的不算） */
export function exerciseSetCounts(rows: SessionSetRow[], exercise: string) {
  let workDone = 0, workTotal = 0, warmupDone = 0, warmupTotal = 0, dropDone = 0, dropTotal = 0, skipped = 0
  for (const r of rows) {
    if (r.exercise_name !== exercise) continue
    if (r.skipped) { skipped += 1; continue }
    const k = setKindOf(r)
    if (k === 'warmup') { warmupTotal += 1; if (r.done) warmupDone += 1 }
    else if (k === 'drop') { dropTotal += 1; if (r.done) dropDone += 1 }
    else { workTotal += 1; if (r.done) workDone += 1 }
  }
  return { workDone, workTotal, warmupDone, warmupTotal, dropDone, dropTotal, skipped }
}

/**
 * N2：收起的動作卡小字。組數只算正式組，熱身另外寫：「4/4 組 · 熱身 1 · 最佳 75×6」；
 * 沒熱身就不寫熱身；計時動作只寫「完成」。
 */
export function formatCollapsedLine(rows: SessionSetRow[], exercise: string, opts: { timed: boolean; best?: string | null }): string {
  const c = exerciseSetCounts(rows, exercise)
  const parts: string[] = []
  if (opts.timed) parts.push('完成')
  else if (c.workTotal > 0) parts.push(`${c.workDone}/${c.workTotal} 組`)
  if (!opts.timed && c.warmupDone > 0) parts.push(`熱身 ${c.warmupDone}`)
  if (!opts.timed && c.dropDone > 0) parts.push(`遞減 ${c.dropDone}`)
  if (opts.best) parts.push(`最佳 ${opts.best}`)
  if (c.skipped > 0) parts.push(`略過 ${c.skipped} 組`)
  return parts.join(' · ')
}

/**
 * N1：開始休息／底部列長高時要捲多少（正＝往下捲）。
 * 依優先序讓：① 下一組那列 ② 卡片底部（按鈕列）③ 動作標題 留在「頂列下緣～底部列上緣」之間；
 * 放不下時犧牲優先序低的。在可行範圍內挑最小移動量（已經看得到就不動）。
 */
export function restScrollDelta(p: {
  focusTop: number
  focusBottom: number
  cardBottom: number
  headingTop: number
  topLimit: number
  bottomLimit: number
}): number {
  // 每個限制都是 delta 的區間 [lo, hi]
  let lo = p.focusBottom - p.bottomLimit
  let hi = p.focusTop - p.topLimit
  if (lo > hi) return lo // 連一列都放不下（極端小螢幕）：至少讓那列底部露出來
  const tighten = (l: number, h: number) => {
    const nl = Math.max(lo, l)
    const nh = Math.min(hi, h)
    if (nl <= nh) { lo = nl; hi = nh }
  }
  tighten(p.cardBottom - p.bottomLimit, Infinity)
  tighten(-Infinity, p.headingTop - p.topLimit)
  return Math.min(hi, Math.max(lo, 0))
}

/**
 * 存檔 payload：只送「勾了」的組；set_number 以動作為單位連續編號（跟 expandSetRows 結果一致）。
 * 熱身組 note='熱身'、計時動作 note='計時'（照存，統計排除）；正式組帶回原本的 note。
 * ⚠️ /api/training-sets POST 會取代 replaceIds（畫面載入過的組）→ rows 必須包含這些組（rowsFromSaved 已標 done），
 *    否則它們會被刪。畫面載入之後才寫進 DB 的組不在 replaceIds 裡，不受影響。
 */
export function sessionRowsToPayload(rows: SessionSetRow[]): Array<{
  exercise_name: string
  muscle_group: string | null
  set_number: number
  weight: number | null
  reps: number | null
  rpe: number | null
  is_main_lift: boolean
  note: string | null
}> {
  const counter: Record<string, number> = {}
  return rows
    .filter(r => r.done && !r.skipped && r.exercise_name.trim())
    .map(r => {
      const name = r.exercise_name.trim()
      counter[name] = (counter[name] ?? 0) + 1
      const kind = setKindOf(r)
      return {
        exercise_name: name,
        muscle_group: r.muscle_group || null,
        set_number: counter[name],
        weight: kind === 'timed' ? null : r.weight,
        reps: r.reps,
        rpe: r.rpe,
        is_main_lift: r.is_main_lift,
        note: kind === 'warmup' ? WARMUP_SET_NOTE : kind === 'timed' ? TIMED_SET_NOTE : kind === 'drop' ? DROP_SET_NOTE : (r.note ?? null),
      }
    })
}

/**
 * 頂端 KPI：已完成組數、訓練量、跟上次同進度比。口徑見 design.md §3：
 * doneCount／total ＝ 正式組、不含加做（主卡組數也用這個 → #258 主卡＝記組畫面）；
 * tonnage／deltaPct ＝ 勾完的正式組（含加做；不含熱身、計時、遞減、略過）；
 * progressDone／progressTotal 給進度條（含熱身、計時；不含略過、加做、遞減）；
 * anyDone ＝ 有沒有勾任何一列（能不能存）。
 */
export function sessionStats(rows: SessionSetRow[]) {
  const live = rows.filter(r => !r.skipped)
  const planned = rows.filter(isPlanned)
  const addon = rows.filter(r => isCountable(r) && r.addon)
  const done = rows.filter(isCountable).filter(r => r.done)
  const progress = live.filter(r => !r.addon && setKindOf(r) !== 'drop')
  const tonnage = done.reduce((s, r) => s + (r.weight || 0) * (r.reps || 0), 0)
  let cur = 0
  let prev = 0
  for (const r of done) {
    if (r.prevWeight != null && r.prevReps != null && r.prevWeight > 0) {
      cur += (r.weight || 0) * (r.reps || 0)
      prev += r.prevWeight * r.prevReps
    }
  }
  const deltaPct = prev > 0 ? Math.round(((cur - prev) / prev) * 100) : null
  return {
    doneCount: planned.filter(r => r.done).length,
    total: planned.length,
    addonDone: addon.filter(r => r.done).length,
    addonTotal: addon.length,
    dropDone: live.filter(r => r.done && setKindOf(r) === 'drop').length,
    tonnage: Math.round(tonnage),
    deltaPct,
    progressDone: progress.filter(r => r.done).length,
    progressTotal: progress.length,
    anyDone: live.some(r => r.done),
  }
}

/** Epley 推估 1RM */
export function e1rm(weight: number | null | undefined, reps: number | null | undefined): number | null {
  if (!weight || !reps || weight <= 0 || reps <= 0) return null
  return weight * (1 + reps / 30)
}

/** 歷史最佳推估 1RM（只算 date 之前；熱身／計時不算） */
export function bestE1rmByExercise(history: Array<DbSet & { date: string }>, beforeDate: string): Record<string, number> {
  const best: Record<string, number> = {}
  for (const s of history) {
    if (!s.date || s.date >= beforeDate || !isWorkingSet(s)) continue
    const v = e1rm(toNum(s.weight), s.reps ?? null)
    if (v == null) continue
    if (best[s.exercise_name] == null || v > best[s.exercise_name]) best[s.exercise_name] = v
  }
  return best
}

/** 兩組裡「比較好」的那組：e1RM 高的；都沒重量（自體重）就比次數 */
function betterSet<T extends { weight: number | null; reps: number | null }>(a: T | null, b: T): T {
  if (!a) return b
  const ea = e1rm(a.weight, a.reps) ?? -1
  const eb = e1rm(b.weight, b.reps) ?? -1
  if (eb !== ea) return eb > ea ? b : a
  return (b.reps ?? 0) > (a.reps ?? 0) ? b : a
}

/** 這個動作做完的正式組裡最好的一組（卡片收起時的「最佳」） */
export function bestWorkingSet(rows: SessionSetRow[], exercise: string): SessionSetRow | null {
  let best: SessionSetRow | null = null
  for (const r of rows) if (r.exercise_name === exercise && r.done && isCountable(r)) best = betterSet(best, r)
  return best
}

export interface ExerciseRecord {
  /** 上一次做這個動作那天的最佳組 */
  lastBest: { weight: number | null; reps: number | null } | null
  lastDate: string | null
  /** 歷史最重（kg） */
  maxWeight: number | null
  /** 歷史最佳推估 1RM */
  bestE1rm: number | null
}

/** F11：每個動作的「上次最佳」與「紀錄」（只算 beforeDate 之前、正式組） */
export function exerciseRecords(history: Array<DbSet & { date: string }>, beforeDate: string): Record<string, ExerciseRecord> {
  const out: Record<string, ExerciseRecord> = {}
  for (const s of history) {
    if (!s.date || s.date >= beforeDate || !isWorkingSet(s)) continue
    const set = { weight: toNum(s.weight), reps: s.reps ?? null }
    if (set.weight == null && set.reps == null) continue
    const name = s.exercise_name
    const rec = out[name] ?? (out[name] = { lastBest: null, lastDate: null, maxWeight: null, bestE1rm: null })
    if (rec.lastDate == null || s.date > rec.lastDate) { rec.lastDate = s.date; rec.lastBest = set }
    else if (s.date === rec.lastDate) rec.lastBest = betterSet(rec.lastBest, set)
    if (set.weight != null && set.weight > 0 && (rec.maxWeight == null || set.weight > rec.maxWeight)) rec.maxWeight = set.weight
    const e = e1rm(set.weight, set.reps)
    if (e != null && (rec.bestE1rm == null || e > rec.bestE1rm)) rec.bestE1rm = e
  }
  return out
}

/** 動作卡標題下那行：「上次最佳 70×8 · 紀錄 80kg」；都沒有回 null */
export function formatRecordLine(rec: ExerciseRecord | null | undefined): string | null {
  if (!rec) return null
  const parts: string[] = []
  const last = rec.lastBest ? formatWeightReps(rec.lastBest.weight, rec.lastBest.reps) : null
  if (last) parts.push(`上次最佳 ${last}`)
  if (rec.maxWeight != null && rec.maxWeight > 0) {
    parts.push(`紀錄 ${Number.isInteger(rec.maxWeight) ? rec.maxWeight : Math.round(rec.maxWeight * 10) / 10}kg`)
  }
  return parts.length ? parts.join(' · ') : null
}

/** 這組（勾完的正式組）e1RM 破了歷史紀錄 */
export function isPrSet(row: SessionSetRow, bestE1rm: number | null | undefined): boolean {
  if (!row.done || !isCountable(row) || bestE1rm == null) return false
  return (e1rm(row.weight, row.reps) ?? 0) > bestE1rm + 0.01
}

/**
 * F9：存檔的時長（分鐘）。學員在表單填了就用學員的；否則 = round((現在 − 開始) / 60000)，上限 240。
 * 不到 1 分鐘回 null（API 不收 0）。
 */
export function sessionDurationMinutes(startedAt: number | null | undefined, now: number, manual?: number | null): number | null {
  if (manual != null && manual > 0) return manual
  if (!startedAt) return null
  const m = Math.round((now - startedAt) / 60000)
  if (!Number.isFinite(m) || m < 1) return null
  return Math.min(240, m)
}

/**
 * F10：training_logs 的主項（compound_lift／weight／reps）。
 * 候選＝勾完的正式組，排除熱身、計時、處方 RPE ≤5 的技術練習、暖身類動作。
 * is_main_lift 的優先；沒有就挑 e1RM 最高的那組。
 */
export function pickCompoundLift(
  rows: SessionSetRow[],
  meta: Record<string, Pick<SessionExerciseMeta, 'rpe' | 'timed'> | undefined>
): { name: string; weight: number | null; reps: number | null } | null {
  const cands = rows.filter(r =>
    r.done && isCountable(r) && !meta[r.exercise_name]?.timed && !isTechniqueRpe(meta[r.exercise_name]?.rpe) &&
    !WARMUP_EXERCISE_NAME.test(r.exercise_name)
  )
  if (cands.length === 0) return null
  const mains = cands.filter(r => r.is_main_lift)
  const pool = mains.length > 0 ? mains : cands
  let best: SessionSetRow | null = null
  for (const r of pool) best = betterSet(best, r)
  return best ? { name: best.exercise_name, weight: best.weight, reps: best.reps } : null
}

export interface SessionSummary {
  minutes: number | null
  doneCount: number
  /** 遞減組（另計，不在 doneCount 裡） */
  dropDone?: number
  tonnage: number
  /** 比上次同類型訓練量 ±%；上次沒資料 null */
  deltaPct: number | null
  prs: Array<{ name: string; weight: number | null; reps: number | null; by: 'e1rm' | 'weight' }>
  bestSets: Array<{ name: string; weight: number | null; reps: number | null; sets: number; timed: boolean }>
}

/**
 * N4：「上次同類型整場」正式組訓練量。跟頂端「比上次同一進度」用同一套來源（prevForSet 的順序）：
 * 上次同類型那天的逐組為主；這次有做、但那天沒有的動作，補該動作自己的上一次（lastByExercise）。
 * 這樣「上次同類型那天沒存逐組」（快速打卡）時，總結也不會變成「—」。全部都沒有才回 0。
 */
export function previousSessionTonnage(
  exerciseNames: string[],
  lastTypeRows: Array<{ exercise_name?: string | null; weight?: number | string | null; reps?: number | null; note?: string | null }>,
  lastByExercise: LastByExercise = {}
): number {
  const vol = (w: number | string | null | undefined, r: number | null | undefined) => (Number(w) || 0) * (Number(r) || 0)
  const working = lastTypeRows.filter(isWorkingSet)
  let sum = working.reduce((s, x) => s + vol(x.weight, x.reps), 0)
  const coveredByType = new Set(working.filter(x => vol(x.weight, x.reps) > 0).map(x => x.exercise_name))
  for (const name of new Set(exerciseNames)) {
    if (coveredByType.has(name)) continue
    const last = lastByExercise[name]
    if (!last) continue
    if (Array.isArray(last.sets) && last.sets.length > 0) sum += last.sets.reduce((s, x) => s + vol(x.weight, x.reps), 0)
    else sum += vol(last.weight, last.reps) * Math.max(1, Number(last.num_sets) || 1)
  }
  return sum
}

/**
 * 這次這個動作有沒有破紀錄（總結「這次的 PR」與收起卡「· PR」共用同一把尺）：
 * 勾完的正式組裡最好那組 e1RM 破歷史最佳 → by e1rm；否則最重那組破歷史最重 → by weight。
 * 第一次做（沒紀錄）不算 PR。
 */
export function exerciseSessionPr(
  rows: SessionSetRow[],
  name: string,
  rec: Pick<ExerciseRecord, 'maxWeight' | 'bestE1rm'> | null | undefined
): SessionSummary['prs'][number] | null {
  if (!rec) return null
  const work = rows.filter(r => r.exercise_name === name && r.done && !r.skipped && setKindOf(r) === 'work')
  let best: SessionSetRow | null = null
  for (const r of work) best = betterSet(best, r)
  if (!best) return null
  const e = e1rm(best.weight, best.reps)
  const top = work.reduce<SessionSetRow | null>((m, r) => ((r.weight ?? 0) > (m?.weight ?? 0) ? r : m), null)
  if (e != null && rec.bestE1rm != null && e > rec.bestE1rm + 0.01) {
    return { name, weight: best.weight, reps: best.reps, by: 'e1rm' }
  }
  if (top && rec.maxWeight != null && (top.weight ?? 0) > rec.maxWeight) {
    return { name, weight: top.weight, reps: top.reps, by: 'weight' }
  }
  return null
}

/** F8：存完的總結畫面（全部只算正式組；計時動作只列「完成」） */
export function buildSessionSummary(
  rows: SessionSetRow[],
  opts: {
    startedAt: number | null
    now: number
    manualMinutes?: number | null
    lastTypeRows: Array<{ exercise_name?: string | null; weight?: number | string | null; reps?: number | null; note?: string | null }>
    /** 每個動作自己的上一次（上次同類型那天沒有這個動作時補用） */
    lastByExercise?: LastByExercise
    records: Record<string, Pick<ExerciseRecord, 'maxWeight' | 'bestE1rm'> | undefined>
  }
): SessionSummary {
  const stats = sessionStats(rows)
  // 只拿這次「有做正式組」的動作去補上次（沒做的動作不該拉高上次的基準）
  const doneWorkNames = exerciseOrder(rows.filter(r => r.done && isCountable(r)))
  const prevTonnage = previousSessionTonnage(doneWorkNames, opts.lastTypeRows, opts.lastByExercise)
  const deltaPct = prevTonnage > 0 && stats.tonnage > 0 ? Math.round(((stats.tonnage - prevTonnage) / prevTonnage) * 100) : null

  const prs: SessionSummary['prs'] = []
  const bestSets: SessionSummary['bestSets'] = []
  for (const name of exerciseOrder(rows)) {
    const done = rows.filter(r => r.exercise_name === name && r.done && !r.skipped)
    const work = done.filter(r => setKindOf(r) === 'work')
    if (work.length === 0) {
      const timedDone = done.filter(r => setKindOf(r) === 'timed').length
      if (timedDone > 0) bestSets.push({ name, weight: null, reps: null, sets: timedDone, timed: true })
      continue
    }
    let best: SessionSetRow | null = null
    for (const r of work) best = betterSet(best, r)
    if (!best) continue
    bestSets.push({ name, weight: best.weight, reps: best.reps, sets: work.length, timed: false })
    const pr = exerciseSessionPr(rows, name, opts.records[name])
    if (pr) prs.push(pr)
  }
  return {
    minutes: sessionDurationMinutes(opts.startedAt, opts.now, opts.manualMinutes),
    // 總結「完成 N 組」＝實際做的正式組（含加做，不含熱身／計時／遞減）
    doneCount: stats.doneCount + stats.addonDone,
    dropDone: stats.dropDone,
    tonnage: stats.tonnage,
    deltaPct,
    prs,
    bestSets,
  }
}

// ── 草稿（localStorage）──
export const SESSION_DRAFT_EVENT = 'v3:session-draft'

export function sessionDraftKey(clientId: string, date: string): string {
  return `v3:session:${clientId}:${date}`
}

/** 讀草稿。舊草稿（第五輪前）沒有 kind／skipped／note → 讀進來一律當正式組、沒略過 */
export function readSessionDraft(clientId: string, date: string): SessionDraft | null {
  try {
    if (typeof window === 'undefined') return null
    const raw = window.localStorage.getItem(sessionDraftKey(clientId, date))
    if (!raw) return null
    const d = JSON.parse(raw) as SessionDraft
    if (d?.v !== 1 || !Array.isArray(d.rows)) return null
    return d
  } catch {
    return null
  }
}

export function writeSessionDraft(clientId: string, draft: SessionDraft): void {
  try {
    window.localStorage.setItem(sessionDraftKey(clientId, draft.date), JSON.stringify(draft))
    window.dispatchEvent(new Event(SESSION_DRAFT_EVENT))
  } catch { /* 隱私模式／容量滿：草稿存不了就算了，不擋記錄 */ }
}

export function clearSessionDraft(clientId: string, date: string): void {
  try {
    window.localStorage.removeItem(sessionDraftKey(clientId, date))
    window.dispatchEvent(new Event(SESSION_DRAFT_EVENT))
  } catch { /* ignore */ }
}

/** 草稿裡勾了幾組（課表卡「接著記」用；略過的不算） */
export function draftDoneCount(clientId: string, date: string): number {
  const d = readSessionDraft(clientId, date)
  return d ? d.rows.filter(r => r.done && !r.skipped).length : 0
}

/** 經過時間 → mm:ss（滿一小時 h:mm:ss） */
export function formatElapsed(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s % 60
  const mm = String(m).padStart(2, '0')
  const ss = String(r).padStart(2, '0')
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}
