/**
 * mcp_write_log 稽核（migrations/20261208_mcp_write_log.sql）。
 *
 * 順序（「先預留、再寫、再結案」）：
 *   1. reserve：先 insert 一列 status='pending'（含 client_id、工具、輸入摘要、request_id）。
 *      insert 失敗（例如表還沒建）→ 整個寫入不做，回錯誤（fail closed）。
 *   2. 寫業務資料（meal_entries／nutrition_logs／training_logs／training_sets／body_composition）。
 *   3. finish：把那列改成 done（附寫入列 id 與回覆）、failed（沒寫）或 partial（寫了一部分，列 id 在 written_row_ids）。
 * request_id：程式先查 5 分鐘內同工具的紀錄；DB 另有 UNIQUE(client_id, request_id) 擋「同時重送」的競態。
 * 中途中斷的殘留：稽核表會留下 status='pending' 的列＝「這次可能寫了一部分」，
 *   人工對照 written_row_ids 為空的 pending 列、用 client_id＋日期去查業務表即可。
 *   業務資料不會出現「沒有任何稽核列」的寫入。
 *
 * summary 只放輸入與回覆（使用者自己的飲食／訓練／體重內容），不放任何金鑰或通行證。
 */
import crypto from 'crypto'
import type { Db, ToolContext, ToolOutcome } from './types'

export const IDEMPOTENCY_WINDOW_MS = 5 * 60_000

export interface WrittenRow { table: string; id: string }

export type WriteResult = { ok: boolean; rows: WrittenRow[]; outcome: ToolOutcome }

/** request_id 5 分鐘內重送：回上一次的結果。查詢失敗（含表不存在）→ 'error'（呼叫端 fail closed） */
export async function findRecentRequest(
  db: Db, clientId: string, tool: string, requestId: string, now: Date,
): Promise<{ status: string; summary: Record<string, unknown> | null; write_id: string } | null | 'error'> {
  const since = new Date(now.getTime() - IDEMPOTENCY_WINDOW_MS).toISOString()
  const { data, error } = await db
    .from('mcp_write_log')
    .select('write_id, status, summary, created_at')
    .eq('client_id', clientId)
    .eq('request_id', requestId)
    .eq('tool', tool)
    .gte('created_at', since)
    .order('created_at', { ascending: false })
    .limit(1)
  if (error) return 'error'
  const row = (data ?? [])[0]
  return row ? { status: row.status, summary: row.summary ?? null, write_id: row.write_id } : null
}

export async function withAudit(
  ctx: ToolContext,
  meta: { tool: string; targetTables: string[]; isEstimate?: boolean; requestId?: string | null; input: Record<string, unknown> },
  write: (writeId: string) => Promise<WriteResult>,
): Promise<ToolOutcome> {
  const writeId = crypto.randomUUID()
  const { error: reserveError } = await ctx.db.from('mcp_write_log').insert({
    write_id: writeId,
    client_id: ctx.caller.clientId,
    token_id: ctx.caller.tokenId,
    tool: meta.tool,
    target_table: meta.targetTables.join(','),
    written_row_ids: [],
    summary: { input: meta.input },
    request_id: meta.requestId ?? null,
    is_estimate: !!meta.isEstimate,
    status: 'pending',
  })
  if (reserveError && meta.requestId && (reserveError as { code?: string }).code === '23505') {
    // 同一個 request_id 已經預留過（同時重送，或超過 5 分鐘後重用）→ 不寫
    return {
      status: 'duplicate',
      message: '這個 request_id 已經用過了（可能是重送），這次沒有重複寫入。若是新的一筆，請換一個新的 request_id。',
    }
  }
  if (reserveError) {
    return {
      status: 'error',
      isError: true,
      message: '稽核紀錄寫不進去，為了安全這次沒有寫入任何資料。請稍後再試或通知 Howard 檢查 mcp_write_log。',
    }
  }

  let result: WriteResult
  try {
    result = await write(writeId)
  } catch {
    result = { ok: false, rows: [], outcome: { status: 'error', isError: true, message: '寫入時發生錯誤，這次沒有完成' } }
  }

  const outcome: ToolOutcome = { ...result.outcome, data: { ...(result.outcome.data ?? {}), write_id: writeId } }
  const { error: finishError } = await ctx.db
    .from('mcp_write_log')
    .update({
      status: result.ok ? 'done' : result.rows.length > 0 ? 'partial' : 'failed',
      written_row_ids: result.rows,
      summary: { input: meta.input, result: { status: outcome.status, message: outcome.message, data: outcome.data ?? null } },
      updated_at: new Date().toISOString(),
    })
    .eq('write_id', writeId)
    .eq('client_id', ctx.caller.clientId)
  if (finishError) {
    // 業務資料已經寫了（或已失敗）；稽核列停在 pending＝人工查得到。不把成功改成失敗，避免 AI 重送造成重複。
    outcome.data = { ...(outcome.data ?? {}), audit_pending: true }
  }
  return outcome
}
