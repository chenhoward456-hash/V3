/**
 * 「本週」的日期範圍（Asia/Taipei，週一～今天）——計畫頁「本週訓練 N 天」與「本週各肌群訓練組數」同一把尺。
 *
 * 2026-12 走查：「本週訓練：重訓 0 天」下面「本週各肌群訓練組數」卻列 81 組——
 * 後者是「最後一筆資料往前 7 天」（資料停在 8 月就算 8 月），不是本週。
 *
 * 純函式：today 用參數傳（YYYY-MM-DD，台北日），預設取台北今天。
 */

const DAY = 86400000

function taipeiToday(now: Date = new Date()): string {
  return now.toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' })
}

function addDays(dateStr: string, n: number): string {
  const d = new Date(Date.parse(dateStr + 'T00:00:00Z') + n * DAY)
  return d.toISOString().slice(0, 10)
}

/** M/D（不補零） */
export function shortMD(dateStr: string): string {
  const [, m, d] = dateStr.split('-').map(Number)
  return `${m}/${d}`
}

/** 某日期所在週的週一（YYYY-MM-DD） */
export function mondayOf(dateStr: string): string {
  const dow = new Date(dateStr + 'T00:00:00Z').getUTCDay() // 0=Sun
  return addDays(dateStr, -((dow + 6) % 7))
}

export interface WeekRange {
  /** 週一 */
  start: string
  /** 今天（範圍終點，含） */
  end: string
  /** 該週週日 */
  weekEnd: string
  /** 顯示用：「12/1–12/2」（週一～今天；週一當天只寫「12/1」） */
  label: string
}

/** 本週＝台北週一～今天 */
export function thisWeekRange(today: string = taipeiToday()): WeekRange {
  const start = mondayOf(today)
  const weekEnd = addDays(start, 6)
  const label = start === today ? shortMD(start) : `${shortMD(start)}–${shortMD(today)}`
  return { start, end: today, weekEnd, label }
}

/** 日期是否落在 [start, end]（含頭尾） */
export function inRange(dateStr: string, range: { start: string; end: string }): boolean {
  const d = dateStr.slice(0, 10)
  return d >= range.start && d <= range.end
}

/** 週起始日（週一）→ 該週 M/D–M/D 標籤（週一～週日） */
export function weekLabelOf(weekStart: string): string {
  return `${shortMD(weekStart)}–${shortMD(addDays(weekStart, 6))}`
}

export { taipeiToday }
