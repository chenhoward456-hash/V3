/**
 * training_sets.note 的保留字：標記「不算正式組」的列。
 * - '熱身'：熱身組（學員在記組畫面把組號切成「熱」）
 * - '計時'：計時動作（處方是「5 分鐘」「15-20 秒」這種，沒有 kg）
 * - '遞減'：遞減組（drop set）。不算組數、不算訓練量（見 claude-jobs/v3-logging-design-1202/design.md §3）
 *
 * 這兩種組照樣存進 DB（教練看得到學員做了），但
 * 訓練量／組數／PR／e1RM（推估一次最大重量）／肌群組數／「最佳」／比上次 % 一律不算。
 * ⚠️ 單一真相：所有讀 training_sets 算統計的地方都走 isWorkingSet，別各自比字串。
 */
export const WARMUP_SET_NOTE = '熱身'
export const TIMED_SET_NOTE = '計時'
export const DROP_SET_NOTE = '遞減'
export const NON_WORKING_SET_NOTES: readonly string[] = [WARMUP_SET_NOTE, TIMED_SET_NOTE, DROP_SET_NOTE]

/** 這一列是正式組（要算進訓練量／PR／組數）。note 沒給或是其他文字 → 正式組 */
export function isWorkingSet(s: { note?: string | null } | null | undefined): boolean {
  const n = s?.note
  if (n == null) return true
  return !NON_WORKING_SET_NOTES.includes(String(n).trim())
}

/** 只留正式組 */
export function workingSetsOnly<T extends { note?: string | null }>(sets: readonly T[] | null | undefined): T[] {
  return (sets ?? []).filter(isWorkingSet)
}
