/**
 * /api/mcp（MCP 第一階段：寫入工具）測試。DB 用記憶體假 supabase（helpers/fake-supabase），通行證用測試自己產生的假 token。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { db } from './helpers/fake-supabase'

const strict = vi.hoisted(() => ({
  impl: null as null | ((key: string, max: number, windowMs: number) => Promise<{ allowed: boolean; remaining: number; unavailable?: boolean }>),
}))
const engineSpy = vi.hoisted(() => ({ calls: 0 }))

vi.mock('@/lib/supabase', () => ({ createServiceSupabase: () => db }))
vi.mock('@/lib/auth-middleware', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/auth-middleware')>()
  return {
    ...actual,
    rateLimit: vi.fn(async () => ({ allowed: true, remaining: 10 })),
    rateLimitStrict: vi.fn(async (key: string, max: number, windowMs: number) =>
      strict.impl ? strict.impl(key, max, windowMs) : { allowed: true, remaining: 10 }),
  }
})
// 寫體重絕不可以觸發自動調整營養：引擎被呼叫就記一筆
vi.mock('@/lib/nutrition-engine', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/nutrition-engine')>()
  return { ...actual, generateNutritionSuggestion: (...a: unknown[]) => { engineSpy.calls++; return (actual.generateNutritionSuggestion as (...x: unknown[]) => unknown)(...a) } }
})

import { POST, GET } from '@/app/api/mcp/route'
import { envTokenResolver, readTokenEntries } from '@/lib/mcp/auth'
import { checkMcpRate, WRITE_PER_MIN, WRITE_PER_DAY } from '@/lib/mcp/limits'

const TOKEN = `test-token-${crypto.randomBytes(24).toString('hex')}`
const HASH = crypto.createHash('sha256').update(TOKEN).digest('hex')
const CLIENT = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const SECRET_CODE = 'secret-code-xyz'
const TODAY = '2026-12-08'
const NOW = new Date('2026-12-08T04:00:00.000Z') // 台北 12:00

const rows = (t: string) => db.rows(t)
const businessWrites = () =>
  db.log.filter(l => l.op !== 'select' && l.table !== 'mcp_write_log').map(l => `${l.table}:${l.op}`)

async function rpc(method: string, params?: unknown, opts: { token?: string | null; id?: number | null } = {}) {
  const token = opts.token === undefined ? TOKEN : opts.token
  const body: Record<string, unknown> = { jsonrpc: '2.0', method }
  if (opts.id !== null) body.id = opts.id ?? 1
  if (params !== undefined) body.params = params
  const res = await POST(new Request('http://localhost/api/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  }))
  const text = await res.text()
  return { status: res.status, headers: res.headers, text, body: text ? JSON.parse(text) : null }
}

async function call(name: string, args: Record<string, unknown> = {}) {
  const r = await rpc('tools/call', { name, arguments: args })
  expect(r.status).toBe(200)
  const result = r.body.result
  return { ...result.structuredContent, isError: result.isError, text: result.content[0].text as string, raw: r.text }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  db.reset()
  db.rows('clients').push(
    { id: CLIENT, unique_code: SECRET_CODE, is_active: true, expires_at: null },
    { id: OTHER, unique_code: 'other-code', is_active: true, expires_at: null },
  )
  process.env.MCP_TOKEN_HASH = HASH
  process.env.MCP_TOKEN_CLIENT_ID = CLIENT
  delete process.env.MCP_TOKENS
  strict.impl = null
  engineSpy.calls = 0
})

afterEach(() => {
  vi.useRealTimers()
  delete process.env.MCP_TOKEN_HASH
  delete process.env.MCP_TOKEN_CLIENT_ID
  delete process.env.MCP_TOKENS
})

// ───────────────────────────── 通行證 ─────────────────────────────
describe('auth', () => {
  it('沒帶 token → 401', async () => {
    const r = await rpc('tools/list', undefined, { token: null })
    expect(r.status).toBe(401)
    expect(r.headers.get('www-authenticate')).toMatch(/Bearer/)
    expect(r.body.error.code).toBe(-32001)
  })

  it('錯的 token → 401', async () => {
    expect((await rpc('tools/list', undefined, { token: `wrong-${crypto.randomBytes(24).toString('hex')}` })).status).toBe(401)
    expect((await rpc('tools/list', undefined, { token: 'short' })).status).toBe(401)
  })

  it('環境變數沒設定（或格式錯）→ 正確 token 也 401（fail closed）', async () => {
    delete process.env.MCP_TOKEN_HASH
    delete process.env.MCP_TOKEN_CLIENT_ID
    expect((await rpc('tools/list')).status).toBe(401)
    process.env.MCP_TOKEN_HASH = 'not-a-hash'
    process.env.MCP_TOKEN_CLIENT_ID = CLIENT
    expect((await rpc('tools/list')).status).toBe(401)
    process.env.MCP_TOKEN_HASH = HASH
    process.env.MCP_TOKEN_CLIENT_ID = 'not-a-uuid'
    expect((await rpc('tools/list')).status).toBe(401)
    expect(rows('mcp_write_log')).toHaveLength(0)
  })

  it('正確 token → 解出 client_id（單一 env 與 MCP_TOKENS 兩種寫法）', async () => {
    const req = (t: string) => new Request('http://x', { headers: { authorization: `Bearer ${t}` } })
    expect(await envTokenResolver.resolve(req(TOKEN))).toEqual({ clientId: CLIENT, tokenId: `t_${HASH.slice(0, 12)}`, scopes: ['read', 'write'] })
    delete process.env.MCP_TOKEN_HASH
    delete process.env.MCP_TOKEN_CLIENT_ID
    const t2 = `second-token-${crypto.randomBytes(20).toString('hex')}`
    const h2 = crypto.createHash('sha256').update(t2).digest('hex')
    process.env.MCP_TOKENS = `${HASH}:${CLIENT},${h2}:${OTHER},garbage`
    expect(readTokenEntries()).toHaveLength(2)
    expect((await envTokenResolver.resolve(req(TOKEN)))?.clientId).toBe(CLIENT)
    expect((await envTokenResolver.resolve(req(t2)))?.clientId).toBe(OTHER)
    expect(await envTokenResolver.resolve(req(`${TOKEN}x`))).toBeNull()
    const r = await rpc('tools/list')
    expect(r.status).toBe(200)
  })

  it('工具參數帶 client_id／unique_code（含巢狀）→ 拒絕、不寫', async () => {
    for (const args of [
      { client_id: OTHER, weight_kg: 70 },
      { clientId: 'other-code', weight_kg: 70 },
      { unique_code: 'other-code', weight_kg: 70 },
    ]) {
      const r = await call('log_weight', args)
      expect(r.isError).toBe(true)
      expect(r.message).toMatch(/身份由通行證決定/)
    }
    const r = await call('log_sets', { sets: [{ exercise: '平胸推', weight_kg: 80, reps: 10, client_id: OTHER }] })
    expect(r.isError).toBe(true)
    expect(rows('body_composition')).toHaveLength(0)
    expect(rows('training_sets')).toHaveLength(0)
  })

  it('學員停用或過期 → 拒絕', async () => {
    rows('clients')[0].is_active = false
    expect((await call('log_weight', { weight_kg: 70 })).isError).toBe(true)
    rows('clients')[0].is_active = true
    rows('clients')[0].expires_at = '2026-01-01T00:00:00Z'
    expect((await call('log_weight', { weight_kg: 70 })).isError).toBe(true)
    expect(rows('body_composition')).toHaveLength(0)
  })
})

// ───────────────────────────── JSON-RPC ─────────────────────────────
describe('JSON-RPC 協定', () => {
  it('initialize／tools/list／ping／通知／錯誤碼', async () => {
    const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } })
    expect(init.body.result.protocolVersion).toBe('2025-06-18')
    expect(init.body.result.capabilities.tools).toBeDefined()
    expect(init.body.result.serverInfo.name).toBe('v3-howard-protocol')

    const list = await rpc('tools/list')
    const names = list.body.result.tools.map((t: { name: string }) => t.name).sort()
    expect(names).toEqual(['delete_meal', 'delete_sets', 'delete_weight', 'get_weekly_summary', 'list_my_records', 'log_meal', 'log_sets', 'log_training_session', 'log_weight', 'resolve_exercise', 'search_foods', 'update_set', 'update_training_session', 'update_weight'])
    for (const t of list.body.result.tools) {
      expect(JSON.stringify(t.inputSchema)).not.toMatch(/client_id|unique_code/)
      expect(t.description.length).toBeGreaterThan(20)
    }

    expect((await rpc('ping')).body.result).toEqual({})
    const note = await rpc('notifications/initialized', undefined, { id: null })
    expect(note.status).toBe(202)
    expect((await rpc('nope/method')).body.error.code).toBe(-32601)
    expect((await rpc('tools/call', { name: 'delete_everything', arguments: {} })).body.error.code).toBe(-32602)

    const bad = await POST(new Request('http://localhost/api/mcp', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: '{not json' }))
    expect(bad.status).toBe(400)
    expect((await bad.json()).error.code).toBe(-32700)
    const batch = await POST(new Request('http://localhost/api/mcp', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: '[]' }))
    expect(batch.status).toBe(400)
    expect((await GET()).status).toBe(405)
  })

  it('回應不含 unique_code 或 client_id', async () => {
    const r = await call('log_weight', { weight_kg: 72.4 })
    expect(r.status).toBe('ok')
    expect(r.raw).not.toContain(SECRET_CODE)
    expect(r.raw).not.toContain(CLIENT)
    const s = await call('log_sets', { training_type: 'chest', sets: [{ exercise: '平胸推', weight_kg: 80, reps: 10 }] })
    expect(s.raw).not.toContain(SECRET_CODE)
    expect(s.raw).not.toContain(CLIENT)
  })
})

// ───────────────────────────── 限流 ─────────────────────────────
describe('限流（每張通行證）', () => {
  const counter = () => {
    const counts = new Map<string, number>()
    return {
      counts,
      impl: async (key: string, max: number) => {
        const n = (counts.get(key) ?? 0) + 1
        counts.set(key, n)
        return { allowed: n <= max, remaining: Math.max(0, max - n) }
      },
    }
  }

  it(`寫入：每分鐘超過 ${WRITE_PER_MIN} 次 → 拒絕`, async () => {
    const c = counter()
    strict.impl = c.impl
    const caller = { clientId: CLIENT, tokenId: 't_abc', scopes: ['read', 'write'] as ('read' | 'write')[] }
    for (let i = 0; i < WRITE_PER_MIN; i++) expect(await checkMcpRate(caller, 'write')).toBeNull()
    expect(await checkMcpRate(caller, 'write')).toMatch(/每分鐘最多 20 次/)
  })

  it(`寫入：每天超過 ${WRITE_PER_DAY} 次 → 拒絕`, async () => {
    const c = counter()
    strict.impl = c.impl
    const caller = { clientId: CLIENT, tokenId: 't_abc', scopes: ['read', 'write'] as ('read' | 'write')[] }
    for (let i = 0; i < WRITE_PER_DAY; i++) {
      if (i % WRITE_PER_MIN === 0) c.counts.delete('mcp:w:m:t_abc') // 模擬過了一分鐘
      expect(await checkMcpRate(caller, 'write')).toBeNull()
    }
    c.counts.delete('mcp:w:m:t_abc')
    expect(await checkMcpRate(caller, 'write')).toMatch(/每天 300 次/)
  })

  it('超過上限時工具回錯誤、不寫任何資料（含稽核）', async () => {
    strict.impl = async () => ({ allowed: false, remaining: 0 })
    const r = await call('log_weight', { weight_kg: 70 })
    expect(r.isError).toBe(true)
    expect(rows('body_composition')).toHaveLength(0)
    expect(rows('mcp_write_log')).toHaveLength(0)
  })

  it('Upstash 不可用 → 寫入 fail closed；讀取照常', async () => {
    strict.impl = async () => ({ allowed: false, remaining: 0, unavailable: true })
    const w = await call('log_sets', { training_type: 'chest', sets: [{ exercise: '平胸推', weight_kg: 80, reps: 10 }] })
    expect(w.isError).toBe(true)
    expect(w.message).toMatch(/限流服務暫時無法使用/)
    expect(rows('training_sets')).toHaveLength(0)
    const r = await call('resolve_exercise', { name: '平胸推' })
    expect(r.status).toBe('ok')
  })
})

// ───────────────────────────── log_sets ─────────────────────────────
describe('log_sets（只追加）', () => {
  it('端到端：「今天練胸，平胸推 80 公斤，第二組 10 下、第三組 8 下有點力竭」', async () => {
    const ex = await call('resolve_exercise', { name: '平胸推' })
    expect(ex).toMatchObject({ status: 'ok', name_zh: '槓鈴臥推', muscle_group: 'chest' })

    const r = await call('log_sets', {
      training_type: 'chest',
      sets: [
        { exercise: '平胸推', set_number: 2, weight_kg: 80, reps: 10 },
        { exercise: '平胸推', set_number: 3, weight_kg: 80, reps: 8, note: '有點力竭' },
      ],
      request_id: 'req-chest-1',
    })
    expect(r.isError).toBe(false)
    expect(r.status).toBe('ok')
    expect(r.message).toBe('記好了：今天胸日，槓鈴臥推 80kg 第 2 組 10 下、第 3 組 8 下（有點力竭）。')

    const logs = rows('training_logs')
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatchObject({ client_id: CLIENT, date: TODAY, training_type: 'chest' })

    const sets = rows('training_sets').sort((a, b) => a.set_number - b.set_number)
    expect(sets).toHaveLength(2)
    expect(sets[0]).toMatchObject({ client_id: CLIENT, date: TODAY, exercise_name: '槓鈴臥推', muscle_group: 'chest', set_number: 2, weight: 80, reps: 10, note: null })
    expect(sets[1]).toMatchObject({ exercise_name: '槓鈴臥推', set_number: 3, weight: 80, reps: 8 })
    expect(sets[1].note).toContain('力竭')
    expect(sets[0].created_at < sets[1].created_at).toBe(true)

    const audit = rows('mcp_write_log')
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({ client_id: CLIENT, tool: 'log_sets', status: 'done', request_id: 'req-chest-1', is_estimate: false })
    expect(audit[0].written_row_ids.map((x: { table: string }) => x.table).sort()).toEqual(['training_logs', 'training_sets', 'training_sets'])
    expect(JSON.stringify(audit[0])).not.toContain(TOKEN)
    expect(businessWrites()).toEqual(['training_logs:insert', 'training_sets:insert'])
  })

  it('不刪舊組、沒帶組號就接在最大組號後；分兩次呼叫照樣追加', async () => {
    rows('training_sets').push(
      { id: 'old-1', client_id: CLIENT, date: TODAY, exercise_name: '槓鈴臥推', set_number: 1, weight: 60, reps: 12, note: null },
      { id: 'old-2', client_id: CLIENT, date: TODAY, exercise_name: '槓鈴臥推', set_number: 2, weight: 70, reps: 10, note: null },
      { id: 'other-person', client_id: OTHER, date: TODAY, exercise_name: '槓鈴臥推', set_number: 9, weight: 100, reps: 1, note: null },
    )
    const a = await call('log_sets', { sets: [{ exercise: '臥推', weight_kg: 80, reps: 8 }] })
    expect(a.status).toBe('ok')
    const b = await call('log_sets', { sets: [{ exercise: '平胸推', weight_kg: 80, reps: 7 }, { exercise: '平胸推', weight_kg: 80, reps: 6 }] })
    expect(b.status).toBe('ok')
    const mine = rows('training_sets').filter(r => r.client_id === CLIENT).map(r => [r.id.startsWith('old') ? r.id : 'new', r.set_number, r.reps])
    expect(mine).toEqual([['old-1', 1, 12], ['old-2', 2, 10], ['new', 3, 8], ['new', 4, 7], ['new', 5, 6]])
    expect(rows('training_sets').find(r => r.id === 'old-1')).toMatchObject({ weight: 60, reps: 12 })
    expect(db.log.some(l => l.table === 'training_sets' && (l.op === 'delete' || l.op === 'update'))).toBe(false)
  })

  it('只報部分組（第 2、3 組）後，再報一組沒帶組號 → 第 4 組', async () => {
    await call('log_sets', { training_type: 'chest', sets: [{ exercise: '平胸推', set_number: 2, weight_kg: 80, reps: 10 }, { exercise: '平胸推', set_number: 3, weight_kg: 80, reps: 8 }] })
    const r = await call('log_sets', { sets: [{ exercise: '平胸推', weight_kg: 75, reps: 9 }] })
    expect(r.status).toBe('ok')
    expect(r.message).toContain('第 4 組')
    expect(rows('training_sets').map(s => s.set_number).sort()).toEqual([2, 3, 4])
    expect(rows('training_logs')).toHaveLength(1)
  })

  it('明確組號已存在 → conflict，整批都不寫（含不衝突的組），列出既有值', async () => {
    rows('training_sets').push({ id: 'old-2', client_id: CLIENT, date: TODAY, exercise_name: '槓鈴臥推', set_number: 2, weight: 70, reps: 10, rpe: null, note: null })
    const r = await call('log_sets', {
      training_type: 'chest',
      sets: [{ exercise: '平胸推', set_number: 2, weight_kg: 80, reps: 10 }, { exercise: '平胸推', set_number: 3, weight_kg: 80, reps: 8 }],
    })
    expect(r.status).toBe('conflict')
    expect(r.isError).toBe(false)
    expect(r.conflicts).toEqual([{ exercise: '槓鈴臥推', set_number: 2, existing: { weight_kg: 70, reps: 10, rpe: null, note: null } }])
    expect(rows('training_sets')).toHaveLength(1)
    expect(rows('training_logs')).toHaveLength(0)
    expect(rows('mcp_write_log')).toHaveLength(0)
  })

  it('同一次呼叫裡重複組號 → conflict 不寫', async () => {
    const r = await call('log_sets', { sets: [{ exercise: '平胸推', set_number: 2, weight_kg: 80, reps: 10 }, { exercise: '臥推', set_number: 2, weight_kg: 80, reps: 9 }] })
    expect(r.status).toBe('conflict')
    expect(rows('training_sets')).toHaveLength(0)
  })

  it('缺重量或次數 → needs_fields（列出哪組缺什麼），不寫', async () => {
    const r = await call('log_sets', { training_type: 'chest', sets: [{ exercise: '平胸推', set_number: 2, reps: 10 }, { exercise: '平胸推', set_number: 3, weight_kg: 80 }] })
    expect(r.status).toBe('needs_fields')
    expect(r.missing).toEqual([
      { index: 0, exercise: '平胸推', set_number: 2, missing: ['weight_kg'] },
      { index: 1, exercise: '平胸推', set_number: 3, missing: ['reps'] },
    ])
    expect(rows('training_sets')).toHaveLength(0)
    expect(rows('training_logs')).toHaveLength(0)
  })

  it('徒手動作：重量明確給 0 → 寫入、念「徒手」', async () => {
    const r = await call('log_sets', { sets: [{ exercise: '引體向上', weight_kg: 0, reps: 8 }] })
    expect(r.status).toBe('ok')
    expect(r.message).toContain('引體向上 徒手 第 1 組 8 下')
    expect(rows('training_sets')[0]).toMatchObject({ exercise_name: '引體向上', weight: 0, reps: 8, muscle_group: 'back' })
  })

  it('當天沒有 session＋帶 training_type → 建立；沒帶 → 照寫組數並提醒補類型', async () => {
    const a = await call('log_sets', { sets: [{ exercise: '平胸推', weight_kg: 80, reps: 10 }] })
    expect(a.status).toBe('ok')
    expect(a.session).toEqual({ status: 'missing' })
    expect(a.message).toContain('還沒記訓練類型')
    expect(rows('training_logs')).toHaveLength(0)
    const b = await call('log_sets', { training_type: 'chest', sets: [{ exercise: '平胸推', weight_kg: 80, reps: 9 }] })
    expect(b.session).toMatchObject({ status: 'created', training_type: 'chest' })
    expect(rows('training_logs')).toHaveLength(1)
  })

  it('已有 session（push）＋帶 chest → 不覆寫，回報既有類型，組數照掛', async () => {
    rows('training_logs').push({ id: 'log-1', client_id: CLIENT, date: TODAY, training_type: 'push', duration: 60, rpe: 8, note: '原本的' })
    const r = await call('log_sets', { training_type: 'chest', sets: [{ exercise: '平胸推', weight_kg: 80, reps: 10 }] })
    expect(r.status).toBe('ok')
    expect(r.message).toContain('今天推日')
    expect(r.message).toContain('原本記的是推日，沒有改')
    expect(rows('training_logs')).toEqual([{ id: 'log-1', client_id: CLIENT, date: TODAY, training_type: 'push', duration: 60, rpe: 8, note: '原本的' }])
    expect(rows('training_sets')).toHaveLength(1)
    expect(db.log.some(l => l.table === 'training_logs' && l.op !== 'select')).toBe(false)
  })

  it('動作對不到 → not_found 不寫；use_as_is → 用原名寫；模糊 → needs_choice', async () => {
    const a = await call('log_sets', { sets: [{ exercise: '亂七八糟動作', weight_kg: 10, reps: 10 }] })
    expect(a.status).toBe('not_found')
    const b = await call('log_sets', { sets: [{ exercise: '上斜', weight_kg: 10, reps: 10 }] })
    expect(b.status).toBe('needs_choice')
    expect(b.needs_choice[0].candidates.length).toBeGreaterThan(1)
    expect(rows('training_sets')).toHaveLength(0)
    const c = await call('log_sets', { sets: [{ exercise: '亂七八糟動作', weight_kg: 10, reps: 10, use_as_is: true }] })
    expect(c.status).toBe('ok')
    expect(rows('training_sets')[0].exercise_name).toBe('亂七八糟動作')
  })

  it('超出既有 schema 範圍（重量 10000、次數小數、RPE 11）→ 錯誤不寫', async () => {
    for (const s of [{ weight_kg: 10000, reps: 5 }, { weight_kg: 80, reps: 5.5 }, { weight_kg: 80, reps: 5, rpe: 11 }]) {
      const r = await call('log_sets', { sets: [{ exercise: '平胸推', ...s }] })
      expect(r.isError).toBe(true)
    }
    expect(rows('training_sets')).toHaveLength(0)
  })

  it('note 經 sanitize 並限長', async () => {
    await call('log_sets', { sets: [{ exercise: '平胸推', weight_kg: 80, reps: 8, note: '<script>有點力竭</script>' }] })
    expect(rows('training_sets')[0].note).toBe('script有點力竭/script')
  })
})

// ───────────────────────────── log_training_session ─────────────────────────────
describe('log_training_session', () => {
  it('建立當天紀錄；已有 → 回現值不覆寫', async () => {
    const a = await call('log_training_session', { training_type: 'legs', duration_min: 70, rpe: 8, note: '腿很酸' })
    expect(a.status).toBe('ok')
    expect(a.message).toBe('記好了：今天腿日，70 分鐘、RPE 8（腿很酸）。')
    expect(rows('training_logs')[0]).toMatchObject({ client_id: CLIENT, date: TODAY, training_type: 'legs', duration: 70, rpe: 8, note: '腿很酸' })
    const b = await call('log_training_session', { training_type: 'push', duration_min: 30 })
    expect(b.status).toBe('already_exists')
    expect(b.current).toMatchObject({ training_type: 'legs', duration_min: 70 })
    expect(rows('training_logs')).toHaveLength(1)
    expect(rows('training_logs')[0].training_type).toBe('legs')
    expect(rows('mcp_write_log')).toHaveLength(1)
  })

  it('rest：時長與 RPE 清空', async () => {
    await call('log_training_session', { training_type: 'rest', duration_min: 30, rpe: 5 })
    expect(rows('training_logs')[0]).toMatchObject({ training_type: 'rest', duration: null, rpe: null })
  })
})

// ───────────────────────────── log_weight ─────────────────────────────
describe('log_weight', () => {
  it('新增；不觸發自動調整營養（不讀引擎、不改 clients、不寫 macro_adjustment_log）', async () => {
    rows('body_composition').push({ id: 'bc-prev', client_id: CLIENT, date: '2026-12-06', weight: 72.8, body_fat: null })
    const r = await call('log_weight', { weight_kg: 72.4 })
    expect(r.status).toBe('ok')
    expect(r.message).toBe('記好了：今天體重 72.4 公斤，比 12/6的 72.8 少 0.4。')
    expect(rows('body_composition').find(b => b.date === TODAY)).toMatchObject({ client_id: CLIENT, weight: 72.4 })
    expect(engineSpy.calls).toBe(0)
    expect(db.log.some(l => l.table === 'clients' && l.op !== 'select')).toBe(false)
    expect(db.log.some(l => l.table === 'macro_adjustment_log')).toBe(false)
  })

  it('MCP 程式碼不 import 自動調整（body-composition route／nutrition-engine）', () => {
    const dir = path.resolve(__dirname, '../../lib/mcp')
    const files = fs.readdirSync(dir, { recursive: true }).map(String).filter(f => f.endsWith('.ts'))
    for (const f of files) {
      const src = fs.readFileSync(path.join(dir, f), 'utf8')
      expect(src, f).not.toMatch(/from ['"]@\/app\/api\/body-composition/)
      expect(src, f).not.toMatch(/from ['"]@\/lib\/nutrition-engine/)
      expect(src, f).not.toMatch(/macro_adjustment_log['"]\)/)
    }
  })

  it('當天已有體重 → 回現值、不寫', async () => {
    rows('body_composition').push({ id: 'bc-1', client_id: CLIENT, date: TODAY, weight: 73, body_fat: 15 })
    const r = await call('log_weight', { weight_kg: 72 })
    expect(r.status).toBe('already_exists')
    expect(r.current).toEqual({ weight_kg: 73, body_fat_pct: 15 })
    expect(rows('body_composition')).toEqual([{ id: 'bc-1', client_id: CLIENT, date: TODAY, weight: 73, body_fat: 15 }])
    expect(rows('mcp_write_log')).toHaveLength(0)
    expect(businessWrites()).toEqual([])
  })

  it('當天有列但體重空（只記了 InBody）→ 只補空的體重，不動其他欄位', async () => {
    rows('body_composition').push({ id: 'bc-1', client_id: CLIENT, date: TODAY, weight: null, body_fat: 14, inbody_weight: 74 })
    const r = await call('log_weight', { weight_kg: 72, body_fat_pct: 20 })
    expect(r.status).toBe('ok')
    expect(rows('body_composition')).toEqual([{ id: 'bc-1', client_id: CLIENT, date: TODAY, weight: 72, body_fat: 14, inbody_weight: 74 }])
  })

  it('不合理數字（7.2）→ 錯誤不寫', async () => {
    const r = await call('log_weight', { weight_kg: 7.2 })
    expect(r.isError).toBe(true)
    expect(rows('body_composition')).toHaveLength(0)
  })
})

// ───────────────────────────── log_meal ─────────────────────────────
describe('log_meal', () => {
  it('份量不明 → needs_amount（不猜），不寫', async () => {
    const r = await call('log_meal', { items: [{ name: '白飯' }] })
    expect(r.status).toBe('needs_amount')
    expect(r.problems[0].units.map((u: { label: string }) => u.label)).toContain('1 碗')
    expect(rows('meal_entries')).toHaveLength(0)
    expect(rows('nutrition_logs')).toHaveLength(0)
  })

  it('多個候選 → needs_choice；找不到 → not_found；其中一項沒解決整餐都不寫', async () => {
    const a = await call('log_meal', { items: [{ name: '雞肉', grams: 100 }] })
    expect(a.status).toBe('needs_choice')
    expect(a.problems[0].candidates.length).toBeGreaterThan(1)
    const b = await call('log_meal', { items: [{ name: '白飯', unit: '碗' }, { name: 'zzqq不存在的食物', grams: 100 }] })
    expect(b.status).toBe('not_found')
    expect(rows('meal_entries')).toHaveLength(0)
    expect(rows('nutrition_logs')).toHaveLength(0)
    expect(rows('mcp_write_log')).toHaveLength(0)
  })

  it('雞胸 200g＋白飯 1 碗：數值由食物庫算；明細與當天總數同步增加（新建總數 compliant:null）', async () => {
    const r = await call('log_meal', { items: [{ name: '雞胸', grams: 200 }, { name: '白飯', unit: '碗', qty: 1 }] })
    expect(r.status).toBe('ok')
    const entries = rows('meal_entries')
    expect(entries).toHaveLength(2)
    expect(entries[0]).toMatchObject({ client_id: CLIENT, date: TODAY, name: '雞胸肉', grams: 200, kcal: 234, protein_g: 46.6, food_id: null })
    expect(entries[1]).toMatchObject({ name: '白飯', grams: 160, kcal: 293, protein_g: 5 })
    expect(new Set(entries.map(e => e.eaten_at)).size).toBe(1)
    const log = rows('nutrition_logs')[0]
    expect(log.compliant).toBeNull()
    expect(log.calories).toBeCloseTo(527, 2)
    expect(log.protein_grams).toBeCloseTo(51.6, 2)
    expect(r.message).toBe('記好了：雞胸肉 200g、白飯 1 碗（160g），這餐約 527 大卡、蛋白 52 克。今天累計約 527 大卡、蛋白 52 克。')

    // 第二餐：加上去，不覆寫
    await call('log_meal', { items: [{ name: '茶葉蛋', unit: '顆', qty: 2 }] })
    const sumKcal = rows('meal_entries').reduce((s, e) => s + e.kcal, 0)
    expect(rows('nutrition_logs')).toHaveLength(1)
    expect(rows('nutrition_logs')[0].calories).toBeCloseTo(sumKcal, 2)
    expect(rows('mcp_write_log').map(a => a.status)).toEqual(['done', 'done'])
    expect(rows('mcp_write_log')[0].written_row_ids).toHaveLength(3)
  })

  it('口述營養數字（custom）→ 寫入、名稱標「（估）」、稽核 is_estimate=true', async () => {
    const r = await call('log_meal', { items: [{ name: '巷口牛肉麵', custom: { kcal: 650, protein_g: 30, carb_g: 80, fat_g: 20 } }] })
    expect(r.status).toBe('ok')
    expect(r.is_estimate).toBe(true)
    expect(r.message).toContain('含估算')
    expect(rows('meal_entries')[0]).toMatchObject({ name: '巷口牛肉麵（估）', kcal: 650, protein_g: 30, carb_g: 80, fat_g: 20 })
    expect(rows('mcp_write_log')[0]).toMatchObject({ tool: 'log_meal', is_estimate: true, client_id: CLIENT })
  })

  it('自訂食物（client_custom_foods）只看自己的', async () => {
    rows('client_custom_foods').push(
      { id: 'cf-1', client_id: CLIENT, name: '我的高蛋白奶昔', serving_g: 300, protein_g: 40, carbs_g: 10, fat_g: 3, kcal: 230 },
      { id: 'cf-2', client_id: OTHER, name: '別人的秘方', serving_g: 100, protein_g: 1, carbs_g: 1, fat_g: 1, kcal: 17 },
    )
    const s = await call('search_foods', { query: '秘方' })
    expect(s.raw).not.toContain('別人的秘方')
    const r = await call('log_meal', { items: [{ name: '我的高蛋白奶昔', unit: '份', qty: 1 }] })
    expect(r.status).toBe('ok')
    expect(rows('meal_entries')[0]).toMatchObject({ name: '我的高蛋白奶昔', grams: 300, protein_g: 40, kcal: 230 })
  })

  it('今天還沒到的時間 → 錯誤不寫', async () => {
    const r = await call('log_meal', { time: '20:00', items: [{ name: '白飯', grams: 100 }] })
    expect(r.isError).toBe(true)
    expect(rows('meal_entries')).toHaveLength(0)
    const ok = await call('log_meal', { time: '11:30', items: [{ name: '白飯', grams: 100 }] })
    expect(ok.status).toBe('ok')
    expect(rows('meal_entries')[0].eaten_at).toBe('2026-12-08T03:30:00.000Z')
  })

  it('補記過去日期沒給時間 → eaten_at 落在當天 12:00（台北）', async () => {
    await call('log_meal', { date: '2026-12-06', items: [{ name: '白飯', grams: 100 }] })
    expect(rows('meal_entries')[0]).toMatchObject({ date: '2026-12-06', eaten_at: '2026-12-06T04:00:00.000Z' })
  })
})

// ───────────────────────────── 稽核／冪等／日期 ─────────────────────────────
describe('稽核、冪等、日期', () => {
  const writes: [string, Record<string, unknown>, string][] = [
    ['log_weight', { weight_kg: 70 }, 'body_composition'],
    ['log_training_session', { training_type: 'chest' }, 'training_logs'],
    ['log_sets', { training_type: 'chest', sets: [{ exercise: '平胸推', weight_kg: 80, reps: 10 }] }, 'training_sets'],
    ['log_meal', { items: [{ name: '白飯', grams: 100 }] }, 'meal_entries'],
  ]

  it.each(writes)('%s：每筆寫入都有 mcp_write_log（client_id、done、寫入列 id）', async (tool, args, table) => {
    const r = await call(tool, args)
    expect(r.status).toBe('ok')
    const audit = rows('mcp_write_log')
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({ client_id: CLIENT, tool, status: 'done', token_id: `t_${HASH.slice(0, 12)}` })
    expect(audit[0].write_id).toBe(r.write_id)
    const ids = audit[0].written_row_ids.filter((x: { table: string }) => x.table === table).map((x: { id: string }) => x.id)
    expect(ids.length).toBeGreaterThan(0)
    for (const id of ids) expect(rows(table).some(x => x.id === id)).toBe(true)
    // 稽核先於業務寫入
    const first = db.log.findIndex(l => l.op === 'insert')
    expect(db.log[first].table).toBe('mcp_write_log')
  })

  it.each(writes)('%s：稽核寫不進去（表不存在）→ 不寫業務資料', async (tool, args) => {
    db.failNext('mcp_write_log', 'insert')
    const r = await call(tool, args)
    expect(r.isError).toBe(true)
    expect(r.message).toMatch(/稽核紀錄寫不進去/)
    expect(businessWrites()).toEqual([])
  })

  it('request_id 5 分鐘內重送只寫一次；超過 5 分鐘後重用 → DB UNIQUE 擋下（23505）不寫', async () => {
    const args = { weight_kg: 70, request_id: 'abc-123' }
    const a = await call('log_weight', args)
    expect(a.status).toBe('ok')
    rows('body_composition').length = 0 // 讓第二次如果真的寫就看得出來
    const b = await call('log_weight', args)
    expect(b.status).toBe('duplicate')
    expect(b.isError).toBe(false)
    expect(rows('body_composition')).toHaveLength(0)
    expect(rows('mcp_write_log')).toHaveLength(1)
    vi.setSystemTime(new Date(NOW.getTime() + 6 * 60_000))
    db.failNext('mcp_write_log', 'insert', 0, '23505') // 真 DB 的 UNIQUE(client_id, request_id)
    const c = await call('log_weight', args)
    expect(c.status).toBe('duplicate')
    expect(c.isError).toBe(false)
    expect(rows('body_composition')).toHaveLength(0)
  })

  it('同時重送（兩個請求都過了查詢、第二個預留撞 UNIQUE）→ 第二個不寫業務資料', async () => {
    db.failNext('mcp_write_log', 'insert', 0, '23505')
    const r = await call('log_meal', { items: [{ name: '白飯', grams: 100 }], request_id: 'race-1' })
    expect(r.status).toBe('duplicate')
    expect(businessWrites()).toEqual([])
  })

  it('request_id 只比對同一個工具', async () => {
    await call('log_weight', { weight_kg: 70, request_id: 'same' })
    const r = await call('log_training_session', { training_type: 'chest', request_id: 'same' })
    expect(r.status).toBe('ok') // 假 DB 沒有 UNIQUE；真 DB 會回 duplicate（見上）
  })

  it('寫了一部分就失敗 → 稽核標 partial、列出已寫的列', async () => {
    db.failNext('training_sets', 'insert')
    const r = await call('log_sets', { training_type: 'chest', sets: [{ exercise: '平胸推', weight_kg: 80, reps: 10 }] })
    expect(r.isError).toBe(true)
    const a = rows('mcp_write_log')[0]
    expect(a.status).toBe('partial')
    expect(a.written_row_ids).toEqual([{ table: 'training_logs', id: rows('training_logs')[0].id }])
  })

  it('猜通行證：同 IP 失敗太多次 → 429', async () => {
    const am = await import('@/lib/auth-middleware')
    vi.mocked(am.rateLimit).mockResolvedValueOnce({ allowed: false, remaining: 0 })
    const r = await rpc('tools/list', undefined, { token: `wrong-${crypto.randomBytes(24).toString('hex')}` })
    expect(r.status).toBe(429)
  })

  it('request_id 查詢失敗（表不存在）→ fail closed', async () => {
    db.failNext('mcp_write_log', 'select')
    const r = await call('log_weight', { weight_kg: 70, request_id: 'x1' })
    expect(r.isError).toBe(true)
    expect(rows('body_composition')).toHaveLength(0)
  })

  it('業務寫入失敗 → 稽核列標 failed', async () => {
    db.failNext('body_composition', 'insert')
    const r = await call('log_weight', { weight_kg: 70 })
    expect(r.isError).toBe(true)
    expect(rows('mcp_write_log')[0].status).toBe('failed')
  })

  it('日期：未來、超過 14 天、格式錯 → 錯誤；14 天內可以', async () => {
    for (const date of ['2026-12-09', '2026-11-23', '2026/12/01', '2026-02-30']) {
      const r = await call('log_weight', { date, weight_kg: 70 })
      expect(r.isError, date).toBe(true)
    }
    expect(rows('body_composition')).toHaveLength(0)
    const ok = await call('log_weight', { date: '2026-11-24', weight_kg: 70 })
    expect(ok.status).toBe('ok')
  })

  it('台北跨日：UTC 12/7 17:00＝台北 12/8 01:00 → 今天是 12/8', async () => {
    vi.setSystemTime(new Date('2026-12-07T17:00:00.000Z'))
    await call('log_weight', { weight_kg: 70 })
    expect(rows('body_composition')[0].date).toBe('2026-12-08')
  })
})

// ─────────────────────── log_sets：課表同義詞 → 存成課表名稱 ───────────────────────
describe('log_sets 依當天課表改用標準名稱', () => {
  // TODAY = 2026-12-08（週二）
  const PLAN = {
    days: [
      { dayOfWeek: 2, label: 'D2 胸日 胸 + 肩 + 三頭', exercises: [{ name: '史密斯臥推' }, { name: '蝴蝶機夾胸' }, { name: '器械側平舉' }] },
      { dayOfWeek: 4, label: 'D4 腿日', exercises: [{ name: '槓鈴背蹲' }] },
    ],
  }
  const setPlan = (plan: unknown) => { rows('clients').find(c => c.id === CLIENT)!.training_plan = plan }

  it('同義詞 → 存成課表上的名稱，回傳說明有改名', async () => {
    setPlan(PLAN)
    const r = await call('log_sets', {
      training_type: 'chest',
      sets: [
        { exercise: '器械側飛鳥', weight_kg: 30, reps: 15 },
        { exercise: 'Hammer 器械夾胸', weight_kg: 50, reps: 12 },
        { exercise: '器械胸推', weight_kg: 60, reps: 10 },
      ],
    })
    expect(r.status).toBe('ok')
    const names = rows('training_sets').map(s => s.exercise_name)
    expect(names).toEqual(['器械側平舉', '蝴蝶機夾胸', '器械胸推'])
    expect(rows('training_sets')[0].muscle_group).toBe('delts_side')
    expect(rows('training_sets')[1].muscle_group).toBe('chest')
    expect(r.renamed).toEqual([
      { from: '器械側飛鳥', to: '器械側平舉' },
      { from: 'Hammer 器械夾胸', to: '蝴蝶機夾胸' },
    ])
    expect(r.message).toContain('照課表的名稱記：「器械側飛鳥」記成「器械側平舉」、「Hammer 器械夾胸」記成「蝴蝶機夾胸」')
    expect(r.sets.map((s: { exercise: string }) => s.exercise)).toEqual(['器械側平舉', '蝴蝶機夾胸', '器械胸推'])
  })

  it('動作庫解析出的名稱是課表名稱的同義詞 → 也用課表名稱（課表寫 Hammer 器械夾胸、說「坐姿夾胸」）', async () => {
    setPlan({ days: [{ dayOfWeek: 2, label: '胸日', exercises: [{ name: 'Hammer 器械夾胸' }] }] })
    const r = await call('log_sets', { sets: [{ exercise: '坐姿夾胸', weight_kg: 50, reps: 12 }] })
    expect(r.status).toBe('ok')
    expect(rows('training_sets')[0]).toMatchObject({ exercise_name: 'Hammer 器械夾胸', muscle_group: 'chest' })
    expect(r.renamed).toEqual([{ from: '坐姿夾胸', to: 'Hammer 器械夾胸' }])
  })

  it('use_as_is → 照原名存、不改名（語意維持）', async () => {
    setPlan(PLAN)
    const r = await call('log_sets', { sets: [{ exercise: '器械側飛鳥', weight_kg: 30, reps: 15, use_as_is: true }] })
    expect(r.status).toBe('ok')
    expect(rows('training_sets')[0].exercise_name).not.toBe('器械側平舉')
    expect(r.renamed).toBeUndefined()
    expect(r.message).not.toContain('照課表的名稱記')
  })

  it('沒課表／當天課表沒有對應動作 → 跟原本一樣（不改名、不多回 renamed）', async () => {
    const a = await call('log_sets', { sets: [{ exercise: '平胸推', weight_kg: 80, reps: 10 }] })
    expect(a.message).toBe('記好了：今天槓鈴臥推 80kg 第 1 組 10 下。今天還沒記訓練類型，要補的話告訴我是推、拉、腿還是哪一種。')
    expect(a.renamed).toBeUndefined()
    setPlan({ days: [{ dayOfWeek: 4, label: '胸日', exercises: [{ name: '器械側平舉' }] }] })
    const b = await call('log_sets', { sets: [{ exercise: '平胸推', weight_kg: 80, reps: 9 }] })
    expect(b.renamed).toBeUndefined()
    expect(rows('training_sets').map(s => s.exercise_name)).toEqual(['槓鈴臥推', '槓鈴臥推'])
  })

  it('寫法跟課表一字不差 → 存課表名稱、不算改名', async () => {
    setPlan(PLAN)
    const r = await call('log_sets', { sets: [{ exercise: '器械側平舉', weight_kg: 30, reps: 15 }] })
    expect(rows('training_sets')[0].exercise_name).toBe('器械側平舉')
    expect(r.renamed).toBeUndefined()
  })
})
