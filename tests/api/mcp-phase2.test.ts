/**
 * MCP 第二階段（2026-12-12）：list_my_records、改／刪工具、get_weekly_summary，以及 OAuth 登入流程。
 * DB 用記憶體假 supabase；Upstash 的一次性標記（claimOnce）用記憶體 Set 模擬。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import crypto from 'crypto'
import { db } from './helpers/fake-supabase'

const once = vi.hoisted(() => ({ used: new Set<string>(), unavailable: false }))

vi.mock('@/lib/supabase', () => ({ createServiceSupabase: () => db }))
vi.mock('@/lib/auth-middleware', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/auth-middleware')>()
  return {
    ...actual,
    rateLimit: vi.fn(async () => ({ allowed: true, remaining: 10 })),
    rateLimitStrict: vi.fn(async () => ({ allowed: true, remaining: 10 })),
    claimOnce: vi.fn(async (key: string) => {
      if (once.unavailable) return 'unavailable'
      if (once.used.has(key)) return 'used'
      once.used.add(key)
      return 'ok'
    }),
  }
})

import { POST } from '@/app/api/mcp/route'
import { POST as REGISTER } from '@/app/api/mcp/oauth/register/route'
import { GET as AUTHZ_GET, POST as AUTHZ_POST } from '@/app/api/mcp/oauth/authorize/route'
import { POST as TOKEN } from '@/app/api/mcp/oauth/token/route'
import { GET as AS_META } from '@/app/.well-known/oauth-authorization-server/route'
import { GET as PR_META } from '@/app/.well-known/oauth-protected-resource/api/mcp/route'
import { summarizeWeek, lastWeekRanges } from '@/lib/weekly-summary'
import { isAllowedRedirect } from '@/lib/mcp/oauth'

const TOKEN_STR = `test-token-${crypto.randomBytes(24).toString('hex')}`
const HASH = crypto.createHash('sha256').update(TOKEN_STR).digest('hex')
const CLIENT = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const NOT_ALLOWED = '33333333-3333-4333-8333-333333333333'
const NOW = new Date('2026-12-08T04:00:00.000Z') // 台北 12/8（週二）12:00
const TODAY = '2026-12-08'
const ID = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`
const ORIGIN = 'http://localhost'

async function rpc(method: string, params?: unknown, bearer: string | null = TOKEN_STR) {
  const res = await POST(new Request(`${ORIGIN}/api/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) }),
  }))
  const text = await res.text()
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null }
}

async function call(name: string, args: Record<string, unknown> = {}, bearer: string | null = TOKEN_STR) {
  const r = await rpc('tools/call', { name, arguments: args }, bearer)
  expect(r.status).toBe(200)
  return { ...r.body.result.structuredContent, isError: r.body.result.isError }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  db.reset()
  db.rows('clients').push(
    { id: CLIENT, unique_code: 'mycode123', is_active: true, expires_at: null },
    { id: OTHER, unique_code: 'othercode', is_active: true, expires_at: null },
    { id: NOT_ALLOWED, unique_code: 'nope12345', is_active: true, expires_at: null },
  )
  process.env.MCP_TOKEN_HASH = HASH
  process.env.MCP_TOKEN_CLIENT_ID = CLIENT
  process.env.MCP_OAUTH_CLIENT_IDS = OTHER
  process.env.SESSION_SECRET = 'test-session-secret-0123456789abcdef'
  delete process.env.MCP_PUBLIC_URL
  delete process.env.NEXT_PUBLIC_SITE_URL
  delete process.env.MCP_OAUTH_NOT_BEFORE
  once.used.clear()
  once.unavailable = false
})

afterEach(() => {
  vi.useRealTimers()
  for (const k of ['MCP_TOKEN_HASH', 'MCP_TOKEN_CLIENT_ID', 'MCP_OAUTH_CLIENT_IDS', 'SESSION_SECRET', 'MCP_OAUTH_NOT_BEFORE']) delete process.env[k]
})

// ───────────────────────────── 查詢與改／刪 ─────────────────────────────

function seedDay() {
  const t1 = '2026-12-08T01:00:00.000Z'
  db.rows('meal_entries').push(
    { id: ID(1), client_id: CLIENT, date: TODAY, eaten_at: t1, name: '雞胸', grams: 200, kcal: 330, protein_g: 62, carb_g: 0, fat_g: 7 },
    { id: ID(2), client_id: CLIENT, date: TODAY, eaten_at: t1, name: '白飯', grams: 200, kcal: 280, protein_g: 5, carb_g: 62, fat_g: 0 },
    { id: ID(3), client_id: OTHER, date: TODAY, eaten_at: t1, name: '別人的飯', grams: 100, kcal: 140, protein_g: 2, carb_g: 31, fat_g: 0 },
  )
  db.rows('nutrition_logs').push(
    { id: ID(10), client_id: CLIENT, date: TODAY, protein_grams: 67, carbs_grams: 62, fat_grams: 7, calories: 610 },
  )
  db.rows('training_sets').push(
    { id: ID(20), client_id: CLIENT, date: TODAY, exercise_name: '臥推', set_number: 1, weight: 80, reps: 8, rpe: null, note: null },
    { id: ID(21), client_id: CLIENT, date: TODAY, exercise_name: '臥推', set_number: 2, weight: 80, reps: 7, rpe: null, note: null },
    { id: ID(22), client_id: OTHER, date: TODAY, exercise_name: '深蹲', set_number: 1, weight: 100, reps: 5, rpe: null, note: null },
    { id: ID(23), client_id: CLIENT, date: '2026-11-01', exercise_name: '舊的', set_number: 1, weight: 50, reps: 5, rpe: null, note: null },
  )
  db.rows('training_logs').push({ id: ID(30), client_id: CLIENT, date: TODAY, training_type: 'push', duration: 60, rpe: 8, note: null })
  db.rows('body_composition').push({ id: ID(40), client_id: CLIENT, date: TODAY, weight: 72.4, body_fat: null, height: null, muscle_mass: null, visceral_fat: null, bmi: null, inbody_weight: null })
  return t1
}

describe('list_my_records', () => {
  it('只列自己的，每餐帶 meal_ref、每組帶 set_id', async () => {
    const t1 = seedDay()
    const r = await call('list_my_records')
    expect(r.status).toBe('ok')
    expect(r.meals).toHaveLength(1)
    expect(r.meals[0].meal_ref).toBe(t1)
    expect(r.meals[0].items.map((x: { name: string }) => x.name)).toEqual(['雞胸', '白飯'])
    expect(r.sets.map((s: { set_id: string }) => s.set_id)).toEqual([ID(20), ID(21)])
    expect(r.weight).toEqual({ weight_kg: 72.4, body_fat_pct: null })
  })
})

describe('delete_meal', () => {
  it('刪明細＋扣回當天總數＋留稽核', async () => {
    const t1 = seedDay()
    const r = await call('delete_meal', { meal_ref: t1 })
    expect(r.status).toBe('ok')
    expect(db.rows('meal_entries').filter(x => x.client_id === CLIENT)).toHaveLength(0)
    expect(db.rows('meal_entries').filter(x => x.client_id === OTHER)).toHaveLength(1) // 別人的同時間那餐不受影響
    const n = db.rows('nutrition_logs')[0]
    expect([n.calories, n.protein_grams, n.carbs_grams, n.fat_grams]).toEqual([0, 0, 0, 0])
    const audit = db.rows('mcp_write_log')
    expect(audit).toHaveLength(1)
    expect(audit[0].status).toBe('done')
    expect(audit[0].tool).toBe('delete_meal')
  })
  it('找不到 → not_found、什麼都沒動', async () => {
    seedDay()
    const r = await call('delete_meal', { meal_ref: '2026-12-08T09:00:00.000Z' })
    expect(r.status).toBe('not_found')
    expect(db.rows('meal_entries')).toHaveLength(3)
  })
})

describe('update_set / delete_sets', () => {
  it('改自己的一組，稽核留改之前的值', async () => {
    seedDay()
    const r = await call('update_set', { set_id: ID(21), reps: 8 })
    expect(r.status).toBe('ok')
    expect(db.rows('training_sets').find(s => s.id === ID(21))!.reps).toBe(8)
    expect(db.rows('mcp_write_log')[0].summary.input.before.reps).toBe(7)
  })
  it('別人的 set_id → not_found、不動', async () => {
    seedDay()
    const r = await call('update_set', { set_id: ID(22), reps: 1 })
    expect(r.status).toBe('not_found')
    expect(db.rows('training_sets').find(s => s.id === ID(22))!.reps).toBe(5)
  })
  it('超過 14 天的不能改', async () => {
    seedDay()
    const r = await call('update_set', { set_id: ID(23), reps: 6 })
    expect(r.isError).toBe(true)
    expect(db.rows('training_sets').find(s => s.id === ID(23))!.reps).toBe(5)
  })
  it('沒帶要改的欄位 → needs_fields', async () => {
    seedDay()
    expect((await call('update_set', { set_id: ID(20) })).status).toBe('needs_fields')
  })
  it('delete_sets：有一個不是自己的 → 整批都不刪', async () => {
    seedDay()
    const r = await call('delete_sets', { set_ids: [ID(20), ID(22)] })
    expect(r.status).toBe('not_found')
    expect(db.rows('training_sets')).toHaveLength(4)
  })
  it('delete_sets：自己的兩組刪掉', async () => {
    seedDay()
    const r = await call('delete_sets', { set_ids: [ID(20), ID(21)] })
    expect(r.status).toBe('ok')
    expect(db.rows('training_sets').map(s => s.id).sort()).toEqual([ID(22), ID(23)])
  })
})

describe('update_training_session / update_weight / delete_weight', () => {
  it('改訓練類型', async () => {
    seedDay()
    const r = await call('update_training_session', { training_type: 'pull' })
    expect(r.status).toBe('ok')
    expect(db.rows('training_logs')[0].training_type).toBe('pull')
  })
  it('改體重（不觸發營養調整：不寫 macro_adjustment_log）', async () => {
    seedDay()
    const r = await call('update_weight', { weight_kg: 72.1 })
    expect(r.status).toBe('ok')
    expect(db.rows('body_composition')[0].weight).toBe(72.1)
    expect(db.rows('macro_adjustment_log')).toHaveLength(0)
  })
  it('那天沒體重 → update_weight not_found', async () => {
    expect((await call('update_weight', { weight_kg: 70 })).status).toBe('not_found')
  })
  it('delete_weight：只有體重 → 刪整列', async () => {
    seedDay()
    expect((await call('delete_weight', {})).status).toBe('ok')
    expect(db.rows('body_composition')).toHaveLength(0)
  })
  it('delete_weight：那天還有 InBody 數據 → 只清體重', async () => {
    seedDay()
    db.rows('body_composition')[0].muscle_mass = 35
    expect((await call('delete_weight', {})).status).toBe('ok')
    const row = db.rows('body_composition')[0]
    expect(row.weight).toBeNull()
    expect(row.muscle_mass).toBe(35)
  })
})

describe('tools/list', () => {
  it('改／刪工具標 destructiveHint，查詢工具標 readOnlyHint', async () => {
    const r = await rpc('tools/list')
    const by = new Map(r.body.result.tools.map((t: { name: string }) => [t.name, t]))
    expect((by.get('delete_meal') as { annotations: { destructiveHint: boolean } }).annotations.destructiveHint).toBe(true)
    expect((by.get('log_meal') as { annotations: { destructiveHint: boolean } }).annotations.destructiveHint).toBe(false)
    expect((by.get('get_weekly_summary') as { annotations: { readOnlyHint: boolean } }).annotations.readOnlyHint).toBe(true)
  })
})

// ───────────────────────────── 每週總結 ─────────────────────────────

describe('weekly summary', () => {
  it('上週＝前一個週一到週日', () => {
    expect(lastWeekRanges('2026-12-14')).toEqual({ week: { start: '2026-12-07', end: '2026-12-13' }, prev: { start: '2026-11-30', end: '2026-12-06' } })
    expect(lastWeekRanges('2026-12-13')).toEqual({ week: { start: '2026-11-30', end: '2026-12-06' }, prev: { start: '2026-11-23', end: '2026-11-29' } })
  })
  it('體重七日平均 vs 前一週；訓練量只算正式組', () => {
    const today = '2026-12-14'
    const weights = [
      { date: '2026-11-30', weight: 80 }, { date: '2026-12-02', weight: 80.4 },
      { date: '2026-12-07', weight: 79.6 }, { date: '2026-12-09', weight: 79.4 }, { date: '2026-12-11', weight: 79.2 },
    ]
    const sets = [
      { date: '2026-12-01', weight: 100, reps: 5 },             // 前一週 500
      { date: '2026-12-08', weight: 100, reps: 5 },
      { date: '2026-12-08', weight: 100, reps: 5 },             // 本週 1000
      { date: '2026-12-08', weight: 60, reps: 10, note: '熱身' }, // 不算
    ]
    const s = summarizeWeek(today, weights, sets, [{ date: '2026-12-10', training_type: 'cardio' }])
    expect(s.weight).toMatchObject({ avg: 79.4, days: 3, prevAvg: 80.2, delta: -0.8, trend: 'down' })
    expect(s.training).toMatchObject({ volumeKg: 1000, sets: 2, days: 2, prevVolumeKg: 500, volumeChangePct: 100 })
    expect(s.text).toContain('體重七日平均 79.4')
    expect(s.text).toContain('+100%')
  })
  it('天數不夠就不比較', () => {
    const s = summarizeWeek('2026-12-14', [{ date: '2026-12-08', weight: 70 }], [], [])
    expect(s.weight.trend).toBe('insufficient')
    expect(s.weight.delta).toBeNull()
    expect(s.text).toContain('不比較')
  })
  it('MCP get_weekly_summary 讀自己的', async () => {
    db.rows('body_composition').push({ id: ID(50), client_id: CLIENT, date: '2026-12-02', weight: 70 })
    db.rows('body_composition').push({ id: ID(51), client_id: OTHER, date: '2026-12-02', weight: 99 })
    const r = await call('get_weekly_summary')
    expect(r.status).toBe('ok')
    expect(r.weight.avg).toBe(70)
  })
})

// ───────────────────────────── OAuth ─────────────────────────────

const pkce = () => {
  const verifier = crypto.randomBytes(32).toString('base64url')
  return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') }
}
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback'

async function register(uris = [REDIRECT]) {
  const res = await REGISTER(new Request(`${ORIGIN}/api/mcp/oauth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Claude', redirect_uris: uris, token_endpoint_auth_method: 'none' }),
  }))
  return { status: res.status, body: await res.json() }
}

function authzParams(clientId: string, challenge: string) {
  return {
    response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, state: 'st8',
    code_challenge: challenge, code_challenge_method: 'S256', scope: 'read write', resource: `${ORIGIN}/api/mcp`,
  }
}

async function loginFor(login: string) {
  const reg = await register()
  const { verifier, challenge } = pkce()
  const params = authzParams(reg.body.client_id, challenge)
  const res = await AUTHZ_POST(new Request(`${ORIGIN}/api/mcp/oauth/authorize`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ...params, login }).toString(),
  }))
  const html = await res.text()
  const m = /url=([^"]+)"/.exec(html)
  const back = m ? new URL(m[1].replace(/&amp;/g, '&')) : null
  return { res, html, back, verifier, clientId: reg.body.client_id as string }
}

async function token(form: Record<string, string>) {
  const res = await TOKEN(new Request(`${ORIGIN}/api/mcp/oauth/token`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString(),
  }))
  return { status: res.status, body: await res.json() }
}

async function fullFlow(login = `${ORIGIN}/c/mycode123`) {
  const l = await loginFor(login)
  expect(l.back).not.toBeNull()
  const t = await token({ grant_type: 'authorization_code', code: l.back!.searchParams.get('code')!, code_verifier: l.verifier, client_id: l.clientId, redirect_uri: REDIRECT })
  return { ...l, token: t }
}

describe('OAuth', () => {
  it('metadata 與 401 的 resource_metadata 指得到彼此', async () => {
    const r = await rpc('tools/list', undefined, null)
    expect(r.status).toBe(401)
    expect(r.headers.get('www-authenticate')).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/api/mcp"`)
    const pr = await (await PR_META(new Request(`${ORIGIN}/.well-known/oauth-protected-resource/api/mcp`))).json()
    expect(pr.authorization_servers).toEqual([ORIGIN])
    expect(pr.resource).toBe(`${ORIGIN}/api/mcp`)
    const as = await (await AS_META(new Request(`${ORIGIN}/.well-known/oauth-authorization-server`))).json()
    expect(as.code_challenge_methods_supported).toEqual(['S256'])
    expect(as.registration_endpoint).toBe(`${ORIGIN}/api/mcp/oauth/register`)
  })

  it('註冊只收 claude.ai／本機的 redirect_uri', async () => {
    expect((await register(['https://evil.example/cb'])).status).toBe(400)
    expect((await register(['http://claude.ai/cb'])).status).toBe(400)
    expect((await register()).status).toBe(201)
    expect(isAllowedRedirect('http://localhost:33418/callback')).toBe(true)
    expect(isAllowedRedirect('https://claude.ai.evil.com/cb')).toBe(false)
  })

  it('GET 授權頁：顯示表單；沒 PKCE → 導回帶 error', async () => {
    const reg = await register()
    const { challenge } = pkce()
    const ok = await AUTHZ_GET(new Request(`${ORIGIN}/api/mcp/oauth/authorize?${new URLSearchParams(authzParams(reg.body.client_id, challenge))}`))
    expect(ok.status).toBe(200)
    expect(await ok.text()).toContain('貼上你的 V3 連結')
    const p = authzParams(reg.body.client_id, challenge) as Record<string, string>
    delete p.code_challenge
    const bad = await AUTHZ_GET(new Request(`${ORIGIN}/api/mcp/oauth/authorize?${new URLSearchParams(p)}`))
    expect(bad.status).toBe(302)
    expect(bad.headers.get('location')).toContain('error=invalid_request')
  })

  it('完整流程：貼 V3 連結 → 授權碼 → token → 用 token 記體重（記到本人）', async () => {
    const f = await fullFlow()
    expect(f.back!.searchParams.get('state')).toBe('st8')
    expect(f.token.status).toBe(200)
    expect(f.token.body.token_type).toBe('Bearer')
    const r = await call('log_weight', { weight_kg: 71.5 }, f.token.body.access_token)
    expect(r.status).toBe('ok')
    expect(db.rows('body_composition')[0].client_id).toBe(CLIENT)
  })

  it('舊的 MCP 通行證也能登入', async () => {
    const f = await fullFlow(TOKEN_STR)
    expect(f.token.status).toBe(200)
  })

  it('MCP_OAUTH_CLIENT_IDS 裡的學員可以登入，記到他自己', async () => {
    const f = await fullFlow('othercode')
    await call('log_weight', { weight_kg: 60 }, f.token.body.access_token)
    expect(db.rows('body_composition')[0].client_id).toBe(OTHER)
  })

  it('不在允許名單的學員、或代碼錯 → 登不進去', async () => {
    for (const login of ['nope12345', 'wrongcode', '']) {
      const l = await loginFor(login)
      expect(l.back).toBeNull()
      expect(l.res.status).toBe(400)
    }
  })

  it('授權碼只能用一次；PKCE 錯不行；Upstash 掛了 → 拒絕', async () => {
    const l = await loginFor('mycode123')
    const code = l.back!.searchParams.get('code')!
    expect((await token({ grant_type: 'authorization_code', code, code_verifier: 'x'.repeat(43), client_id: l.clientId })).body.error).toBe('invalid_grant')
    expect((await token({ grant_type: 'authorization_code', code, code_verifier: l.verifier, client_id: l.clientId })).status).toBe(200)
    expect((await token({ grant_type: 'authorization_code', code, code_verifier: l.verifier, client_id: l.clientId })).body.error).toBe('invalid_grant')
    const l2 = await loginFor('mycode123')
    once.unavailable = true
    expect((await token({ grant_type: 'authorization_code', code: l2.back!.searchParams.get('code')!, code_verifier: l2.verifier, client_id: l2.clientId })).status).toBe(503)
  })

  it('refresh：換新的、舊的作廢', async () => {
    const f = await fullFlow()
    const rt = f.token.body.refresh_token
    const r1 = await token({ grant_type: 'refresh_token', refresh_token: rt, client_id: f.clientId })
    expect(r1.status).toBe(200)
    expect(r1.body.access_token).not.toBe(f.token.body.access_token)
    expect((await token({ grant_type: 'refresh_token', refresh_token: rt, client_id: f.clientId })).body.error).toBe('invalid_grant')
  })

  it('撤銷：拿出允許名單或 MCP_OAUTH_NOT_BEFORE → token 立即失效；過期也失效', async () => {
    const f = await fullFlow('othercode')
    const at = f.token.body.access_token
    expect((await rpc('tools/list', undefined, at)).status).toBe(200)
    process.env.MCP_OAUTH_CLIENT_IDS = ''
    expect((await rpc('tools/list', undefined, at)).status).toBe(401)
    process.env.MCP_OAUTH_CLIENT_IDS = OTHER
    process.env.MCP_OAUTH_NOT_BEFORE = String(Math.floor(NOW.getTime() / 1000) + 1)
    expect((await rpc('tools/list', undefined, at)).status).toBe(401)
    delete process.env.MCP_OAUTH_NOT_BEFORE
    vi.setSystemTime(new Date(NOW.getTime() + 2 * 3600_000))
    expect((await rpc('tools/list', undefined, at)).status).toBe(401)
  })

  it('竄改 token → 401', async () => {
    const f = await fullFlow()
    const [p, body, sig] = f.token.body.access_token.split('.')
    const forged = JSON.parse(Buffer.from(body, 'base64url').toString())
    forged.sub = OTHER
    const t = `${p}.${Buffer.from(JSON.stringify(forged)).toString('base64url')}.${sig}`
    expect((await rpc('tools/list', undefined, t)).status).toBe(401)
  })
})
