/**
 * V3 MCP 伺服器（Model Context Protocol，讓 Grok／Claude／ChatGPT 等 AI 助理呼叫 V3 的工具）。
 *
 * 傳輸：Streamable HTTP、無狀態（每個 POST 一個 JSON-RPC 請求，回 application/json；不開 SSE、不發 Mcp-Session-Id）。
 * 為什麼自己實作而不裝 @modelcontextprotocol/sdk：只需要 initialize／ping／tools/list／tools/call 四個方法，
 *   約 150 行、零新依賴、好測（直接餵 Request 拿 Response）；SDK 的 HTTP transport 是為 Node http 或有狀態 session 設計，
 *   接 Next route handler 要另外包一層。之後要支援 OAuth metadata、resources、prompts 時再評估換 SDK。
 *
 * 安全順序：通行證（401）→ 解析 JSON-RPC → tools/call：拒收 client_id 類參數 → 學員可用（is_active／expires_at）
 *   → 限流（寫入 fail closed）→ request_id 冪等 → 工具。
 * 回應只含使用者自己的資料：不回 unique_code、client_id、金鑰。
 */
import { createServiceSupabase } from '@/lib/supabase'
import { rateLimit, getClientIP } from '@/lib/auth-middleware'
import { getClientAccessBlock } from '@/lib/active-client'
import { resolveCaller } from './auth'
import { issuerFor, resourceMetadataUrl } from './oauth'
import { checkMcpRate } from './limits'
import { findRecentRequest } from './audit'
import { TOOLS, TOOL_BY_NAME } from './registry'
import type { Caller, Db, ToolDef, ToolOutcome } from './types'

export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
export const SERVER_INFO = { name: 'v3-howard-protocol', title: 'V3 Howard Protocol', version: '1.0.0' }
const MAX_BODY_BYTES = 64 * 1024

/** 這些參數名一律拒收：身份只從通行證來 */
const IDENTITY_KEYS = ['client_id', 'clientid', 'client', 'unique_code', 'uniquecode', 'user_id', 'userid']

const INSTRUCTIONS =
  'V3 Howard Protocol 的記錄工具（只能查、記、改「登入者本人」的資料，14 天內）。' +
  '使用原則：1) 不確定就先問，不要猜份量、營養數字、重量或次數；工具回 needs_amount／needs_choice／needs_fields／not_found／conflict 時都沒有寫入，請照 message 問使用者再重送。' +
  '2) 寫入成功後，把 message 念給使用者確認。' +
  '3) 記錯要改或刪：先用 list_my_records 查出 meal_ref／set_id，再用 update_set、delete_sets、delete_meal、update_weight、delete_weight、update_training_session；' +
  '改一餐的內容＝delete_meal 後再 log_meal。刪除前先跟使用者確認是哪一筆，不要自己猜。' +
  '4) 每次寫入請帶一個新的 request_id（例如 UUID），網路重送時才不會重複記。' +
  '5) 問「上週怎樣／這週總結」用 get_weekly_summary（體重七日平均、訓練量 vs 前一週）。'

type Json = Record<string, unknown>
type RpcId = string | number | null

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers } })

const rpcError = (id: RpcId, code: number, message: string, status = 200, headers?: Record<string, string>) =>
  json({ jsonrpc: '2.0', id, error: { code, message } }, status, headers)

const rpcResult = (id: RpcId, result: unknown) => json({ jsonrpc: '2.0', id, result })

export interface McpDeps {
  db?: Db
  now?: () => Date
}

export async function handleMcpPost(req: Request, deps: McpDeps = {}): Promise<Response> {
  // 1) 通行證：沒有／錯的／伺服器沒設定 → 401（不透露是哪一種）
  const caller = await resolveCaller(req)
  if (!caller) {
    // 猜通行證：同一 IP 每 15 分鐘 30 次失敗後一律 429（通行證本身是 48 字元隨機字串，這只是多一道）
    const { allowed } = await rateLimit(`mcp:authfail:${getClientIP(req as never)}`, 30, 15 * 60_000)
    if (!allowed) return rpcError(null, -32001, 'Too many failed attempts', 429, { 'Retry-After': '900' })
    // resource_metadata：claude.ai 自訂連接器靠它找到 OAuth 登入流程（lib/mcp/oauth.ts）
    const meta = resourceMetadataUrl(issuerFor(req))
    return rpcError(null, -32001, 'Unauthorized', 401, { 'WWW-Authenticate': `Bearer realm="v3-mcp", resource_metadata="${meta}"` })
  }

  // 2) JSON-RPC
  const len = Number(req.headers.get('content-length') ?? 0)
  if (len > MAX_BODY_BYTES) return rpcError(null, -32600, 'Request too large', 413)
  let text: string
  try {
    text = await req.text()
  } catch {
    return rpcError(null, -32700, 'Parse error', 400)
  }
  if (text.length > MAX_BODY_BYTES) return rpcError(null, -32600, 'Request too large', 413)
  let msg: unknown
  try {
    msg = JSON.parse(text)
  } catch {
    return rpcError(null, -32700, 'Parse error', 400)
  }
  if (Array.isArray(msg)) return rpcError(null, -32600, 'Batch requests are not supported', 400)
  if (!msg || typeof msg !== 'object') return rpcError(null, -32600, 'Invalid Request', 400)
  const m = msg as Json
  const hasId = 'id' in m && m.id !== undefined
  const id: RpcId = typeof m.id === 'string' || typeof m.id === 'number' ? m.id : null
  if (m.jsonrpc !== '2.0' || typeof m.method !== 'string') return rpcError(id, -32600, 'Invalid Request', 400)

  // 通知（沒有 id）與用戶端回應：收下、不回內容
  if (!hasId) return new Response(null, { status: 202 })

  const params = (m.params && typeof m.params === 'object' ? m.params : {}) as Json
  switch (m.method) {
    case 'initialize': {
      const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : ''
      return rpcResult(id, {
        protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(asked) ? asked : SUPPORTED_PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      })
    }
    case 'ping':
      return rpcResult(id, {})
    case 'tools/list':
      return rpcResult(id, {
        tools: TOOLS.map(t => ({
          name: t.name,
          title: t.title,
          description: t.description,
          inputSchema: t.inputSchema,
          annotations: {
            title: t.title,
            readOnlyHint: t.kind === 'read',
            destructiveHint: !!t.destructive,
            idempotentHint: false,
            openWorldHint: false,
          },
        })),
      })
    case 'tools/call': {
      const name = params.name
      const tool = typeof name === 'string' ? TOOL_BY_NAME.get(name) : undefined
      if (!tool) return rpcError(id, -32602, `Unknown tool: ${String(name)}`)
      const args = params.arguments == null ? {} : params.arguments
      if (typeof args !== 'object' || Array.isArray(args)) return rpcError(id, -32602, 'arguments must be an object')
      const outcome = await callTool(tool, args as Json, caller, deps)
      return rpcResult(id, toCallResult(outcome))
    }
    default:
      return rpcError(id, -32601, `Method not found: ${m.method}`)
  }
}

function toCallResult(o: ToolOutcome) {
  const structured = { status: o.status, message: o.message, ...(o.data ?? {}) }
  return {
    content: [{ type: 'text', text: `${o.message}\n\n${JSON.stringify(structured)}` }],
    structuredContent: structured,
    isError: !!o.isError,
  }
}

function findIdentityKey(v: unknown, depth = 0): string | null {
  if (!v || typeof v !== 'object' || depth > 4) return null
  if (Array.isArray(v)) {
    for (const x of v) { const k = findIdentityKey(x, depth + 1); if (k) return k }
    return null
  }
  for (const [k, x] of Object.entries(v)) {
    if (IDENTITY_KEYS.includes(k.toLowerCase().replace(/[-\s]/g, ''))) return k
    const inner = findIdentityKey(x, depth + 1)
    if (inner) return inner
  }
  return null
}

const err = (message: string): ToolOutcome => ({ status: 'error', message, isError: true })

export async function callTool(tool: ToolDef, args: Json, caller: Caller, deps: McpDeps = {}): Promise<ToolOutcome> {
  const idKey = findIdentityKey(args)
  if (idKey) return err(`不接受「${idKey}」參數：身份由通行證決定，只能記錄通行證本人的資料。`)

  if (!caller.scopes.includes(tool.kind)) return err('這張通行證沒有這個權限')

  const db = deps.db ?? (createServiceSupabase() as unknown as Db)
  const now = deps.now ? deps.now() : new Date()

  // 學員還能不能用（停用／過期一律擋，讀寫都擋）
  const { data: client, error } = await db
    .from('clients')
    .select('id, is_active, expires_at')
    .eq('id', caller.clientId)
    .maybeSingle()
  if (error) return err('查詢帳號失敗，請稍後再試')
  if (!client) return err('通行證對應的帳號不存在')
  const block = getClientAccessBlock(client, now)
  if (block) return err(`${block.message}，無法使用`)

  const limited = await checkMcpRate(caller, tool.kind)
  if (limited) return err(limited)

  const ctx = { caller, db, now }

  if (tool.kind === 'write' && typeof args.request_id === 'string' && args.request_id.trim()) {
    const prev = await findRecentRequest(db, caller.clientId, tool.name, args.request_id.trim().slice(0, 80), now)
    if (prev === 'error') return err('稽核紀錄讀不到，為了安全這次沒有寫入。請稍後再試或通知 Howard 檢查 mcp_write_log。')
    if (prev) {
      if (prev.status === 'done') {
        const r = (prev.summary?.result ?? {}) as { status?: string; message?: string; data?: Json }
        return {
          status: 'duplicate',
          message: `這筆剛剛已經記過了（同一個 request_id），沒有重複寫入。${r.message ?? ''}`,
          data: { ...(r.data ?? {}), previous_status: r.status ?? null, write_id: prev.write_id },
        }
      }
      if (prev.status === 'pending') return err('同一個 request_id 的上一次寫入還沒結束（或中途中斷），為了避免重複，這次沒有寫入。請到 V3 網頁確認。')
      // failed：上一次失敗、沒有寫入 → 允許重試
    }
  }

  try {
    return await tool.run(args, ctx)
  } catch {
    return err('伺服器錯誤，這次沒有完成')
  }
}
