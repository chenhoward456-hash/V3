// 首頁主線「近期有沒有在記錄」——決定 TodayHeadline 要不要走「還沒開始追蹤」的推坑模式。
//
// ⚠️ 2026-12-02 走查：原本傳 overallStreak > 0，streak 只要昨天沒記就歸零。
// 兩天前才量過體重（同屏上方還寫著 7 天平均 87.0）的人，主線卻寫「還沒開始追蹤你的進度」。
// 改看「最近 N 天內有沒有任何一筆」體重／飲食／訓練／感受紀錄，不看連續。

export const RECENT_ACTIVITY_DAYS = 14

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to.slice(0, 10)) - Date.parse(from.slice(0, 10))) / 86400000)
}

/**
 * today（YYYY-MM-DD）往回 windowDays 天內，任一份紀錄的 date 有落在裡面 → true。
 * 未來日期（> today）不算。
 */
export function hasRecentActivity(
  today: string,
  logs: ReadonlyArray<ReadonlyArray<{ date?: string | null }> | null | undefined>,
  windowDays = RECENT_ACTIVITY_DAYS
): boolean {
  for (const list of logs) {
    for (const row of list ?? []) {
      if (!row?.date) continue
      const d = daysBetween(row.date, today)
      if (Number.isFinite(d) && d >= 0 && d <= windowDays) return true
    }
  }
  return false
}
