import { describe, it, expect, vi } from 'vitest'
import { NextRequest } from 'next/server'

// 這支 route 不可連 Supabase：mock 成會爆的模組，若被 import 就讓測試失敗
vi.mock('@/lib/supabase', () => { throw new Error('foods/search 不應該 import supabase') })

import { GET } from '@/app/api/foods/search/route'

function req(q?: string) {
  const url = new URL('http://localhost:3000/api/foods/search')
  if (q !== undefined) url.searchParams.set('q', q)
  return new NextRequest(url.toString(), { method: 'GET' })
}

describe('GET /api/foods/search', () => {
  it('q=白飯 → 第一筆白飯，只回精簡欄位', async () => {
    const res = await GET(req('白飯'))
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.foods[0]).toEqual({
      id: 'A0550601', name: '白飯', kcal: 183, protein: 3.1, carbs: 41, fat: 0.3, needsReview: false, commonLabel: '白飯',
      units: [{ label: '1 碗', g: 160, src: '衛福部食物代換表' }, { label: '半碗', g: 80, src: '衛福部食物代換表' }],
    })
    // 精簡欄位；常用名置頂的才多 commonLabel、有份量單位的才多 units
    for (const f of json.foods) {
      expect(Object.keys(f).filter(k => k !== 'commonLabel' && k !== 'units').sort()).toEqual(['carbs', 'fat', 'id', 'kcal', 'name', 'needsReview', 'protein'])
    }
    expect(json.foods.filter((f: { commonLabel?: string }) => f.commonLabel).length).toBeGreaterThan(0)
  })

  it('q=雞胸 → 第一筆去皮清肉(肉雞)，commonLabel 雞胸肉；沒命中對照的查詢 → 沒有 commonLabel', async () => {
    const json = await (await GET(req('雞胸'))).json()
    expect(json.foods[0]).toMatchObject({ id: 'I0402402', name: '去皮清肉(肉雞)', commonLabel: '雞胸肉' })
    const taro = await (await GET(req('檳榔心芋'))).json()
    expect(taro.foods.length).toBeGreaterThan(0)
    expect(taro.foods.every((f: { commonLabel?: string }) => f.commonLabel === undefined)).toBe(true)
    expect(json.foods.length).toBeLessThanOrEqual(20)
  })

  it('沒有份量單位的品項不帶 units', async () => {
    const json = await (await GET(req('檳榔心芋'))).json()
    expect(json.foods.every((f: { units?: unknown }) => f.units === undefined)).toBe(true)
  })

  it('needsReview 品項帶 true', async () => {
    const json = await (await GET(req('帶殼真牡蠣'))).json()
    expect(json.foods[0]).toMatchObject({ name: '帶殼真牡蠣(生蠔)', needsReview: true })
  })

  it('q 空、沒帶、超過 30 字 → 空陣列', async () => {
    for (const q of [undefined, '', '   ', '雞'.repeat(31)]) {
      const res = await GET(req(q))
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ foods: [] })
    }
  })

  it('不打任何外部請求', async () => {
    const spy = vi.fn()
    const orig = globalThis.fetch
    globalThis.fetch = spy as any
    try {
      await GET(req('雞胸'))
      expect(spy).not.toHaveBeenCalled()
    } finally {
      globalThis.fetch = orig
    }
  })
})
