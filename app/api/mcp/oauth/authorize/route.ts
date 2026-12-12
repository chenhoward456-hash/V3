/**
 * OAuth 授權頁（V3 MCP 自訂連接器）：GET 顯示登入表單、POST 驗證後發一次性授權碼導回 Claude。
 *
 * 登入方式（擇一，貼進同一個框）：
 *   - 自己的 V3 儀表板連結（https://…/c/XXXX）或代碼 XXXX
 *   - 舊的 MCP 通行證（原本設在 Claude Code 的 Bearer token）
 * 只有允許名單上的學員登得進來（lib/mcp/oauth.ts allowedClientIds）；停用／過期擋下。
 * 猜代碼：同一 IP 每 15 分鐘最多 10 次登入嘗試。
 *
 * 導回用「200 頁面＋meta refresh」而不是 302：全站 CSP 的 form-action 只允許 self，
 * 表單送出後 302 到 claude.ai 會被瀏覽器擋（form-action 也管轉址）。
 */
import crypto from 'crypto'
import { createServiceSupabase } from '@/lib/supabase'
import { rateLimit, getClientIP } from '@/lib/auth-middleware'
import { getClientAccessBlock } from '@/lib/active-client'
import { readTokenEntries, sha256Hex } from '@/lib/mcp/auth'
import {
  oauthSecret, issuerFor, validateAuthorize, issueCode, allowedClientIds, extractUniqueCode, type AuthorizeParams,
} from '@/lib/mcp/oauth'
import { readForm } from '@/lib/mcp/oauth-http'

export const dynamic = 'force-dynamic'

const FIELDS = ['client_id', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method', 'scope', 'resource', 'response_type'] as const

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))

function page(title: string, inner: string, status = 200, extraHead = '') {
  const html = `<!DOCTYPE html><html lang="zh-TW"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>${extraHead}
<style>*{box-sizing:border-box;margin:0;padding:0}body{font-family:"Noto Sans TC",-apple-system,BlinkMacSystemFont,sans-serif;background:#f8fafc;color:#0f172a;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:16px}
.card{background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:24px 20px;max-width:400px;width:100%}h1{font-size:18px;font-weight:700;margin-bottom:8px}p{font-size:14px;line-height:1.7;color:#475569;margin-bottom:12px}
label{display:block;font-size:13px;font-weight:600;margin:12px 0 6px}input[type=text],input[type=password]{width:100%;font-size:16px;padding:12px;border:1px solid #cbd5e1;border-radius:10px}
button,.btn{display:block;width:100%;margin-top:16px;background:#1E4A73;color:#fff;font-size:15px;font-weight:700;padding:13px;border:0;border-radius:10px;text-align:center;text-decoration:none;cursor:pointer}
.err{background:#fef2f2;border:1px solid #fecaca;color:#b91c1c;border-radius:10px;padding:10px 12px;font-size:13px;margin-bottom:8px}.muted{font-size:12px;color:#94a3b8;margin-top:12px}ul{font-size:13px;color:#475569;margin:0 0 4px 18px;line-height:1.8}</style></head>
<body><main class="card">${inner}</main></body></html>`
  return new Response(html, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' } })
}

function form(q: Record<string, string | null>, appName: string, error?: string) {
  const hidden = FIELDS.map(k => (q[k] != null ? `<input type="hidden" name="${k}" value="${esc(q[k]!)}">` : '')).join('')
  return page('連接 V3',
    `<h1>讓「${esc(appName)}」記錄你的 V3</h1>
<p>連上之後，它可以：</p>
<ul><li>查食物庫、動作庫、你最近的紀錄與每週總結</li><li>幫你記飲食、訓練組數、體重</li><li>改或刪你自己記錯的紀錄（14 天內）</li></ul>
${error ? `<div class="err">${esc(error)}</div>` : ''}
<form method="post" autocomplete="off">${hidden}
<label for="login">貼上你的 V3 連結（或代碼）</label>
<input id="login" name="login" type="password" required maxlength="600" placeholder="https://howard456.vercel.app/c/…" autocapitalize="off" spellcheck="false">
<button type="submit">連接</button></form>
<p class="muted">只能記錄你本人的資料。之後要斷開，到 Claude 的連接器設定移除即可。</p>`, error ? 400 : 200)
}

function queryOf(url: string): Record<string, string | null> {
  const sp = new URL(url).searchParams
  return Object.fromEntries(FIELDS.map(k => [k, sp.get(k)]))
}

export async function GET(req: Request) {
  const secret = oauthSecret()
  if (!secret) return page('無法連接', '<h1>伺服器沒有設定 OAuth 金鑰</h1><p>請通知 Howard。</p>', 500)
  const q = queryOf(req.url)
  const v = validateAuthorize(q, secret, issuerFor(req))
  if (!v.ok) {
    if (v.redirect) return Response.redirect(v.redirect, 302)
    return page('無法連接', `<h1>無法連接</h1><p>${esc(v.message)}</p>`, 400)
  }
  return form(q, v.client.client_name)
}

/** 貼進來的東西 → 學員 id（不在允許名單／找不到 → null） */
async function login(input: string): Promise<{ clientId: string } | { error: string }> {
  const s = input.trim()
  if (!s) return { error: '請貼上你的 V3 連結或代碼' }
  const allowed = allowedClientIds()
  // 舊的 MCP 通行證
  if (s.length >= 24 && !s.includes('/')) {
    const h = Buffer.from(sha256Hex(s), 'hex')
    for (const e of readTokenEntries()) {
      if (crypto.timingSafeEqual(h, Buffer.from(e.hash, 'hex'))) return { clientId: e.clientId }
    }
  }
  const code = extractUniqueCode(s)
  if (!code) return { error: '看不懂這個連結，請貼完整的 V3 儀表板網址' }
  const db = createServiceSupabase()
  const { data, error } = await db.from('clients').select('id, is_active, expires_at').eq('unique_code', code).maybeSingle()
  if (error) return { error: '查詢失敗，請稍後再試' }
  if (!data || !allowed.has(String(data.id).toLowerCase())) {
    return { error: '這個帳號還沒開通 AI 助理連接，或連結不正確。請確認後再試，或請 Howard 開通。' }
  }
  const block = getClientAccessBlock(data)
  if (block) return { error: `${block.message}，無法連接` }
  return { clientId: String(data.id).toLowerCase() }
}

export async function POST(req: Request) {
  const secret = oauthSecret()
  if (!secret) return page('無法連接', '<h1>伺服器沒有設定 OAuth 金鑰</h1><p>請通知 Howard。</p>', 500)
  const f = await readForm(req)
  const q = Object.fromEntries(FIELDS.map(k => [k, f[k] ?? null])) as Record<string, string | null>
  const v = validateAuthorize(q, secret, issuerFor(req))
  if (!v.ok) return page('無法連接', `<h1>無法連接</h1><p>${esc(v.message)}</p>`, 400)

  const { allowed } = await rateLimit(`mcp:oauth:login:${getClientIP(req as never)}`, 10, 15 * 60_000)
  if (!allowed) return form(q, v.client.client_name, '嘗試太多次，請 15 分鐘後再試')

  const r = await login(String(f.login ?? '').slice(0, 600))
  if ('error' in r) return form(q, v.client.client_name, r.error)

  const code = issueCode(v.params as AuthorizeParams, r.clientId, secret, new Date())
  const back = new URL(v.params.redirect_uri)
  back.searchParams.set('code', code)
  if (v.params.state) back.searchParams.set('state', v.params.state)
  const href = esc(back.toString())
  return page('已連接',
    `<h1>已連接 ✓</h1><p>正在回到 ${esc(v.client.client_name)}…</p><a class="btn" href="${href}">沒有自動跳轉就點這裡</a>`,
    200, `<meta http-equiv="refresh" content="0;url=${href}">`)
}
