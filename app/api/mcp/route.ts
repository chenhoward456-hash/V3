/**
 * POST /api/mcp — V3 的 MCP 端點（Streamable HTTP、無狀態）。給 Grok／Claude／ChatGPT 等 AI 助理記飲食、訓練、體重。
 * 需要 Authorization: Bearer <通行證>；伺服器端只存通行證的 SHA-256（環境變數 MCP_TOKENS 或 MCP_TOKEN_HASH＋MCP_TOKEN_CLIENT_ID）。
 * 沒設定環境變數＝全部 401（fail closed）。細節見 lib/mcp/server.ts。
 * GET（SSE 串流）不提供 → 405。
 */
import { handleMcpPost } from '@/lib/mcp/server'

export async function POST(request: Request) {
  return handleMcpPost(request)
}

const notAllowed = () =>
  new Response(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Method not allowed' } }), {
    status: 405,
    headers: { Allow: 'POST', 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  })

export async function GET() {
  return notAllowed()
}

export async function DELETE() {
  return notAllowed()
}
