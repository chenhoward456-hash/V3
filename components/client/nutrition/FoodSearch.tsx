'use client'

import { useEffect, useState } from 'react'
import { scaleFood } from '@/lib/food-search'

/**
 * ④ 記一餐裡的「搜尋食物」：打字 300ms 後打 /api/foods/search（伺服器讀靜態檔，不打外部 API），
 * 點一筆 → 填份量 g → 「加入這餐」把換算好的 P/C/F 交給父層加進三格。
 */
export interface FoodSearchResult {
  id: string
  name: string
  kcal: number | null
  protein: number | null
  carbs: number | null
  fat: number | null
  needsReview: boolean
  /** 常用名置頂的結果才有（日常名，例：雞胸肉） */
  commonLabel?: string
}

export interface AddedFood {
  key: string
  name: string
  grams: number
  protein: number
  carbs: number
  fat: number
}

const GRAM_QUICK = [50, 100, 150, 200]
const fmt = (v: number | null) => (v == null ? '—' : String(Math.round(v * 10) / 10))

export default function FoodSearch({ onAdd }: { onAdd: (item: Omit<AddedFood, 'key'>) => void }) {
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<FoodSearchResult | null>(null)
  const [grams, setGrams] = useState('100')
  // 查過的字串 → 結果（'error'＝這個字串查失敗，改字就會重查）
  const [cache, setCache] = useState<Record<string, FoodSearchResult[] | 'error'>>({})

  const q = query.trim()
  const valid = q.length > 0 && q.length <= 30
  const entry = valid ? cache[q] : undefined
  const status: 'idle' | 'loading' | 'done' | 'error' = !valid ? 'idle' : entry === undefined ? 'loading' : entry === 'error' ? 'error' : 'done'
  const results = Array.isArray(entry) ? entry : []

  useEffect(() => {
    if (!valid || entry !== undefined) return
    const ctrl = new AbortController()
    const t = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/foods/search?q=${encodeURIComponent(q)}`, { signal: ctrl.signal })
        if (!res.ok) throw new Error(String(res.status))
        const json = await res.json()
        const list: FoodSearchResult[] = Array.isArray(json?.foods) ? json.foods : []
        setCache(prev => ({ ...prev, [q]: list }))
      } catch (e) {
        if ((e as Error)?.name === 'AbortError') return
        setCache(prev => ({ ...prev, [q]: 'error' }))
      }
    }, 300)
    return () => {
      window.clearTimeout(t)
      ctrl.abort()
    }
  }, [q, valid, entry])

  const g = parseFloat(grams)
  const gramsOk = Number.isFinite(g) && g > 0
  const setG = (v: number) => setGrams(String(Math.max(0, Math.round(v))))
  const preview = picked && gramsOk ? scaleFood(picked, g) : null

  const add = () => {
    if (!picked || !gramsOk) return
    const s = scaleFood(picked, g)
    onAdd({ name: picked.commonLabel ?? picked.name, grams: Math.round(g * 10) / 10, protein: s.protein, carbs: s.carbs, fat: s.fat })
    setPicked(null)
    setQuery('')
    setGrams('100')
  }

  return (
    <div className="mb-2">
      <input
        type="search"
        value={query}
        onChange={e => { setQuery(e.target.value); setPicked(null) }}
        placeholder="搜尋食物，例如：雞胸肉、白飯"
        aria-label="搜尋食物"
        enterKeyHint="search"
        className="w-full h-11 px-3 rounded-[10px] border border-slate-200 bg-white text-[15px] text-slate-900 placeholder:text-text-3 focus:outline-none focus:border-2 focus:border-primary-600"
      />

      {picked ? (
        <div className="mt-2 rounded-[14px] border border-slate-200 p-3">
          <div className="flex justify-between items-start gap-2">
            <div className="min-w-0">
              <p className="font-semibold text-slate-900 break-words">
                {picked.commonLabel ?? picked.name}
                {picked.needsReview && <span className="ml-1.5 align-middle text-xs font-normal text-text-3 bg-page rounded px-1.5 py-0.5">數值待確認</span>}
              </p>
              {picked.commonLabel && <p className="text-xs text-text-3 break-words">{picked.name}</p>}
            </div>
            <button type="button" onClick={() => setPicked(null)} className="text-sm text-primary-600 shrink-0 min-h-[44px] -my-3 px-1">換一個</button>
          </div>
          <div className="flex items-center gap-2 mt-1">
            <label htmlFor="food-grams" className="text-sm font-semibold text-slate-700 shrink-0">份量 g</label>
            <button type="button" aria-label="份量減 10" onClick={() => setG((gramsOk ? g : 0) - 10)} className="w-10 h-11 rounded-[10px] bg-page text-xl font-semibold text-primary-600 shrink-0">−</button>
            <input
              id="food-grams"
              type="text"
              inputMode="decimal"
              value={grams}
              onChange={e => setGrams(e.target.value.replace(/[^\d.]/g, ''))}
              className="flex-1 min-w-0 h-11 rounded-[10px] border border-slate-200 text-center text-lg font-bold tabular-nums text-slate-900 focus:outline-none focus:border-2 focus:border-primary-600"
            />
            <button type="button" aria-label="份量加 10" onClick={() => setG((gramsOk ? g : 0) + 10)} className="w-10 h-11 rounded-[10px] bg-page text-xl font-semibold text-primary-600 shrink-0">＋</button>
          </div>
          <div className="flex gap-1.5 mt-2">
            {GRAM_QUICK.map(q => (
              <button
                key={q}
                type="button"
                onClick={() => setG(q)}
                aria-pressed={gramsOk && g === q}
                className={`flex-1 h-10 rounded-lg text-[13px] font-semibold tabular-nums ${gramsOk && g === q ? 'bg-primary-600 text-white' : 'bg-primary-50 text-primary-700'}`}
              >
                {q}g
              </button>
            ))}
          </div>
          {preview && (
            <p className="text-[13px] text-text-3 tabular-nums mt-2">
              這份：蛋白 {preview.protein}g · 碳水 {preview.carbs}g · 脂肪 {preview.fat}g
            </p>
          )}
          <button
            type="button"
            onClick={add}
            disabled={!gramsOk}
            className="w-full h-11 mt-2 rounded-xl bg-primary-600 text-white text-[15px] font-semibold disabled:opacity-50"
          >
            加入這餐
          </button>
        </div>
      ) : q ? (
        <div className="mt-1" aria-live="polite">
          {status === 'loading' && <p className="text-[13px] text-text-3 py-2">搜尋中…</p>}
          {status === 'error' && <p className="text-[13px] text-text-3 py-2">搜尋失敗，請再試一次，或直接填下面三格</p>}
          {status === 'done' && results.length === 0 && <p className="text-[13px] text-text-3 py-2">找不到「{q}」，換個說法，或直接填下面三格</p>}
          {q.length > 30 && <p className="text-[13px] text-text-3 py-2">打短一點（30 字內）</p>}
          {results.length > 0 && (
            <ul className="max-h-[240px] overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-[14px]">
              {results.map(f => (
                <li key={f.id}>
                  <button
                    type="button"
                    onClick={() => { setPicked(f); setGrams('100') }}
                    className="w-full text-left px-3 py-2.5 min-h-[44px]"
                  >
                    <span className={`block text-[15px] text-slate-900 ${f.commonLabel ? 'font-semibold' : ''}`}>
                      {f.commonLabel ?? f.name}
                      {f.needsReview && <span className="ml-1.5 align-middle text-xs font-normal text-text-3 bg-page rounded px-1.5 py-0.5">數值待確認</span>}
                    </span>
                    <span className="block text-xs text-text-3 tabular-nums">
                      {f.commonLabel && <>{f.name} · </>}每 100g · {fmt(f.kcal)} kcal · P {fmt(f.protein)} · C {fmt(f.carbs)} · F {fmt(f.fat)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  )
}
