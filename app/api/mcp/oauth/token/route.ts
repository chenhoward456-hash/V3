/**
 * OAuth token 端點（V3 MCP 自訂連接器）。公開用戶端＋PKCE，不收 client_secret。
 *   authorization_code：驗 PKCE、redirect_uri、client_id；授權碼只能用一次（Upstash SET NX，不可用 → 拒絕）
 *   refresh_token：換一組新的，舊的作廢（同樣一次性）
 * 見 lib/mcp/oauth.ts。
 */
import { claimOnce, rateLimit, getClientIP } from '@/lib/auth-middleware'
import {
  oauthSecret, readCode, readClient, pkceOk, issueTokens, readRefreshToken, redirectMatches, CODE_TTL_SEC, REFRESH_TTL_SEC, SCOPES,
} from '@/lib/mcp/oauth'
import { oauthJson, oauthError, preflight, readForm } from '@/lib/mcp/oauth-http'

export async function POST(req: Request) {
  const { allowed } = await rateLimit(`mcp:oauth:token:${getClientIP(req as never)}`, 60, 60_000)
  if (!allowed) return oauthError('slow_down', '太頻繁，請稍後再試', 429)
  const secret = oauthSecret()
  if (!secret) return oauthError('server_error', '伺服器沒有設定 OAuth 金鑰', 500)
  const f = await readForm(req)
  const now = new Date()

  if (f.grant_type === 'authorization_code') {
    const code = readCode(f.code, secret, now)
    if (!code) return oauthError('invalid_grant', '授權碼無效或已過期')
    if (!f.client_id || f.client_id !== code.cid || !readClient(f.client_id, secret)) return oauthError('invalid_grant', 'client_id 不符')
    if (f.redirect_uri && !redirectMatches([code.ru], f.redirect_uri)) return oauthError('invalid_grant', 'redirect_uri 不符')
    if (!pkceOk(f.code_verifier, code.cc)) return oauthError('invalid_grant', 'PKCE 驗證失敗')
    const once = await claimOnce(`mcp:code:${code.jti}`, CODE_TTL_SEC + 60)
    if (once === 'unavailable') return oauthError('temporarily_unavailable', '暫時無法發 token，請稍後再試', 503)
    if (once === 'used') return oauthError('invalid_grant', '授權碼已經用過')
    return oauthJson(issueTokens(code.sub, code.cid, code.sc, secret, now))
  }

  if (f.grant_type === 'refresh_token') {
    const rt = readRefreshToken(f.refresh_token, secret, now)
    if (!rt || !rt.cid) return oauthError('invalid_grant', 'refresh token 無效、已過期或已撤銷')
    if (f.client_id && f.client_id !== rt.cid) return oauthError('invalid_grant', 'client_id 不符')
    const once = await claimOnce(`mcp:rt:${rt.jti}`, REFRESH_TTL_SEC)
    if (once === 'unavailable') return oauthError('temporarily_unavailable', '暫時無法換 token，請稍後再試', 503)
    if (once === 'used') return oauthError('invalid_grant', 'refresh token 已經用過')
    // 可以縮小 scope，不能放大
    const asked = (f.scope ?? '').split(/\s+/).filter(Boolean)
    const had = rt.sc.split(' ')
    const scope = asked.length ? asked.filter(s => had.includes(s) && (SCOPES as readonly string[]).includes(s)) : had
    if (scope.length === 0) return oauthError('invalid_scope', 'scope 不能超過原本授權的範圍')
    return oauthJson(issueTokens(rt.sub, rt.cid, scope.join(' '), secret, now))
  }

  return oauthError('unsupported_grant_type', '只支援 authorization_code 與 refresh_token')
}

export async function OPTIONS() { return preflight() }
