/**
 * MCP 限流：key 用「通行證」（Caller.tokenId），不是 IP（AI 助理從雲端呼叫，IP 會變）。
 *   寫入工具：每分鐘 20 次、每天 300 次。只用 Upstash（rateLimitStrict）；Upstash 沒設定或故障 → 拒絕寫入（fail closed）。
 *   讀取工具：每分鐘 60 次；沿用 rateLimit（Upstash 故障時退回記憶體限流，讀取不擋）。
 */
import { rateLimit, rateLimitStrict } from '@/lib/auth-middleware'
import type { Caller } from './types'

export const WRITE_PER_MIN = 20
export const WRITE_PER_DAY = 300
export const READ_PER_MIN = 60

export async function checkMcpRate(caller: Caller, kind: 'read' | 'write'): Promise<string | null> {
  if (kind === 'read') {
    const { allowed } = await rateLimit(`mcp:r:${caller.tokenId}`, READ_PER_MIN, 60_000)
    return allowed ? null : `查詢太頻繁（每分鐘最多 ${READ_PER_MIN} 次），請稍後再試`
  }
  const m = await rateLimitStrict(`mcp:w:m:${caller.tokenId}`, WRITE_PER_MIN, 60_000)
  if (m.unavailable) return '限流服務暫時無法使用，為了安全這次沒有寫入，請稍後再試'
  if (!m.allowed) return `寫入太頻繁（每分鐘最多 ${WRITE_PER_MIN} 次），這次沒有寫入，請一分鐘後再試`
  const d = await rateLimitStrict(`mcp:w:d:${caller.tokenId}`, WRITE_PER_DAY, 86_400_000)
  if (d.unavailable) return '限流服務暫時無法使用，為了安全這次沒有寫入，請稍後再試'
  if (!d.allowed) return `今天的寫入次數已達上限（每天 ${WRITE_PER_DAY} 次），這次沒有寫入`
  return null
}
