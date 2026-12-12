/** OAuth 端點共用的回應工具（CORS：claude.ai 的瀏覽器端也可能直接讀 metadata／打 token） */
export const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, MCP-Protocol-Version',
  'Access-Control-Max-Age': '86400',
}

export const oauthJson = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', Pragma: 'no-cache', ...CORS },
  })

export const oauthError = (error: string, description: string, status = 400) =>
  oauthJson({ error, error_description: description }, status)

export const preflight = () => new Response(null, { status: 204, headers: CORS })

/** 讀 application/x-www-form-urlencoded 或 JSON 的 body */
export async function readForm(req: Request): Promise<Record<string, string>> {
  const ct = req.headers.get('content-type') ?? ''
  const text = (await req.text()).slice(0, 16 * 1024)
  if (ct.includes('application/json')) {
    try {
      const o = JSON.parse(text)
      const out: Record<string, string> = {}
      if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) if (typeof v === 'string') out[k] = v
      return out
    } catch { return {} }
  }
  return Object.fromEntries(new URLSearchParams(text))
}
