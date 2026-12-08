import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { db, seedClients } from './helpers/fake-supabase'

vi.mock('@/lib/supabase', () => ({ createServiceSupabase: () => db }))
vi.mock('@/lib/auth-middleware', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/auth-middleware')>()
  return { ...actual, rateLimit: vi.fn(async () => ({ allowed: true, remaining: 10 })) }
})

import { POST } from '@/app/api/training-sets/route'

// 記組存檔不再整天覆蓋：只取代 replaceIds（記組畫面載入過的組），
// 畫面開著時 AI 助理經 MCP 追加的組要留著。

const DATE = '2026-11-30'
const req = (body: unknown) =>
  new NextRequest('http://localhost/api/training-sets', {
    method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
  })

const id = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`
const row = (n: number, extra: Record<string, unknown> = {}) => ({
  id: id(n), client_id: 'client-a', date: DATE, exercise_name: '傳統硬舉', set_number: n,
  weight: 140, reps: 6, created_at: `2026-11-30T01:00:0${n}.000Z`, ...extra,
})
const SET = (name: string, n: number, weight = 100) => ({ exercise_name: name, set_number: n, weight, reps: 5 })
const sets = (clientId = 'client-a', date = DATE) =>
  db.rows('training_sets').filter(r => r.client_id === clientId && r.date === date)

beforeEach(() => {
  db.reset()
  seedClients()
})

describe('POST /api/training-sets — replaceIds', () => {
  it('畫面載入過的組被取代；載入後才進來的 MCP 組保留', async () => {
    db.rows('training_sets').push(
      row(1), row(2),                                                        // 畫面載入過
      row(3, { exercise_name: '引體向上', set_number: 1, weight: null }),      // 之後 MCP 追加
    )
    const res = await POST(req({
      clientId: 'code-a', date: DATE,
      sets: [SET('傳統硬舉', 1, 145), SET('傳統硬舉', 2, 145), SET('槓鈴划船', 1, 80)],
      replaceIds: [id(1), id(2)],
    }))
    expect(res.status).toBe(200)
    const left = sets()
    expect(left.map(r => r.id)).not.toContain(id(1))
    expect(left.map(r => r.id)).not.toContain(id(2))
    expect(left.find(r => r.id === id(3))).toMatchObject({ exercise_name: '引體向上' })
    expect(left).toHaveLength(4)
    expect(left.filter(r => r.exercise_name === '傳統硬舉').map(r => r.weight)).toEqual([145, 145])
  })

  it('replaceIds 空陣列（畫面載入時今天還沒組）→ 只新增，不刪任何東西', async () => {
    db.rows('training_sets').push(row(1, { exercise_name: '引體向上' }))
    const res = await POST(req({ clientId: 'code-a', date: DATE, sets: [SET('槓鈴划船', 1)], replaceIds: [] }))
    expect(res.status).toBe(200)
    expect(sets()).toHaveLength(2)
    expect(db.log.some(l => l.table === 'training_sets' && l.op === 'delete')).toBe(false)
  })

  it('別人的、別天的 id 放進 replaceIds → 409，什麼都不寫不刪', async () => {
    db.rows('training_sets').push(
      row(1, { client_id: 'client-b' }),
      row(2, { date: '2026-11-29' }),
    )
    const res = await POST(req({ clientId: 'code-a', date: DATE, sets: [SET('槓鈴划船', 1)], replaceIds: [id(1), id(2)] }))
    expect(res.status).toBe(409)
    expect(sets('client-b')).toHaveLength(1)
    expect(sets('client-a', '2026-11-29')).toHaveLength(1)
    expect(sets()).toHaveLength(0)
  })

  it('兩個分頁：A 先存換掉舊組，B 拿舊 id 再存 → 409，不會整天變兩份', async () => {
    db.rows('training_sets').push(row(1), row(2))
    const a = await POST(req({ clientId: 'code-a', date: DATE, sets: [SET('傳統硬舉', 1, 145), SET('傳統硬舉', 2, 145)], replaceIds: [id(1), id(2)] }))
    expect(a.status).toBe(200)
    const b = await POST(req({ clientId: 'code-a', date: DATE, sets: [SET('傳統硬舉', 1, 150), SET('傳統硬舉', 2, 150)], replaceIds: [id(1), id(2)] }))
    expect(b.status).toBe(409)
    expect((await b.json()).code).toBe('STALE_SETS')
    expect(sets().map(r => r.weight)).toEqual([145, 145])
  })

  it('replaceIds 重複列同一個 id 不算過期', async () => {
    db.rows('training_sets').push(row(1))
    const res = await POST(req({ clientId: 'code-a', date: DATE, sets: [SET('槓鈴划船', 1)], replaceIds: [id(1), id(1)] }))
    expect(res.status).toBe(200)
    expect(sets().map(r => r.exercise_name)).toEqual(['槓鈴划船'])
  })

  it('沒帶 replaceIds（舊版前端）→ 維持整天覆蓋', async () => {
    db.rows('training_sets').push(row(1), row(2, { exercise_name: '引體向上' }), row(3, { client_id: 'client-b' }))
    const res = await POST(req({ clientId: 'code-a', date: DATE, sets: [SET('槓鈴划船', 1)] }))
    expect(res.status).toBe(200)
    expect(sets().map(r => r.exercise_name)).toEqual(['槓鈴划船'])
    expect(sets('client-b')).toHaveLength(1)
  })

  it('insert 失敗 → 舊組一個都不刪', async () => {
    db.rows('training_sets').push(row(1), row(2))
    db.failNext('training_sets', 'insert')
    const res = await POST(req({ clientId: 'code-a', date: DATE, sets: [SET('槓鈴划船', 1)], replaceIds: [id(1), id(2)] }))
    expect(res.status).toBe(500)
    expect(sets().map(r => r.id)).toEqual([id(1), id(2)])
  })

  it('刪舊組失敗 → 回 500 並附上新列 id（前端下次一起取代）', async () => {
    db.rows('training_sets').push(row(1))
    db.failNext('training_sets', 'delete')
    const res = await POST(req({ clientId: 'code-a', date: DATE, sets: [SET('槓鈴划船', 1)], replaceIds: [id(1)] }))
    expect(res.status).toBe(500)
    const body = await res.json()
    const newRow = sets().find(r => r.exercise_name === '槓鈴划船')!
    expect(body.insertedIds).toEqual([newRow.id])
  })

  it('replaceIds 不是 uuid → 400，DB 不動', async () => {
    db.rows('training_sets').push(row(1))
    const res = await POST(req({ clientId: 'code-a', date: DATE, sets: [SET('槓鈴划船', 1)], replaceIds: ['not-a-uuid'] }))
    expect(res.status).toBe(400)
    expect(sets()).toHaveLength(1)
  })

  it('sets 空＋replaceIds → 只清掉那些組，其他保留', async () => {
    db.rows('training_sets').push(row(1), row(2, { exercise_name: '引體向上' }))
    const res = await POST(req({ clientId: 'code-a', date: DATE, sets: [], replaceIds: [id(1)] }))
    expect(res.status).toBe(200)
    expect(sets().map(r => r.id)).toEqual([id(2)])
  })
})
