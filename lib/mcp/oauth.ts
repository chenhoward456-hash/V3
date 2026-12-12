/**
 * V3 MCP 的 OAuth 2.1（2026-12-12）：讓 claude.ai「自訂連接器」（手機／網頁／桌面）用登入的方式接 V3，
 * 不用在 Mac 上設定 Bearer 通行證。
 *
 * 流程（MCP 授權規格 2025-06-18：RFC 9728 + RFC 8414 + RFC 7591 + PKCE S256）：
 *   1. Claude 打 /api/mcp 拿到 401 + WWW-Authenticate: resource_metadata=…/.well-known/oauth-protected-resource/api/mcp
 *   2. 讀 protected-resource metadata → authorization_servers = [本站] → 讀 /.well-known/oauth-authorization-server
 *   3. 動態註冊 POST /api/mcp/oauth/register → 拿到 client_id（簽章過的註冊資料，伺服器不存）
 *   4. 開 /api/mcp/oauth/authorize：使用者貼自己的 V3 連結（或代碼、或舊的 MCP 通行證）→ 發一次性授權碼
 *   5. POST /api/mcp/oauth/token 換 access token（1 小時）＋ refresh token（60 天，每次換新、舊的作廢）
 *
 * 不動資料庫：所有東西都是 HMAC 簽章的自帶資料（stateless）。
 *   - 一次性（授權碼、refresh token）靠 Upstash SET NX；Upstash 不可用 → 拒絕（fail closed）。
 *   - 撤銷：把學員從允許名單拿掉（立即失效，每次呼叫都重查）；或設 MCP_OAUTH_NOT_BEFORE（unix 秒）讓之前發的全部作廢；
 *     或換 MCP_OAUTH_SECRET。
 *
 * 誰能登入：只有「允許名單」上的學員（MCP_TOKENS / MCP_TOKEN_CLIENT_ID 裡的 client，加上 MCP_OAUTH_CLIENT_IDS）。
 *   不在名單上的人就算知道自己的 V3 代碼也登不進來。
 * redirect_uri 只收 claude.ai / claude.com 與本機（Claude Code），另可用 MCP_OAUTH_REDIRECT_HOSTS 加（逗號分隔主機名）。
 */
import crypto from 'crypto'
import { readTokenEntries } from './auth'

// ───────────── 設定 ─────────────

export const ACCESS_TTL_SEC = 60 * 60
export const REFRESH_TTL_SEC = 60 * 24 * 60 * 60
export const CODE_TTL_SEC = 5 * 60
export const SCOPES = ['read', 'write'] as const

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** 簽章金鑰：MCP_OAUTH_SECRET；沒設就從 SESSION_SECRET 衍生（不同用途、不會跟 admin session 互通）。都沒有 → null（全部拒絕） */
export function oauthSecret(env: Record<string, string | undefined> = process.env): Buffer | null {
  if (env.MCP_OAUTH_SECRET && env.MCP_OAUTH_SECRET.length >= 32) return Buffer.from(env.MCP_OAUTH_SECRET, 'utf8')
  if (env.SESSION_SECRET) return crypto.createHmac('sha256', env.SESSION_SECRET).update('v3-mcp-oauth-v1').digest()
  return null
}

/** 允許用 OAuth 登入的學員 id（小寫 uuid） */
export function allowedClientIds(env: Record<string, string | undefined> = process.env): Set<string> {
  const s = new Set(readTokenEntries(env).map(e => e.clientId))
  for (const part of (env.MCP_OAUTH_CLIENT_IDS ?? '').split(',')) {
    const c = part.trim().toLowerCase()
    if (UUID.test(c)) s.add(c)
  }
  return s
}

/** 對外網址（issuer）：MCP_PUBLIC_URL 或 NEXT_PUBLIC_SITE_URL；都沒有就用請求的 origin（本地開發） */
export function issuerFor(req: Request, env: Record<string, string | undefined> = process.env): string {
  const fixed = (env.MCP_PUBLIC_URL || env.NEXT_PUBLIC_SITE_URL || '').replace(/\/+$/, '')
  if (fixed) return fixed
  return new URL(req.url).origin
}

export const resourceUrl = (issuer: string) => `${issuer}/api/mcp`
export const resourceMetadataUrl = (issuer: string) => `${issuer}/.well-known/oauth-protected-resource/api/mcp`

export function authServerMetadata(issuer: string) {
  return {
    issuer,
    authorization_endpoint: `${issuer}/api/mcp/oauth/authorize`,
    token_endpoint: `${issuer}/api/mcp/oauth/token`,
    registration_endpoint: `${issuer}/api/mcp/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [...SCOPES],
  }
}

export function protectedResourceMetadata(issuer: string) {
  return {
    resource: resourceUrl(issuer),
    authorization_servers: [issuer],
    scopes_supported: [...SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: 'V3 Howard Protocol',
  }
}

// ───────────── 簽章 ─────────────

const b64u = (b: Buffer) => b.toString('base64url')

function sign(prefix: string, payload: Record<string, unknown>, secret: Buffer): string {
  const body = b64u(Buffer.from(JSON.stringify(payload), 'utf8'))
  const mac = b64u(crypto.createHmac('sha256', secret).update(`${prefix}.${body}`).digest())
  return `${prefix}.${body}.${mac}`
}

function verify<T extends Record<string, unknown>>(prefix: string, token: unknown, secret: Buffer): T | null {
  if (typeof token !== 'string' || token.length > 4096) return null
  const parts = token.split('.')
  if (parts.length !== 3 || parts[0] !== prefix) return null
  const expect = crypto.createHmac('sha256', secret).update(`${prefix}.${parts[1]}`).digest()
  let got: Buffer
  try { got = Buffer.from(parts[2], 'base64url') } catch { return null }
  if (got.length !== expect.length || !crypto.timingSafeEqual(got, expect)) return null
  try {
    const p = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
    return p && typeof p === 'object' ? (p as T) : null
  } catch {
    return null
  }
}

const nowSec = (now: Date) => Math.floor(now.getTime() / 1000)

function notBefore(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.MCP_OAUTH_NOT_BEFORE)
  return Number.isFinite(n) && n > 0 ? n : 0
}

// ───────────── redirect_uri ─────────────

const DEFAULT_REDIRECT_HOSTS = ['claude.ai', 'claude.com']

export function isAllowedRedirect(uri: string, env: Record<string, string | undefined> = process.env): boolean {
  let u: URL
  try { u = new URL(uri) } catch { return false }
  if (u.hash || u.username || u.password) return false
  const host = u.hostname.toLowerCase()
  // 本機（Claude Code 等桌面工具）：http 只允許 loopback
  if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') return u.protocol === 'http:' || u.protocol === 'https:'
  if (u.protocol !== 'https:') return false
  const extra = (env.MCP_OAUTH_REDIRECT_HOSTS ?? '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
  return [...DEFAULT_REDIRECT_HOSTS, ...extra].some(h => host === h || host.endsWith(`.${h}`))
}

/** 比對 redirect_uri；loopback 依 RFC 8252 忽略 port */
export function redirectMatches(registered: string[], given: string): boolean {
  if (registered.includes(given)) return true
  let g: URL
  try { g = new URL(given) } catch { return false }
  if (!['localhost', '127.0.0.1', '[::1]'].includes(g.hostname)) return false
  return registered.some(r => {
    try {
      const x = new URL(r)
      return x.hostname === g.hostname && x.protocol === g.protocol && x.pathname === g.pathname && x.search === g.search
    } catch { return false }
  })
}

// ───────────── 動態註冊（client_id 本身就是簽過的註冊資料） ─────────────

export interface RegisteredClient { redirect_uris: string[]; client_name: string; iat: number }

export function registerClient(input: unknown, secret: Buffer, now: Date):
  { ok: true; body: Record<string, unknown> } | { ok: false; error: string; description: string } {
  const b = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const uris = b.redirect_uris
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > 5 || !uris.every(u => typeof u === 'string' && u.length <= 500)) {
    return { ok: false, error: 'invalid_redirect_uri', description: 'redirect_uris 必填（1–5 個）' }
  }
  for (const u of uris as string[]) {
    if (!isAllowedRedirect(u)) return { ok: false, error: 'invalid_redirect_uri', description: `不允許的 redirect_uri：${u}` }
  }
  const method = b.token_endpoint_auth_method
  if (method != null && method !== 'none') {
    return { ok: false, error: 'invalid_client_metadata', description: '只支援公開用戶端（token_endpoint_auth_method=none，用 PKCE）' }
  }
  const name = typeof b.client_name === 'string' ? b.client_name.slice(0, 80) : 'AI 助理'
  const reg: RegisteredClient = { redirect_uris: uris as string[], client_name: name, iat: nowSec(now) }
  const client_id = sign('v3c', reg as unknown as Record<string, unknown>, secret)
  return {
    ok: true,
    body: {
      client_id,
      client_id_issued_at: reg.iat,
      client_name: name,
      redirect_uris: reg.redirect_uris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: SCOPES.join(' '),
    },
  }
}

export function readClient(clientId: unknown, secret: Buffer): RegisteredClient | null {
  const p = verify<Record<string, unknown>>('v3c', clientId, secret)
  if (!p || !Array.isArray(p.redirect_uris) || typeof p.client_name !== 'string') return null
  return p as unknown as RegisteredClient
}

/** OAuth client_id 的短識別（限流／稽核用，不是機密） */
export const clientTag = (clientId: string) => crypto.createHash('sha256').update(clientId).digest('hex').slice(0, 12)

// ───────────── 授權請求驗證 ─────────────

export interface AuthorizeParams {
  client_id: string
  redirect_uri: string
  state: string | null
  code_challenge: string
  scope: string
  resource: string | null
}

export function validateAuthorize(q: Record<string, string | null>, secret: Buffer, issuer: string):
  { ok: true; params: AuthorizeParams; client: RegisteredClient } | { ok: false; redirect?: string; message: string } {
  const client = readClient(q.client_id, secret)
  if (!client) return { ok: false, message: '這個連接器的註冊資料無效，請在 Claude 裡移除後重新加入。' }
  const redirect = q.redirect_uri ?? (client.redirect_uris.length === 1 ? client.redirect_uris[0] : '')
  if (!redirect || !redirectMatches(client.redirect_uris, redirect) || !isAllowedRedirect(redirect)) {
    return { ok: false, message: 'redirect_uri 不符合註冊資料。' }
  }
  // 從這裡開始錯誤可以照規格導回 redirect_uri
  const back = (error: string, description: string) => {
    const u = new URL(redirect)
    u.searchParams.set('error', error)
    u.searchParams.set('error_description', description)
    if (q.state) u.searchParams.set('state', q.state)
    return { ok: false as const, redirect: u.toString(), message: description }
  }
  if (q.response_type !== 'code') return back('unsupported_response_type', 'response_type 必須是 code')
  if (!q.code_challenge || !/^[A-Za-z0-9_-]{43,128}$/.test(q.code_challenge)) return back('invalid_request', '缺少 PKCE code_challenge')
  if ((q.code_challenge_method ?? 'plain') !== 'S256') return back('invalid_request', 'code_challenge_method 必須是 S256')
  if (q.resource && q.resource.replace(/\/+$/, '') !== resourceUrl(issuer)) return back('invalid_target', 'resource 不是這個伺服器')
  const asked = (q.scope ?? '').split(/\s+/).filter(Boolean)
  const scope = asked.length ? asked.filter(s => (SCOPES as readonly string[]).includes(s)) : [...SCOPES]
  if (scope.length === 0) return back('invalid_scope', '可用的 scope：read write')
  return {
    ok: true,
    client,
    params: {
      client_id: q.client_id!,
      redirect_uri: redirect,
      state: q.state ?? null,
      code_challenge: q.code_challenge,
      scope: scope.join(' '),
      resource: q.resource ?? null,
    },
  }
}

// ───────────── 授權碼／token ─────────────

export function issueCode(p: AuthorizeParams, sub: string, secret: Buffer, now: Date): string {
  return sign('v3code', {
    sub, cid: p.client_id, ru: p.redirect_uri, cc: p.code_challenge, sc: p.scope,
    iat: nowSec(now), exp: nowSec(now) + CODE_TTL_SEC, jti: crypto.randomUUID(),
  }, secret)
}

export interface CodePayload { sub: string; cid: string; ru: string; cc: string; sc: string; iat: number; exp: number; jti: string }
export interface TokenPayload { typ: 'at' | 'rt'; sub: string; ct: string; sc: string; iat: number; exp: number; jti: string }

export function readCode(code: unknown, secret: Buffer, now: Date): CodePayload | null {
  const p = verify<Record<string, unknown>>('v3code', code, secret) as unknown as CodePayload | null
  if (!p || typeof p.sub !== 'string' || typeof p.exp !== 'number' || p.exp < nowSec(now)) return null
  return p
}

export function pkceOk(verifier: unknown, challenge: string): boolean {
  if (typeof verifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false
  const h = Buffer.from(crypto.createHash('sha256').update(verifier).digest('base64url'))
  const c = Buffer.from(challenge)
  return h.length === c.length && crypto.timingSafeEqual(h, c)
}

export function issueTokens(sub: string, oauthClientId: string, scope: string, secret: Buffer, now: Date) {
  const iat = nowSec(now)
  const ct = clientTag(oauthClientId)
  const access_token = sign('v3at', { typ: 'at', sub, ct, sc: scope, iat, exp: iat + ACCESS_TTL_SEC, jti: crypto.randomUUID() }, secret)
  const refresh_token = sign('v3rt', { typ: 'rt', sub, ct, sc: scope, iat, exp: iat + REFRESH_TTL_SEC, jti: crypto.randomUUID(), cid: oauthClientId }, secret)
  return { access_token, token_type: 'Bearer', expires_in: ACCESS_TTL_SEC, refresh_token, scope }
}

function readToken(prefix: 'v3at' | 'v3rt', token: unknown, secret: Buffer, now: Date, env = process.env): (TokenPayload & { cid?: string }) | null {
  const p = verify<Record<string, unknown>>(prefix, token, secret) as unknown as (TokenPayload & { cid?: string }) | null
  if (!p || typeof p.sub !== 'string' || typeof p.exp !== 'number' || typeof p.iat !== 'number') return null
  if (p.exp < nowSec(now)) return null
  if (p.iat < notBefore(env)) return null
  // 學員被拿出允許名單 → 立即失效
  if (!allowedClientIds(env).has(p.sub)) return null
  return p
}

export const readAccessToken = (t: unknown, secret: Buffer, now: Date) => readToken('v3at', t, secret, now)
export const readRefreshToken = (t: unknown, secret: Buffer, now: Date) => readToken('v3rt', t, secret, now)

// ───────────── 登入輸入（V3 連結／代碼／舊通行證） ─────────────

/** 從使用者貼的東西抓出 V3 代碼：完整連結 https://…/c/XXXX、或單純代碼 */
export function extractUniqueCode(input: string): string | null {
  const s = input.trim()
  const m = /\/c\/([A-Za-z0-9_-]{1,40})/.exec(s)
  if (m) return m[1]
  if (/^[A-Za-z0-9_-]{4,40}$/.test(s)) return s
  return null
}
