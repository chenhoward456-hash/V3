import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { db, seedClients } from './helpers/fake-supabase'

vi.mock('@/lib/supabase', () => ({ createServiceSupabase: () => db }))
vi.mock('@/lib/auth-middleware', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/auth-middleware')>()
  return {
    ...actual,
    rateLimit: vi.fn(async () => ({ allowed: true, remaining: 10 })),
    verifyCoachAuth: vi.fn(async () => ({ authorized: false })),
  }
})

import { GET, POST, DELETE, PATCH } from '@/app/api/meal-entries/route'

const DATE = '2026-11-30'
const req = (method: string, body?: unknown, qs = '') =>
  new NextRequest(`http://localhost/api/meal-entries${qs}`, {
    method,
    ...(body !== undefined ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}),
  })

const RICE = { name: '白飯', grams: 150, protein_g: 4.7, carb_g: 61.5, fat_g: 0.5 }
const CHICKEN = { name: '雞胸肉', grams: 100, protein_g: 23.3, carb_g: 0.6, fat_g: 1.9 }

const log = (clientId: string) => db.rows('nutrition_logs').find(r => r.client_id === clientId && r.date === DATE)
const entries = (clientId: string) => db.rows('meal_entries').filter(r => r.client_id === clientId)
const sum = (rows: Record<string, any>[], col: string) => rows.reduce((s, r) => s + Number(r[col] ?? 0), 0)

beforeEach(() => {
  db.reset()
  seedClients()
})

describe('POST /api/meal-entries', () => {
  it('驗證：缺日期／items 空／超過 30 項／名稱太長／負值／超上限 → 400，DB 不動', async () => {
    const bad = [
      { clientId: 'code-a', items: [RICE] },
      { clientId: 'code-a', date: DATE, items: [] },
      { clientId: 'code-a', date: DATE, items: Array.from({ length: 31 }, () => RICE) },
      { clientId: 'code-a', date: DATE, items: [{ ...RICE, name: '飯'.repeat(41) }] },
      { clientId: 'code-a', date: DATE, items: [{ ...RICE, name: '  ' }] },
      { clientId: 'code-a', date: DATE, items: [{ ...RICE, protein_g: -1 }] },
      { clientId: 'code-a', date: DATE, items: [{ ...RICE, protein_g: 1001 }] },
      { clientId: 'code-a', date: DATE, items: [{ ...RICE, carb_g: 2001 }] },
      { clientId: 'code-a', date: DATE, items: [{ ...RICE, fat_g: 501 }] },
      { clientId: 'code-a', date: DATE, items: [{ ...RICE, kcal: 10001 }] },
      { clientId: 'code-a', date: DATE, items: [{ ...RICE, protein_g: '5' }] },
      { clientId: 'code-a', date: DATE, items: [RICE], source: 'line' },
    ]
    for (const b of bad) {
      const res = await POST(req('POST', b))
      expect(res.status, JSON.stringify(b)).toBe(400)
    }
    expect(db.rows('meal_entries')).toHaveLength(0)
    expect(db.rows('nutrition_logs')).toHaveLength(0)
  })

  it('找不到碼 404、停用 403、過期 403', async () => {
    expect((await POST(req('POST', { clientId: 'nope', date: DATE, items: [RICE] }))).status).toBe(404)
    expect((await POST(req('POST', { clientId: 'code-c', date: DATE, items: [RICE] }))).status).toBe(403)
    expect((await POST(req('POST', { clientId: 'code-d', date: DATE, items: [RICE] }))).status).toBe(403)
    expect(db.rows('meal_entries')).toHaveLength(0)
  })

  it('沒有當天 nutrition_logs → 每項一列（同一個 eaten_at、food_id null、kcal 補 P4C4F9），insert 總數並顯式 compliant:null', async () => {
    const res = await POST(req('POST', { clientId: 'code-a', date: DATE, items: [RICE, CHICKEN], source: 'search' }))
    expect(res.status).toBe(200)
    const json = await res.json()

    const rows = entries('client-a')
    expect(rows).toHaveLength(2)
    expect(new Set(rows.map(r => r.eaten_at)).size).toBe(1)
    expect(rows.every(r => r.food_id === null && r.date === DATE)).toBe(true)
    expect(rows[0]).toMatchObject({ name: '白飯', grams: 150, protein_g: 4.7, carb_g: 61.5, fat_g: 0.5, kcal: 269.3 })

    const l = log('client-a')!
    expect(l.compliant).toBeNull()
    expect(l).toMatchObject({ protein_grams: 28, carbs_grams: 62.1, fat_grams: 2.4 })
    expect(l.calories).toBeCloseTo(382.0, 2)
    expect(l).not.toHaveProperty('sodium_mg')
    expect(l).not.toHaveProperty('water_ml')
    expect(l).not.toHaveProperty('note')

    expect(json.data.eaten_at).toBe(rows[0].eaten_at)
    expect(json.data.entries).toHaveLength(2)
    expect(json.data.entries[0]).not.toHaveProperty('client_id')
    expect(json.data.totals).toEqual({ protein_grams: 28, carbs_grams: 62.1, fat_grams: 2.4, calories: l.calories })
  })

  it('已有當天總數 → 加上去，不碰 sodium／water／compliant／note', async () => {
    db.rows('nutrition_logs').push({
      id: 'log-a', client_id: 'client-a', date: DATE, protein_grams: 100, carbs_grams: 150, fat_grams: 40, calories: 1360,
      water_ml: 1500, sodium_mg: 2000, compliant: true, note: '[外食] 中午',
    })
    const res = await POST(req('POST', { clientId: 'code-a', date: DATE, items: [{ ...CHICKEN, kcal: 120 }] }))
    expect(res.status).toBe(200)
    expect(log('client-a')).toEqual({
      id: 'log-a', client_id: 'client-a', date: DATE, protein_grams: 123.3, carbs_grams: 150.6, fat_grams: 41.9, calories: 1480,
      water_ml: 1500, sodium_mg: 2000, compliant: true, note: '[外食] 中午',
    })
  })

  it('順序：先寫總數、再 insert 明細（中途中斷的殘留只會落在「其他」）', async () => {
    await POST(req('POST', { clientId: 'code-a', date: DATE, items: [RICE] }))
    const writes = db.log.filter(l => l.op !== 'select').map(l => `${l.table}:${l.op}`)
    expect(writes).toEqual(['nutrition_logs:insert', 'meal_entries:insert'])
  })

  it('第 1 步（寫總數）失敗 → 什麼都沒寫、回 500', async () => {
    db.failNext('nutrition_logs', 'insert')
    const res = await POST(req('POST', { clientId: 'code-a', date: DATE, items: [RICE, CHICKEN] }))
    expect(res.status).toBe(500)
    expect(entries('client-a')).toHaveLength(0)
    expect(log('client-a')).toBeUndefined()
  })

  it('第 2 步（insert 明細）失敗 → 總數改回原值（含 null 欄）、回 500；別人的列不受影響', async () => {
    db.rows('meal_entries').push({ id: 'b-1', client_id: 'client-b', date: DATE, eaten_at: '2026-11-30T01:00:00.000Z', name: '別人的', protein_g: 1, carb_g: 1, fat_g: 1, kcal: 17 })
    db.rows('nutrition_logs').push({ id: 'log-a', client_id: 'client-a', date: DATE, protein_grams: 10, carbs_grams: 10, fat_grams: 10, calories: null, water_ml: 900 })
    db.failNext('meal_entries', 'insert')
    const res = await POST(req('POST', { clientId: 'code-a', date: DATE, items: [RICE] }))
    expect(res.status).toBe(500)
    expect(entries('client-a')).toHaveLength(0)
    expect(entries('client-b')).toHaveLength(1)
    expect(log('client-a')).toMatchObject({ protein_grams: 10, carbs_grams: 10, fat_grams: 10, calories: null, water_ml: 900 })
  })

  it('第 2 步失敗、原本沒有總數列 → 刪掉剛建的那列', async () => {
    db.failNext('meal_entries', 'insert')
    const res = await POST(req('POST', { clientId: 'code-a', date: DATE, items: [RICE] }))
    expect(res.status).toBe(500)
    expect(log('client-a')).toBeUndefined()
  })

  it('殘留方向：第 2 步失敗＋補償也失敗（≈ 中途斷線）→ 明細合計 ≤ 總數（多的落在「其他」）', async () => {
    db.rows('nutrition_logs').push({ id: 'log-a', client_id: 'client-a', date: DATE, protein_grams: 10, carbs_grams: 10, fat_grams: 10, calories: 170 })
    db.failNext('meal_entries', 'insert')
    db.failNext('nutrition_logs', 'update', 1) // 第 1 次 update（加總數）放行，第 2 次（還原）失敗
    const res = await POST(req('POST', { clientId: 'code-a', date: DATE, items: [RICE] }))
    expect(res.status).toBe(500)
    const l = log('client-a')!
    const rows = entries('client-a')
    expect(rows).toHaveLength(0)
    expect(l.protein_grams).toBeCloseTo(14.7, 2)
    expect(sum(rows, 'protein_g')).toBeLessThanOrEqual(l.protein_grams)
    expect(sum(rows, 'carb_g')).toBeLessThanOrEqual(l.carbs_grams)
  })
})

describe('GET /api/meal-entries', () => {
  it('E2 同一餐（created_at 一樣）的順序固定：熱量大的在前、一樣大照名稱；插入順序不同結果一樣', async () => {
    const T = '2026-11-30T00:30:00.000Z'
    const C = '2026-11-30T00:30:00.000Z'
    const mk = (id: string, name: string, kcal: number) => ({ id, client_id: 'client-a', date: DATE, eaten_at: T, created_at: C, name, protein_g: 1, carb_g: 1, fat_g: 1, kcal, grams: null })
    const rows = [mk('m-1', '豆漿', 150), mk('m-2', '燕麥', 80), mk('m-3', '雞蛋', 80)]
    for (const order of [[0, 1, 2], [2, 1, 0], [1, 2, 0]]) {
      db.reset()
      seedClients()
      db.rows('meal_entries').push(...order.map(i => ({ ...rows[i] })))
      const { data } = await (await GET(req('GET', undefined, `?clientId=code-a&date=${DATE}`))).json()
      expect(data.entries.map((e: any) => e.name)).toEqual(['豆漿', '燕麥', '雞蛋'])
    }
  })

  it('回當天自己的明細（eaten_at 排序、同餐 kcal 大→小再照名稱）＋總數；不回 client_id', async () => {
    db.rows('meal_entries').push(
      { id: 'a-2', client_id: 'client-a', date: DATE, eaten_at: '2026-11-30T05:00:00.000Z', created_at: '2026-11-30T05:00:00.001Z', name: '晚', protein_g: 1, carb_g: 1, fat_g: 1, kcal: 17, grams: null },
      { id: 'a-1', client_id: 'client-a', date: DATE, eaten_at: '2026-11-30T01:00:00.000Z', created_at: '2026-11-30T01:00:00.002Z', name: '早2', protein_g: 1, carb_g: 1, fat_g: 1, kcal: 17, grams: null },
      { id: 'a-0', client_id: 'client-a', date: DATE, eaten_at: '2026-11-30T01:00:00.000Z', created_at: '2026-11-30T01:00:00.001Z', name: '早1', protein_g: 1, carb_g: 1, fat_g: 1, kcal: 17, grams: null },
      { id: 'a-x', client_id: 'client-a', date: '2026-11-29', eaten_at: '2026-11-29T01:00:00.000Z', name: '昨天', protein_g: 1, carb_g: 1, fat_g: 1, kcal: 17 },
      { id: 'b-1', client_id: 'client-b', date: DATE, eaten_at: '2026-11-30T01:00:00.000Z', name: '別人的', protein_g: 1, carb_g: 1, fat_g: 1, kcal: 17 },
    )
    db.rows('nutrition_logs').push({ id: 'log-a', client_id: 'client-a', date: DATE, protein_grams: 50, carbs_grams: 60, fat_grams: 20, calories: null, note: 'x' })
    const res = await GET(req('GET', undefined, `?clientId=code-a&date=${DATE}`))
    expect(res.status).toBe(200)
    const { data } = await res.json()
    expect(data.entries.map((e: any) => e.name)).toEqual(['早1', '早2', '晚'])
    expect(data.entries[0]).not.toHaveProperty('client_id')
    expect(data.totals).toEqual({ protein_grams: 50, carbs_grams: 60, fat_grams: 20, calories: null })
  })

  it('沒有總數 → totals null；缺參數 400；停用 403', async () => {
    const res = await GET(req('GET', undefined, `?clientId=code-a&date=${DATE}`))
    expect((await res.json()).data).toEqual({ date: DATE, entries: [], totals: null })
    expect((await GET(req('GET', undefined, '?clientId=code-a'))).status).toBe(400)
    expect((await GET(req('GET', undefined, `?clientId=code-c&date=${DATE}`))).status).toBe(403)
  })
})

describe('DELETE /api/meal-entries', () => {
  async function seedMeal() {
    db.rows('nutrition_logs').push({ id: 'log-a', client_id: 'client-a', date: DATE, protein_grams: 100, carbs_grams: 150, fat_grams: 40, calories: 1360, water_ml: 800, compliant: null })
    const res = await POST(req('POST', { clientId: 'code-a', date: DATE, items: [RICE, CHICKEN] }))
    return (await res.json()).data.eaten_at as string
  }

  it('刪掉那一餐所有列，總數扣回', async () => {
    const eatenAt = await seedMeal()
    expect(log('client-a')!.protein_grams).toBe(128)
    const res = await DELETE(req('DELETE', { clientId: 'code-a', date: DATE, eatenAt }))
    expect(res.status).toBe(200)
    const { data } = await res.json()
    expect(entries('client-a')).toHaveLength(0)
    expect(log('client-a')).toMatchObject({ protein_grams: 100, carbs_grams: 150, fat_grams: 40, calories: 1360, water_ml: 800 })
    expect(data.totals).toEqual({ protein_grams: 100, carbs_grams: 150, fat_grams: 40, calories: 1360 })
    expect(data.deleted).toBe(2)
  })

  it('總數比這餐少（例：之後被拉桿蓋掉）→ 扣到 0 為止，不為負；原本是 null 的欄位維持 null', async () => {
    const eatenAt = await seedMeal()
    Object.assign(log('client-a')!, { protein_grams: 5, carbs_grams: 0, fat_grams: 2.41, calories: null })
    const res = await DELETE(req('DELETE', { clientId: 'code-a', date: DATE, eatenAt }))
    expect(res.status).toBe(200)
    expect(log('client-a')).toMatchObject({ protein_grams: 0, carbs_grams: 0, fat_grams: 0.01, calories: null })
  })

  it('別人的那一餐刪不到（404），別人的列與總數不動', async () => {
    db.rows('meal_entries').push({ id: 'b-1', client_id: 'client-b', date: DATE, eaten_at: '2026-11-30T01:00:00.000Z', name: '別人的', protein_g: 30, carb_g: 0, fat_g: 0, kcal: 120 })
    db.rows('nutrition_logs').push({ id: 'log-b', client_id: 'client-b', date: DATE, protein_grams: 30, carbs_grams: 0, fat_grams: 0, calories: 120 })
    const res = await DELETE(req('DELETE', { clientId: 'code-a', date: DATE, eatenAt: '2026-11-30T01:00:00.000Z' }))
    expect(res.status).toBe(404)
    expect(entries('client-b')).toHaveLength(1)
    expect(log('client-b')!.protein_grams).toBe(30)
  })

  it('順序：先刪明細、再扣總數', async () => {
    const eatenAt = await seedMeal()
    db.log.length = 0
    await DELETE(req('DELETE', { clientId: 'code-a', date: DATE, eatenAt }))
    const writes = db.log.filter(l => l.op !== 'select').map(l => `${l.table}:${l.op}`)
    expect(writes).toEqual(['meal_entries:delete', 'nutrition_logs:update'])
  })

  it('第 1 步（刪明細）失敗 → 總數不動、明細還在、回 500', async () => {
    const eatenAt = await seedMeal()
    db.failNext('meal_entries', 'delete')
    const res = await DELETE(req('DELETE', { clientId: 'code-a', date: DATE, eatenAt }))
    expect(res.status).toBe(500)
    expect(entries('client-a')).toHaveLength(2)
    expect(log('client-a')).toMatchObject({ protein_grams: 128, carbs_grams: 212.1, fat_grams: 42.4 })
  })

  it('第 2 步（扣總數）失敗 → 明細原樣 insert 回去（同 id、同 eaten_at）、回 500', async () => {
    const eatenAt = await seedMeal()
    const before = entries('client-a').map(r => ({ ...r }))
    db.failNext('nutrition_logs', 'update')
    const res = await DELETE(req('DELETE', { clientId: 'code-a', date: DATE, eatenAt }))
    expect(res.status).toBe(500)
    const after = entries('client-a')
    expect(after).toHaveLength(2)
    expect(after.map(r => r.id).sort()).toEqual(before.map(r => r.id).sort())
    expect(after.every(r => r.eaten_at === eatenAt)).toBe(true)
    expect(after.find(r => r.name === '白飯')).toMatchObject({ grams: 150, protein_g: 4.7, carb_g: 61.5, fat_g: 0.5, kcal: 269.3 })
    expect(log('client-a')!.protein_grams).toBe(128)
  })

  it('殘留方向：第 2 步失敗＋補償也失敗（≈ 中途斷線）→ 明細合計 ≤ 總數（多的落在「其他」）', async () => {
    const eatenAt = await seedMeal()
    db.failNext('nutrition_logs', 'update')
    db.failNext('meal_entries', 'insert')
    const res = await DELETE(req('DELETE', { clientId: 'code-a', date: DATE, eatenAt }))
    expect(res.status).toBe(500)
    const l = log('client-a')!
    const rows = entries('client-a')
    expect(rows).toHaveLength(0)
    expect(l.protein_grams).toBe(128)
    expect(sum(rows, 'protein_g')).toBeLessThanOrEqual(l.protein_grams)
    expect(sum(rows, 'kcal')).toBeLessThanOrEqual(l.calories)
  })

  it('eatenAt 格式錯 400；停用帳號 403', async () => {
    expect((await DELETE(req('DELETE', { clientId: 'code-a', date: DATE, eatenAt: 'abc' }))).status).toBe(400)
    expect((await DELETE(req('DELETE', { clientId: 'code-c', date: DATE, eatenAt: '2026-11-30T01:00:00.000Z' }))).status).toBe(403)
  })
})

describe('POST /api/meal-entries 選填 eatenAt（D13c）', () => {
  it('同一天（台北）→ 用學員給的時間；跨日／格式錯 → 用現在', async () => {
    const at = '2026-11-29T23:45:00.000Z' // 11/30 07:45 台北
    const r1 = await (await POST(req('POST', { clientId: 'code-a', date: DATE, items: [RICE], eatenAt: at }))).json()
    expect(r1.data.eaten_at).toBe(at)
    expect(entries('client-a').every(r => r.eaten_at === at)).toBe(true)

    const before = Date.now()
    for (const bad of ['2026-11-30T17:00:00.000Z' /* 12/1 01:00 台北 */, 'abc', 123]) {
      const r = await (await POST(req('POST', { clientId: 'code-a', date: DATE, items: [RICE], eatenAt: bad }))).json()
      expect(Date.parse(r.data.eaten_at)).toBeGreaterThanOrEqual(before - 5)
    }
  })

  it('那個時間已經有別餐 → 往後挪 1ms（不會併成同一餐）', async () => {
    const at = '2026-11-30T04:00:00.000Z'
    await POST(req('POST', { clientId: 'code-a', date: DATE, items: [RICE], eatenAt: at }))
    const r2 = await (await POST(req('POST', { clientId: 'code-a', date: DATE, items: [CHICKEN], eatenAt: at }))).json()
    expect(r2.data.eaten_at).toBe('2026-11-30T04:00:00.001Z')
    expect(new Set(entries('client-a').map(r => r.eaten_at)).size).toBe(2)
  })
})

describe('PATCH /api/meal-entries 改時間（D13a）', () => {
  const T = '2026-11-30T01:00:00.000Z'
  function seed() {
    db.rows('meal_entries').push(
      { id: 'a-1', client_id: 'client-a', date: DATE, eaten_at: T, name: '白飯', protein_g: 4.7, carb_g: 61.5, fat_g: 0.5, kcal: 269.3 },
      { id: 'a-2', client_id: 'client-a', date: DATE, eaten_at: T, name: '雞胸肉', protein_g: 23.3, carb_g: 0.6, fat_g: 1.9, kcal: 112.7 },
      { id: 'b-1', client_id: 'client-b', date: DATE, eaten_at: T, name: '別人的', protein_g: 1, carb_g: 1, fat_g: 1, kcal: 17 },
    )
    db.rows('nutrition_logs').push({ id: 'log-a', client_id: 'client-a', date: DATE, protein_grams: 28, carbs_grams: 62.1, fat_grams: 2.4, calories: 382 })
  }

  it('這餐所有列改成 newEatenAt；別人的同時間那餐不動；總數不動', async () => {
    seed()
    const to = '2026-11-30T11:30:00.000Z' // 19:30 台北
    const res = await PATCH(req('PATCH', { clientId: 'code-a', date: DATE, eatenAt: T, newEatenAt: to }))
    expect(res.status).toBe(200)
    expect((await res.json()).data).toMatchObject({ new_eaten_at: to, updated: 2 })
    expect(entries('client-a').map(r => r.eaten_at)).toEqual([to, to])
    expect(entries('client-b')[0].eaten_at).toBe(T)
    expect(log('client-a')).toMatchObject({ protein_grams: 28, calories: 382 })
  })

  it('newEatenAt 不在同一天（台北）→ 400；格式錯 400；找不到 404；別人的碼改不到自己的；停用 403', async () => {
    seed()
    // 11/30 16:30Z ＝ 12/1 00:30 台北 → 跨日
    expect((await PATCH(req('PATCH', { clientId: 'code-a', date: DATE, eatenAt: T, newEatenAt: '2026-11-30T16:30:00.000Z' }))).status).toBe(400)
    // 11/29 15:59Z ＝ 11/29 23:59 台北
    expect((await PATCH(req('PATCH', { clientId: 'code-a', date: DATE, eatenAt: T, newEatenAt: '2026-11-29T15:59:00.000Z' }))).status).toBe(400)
    expect((await PATCH(req('PATCH', { clientId: 'code-a', date: DATE, eatenAt: T, newEatenAt: 'abc' }))).status).toBe(400)
    expect((await PATCH(req('PATCH', { clientId: 'code-a', date: DATE, eatenAt: 'abc', newEatenAt: T }))).status).toBe(400)
    expect((await PATCH(req('PATCH', { clientId: 'code-a', date: DATE, eatenAt: '2026-11-30T09:00:00.000Z', newEatenAt: T }))).status).toBe(404)
    expect((await PATCH(req('PATCH', { clientId: 'code-c', date: DATE, eatenAt: T, newEatenAt: T }))).status).toBe(403)
    // B 拿自己的碼改 → 只會動到 B 的那一列
    await PATCH(req('PATCH', { clientId: 'code-b', date: DATE, eatenAt: T, newEatenAt: '2026-11-30T02:00:00.000Z' }))
    expect(entries('client-a').every(r => r.eaten_at === T)).toBe(true)
    expect(entries('client-b')[0].eaten_at).toBe('2026-11-30T02:00:00.000Z')
  })

  it('改到別餐的同一個時間 → 往後挪 1ms，兩餐不會併在一起', async () => {
    seed()
    const other = '2026-11-30T05:00:00.000Z'
    db.rows('meal_entries').push({ id: 'a-3', client_id: 'client-a', date: DATE, eaten_at: other, name: '晚', protein_g: 1, carb_g: 1, fat_g: 1, kcal: 17 })
    const r = await (await PATCH(req('PATCH', { clientId: 'code-a', date: DATE, eatenAt: T, newEatenAt: other }))).json()
    expect(r.data.new_eaten_at).toBe('2026-11-30T05:00:00.001Z')
    expect(new Set(entries('client-a').map(x => x.eaten_at)).size).toBe(2)
  })
})

describe('DELETE /api/meal-entries clearOther（D14）', () => {
  function seed(total: Record<string, number | null>) {
    db.rows('meal_entries').push(
      { id: 'a-1', client_id: 'client-a', date: DATE, eaten_at: '2026-11-30T01:00:00.000Z', name: '白飯', protein_g: 4.7, carb_g: 61.5, fat_g: 0.5, kcal: 269.3 },
      { id: 'a-2', client_id: 'client-a', date: DATE, eaten_at: '2026-11-30T04:00:00.000Z', name: '雞胸肉', protein_g: 23.3, carb_g: 0.6, fat_g: 1.9, kcal: 112.7 },
      { id: 'a-x', client_id: 'client-a', date: '2026-11-29', eaten_at: '2026-11-29T04:00:00.000Z', name: '昨天', protein_g: 99, carb_g: 99, fat_g: 99, kcal: 1683 },
    )
    db.rows('nutrition_logs').push({ id: 'log-a', client_id: 'client-a', date: DATE, water_ml: 1500, sodium_mg: 2000, compliant: true, note: 'x', ...total })
  }

  it('總數改成當天明細合計（只往下調）；不碰 water／sodium／compliant／note；明細不動', async () => {
    seed({ protein_grams: 120, carbs_grams: 160, fat_grams: 40, calories: 1480 })
    const res = await DELETE(req('DELETE', { clientId: 'code-a', date: DATE, clearOther: true }))
    expect(res.status).toBe(200)
    const { data } = await res.json()
    expect(log('client-a')).toEqual({
      id: 'log-a', client_id: 'client-a', date: DATE, protein_grams: 28, carbs_grams: 62.1, fat_grams: 2.4, calories: 382,
      water_ml: 1500, sodium_mg: 2000, compliant: true, note: 'x',
    })
    expect(data.totals).toEqual({ protein_grams: 28, carbs_grams: 62.1, fat_grams: 2.4, calories: 382 })
    expect(entries('client-a')).toHaveLength(3)
  })

  it('沒有明細 → 總數清成 0；原本 null 的欄位維持 null', async () => {
    db.rows('nutrition_logs').push({ id: 'log-a', client_id: 'client-a', date: DATE, protein_grams: 100, carbs_grams: 50, fat_grams: 20, calories: null })
    const res = await DELETE(req('DELETE', { clientId: 'code-a', date: DATE, clearOther: true }))
    expect(res.status).toBe(200)
    expect(log('client-a')).toMatchObject({ protein_grams: 0, carbs_grams: 0, fat_grams: 0, calories: null })
  })

  it('明細合計比總數大（任一欄）→ 409，什麼都不動', async () => {
    seed({ protein_grams: 120, carbs_grams: 50, fat_grams: 40, calories: 1480 }) // 碳水 62.1 > 50
    const res = await DELETE(req('DELETE', { clientId: 'code-a', date: DATE, clearOther: true }))
    expect(res.status).toBe(409)
    expect(log('client-a')).toMatchObject({ protein_grams: 120, carbs_grams: 50, fat_grams: 40, calories: 1480 })
    expect(db.log.filter(l => l.op === 'update')).toHaveLength(0)
  })

  it('沒有當天總數 404；停用 403；只動自己的', async () => {
    expect((await DELETE(req('DELETE', { clientId: 'code-a', date: DATE, clearOther: true }))).status).toBe(404)
    expect((await DELETE(req('DELETE', { clientId: 'code-c', date: DATE, clearOther: true }))).status).toBe(403)
    seed({ protein_grams: 120, carbs_grams: 160, fat_grams: 40, calories: 1480 })
    db.rows('nutrition_logs').push({ id: 'log-b', client_id: 'client-b', date: DATE, protein_grams: 50, carbs_grams: 50, fat_grams: 50, calories: 850 })
    await DELETE(req('DELETE', { clientId: 'code-a', date: DATE, clearOther: true }))
    expect(db.rows('nutrition_logs').find(r => r.id === 'log-b')).toMatchObject({ protein_grams: 50, calories: 850 })
  })
})
