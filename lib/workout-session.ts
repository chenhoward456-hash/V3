/**
 * 學員端訓練（課表卡 ① ／記組畫面 ②）共用的純函式。
 * 不碰網路、不碰 DB；localStorage 存取都包 try/catch（隱私模式／SSR 不炸）。
 */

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
// 記組畫面 ②：一組一列
// ─────────────────────────────────────────────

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
}

/** 每個動作的處方與教練備註（畫卡片標題用，不送 API） */
export interface SessionExerciseMeta {
  rx: string
  rpe: string | null
  note: string | null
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
}
type LastByExercise = Record<string, { weight?: number | string | null; reps?: number | null; num_sets?: number | null; muscle_group?: string | null }>

const toNum = (v: number | string | null | undefined): number | null => {
  if (v == null || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

let idSeq = 0
const newId = () => `s${Date.now().toString(36)}${(idSeq++).toString(36)}`

/** 同一動作上次「第 index 組」：先找上次同類型那天的逐組，沒有再用該動作自己的上一次 */
export function prevForSet(
  exercise: string,
  index: number,
  lastSameTypeSets: DbSet[],
  lastByExercise: LastByExercise
): { weight: number | null; reps: number | null } {
  const same = lastSameTypeSets
    .filter(s => s.exercise_name === exercise)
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
  return order.flatMap(name =>
    [...byEx[name]]
      .sort((a, b) => (a.set_number ?? 0) - (b.set_number ?? 0))
      .map((s, i) => {
        const prev = prevForSet(name, i, lastSameTypeSets, lastByExercise)
        return {
          id: newId(),
          exercise_name: name,
          muscle_group: s.muscle_group || '',
          weight: toNum(s.weight),
          reps: s.reps ?? null,
          rpe: toNum(s.rpe),
          is_main_lift: !!s.is_main_lift,
          done: true,
          touched: true,
          prevWeight: prev.weight,
          prevReps: prev.reps,
        }
      })
  )
}

/**
 * 課表當骨架：每個動作照處方組數開列，kg／次數先帶「上次同位置」的數字（沒有就帶處方次數）。
 * 學員數字跟上次一樣時只要點 ✓。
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
      const count = Math.min(20, Math.max(1, firstInt(ex.sets) ?? prevCount ?? 3))
      const planReps = firstInt(ex.reps)
      return Array.from({ length: count }, (_, i) => {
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
        }
      })
    })
}

/** 沒課表：用上次同類型那天的逐組當骨架 */
export function rowsFromLastSession(lastSameTypeSets: DbSet[]): SessionSetRow[] {
  return rowsFromSaved(lastSameTypeSets, lastSameTypeSets, {}).map(r => ({ ...r, rpe: null, done: false, touched: false }))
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
  return rows.map((r, i) => {
    if (i === idx) return { ...r, [field]: value, touched: field === 'rpe' ? r.touched : true }
    if (field !== 'rpe' && i > idx && r.exercise_name === target.exercise_name && !r.done && !r.touched) {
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
  // 加出來的組在上次沒有對應位置 →「上次」欄留空
  const copy: SessionSetRow = { ...src, id: newId(), done: false, touched: false, rpe: null, prevWeight: null, prevReps: null }
  return [...rows.slice(0, lastIdx + 1), copy, ...rows.slice(lastIdx + 1)]
}

/** 刪掉這個動作最後一組 */
export function removeLastSet(rows: SessionSetRow[], exercise: string): SessionSetRow[] {
  let lastIdx = -1
  rows.forEach((r, i) => { if (r.exercise_name === exercise) lastIdx = i })
  if (lastIdx < 0) return rows
  return rows.filter((_, i) => i !== lastIdx)
}

/** 照上一組填：這個動作第一組沒勾的，填入它前一組的 kg／次數／RPE */
export function fillFromPreviousSet(rows: SessionSetRow[], exercise: string): SessionSetRow[] {
  const exRows = rows.filter(r => r.exercise_name === exercise)
  const nextIdx = exRows.findIndex(r => !r.done)
  if (nextIdx <= 0) return rows
  const from = exRows[nextIdx - 1]
  const targetId = exRows[nextIdx].id
  return rows.map(r => (r.id === targetId ? { ...r, weight: from.weight, reps: from.reps, rpe: from.rpe, touched: true } : r))
}

/** 加一個新動作（3 組空白） */
export function addExercise(rows: SessionSetRow[], name: string, sets = 3): SessionSetRow[] {
  const n = name.trim()
  if (!n) return rows
  const fresh = Array.from({ length: sets }, () => ({
    id: newId(), exercise_name: n, muscle_group: '', weight: null, reps: null, rpe: null,
    is_main_lift: false, done: false, touched: false, prevWeight: null, prevReps: null,
  }))
  return [...rows, ...fresh]
}

/**
 * 存檔 payload：只送「勾了」的組；set_number 以動作為單位連續編號（跟 expandSetRows 結果一致）。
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
}> {
  const counter: Record<string, number> = {}
  return rows
    .filter(r => r.done && r.exercise_name.trim())
    .map(r => {
      const name = r.exercise_name.trim()
      counter[name] = (counter[name] ?? 0) + 1
      return {
        exercise_name: name,
        muscle_group: r.muscle_group || null,
        set_number: counter[name],
        weight: r.weight,
        reps: r.reps,
        rpe: r.rpe,
        is_main_lift: r.is_main_lift,
      }
    })
}

/** 頂端 KPI：已完成組數、訓練量、跟上次同進度比 */
export function sessionStats(rows: SessionSetRow[]) {
  const done = rows.filter(r => r.done)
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
  return { doneCount: done.length, total: rows.length, tonnage: Math.round(tonnage), deltaPct }
}

/** Epley 推估 1RM */
export function e1rm(weight: number | null | undefined, reps: number | null | undefined): number | null {
  if (!weight || !reps || weight <= 0 || reps <= 0) return null
  return weight * (1 + reps / 30)
}

/** 歷史最佳推估 1RM（只算 date 之前） */
export function bestE1rmByExercise(history: Array<DbSet & { date: string }>, beforeDate: string): Record<string, number> {
  const best: Record<string, number> = {}
  for (const s of history) {
    if (!s.date || s.date >= beforeDate) continue
    const v = e1rm(toNum(s.weight), s.reps ?? null)
    if (v == null) continue
    if (best[s.exercise_name] == null || v > best[s.exercise_name]) best[s.exercise_name] = v
  }
  return best
}

// ── 草稿（localStorage）──
export const SESSION_DRAFT_EVENT = 'v3:session-draft'

export function sessionDraftKey(clientId: string, date: string): string {
  return `v3:session:${clientId}:${date}`
}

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

/** 草稿裡勾了幾組（課表卡「接著記」用） */
export function draftDoneCount(clientId: string, date: string): number {
  const d = readSessionDraft(clientId, date)
  return d ? d.rows.filter(r => r.done).length : 0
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
