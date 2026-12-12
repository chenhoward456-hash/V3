/**
 * V3 MCP（給 Grok／Claude／ChatGPT 等 AI 助理用的工具端點）共用型別。
 * 端點：app/api/mcp/route.ts；說明見 lib/mcp/server.ts 檔頭。
 */
import type { Db } from '@/lib/meal-write'

export type { Db }

export type Scope = 'read' | 'write'

/** 通行證解出來的呼叫者。clientId＝clients.id（uuid），永遠只從這裡來，工具參數不收 client_id */
export interface Caller {
  clientId: string
  /** 通行證的非機密識別（雜湊前 12 碼），拿來當限流 key、寫進稽核表；不是通行證本身 */
  tokenId: string
  scopes: Scope[]
}

export interface ToolContext {
  caller: Caller
  db: Db
  now: Date
}

/**
 * 工具結果。status 是給 AI 判斷下一步用的狀態碼：
 *   ok／already_exists／duplicate：完成（或不需要寫）
 *   needs_amount／needs_choice／needs_fields／not_found／conflict：沒有寫，要先問使用者
 *   error：沒有寫（驗證錯、限流、系統錯）
 */
export interface ToolOutcome {
  status: string
  /** 讓 AI 直接念給使用者聽的中文 */
  message: string
  data?: Record<string, unknown>
  isError?: boolean
}

export interface ToolDef {
  name: string
  title: string
  description: string
  kind: 'read' | 'write'
  /** 會改或刪既有紀錄（tools/list 的 destructiveHint） */
  destructive?: boolean
  /** JSON Schema（tools/list 用） */
  inputSchema: Record<string, unknown>
  run: (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolOutcome>
}

export const fail = (message: string, data?: Record<string, unknown>): ToolOutcome => ({ status: 'error', message, data, isError: true })
