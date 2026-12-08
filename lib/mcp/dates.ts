/** MCP 用的台灣日期工具：預設今天；只收今天往前 14 天內、不可未來 */

export const MCP_BACKFILL_DAYS = 14

export function taipeiToday(now: Date): string {
  return now.toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' })
}

const DAY = 86_400_000
const toUtcMs = (d: string) => Date.parse(`${d}T00:00:00Z`)

export function resolveDate(input: unknown, now: Date): { date: string } | { error: string } {
  const today = taipeiToday(now)
  if (input === undefined || input === null || input === '') return { date: today }
  if (typeof input !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input)) return { error: '日期格式要是 YYYY-MM-DD（台灣時間）' }
  const ms = toUtcMs(input)
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== input) return { error: '日期不存在' }
  if (input > today) return { error: '不能記未來的日期' }
  if ((toUtcMs(today) - ms) / DAY > MCP_BACKFILL_DAYS) return { error: `只能補記 ${MCP_BACKFILL_DAYS} 天內的資料（${today} 往前 ${MCP_BACKFILL_DAYS} 天）` }
  return { date: input }
}

/** 念給使用者聽的日期：今天／昨天／12/6 */
export function spokenDate(date: string, now: Date): string {
  const today = taipeiToday(now)
  if (date === today) return '今天'
  if ((toUtcMs(today) - toUtcMs(date)) / DAY === 1) return '昨天'
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`
}
