/** RFC 7591 動態註冊：client_id＝簽章過的註冊資料（伺服器不存），只收 claude.ai／本機的 redirect_uri。見 lib/mcp/oauth.ts */
import { rateLimit, getClientIP } from '@/lib/auth-middleware'
import { oauthSecret, registerClient } from '@/lib/mcp/oauth'
import { oauthJson, oauthError, preflight } from '@/lib/mcp/oauth-http'

export async function POST(req: Request) {
  const { allowed } = await rateLimit(`mcp:oauth:reg:${getClientIP(req as never)}`, 20, 60 * 60_000)
  if (!allowed) return oauthError('slow_down', '註冊太頻繁，請稍後再試', 429)
  const secret = oauthSecret()
  if (!secret) return oauthError('server_error', '伺服器沒有設定 OAuth 金鑰', 500)
  let body: unknown
  try { body = JSON.parse((await req.text()).slice(0, 16 * 1024)) } catch { return oauthError('invalid_client_metadata', 'body 要是 JSON') }
  const r = registerClient(body, secret, new Date())
  if (!r.ok) return oauthError(r.error, r.description)
  return oauthJson(r.body, 201)
}
export async function OPTIONS() { return preflight() }
