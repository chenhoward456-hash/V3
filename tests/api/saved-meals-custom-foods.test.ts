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

import * as saved from '@/app/api/saved-meals/route'
import * as custom from '@/app/api/custom-foods/route'

const req = (path: string, method: string, body?: unknown, qs = '') =>
  new NextRequest(`http://localhost${path}${qs}`, {
    method,
    ...(body !== undefined ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}),
  })

const ITEMS = [
  { name: '白飯', grams: 150, protein_g: 4.7, carb_g: 61.5, fat_g: 0.5, kcal: 269.3 },
  { name: '雞胸肉', grams: 100, protein_g: 23.3, carb_g: 0.6, fat_g: 1.9, kcal: 112.7 },
]

beforeEach(() => {
  db.reset()
  seedClients()
})

describe('/api/saved-meals', () => {
  it('POST 存一組；GET 只回自己的、新的在前、最多 20；不回 client_id', async () => {
    const res = await saved.POST(req('/api/saved-meals', 'POST', { clientId: 'code-a', name: '午餐便當', items: ITEMS }))
    expect(res.status).toBe(200)
    const { data } = await res.json()
    expect(data.meal).toMatchObject({ name: '午餐便當', items: ITEMS })
    expect(data.meal).not.toHaveProperty('client_id')

    for (let i = 0; i < 22; i++) {
      db.rows('saved_meals').push({ id: `x${i}`, client_id: 'client-b', name: `b${i}`, items: ITEMS, created_at: `2026-11-${String(i + 1).padStart(2, '0')}T00:00:00Z` })
    }
    const mine = await (await saved.GET(req('/api/saved-meals', 'GET', undefined, '?clientId=code-a'))).json()
    expect(mine.data.meals.map((m: any) => m.name)).toEqual(['午餐便當'])
    const theirs = await (await saved.GET(req('/api/saved-meals', 'GET', undefined, '?clientId=code-b'))).json()
    expect(theirs.data.meals).toHaveLength(20)
    expect(theirs.data.meals[0].name).toBe('b21')
  })

  it('驗證：名稱 0／21 字、items 空、負值 → 400；停用 403；已滿 20 組 → 409', async () => {
    for (const b of [
      { clientId: 'code-a', name: '', items: ITEMS },
      { clientId: 'code-a', name: '餐'.repeat(21), items: ITEMS },
      { clientId: 'code-a', name: 'ok', items: [] },
      { clientId: 'code-a', name: 'ok', items: [{ ...ITEMS[0], fat_g: -1 }] },
    ]) {
      expect((await saved.POST(req('/api/saved-meals', 'POST', b))).status).toBe(400)
    }
    expect((await saved.POST(req('/api/saved-meals', 'POST', { clientId: 'code-c', name: 'ok', items: ITEMS }))).status).toBe(403)
    for (let i = 0; i < 20; i++) db.rows('saved_meals').push({ id: `a${i}`, client_id: 'client-a', name: `a${i}`, items: ITEMS })
    expect((await saved.POST(req('/api/saved-meals', 'POST', { clientId: 'code-a', name: 'ok', items: ITEMS }))).status).toBe(409)
  })

  it('D8b 同一人同名（trim 後相同）→ 更新那一筆的 items、回 replaced:true，不多一筆；別人同名不影響；不同名照常新增', async () => {
    const first = await (await saved.POST(req('/api/saved-meals', 'POST', { clientId: 'code-a', name: '早餐', items: ITEMS }))).json()
    expect(first.data.replaced).toBe(false)
    db.rows('saved_meals').push({ id: 'b-same', client_id: 'client-b', name: '早餐', items: ITEMS })

    const NEW_ITEMS = [{ name: '燕麥', grams: 40, protein_g: 5.4, carb_g: 26.8, fat_g: 2.8, kcal: 154 }]
    const res = await saved.POST(req('/api/saved-meals', 'POST', { clientId: 'code-a', name: '  早餐 ', items: NEW_ITEMS }))
    expect(res.status).toBe(200)
    const { data } = await res.json()
    expect(data.replaced).toBe(true)
    expect(data.meal).toMatchObject({ id: first.data.meal.id, name: '早餐', items: NEW_ITEMS })
    const mine = db.rows('saved_meals').filter(r => r.client_id === 'client-a')
    expect(mine).toHaveLength(1)
    expect(mine[0].items).toEqual(NEW_ITEMS)
    expect(db.rows('saved_meals').find(r => r.id === 'b-same')!.items).toEqual(ITEMS)

    const other = await (await saved.POST(req('/api/saved-meals', 'POST', { clientId: 'code-a', name: '早餐2', items: ITEMS }))).json()
    expect(other.data.replaced).toBe(false)
    expect(db.rows('saved_meals').filter(r => r.client_id === 'client-a')).toHaveLength(2)
  })

  it('D8b 已經有兩筆同名（舊資料）→ 更新最新那筆；已滿 20 組時同名仍可更新（不算新增）', async () => {
    db.rows('saved_meals').push(
      { id: 'old', client_id: 'client-a', name: 'QA早餐', items: ITEMS, created_at: '2026-11-01T00:00:00Z' },
      { id: 'new', client_id: 'client-a', name: 'QA早餐', items: ITEMS, created_at: '2026-11-20T00:00:00Z' },
    )
    for (let i = 0; i < 18; i++) db.rows('saved_meals').push({ id: `f${i}`, client_id: 'client-a', name: `f${i}`, items: ITEMS, created_at: '2026-10-01T00:00:00Z' })
    const NEW_ITEMS = [ITEMS[0]]
    const res = await saved.POST(req('/api/saved-meals', 'POST', { clientId: 'code-a', name: 'QA早餐', items: NEW_ITEMS }))
    expect(res.status).toBe(200)
    expect((await res.json()).data.replaced).toBe(true)
    expect(db.rows('saved_meals').find(r => r.id === 'new')!.items).toEqual(NEW_ITEMS)
    expect(db.rows('saved_meals').find(r => r.id === 'old')!.items).toEqual(ITEMS)
    expect(db.rows('saved_meals').filter(r => r.client_id === 'client-a')).toHaveLength(20)
  })

  it('DELETE 只能刪自己的', async () => {
    db.rows('saved_meals').push(
      { id: 'mine', client_id: 'client-a', name: 'A', items: ITEMS },
      { id: 'theirs', client_id: 'client-b', name: 'B', items: ITEMS },
    )
    expect((await saved.DELETE(req('/api/saved-meals', 'DELETE', { clientId: 'code-a', id: 'theirs' }))).status).toBe(404)
    expect(db.rows('saved_meals').map(r => r.id)).toEqual(['mine', 'theirs'])
    expect((await saved.DELETE(req('/api/saved-meals', 'DELETE', { clientId: 'code-a', id: 'mine' }))).status).toBe(200)
    expect(db.rows('saved_meals').map(r => r.id)).toEqual(['theirs'])
  })
})

describe('/api/custom-foods', () => {
  const BAR = { name: '蛋白棒', servingG: null, protein: 20, carbs: 22.5, fat: 7, kcal: 233 }

  it('POST 批次：欄位對應 serving_g/protein_g/carbs_g/fat_g；同名（正規化）＋同 P/C/F 去重、回現有列', async () => {
    const r1 = await custom.POST(req('/api/custom-foods', 'POST', {
      clientId: 'code-a',
      foods: [BAR, { name: '雞腿便當', servingG: 400, protein: 40, carbs: 100, fat: 20 }],
    }))
    expect(r1.status).toBe(200)
    const d1 = (await r1.json()).data
    expect(d1.inserted).toBe(2)
    const rows = db.rows('client_custom_foods')
    expect(rows[1]).toMatchObject({ client_id: 'client-a', name: '雞腿便當', serving_g: 400, protein_g: 40, carbs_g: 100, fat_g: 20, kcal: null })
    expect(d1.foods[0]).not.toHaveProperty('client_id')

    // 全形＋空白＋大小寫不同、P/C/F 一樣 → 跳過，回現有那筆；同一批內重複也只算一次
    const r2 = await custom.POST(req('/api/custom-foods', 'POST', {
      clientId: 'code-a',
      foods: [{ ...BAR, name: ' 蛋白 棒 ' }, { ...BAR, protein: 21 }, { ...BAR, protein: 21 }],
    }))
    const d2 = (await r2.json()).data
    expect(d2).toMatchObject({ inserted: 1, skipped: 2, dropped: 0 })
    expect(d2.foods[0].id).toBe(d1.foods[0].id)
    expect(db.rows('client_custom_foods')).toHaveLength(3)

    // 別人有同一筆不影響自己
    const r3 = await custom.POST(req('/api/custom-foods', 'POST', { clientId: 'code-b', foods: [BAR] }))
    expect((await r3.json()).data.inserted).toBe(1)
  })

  it('驗證：0 筆／51 筆／名稱 21 字／負值 → 400；每人上限 100（截斷，一筆都放不下 → 409）', async () => {
    for (const foods of [[], Array.from({ length: 51 }, (_, i) => ({ ...BAR, name: `f${i}` })), [{ ...BAR, name: '字'.repeat(21) }], [{ ...BAR, fat: -1 }]]) {
      expect((await custom.POST(req('/api/custom-foods', 'POST', { clientId: 'code-a', foods }))).status).toBe(400)
    }
    for (let i = 0; i < 99; i++) {
      db.rows('client_custom_foods').push({ id: `e${i}`, client_id: 'client-a', name: `舊${i}`, serving_g: null, protein_g: 1, carbs_g: 1, fat_g: 1, kcal: null })
    }
    const res = await custom.POST(req('/api/custom-foods', 'POST', { clientId: 'code-a', foods: [{ ...BAR, name: 'n1' }, { ...BAR, name: 'n2' }] }))
    expect((await res.json()).data).toMatchObject({ inserted: 1, dropped: 1 })
    expect((await custom.POST(req('/api/custom-foods', 'POST', { clientId: 'code-a', foods: [{ ...BAR, name: 'n3' }] }))).status).toBe(409)
    // 已存在的仍可回（不算新增）
    expect((await custom.POST(req('/api/custom-foods', 'POST', { clientId: 'code-a', foods: [{ ...BAR, name: 'n1' }] }))).status).toBe(200)
  })

  it('GET 只回自己的；DELETE 刪不到別人的', async () => {
    db.rows('client_custom_foods').push(
      { id: 'mine', client_id: 'client-a', name: 'A', serving_g: null, protein_g: 1, carbs_g: 1, fat_g: 1, kcal: null, created_at: '2026-11-30T00:00:00Z' },
      { id: 'theirs', client_id: 'client-b', name: 'B', serving_g: null, protein_g: 1, carbs_g: 1, fat_g: 1, kcal: null, created_at: '2026-11-30T00:00:00Z' },
    )
    const g = await (await custom.GET(req('/api/custom-foods', 'GET', undefined, '?clientId=code-a'))).json()
    expect(g.data.foods.map((f: any) => f.id)).toEqual(['mine'])
    expect((await custom.DELETE(req('/api/custom-foods', 'DELETE', { clientId: 'code-a', id: 'theirs' }))).status).toBe(404)
    expect((await custom.DELETE(req('/api/custom-foods', 'DELETE', { clientId: 'code-a', id: 'mine' }))).status).toBe(200)
    expect(db.rows('client_custom_foods').map(r => r.id)).toEqual(['theirs'])
    expect((await custom.DELETE(req('/api/custom-foods', 'DELETE', { clientId: 'code-d', id: 'theirs' }))).status).toBe(403)
  })
})
