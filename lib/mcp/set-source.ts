/**
 * 「這一天的組是不是 AI 助理經 MCP 寫的」——只看既有的 mcp_write_log（migrations/20261208_mcp_write_log.sql），
 * training_sets 沒有來源欄位、也不加。
 *
 * 判斷：mcp_write_log 有 tool='log_sets'、summary.input.date＝那天、written_row_ids 裡至少一列 training_sets
 *       （status done／partial／pending 都算：partial／pending 也可能已經寫進組）→ 這天「有 MCP 寫入的組」。
 * 用「這天有沒有 MCP 寫過組」而不是「現在 DB 上的組 id 是不是 MCP 寫的」：
 *   學員打開記組畫面按存檔時，會用新列取代畫面載入過的組（含 MCP 寫的），id 就換掉了；
 *   只看 id 的話，存一次之後再打開又會變回「課表剩下的照常帶出」，同一天前後行為不一致。
 * 混合情況（同一天有 MCP 組也有學員自己存的組）→ 算「有 MCP 寫入」。
 */
import type { SupabaseClient } from '@supabase/supabase-js'

export interface McpLogRow {
  written_row_ids?: unknown
}

/** 純函式：這些稽核列裡有沒有任何一列寫進 training_sets */
export function logsWroteTrainingSets(rows: readonly McpLogRow[] | null | undefined): boolean {
  return (rows ?? []).some(r =>
    Array.isArray(r.written_row_ids) &&
    r.written_row_ids.some(x => !!x && typeof x === 'object' && (x as { table?: unknown }).table === 'training_sets')
  )
}

/** 查這位學員這一天有沒有 MCP 寫入的組。查詢失敗 → false（退回原行為：課表照常帶出、沒勾會確認，比較保守） */
export async function mcpWroteSetsOnDate(db: SupabaseClient, clientId: string, date: string): Promise<boolean> {
  try {
    const { data, error } = await db
      .from('mcp_write_log')
      .select('written_row_ids')
      .eq('client_id', clientId)
      .eq('tool', 'log_sets')
      .in('status', ['done', 'partial', 'pending'])
      .eq('summary->input->>date', date)
      .limit(50)
    if (error) return false
    return logsWroteTrainingSets(data as McpLogRow[])
  } catch {
    return false
  }
}
