/**
 * MCP 通行證驗證（auth resolver）。
 *
 * 介面：CallerResolver.resolve(req) → Caller | null。工具程式只認 Caller.clientId，不知道身份怎麼來的；
 * 之後要換成「每位學員一張通行證（資料表）」或「OAuth（學員用 /c/{code} 身份登入）」時，
 * 只要再寫一個 CallerResolver 實作、在 getCallerResolver() 換掉，工具程式不用改。
 *
 * 目前實作：環境變數（伺服器只存通行證的 SHA-256 雜湊，不存明碼）。兩種寫法擇一：
 *   MCP_TOKENS="<sha256hex>:<client uuid>[,<sha256hex>:<client uuid>…]"
 *   或 MCP_TOKEN_HASH="<sha256hex>" ＋ MCP_TOKEN_CLIENT_ID="<client uuid>"
 * 都沒設定（或格式錯）＝全部拒絕（fail closed）。
 * 比對：先把收到的 Bearer 通行證做 SHA-256，再跟每一筆設定用 crypto.timingSafeEqual 比（不提早跳出）。
 */
import crypto from 'crypto'
import type { Caller } from './types'

export interface CallerResolver {
  resolve(req: Request): Promise<Caller | null>
}

const HEX64 = /^[0-9a-f]{64}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const TOKEN_MIN = 24
const TOKEN_MAX = 512

export interface TokenEntry { hash: string; clientId: string }

/** 讀環境變數裡的通行證設定；格式錯的項目直接略過（不會變成「全部放行」） */
export function readTokenEntries(env: Record<string, string | undefined> = process.env): TokenEntry[] {
  const out: TokenEntry[] = []
  const push = (hash: string | undefined, clientId: string | undefined) => {
    const h = (hash ?? '').trim().toLowerCase()
    const c = (clientId ?? '').trim().toLowerCase()
    if (HEX64.test(h) && UUID.test(c)) out.push({ hash: h, clientId: c })
  }
  if (env.MCP_TOKENS) {
    for (const part of env.MCP_TOKENS.split(',')) {
      const [h, c] = part.split(':')
      push(h, c)
    }
  }
  if (env.MCP_TOKEN_HASH || env.MCP_TOKEN_CLIENT_ID) push(env.MCP_TOKEN_HASH, env.MCP_TOKEN_CLIENT_ID)
  return out
}

export function bearerToken(req: Request): string | null {
  const h = req.headers.get('authorization')
  if (!h) return null
  const m = /^Bearer\s+(\S+)\s*$/i.exec(h)
  if (!m) return null
  const t = m[1]
  if (t.length < TOKEN_MIN || t.length > TOKEN_MAX) return null
  return t
}

export const sha256Hex = (s: string) => crypto.createHash('sha256').update(s, 'utf8').digest('hex')

/** 環境變數版：每次呼叫都重讀 env（改 env 重新部署即生效；測試也好控制） */
export const envTokenResolver: CallerResolver = {
  async resolve(req) {
    const entries = readTokenEntries()
    if (entries.length === 0) return null
    const token = bearerToken(req)
    if (!token) return null
    const got = Buffer.from(sha256Hex(token), 'hex')
    let match: TokenEntry | null = null
    for (const e of entries) {
      // 每一筆都比完，不提早跳出
      const ok = crypto.timingSafeEqual(got, Buffer.from(e.hash, 'hex'))
      if (ok && !match) match = e
    }
    if (!match) return null
    return { clientId: match.clientId, tokenId: `t_${match.hash.slice(0, 12)}`, scopes: ['read', 'write'] }
  },
}

/**
 * OAuth 版（2026-12-12）：claude.ai 自訂連接器登入後拿到的 access token（lib/mcp/oauth.ts 簽發）。
 * tokenId 用「學員＋連接器」固定的短碼，不隨每小時換新的 token 變，限流才算得準。
 */
export const oauthResolver: CallerResolver = {
  async resolve(req) {
    const h = req.headers.get('authorization') ?? ''
    const m = /^Bearer\s+(v3at\.\S+)\s*$/i.exec(h)
    if (!m) return null
    const { oauthSecret, readAccessToken } = await import('./oauth')
    const secret = oauthSecret()
    if (!secret) return null
    const p = readAccessToken(m[1], secret, new Date())
    if (!p) return null
    const scopes = p.sc.split(' ').filter((s): s is 'read' | 'write' => s === 'read' || s === 'write')
    return { clientId: p.sub, tokenId: `o_${sha256Hex(`${p.sub}:${p.ct}`).slice(0, 12)}`, scopes }
  },
}

/** 預設：先試 OAuth token（有 v3at. 前綴），再試環境變數通行證 */
export const defaultResolver: CallerResolver = {
  async resolve(req) {
    return (await oauthResolver.resolve(req)) ?? (await envTokenResolver.resolve(req))
  },
}

let current: CallerResolver = defaultResolver

export function getCallerResolver(): CallerResolver {
  return current
}

/** 測試或之後換成 OAuth／通行證表時用 */
export function setCallerResolver(r: CallerResolver) {
  current = r
}

export async function resolveCaller(req: Request): Promise<Caller | null> {
  try {
    return await current.resolve(req)
  } catch {
    return null
  }
}
