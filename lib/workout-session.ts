/**
 * 學員端訓練（課表卡 ① ／記組畫面 ②）共用的純函式。
 * 不碰網路、不碰 DB；localStorage 存取都包 try/catch（隱私模式／SSR 不炸）。
 */

import { WARMUP_SET_NOTE, TIMED_SET_NOTE, isWorkingSet } from './training-set-kind'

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

/** 組的種類：正式組／熱身組（組號顯示「熱」）／計時動作（沒有 kg，只有完成勾） */
export type SetKind = 'work' | 'warmup' | 'timed'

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
}

/** 算進訓練量／組數／PR 的組：正式組、沒略過 */
const isCountable = (r: SessionSetRow) => !r.skipped && setKindOf(r) === 'work'

/** 每個動作的處方與教練備註（畫卡片標題用，不送 API） */
export interface SessionExerciseMeta {
  rx: string
  rpe: string | null
  note: string | null
  /** 計時動作的處方時間（「5 分鐘」）；null／沒有 = 一般動作 */
  timed?: string | null
  /** 換動作：原本課表上的名稱 */
  replacedFrom?: string | null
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
type LastByExercise = Record<string, { weight?: number | string | null; reps?: number | null; num_sets?: number | null; muscle_group?: string | null }>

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
        const kind: SetKind = note === WARMUP_SET_NOTE ? 'warmup' : note === TIMED_SET_NOTE ? 'timed' : 'work'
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
  exercises: { name: string; sets?: string; reps?: string }[],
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
        }
      })
    })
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

/** 加一個新動作（3 組空白） */
export function addExercise(rows: SessionSetRow[], name: string, sets = 3): SessionSetRow[] {
  const n = name.trim()
  if (!n) return rows
  const fresh = Array.from({ length: sets }, (): SessionSetRow => ({
    id: newId(), exercise_name: n, muscle_group: '', weight: null, reps: null, rpe: null,
    is_main_lift: false, done: false, touched: false, prevWeight: null, prevReps: null, kind: 'work',
  }))
  return [...rows, ...fresh]
}

/** F6：點組號切換「正式組 ↔ 熱身組」（計時動作不能切） */
export function toggleWarmup(rows: SessionSetRow[], id: string): SessionSetRow[] {
  return rows.map((r): SessionSetRow => {
    if (r.id !== id) return r
    const k = setKindOf(r)
    if (k === 'timed') return r
    return k === 'warmup' ? { ...r, kind: 'work' } : { ...r, kind: 'warmup', prevWeight: null, prevReps: null }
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
  lastByExercise: LastByExercise
): SessionSetRow[] {
  const name = to.trim()
  if (!name || name === from) return rows
  const muscle = lastByExercise[name]?.muscle_group || ''
  let workIdx = 0
  return rows.map((r): SessionSetRow => {
    if (r.exercise_name !== from || r.done || r.skipped) return r
    const kind = setKindOf(r)
    const base: SessionSetRow = { ...r, exercise_name: name, muscle_group: muscle, is_main_lift: false, rpe: null, touched: false, note: null }
    if (kind !== 'work') return base
    const prev = prevForSet(name, workIdx++, lastSameTypeSets, lastByExercise)
    return { ...base, weight: prev.weight, reps: prev.reps ?? r.reps, prevWeight: prev.weight, prevReps: prev.reps }
  })
}

/** F7：還沒勾、也沒略過的組（依動作順序）：[{ name: '面拉', count: 2 }, …] */
export function remainingSets(rows: SessionSetRow[]): Array<{ name: string; count: number }> {
  const out: Array<{ name: string; count: number }> = []
  for (const r of rows) {
    if (r.done || r.skipped) continue
    const hit = out.find(x => x.name === r.exercise_name)
    if (hit) hit.count += 1
    else out.push({ name: r.exercise_name, count: 1 })
  }
  return out
}

/**
 * 存檔 payload：只送「勾了」的組；set_number 以動作為單位連續編號（跟 expandSetRows 結果一致）。
 * 熱身組 note='熱身'、計時動作 note='計時'（照存，統計排除）；正式組帶回原本的 note。
 * ⚠️ /api/training-sets POST 是整天覆蓋 → rows 必須包含今天進畫面前已存的組（rowsFromSaved 已標 done）。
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
        note: kind === 'warmup' ? WARMUP_SET_NOTE : kind === 'timed' ? TIMED_SET_NOTE : (r.note ?? null),
      }
    })
}

/**
 * 頂端 KPI：已完成組數、訓練量、跟上次同進度比。
 * doneCount／total／tonnage／deltaPct 只算正式組（不含熱身、計時、略過）；
 * progressDone／progressTotal 給進度條與「能不能存」用（含熱身、計時，不含略過）。
 */
export function sessionStats(rows: SessionSetRow[]) {
  const live = rows.filter(r => !r.skipped)
  const counted = rows.filter(isCountable)
  const done = counted.filter(r => r.done)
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
    doneCount: done.length,
    total: counted.length,
    tonnage: Math.round(tonnage),
    deltaPct,
    progressDone: live.filter(r => r.done).length,
    progressTotal: live.length,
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
  tonnage: number
  /** 比上次同類型訓練量 ±%；上次沒資料 null */
  deltaPct: number | null
  prs: Array<{ name: string; weight: number | null; reps: number | null; by: 'e1rm' | 'weight' }>
  bestSets: Array<{ name: string; weight: number | null; reps: number | null; sets: number; timed: boolean }>
}

/** F8：存完的總結畫面（全部只算正式組；計時動作只列「完成」） */
export function buildSessionSummary(
  rows: SessionSetRow[],
  opts: {
    startedAt: number | null
    now: number
    manualMinutes?: number | null
    lastTypeRows: Array<{ weight?: number | string | null; reps?: number | null; note?: string | null }>
    records: Record<string, Pick<ExerciseRecord, 'maxWeight' | 'bestE1rm'> | undefined>
  }
): SessionSummary {
  const stats = sessionStats(rows)
  const prevTonnage = opts.lastTypeRows
    .filter(isWorkingSet)
    .reduce((sum, s) => sum + (Number(s.weight) || 0) * (Number(s.reps) || 0), 0)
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
    const rec = opts.records[name]
    if (!rec) continue // 第一次做：沒得比，不算 PR
    const e = e1rm(best.weight, best.reps)
    const top = work.reduce<SessionSetRow | null>((m, r) => ((r.weight ?? 0) > (m?.weight ?? 0) ? r : m), null)
    if (e != null && rec.bestE1rm != null && e > rec.bestE1rm + 0.01) {
      prs.push({ name, weight: best.weight, reps: best.reps, by: 'e1rm' })
    } else if (top && rec.maxWeight != null && (top.weight ?? 0) > rec.maxWeight) {
      prs.push({ name, weight: top.weight, reps: top.reps, by: 'weight' })
    }
  }
  return {
    minutes: sessionDurationMinutes(opts.startedAt, opts.now, opts.manualMinutes),
    doneCount: stats.doneCount,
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
