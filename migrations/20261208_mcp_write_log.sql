-- ============================================================
-- MCP 寫入稽核表（mcp_write_log）— MCP 第一階段（2026-12-08，Howard 核准）
-- ============================================================
-- 用途：AI 助理（Grok 等）經 /api/mcp 寫入的每一筆都在這裡留紀錄：誰（client_id、通行證識別 token_id）、
--       哪個工具、寫了哪些表的哪些列（written_row_ids）、輸入與回覆摘要（summary，不含任何金鑰）。
-- 程式順序：先 insert 一列 status='pending' → 再寫業務表 → 改成 done／failed。
--   這張表不存在或寫不進去 → 程式不寫任何業務資料（fail closed）。
--   停在 pending 的列＝中途中斷，可能寫了一部分，人工對照 client_id＋日期查業務表。
--   partial＝寫了一部分就失敗（例：log_sets 建了當天訓練紀錄、組數沒寫進去），已寫的列在 written_row_ids。
--
-- 純 additive：只 CREATE TABLE / INDEX IF NOT EXISTS，不 ALTER / DROP 任何既有表。
-- RLS：開啟、刻意「不建」任何 anon / authenticated policy → 只有 service_role 能讀寫（同 client_custom_foods）。
-- client_id FK → clients(id) ON DELETE CASCADE（同其他學員表）。
-- ============================================================

CREATE TABLE IF NOT EXISTS mcp_write_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  write_id uuid NOT NULL UNIQUE,
  client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  token_id text,                                   -- 通行證雜湊前 12 碼（非機密識別，不是通行證本身）
  tool text NOT NULL,                              -- log_meal / log_sets / log_training_session / log_weight
  target_table text NOT NULL,                      -- 逗號分隔，例：nutrition_logs,meal_entries
  written_row_ids jsonb NOT NULL DEFAULT '[]'::jsonb, -- [{ "table": "...", "id": "uuid" }]
  summary jsonb,                                   -- { input, result }；不含金鑰／通行證
  request_id text,                                 -- 冪等：同 client 的 request_id 只能用一次（下方 UNIQUE 索引擋同時重送）
  is_estimate boolean NOT NULL DEFAULT false,      -- 含估算值（口述營養數字、常見外食估算）
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'failed', 'partial')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_mcp_write_log_client_created ON mcp_write_log (client_id, created_at DESC);
-- UNIQUE：兩個同 request_id 的請求同時進來（AI 逾時重送），只有一個能預留成功，另一個不寫
CREATE UNIQUE INDEX IF NOT EXISTS uq_mcp_write_log_client_request ON mcp_write_log (client_id, request_id) WHERE request_id IS NOT NULL;

ALTER TABLE mcp_write_log ENABLE ROW LEVEL SECURITY;
-- 刻意不建 policy：anon / authenticated 一律拒絕；service_role 繞過 RLS。
REVOKE ALL ON mcp_write_log FROM anon, authenticated;
