'use client'

import { useEffect, useRef, useState } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { scaleFood, isEstimatedUnit, type FoodUnit } from '@/lib/food-search'
import {
  fetchCustomFoods, createCustomFood, deleteCustomFood, matchCustomFoods,
  CUSTOM_FOOD_NAME_MAX, type CustomFood, type CustomFoodInput,
} from '@/lib/custom-foods'

/**
 * ④ 記一餐裡的「搜尋食物」：打字 300ms 後打 /api/foods/search（伺服器讀靜態檔，不打外部 API），
 * 點一筆 → 選份量（有單位的先給「1 碗 160g」這類膠囊，一律可切「用克數」）→
 * 「加入這餐」把換算好的 P/C/F 交給父層加進三格。
 * 自訂食物：存在帳號（/api/custom-foods，見 lib/custom-foods.ts），開啟時 GET 一次（手機上的舊 localStorage 清單會先搬上去）；
 * 搜尋時名稱包含比對、排最前面。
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
  /** 有份量單位的才有（例：1 碗 160g） */
  units?: FoodUnit[]
}

export interface AddedFood {
  key: string
  name: string
  /** 換算克數；自訂食物沒填每份克數時是 null */
  grams: number | null
  /** 用單位加的才有（例：1.5 碗） */
  portion?: string
  protein: number
  carbs: number
  fat: number
}

type Picked = { kind: 'lib'; food: FoodSearchResult } | { kind: 'custom'; food: CustomFood }

const GRAM_QUICK = [50, 100, 150, 200]
const QTY_STEP = 0.5
const LONG_PRESS_MS = 600
const r1 = (n: number) => Math.round(n * 10) / 10
const fmt = (v: number | null) => (v == null ? '—' : String(r1(v)))

/** 「1 碗」× 1.5 → 「1.5 碗」；不是 1 開頭的（半碗、10 顆）→「半碗 × 1.5」 */
export function portionLabel(label: string, qty: number): string {
  if (qty === 1) return label
  const m = /^1\s*(\D.*)$/.exec(label)
  return m ? `${r1(qty)} ${m[1].trim()}` : `${label} × ${r1(qty)}`
}

/** 份量 → 這份的 P/C/F（克數換算；自訂食物用「份數 × 每份」） */
function computePortion(p: Picked, unit: FoodUnit | null, qty: number, grams: number) {
  if (unit) {
    if (!(qty > 0)) return null
    if (p.kind === 'lib') {
      const g = r1(qty * unit.g)
      return { grams: g, ...scaleFood(p.food, g) }
    }
    const c = p.food
    return {
      grams: c.servingG ? r1(qty * c.servingG) : null,
      protein: r1(c.protein * qty), carbs: r1(c.carbs * qty), fat: r1(c.fat * qty), kcal: Math.round(c.kcal * qty),
    }
  }
  if (!(Number.isFinite(grams) && grams > 0)) return null
  if (p.kind === 'lib') return { grams: r1(grams), ...scaleFood(p.food, grams) }
  const c = p.food
  if (!c.servingG) return null
  const k = grams / c.servingG
  return { grams: r1(grams), protein: r1(c.protein * k), carbs: r1(c.carbs * k), fat: r1(c.fat * k), kcal: Math.round(c.kcal * k) }
}

const numInput = (v: string) => v.replace(/[^\d.]/g, '')
const parseNum = (v: string) => {
  const n = parseFloat(v)
  return v.trim() !== '' && Number.isFinite(n) && n >= 0 ? n : null
}

const pillCls = (on: boolean) =>
  `shrink-0 h-11 px-3 rounded-full text-[13px] font-semibold tabular-nums whitespace-nowrap ${on ? 'bg-primary-600 text-white' : 'bg-primary-50 text-primary-700'}`
const fieldCls = 'w-full h-11 px-3 rounded-[10px] border border-slate-200 bg-white text-[15px] text-slate-900 placeholder:text-text-3 focus:outline-none focus:border-2 focus:border-primary-600'

export default function FoodSearch({ onAdd, clientId = '' }: { onAdd: (item: Omit<AddedFood, 'key'>) => void; clientId?: string }) {
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<Picked | null>(null)
  const [grams, setGrams] = useState('100')
  /** 選了第幾個單位；null＝用克數 */
  const [unitIdx, setUnitIdx] = useState<number | null>(null)
  const [qty, setQty] = useState(1)
  // 查過的字串 → 結果（'error'＝這個字串查失敗，改字就會重查）
  const [cache, setCache] = useState<Record<string, FoodSearchResult[] | 'error'>>({})
  const [customs, setCustoms] = useState<CustomFood[]>([])
  const [formOpen, setFormOpen] = useState(false)
  const [customError, setCustomError] = useState<string | null>(null)

  // 開啟時：搬家（若手機有舊清單）→ GET 帳號上的自訂食物；失敗就當沒有，不擋搜尋
  useEffect(() => {
    if (!clientId) return
    let alive = true
    fetchCustomFoods(clientId)
      .then(list => { if (alive) setCustoms(list) })
      .catch(() => {})
    return () => { alive = false }
  }, [clientId])

  const q = query.trim()
  const valid = q.length > 0 && q.length <= 30
  const entry = valid ? cache[q] : undefined
  const status: 'idle' | 'loading' | 'done' | 'error' = !valid ? 'idle' : entry === undefined ? 'loading' : entry === 'error' ? 'error' : 'done'
  const results = Array.isArray(entry) ? entry : []
  const myHits = valid ? matchCustomFoods(customs, q) : []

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

  // 選中食物的單位：食藥署品項＝food-units；自訂＝「1 份」
  const units: FoodUnit[] = !picked
    ? []
    : picked.kind === 'lib'
      ? picked.food.units ?? []
      : [{ label: '1 份', g: picked.food.servingG ?? 0, src: '自訂' }]
  const canGram = !!picked && (picked.kind === 'lib' || !!picked.food.servingG)
  const unit = unitIdx != null ? units[unitIdx] ?? null : null

  const pick = (p: Picked) => {
    setPicked(p)
    setGrams('100')
    setQty(1)
    const hasUnits = p.kind === 'custom' || (p.food.units?.length ?? 0) > 0
    setUnitIdx(hasUnits ? 0 : null)
    setFormOpen(false)
  }

  const g = parseFloat(grams)
  const gramsOk = Number.isFinite(g) && g > 0
  const setG = (v: number) => setGrams(String(Math.max(0, Math.round(v))))
  const portion = picked ? computePortion(picked, unit, qty, g) : null

  const add = () => {
    if (!picked || !portion) return
    const name = picked.kind === 'lib' ? picked.food.commonLabel ?? picked.food.name : picked.food.name
    onAdd({
      name,
      grams: portion.grams,
      ...(unit ? { portion: portionLabel(unit.label, qty) } : {}),
      protein: portion.protein, carbs: portion.carbs, fat: portion.fat,
    })
    setPicked(null)
    setQuery('')
    setGrams('100')
    setUnitIdx(null)
    setQty(1)
  }

  const deleteCustom = async (f: CustomFood) => {
    if (!window.confirm(`刪除「${f.name}」？`)) return
    // 先從畫面拿掉；伺服器失敗就放回去
    setCustoms(prev => prev.filter(x => x.id !== f.id))
    try {
      await deleteCustomFood(clientId, f.id)
      setCustomError(null)
    } catch {
      setCustoms(prev => (prev.some(x => x.id === f.id) ? prev : [f, ...prev]))
      setCustomError(`「${f.name}」沒刪成功，再試一次`)
    }
  }

  const saveCustom = async (input: CustomFoodInput) => {
    const food = await createCustomFood(clientId, input)
    setCustoms(prev => [food, ...prev.filter(x => x.id !== food.id)])
    setCustomError(null)
    pick({ kind: 'custom', food })
  }

  // 長按自訂食物 → 刪除（放開前不觸發 click 選取）
  const pressTimer = useRef<number | null>(null)
  const longPressed = useRef(false)
  const pressStart = (f: CustomFood) => {
    longPressed.current = false
    pressTimer.current = window.setTimeout(() => { longPressed.current = true; void deleteCustom(f) }, LONG_PRESS_MS)
  }
  const pressEnd = () => {
    if (pressTimer.current != null) window.clearTimeout(pressTimer.current)
    pressTimer.current = null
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
        className={fieldCls}
      />

      {picked ? (
        <div className="mt-2 rounded-[14px] border border-slate-200 p-3">
          <div className="flex justify-between items-start gap-2">
            <div className="min-w-0">
              {picked.kind === 'lib' ? (
                <>
                  <p className="font-semibold text-slate-900 break-words">
                    {picked.food.commonLabel ?? picked.food.name}
                    {picked.food.needsReview && <span className="ml-1.5 align-middle text-xs font-normal text-text-3 bg-page rounded px-1.5 py-0.5">數值待確認</span>}
                  </p>
                  {picked.food.commonLabel && <p className="text-xs text-text-3 break-words">{picked.food.name}</p>}
                </>
              ) : (
                <>
                  <p className="font-semibold text-slate-900 break-words">
                    {picked.food.name}
                    <span className="ml-1.5 align-middle text-xs font-normal text-text-3 bg-page rounded px-1.5 py-0.5">我的</span>
                  </p>
                  <p className="text-xs text-text-3 tabular-nums">
                    每份{picked.food.servingG ? ` ${picked.food.servingG}g` : ''} · P {fmt(picked.food.protein)} · C {fmt(picked.food.carbs)} · F {fmt(picked.food.fat)}
                  </p>
                </>
              )}
            </div>
            <button type="button" onClick={() => setPicked(null)} className="text-sm text-primary-600 shrink-0 min-h-[44px] -my-3 px-1">換一個</button>
          </div>

          {units.length > 0 && (
            <div role="group" aria-label="份量單位" className="flex gap-1.5 mt-1 overflow-x-auto -mx-1 px-1 pb-0.5">
              {units.map((u, i) => (
                <button key={u.label} type="button" aria-pressed={unitIdx === i} onClick={() => { setUnitIdx(i); setQty(1) }} className={pillCls(unitIdx === i)}>
                  {u.label}{u.g > 0 ? ` ${u.g}g` : ''}
                </button>
              ))}
              {canGram && (
                <button type="button" aria-pressed={unitIdx == null} onClick={() => setUnitIdx(null)} className={pillCls(unitIdx == null)}>
                  用克數
                </button>
              )}
            </div>
          )}

          {unit ? (
            <div className="flex items-center gap-2 mt-2">
              <span className="text-sm font-semibold text-slate-700 shrink-0">數量</span>
              <button type="button" aria-label={`數量減 ${QTY_STEP}`} onClick={() => setQty(v => Math.max(QTY_STEP, v - QTY_STEP))} disabled={qty <= QTY_STEP} className="w-11 h-11 rounded-[10px] bg-page text-xl font-semibold text-primary-600 shrink-0 disabled:opacity-40">−</button>
              <output aria-label="數量" className="w-12 text-center text-lg font-bold tabular-nums text-slate-900 shrink-0">{r1(qty)}</output>
              <button type="button" aria-label={`數量加 ${QTY_STEP}`} onClick={() => setQty(v => v + QTY_STEP)} className="w-11 h-11 rounded-[10px] bg-page text-xl font-semibold text-primary-600 shrink-0">＋</button>
              {portion?.grams != null && (
                <span className="text-[15px] text-slate-700 tabular-nums whitespace-nowrap min-w-0">
                  = {portion.grams}g
                  {isEstimatedUnit(unit) && <span className="ml-1 text-xs text-text-3">約</span>}
                </span>
              )}
            </div>
          ) : (
            <>
              <div className="flex items-center gap-2 mt-2">
                <label htmlFor="food-grams" className="text-sm font-semibold text-slate-700 shrink-0">份量 g</label>
                <button type="button" aria-label="份量減 10" onClick={() => setG((gramsOk ? g : 0) - 10)} className="w-10 h-11 rounded-[10px] bg-page text-xl font-semibold text-primary-600 shrink-0">−</button>
                <input
                  id="food-grams"
                  type="text"
                  inputMode="decimal"
                  value={grams}
                  onChange={e => setGrams(numInput(e.target.value))}
                  className="flex-1 min-w-0 h-11 rounded-[10px] border border-slate-200 text-center text-lg font-bold tabular-nums text-slate-900 focus:outline-none focus:border-2 focus:border-primary-600"
                />
                <button type="button" aria-label="份量加 10" onClick={() => setG((gramsOk ? g : 0) + 10)} className="w-10 h-11 rounded-[10px] bg-page text-xl font-semibold text-primary-600 shrink-0">＋</button>
              </div>
              <div className="flex gap-1.5 mt-2">
                {GRAM_QUICK.map(n => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setG(n)}
                    aria-pressed={gramsOk && g === n}
                    className={`flex-1 h-11 rounded-lg text-[13px] font-semibold tabular-nums ${gramsOk && g === n ? 'bg-primary-600 text-white' : 'bg-primary-50 text-primary-700'}`}
                  >
                    {n}g
                  </button>
                ))}
              </div>
            </>
          )}
          {portion && (
            <p className="text-[13px] text-text-3 tabular-nums mt-2">
              這份：蛋白 {portion.protein}g · 碳水 {portion.carbs}g · 脂肪 {portion.fat}g
            </p>
          )}
          <button
            type="button"
            onClick={add}
            disabled={!portion}
            className="w-full h-11 mt-2 rounded-xl bg-primary-600 text-white text-[15px] font-semibold disabled:opacity-50"
          >
            加入這餐
          </button>
        </div>
      ) : formOpen ? (
        <CustomFoodForm
          initialName={q.slice(0, CUSTOM_FOOD_NAME_MAX)}
          onCancel={() => setFormOpen(false)}
          onSave={saveCustom}
        />
      ) : q ? (
        <div className="mt-1" aria-live="polite">
          {status === 'loading' && myHits.length === 0 && <p className="text-[13px] text-text-3 py-2">搜尋中…</p>}
          {status === 'error' && <p className="text-[13px] text-text-3 py-2">搜尋失敗，請再試一次，或直接填下面三格</p>}
          {status === 'done' && results.length === 0 && myHits.length === 0 && <p className="text-[13px] text-text-3 py-2">找不到「{q}」，換個說法，或直接填下面三格</p>}
          {q.length > 30 && <p className="text-[13px] text-text-3 py-2">打短一點（30 字內）</p>}
          {customError && <p role="alert" className="text-[13px] text-bad py-2">{customError}</p>}
          {(myHits.length > 0 || results.length > 0) && (
            <ul className="max-h-[240px] overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-[14px]">
              {myHits.map(f => (
                <li key={f.id} className="flex items-stretch">
                  <button
                    type="button"
                    onClick={() => { if (!longPressed.current) pick({ kind: 'custom', food: f }) }}
                    onPointerDown={() => pressStart(f)}
                    onPointerUp={pressEnd}
                    onPointerLeave={pressEnd}
                    onPointerCancel={pressEnd}
                    onContextMenu={e => e.preventDefault()}
                    className="flex-1 min-w-0 text-left px-3 py-2.5 min-h-[44px] select-none"
                  >
                    <span className="block text-[15px] font-semibold text-slate-900 break-words">
                      {f.name}
                      <span className="ml-1.5 align-middle text-xs font-normal text-text-3 bg-page rounded px-1.5 py-0.5">我的</span>
                    </span>
                    <span className="block text-xs text-text-3 tabular-nums">
                      每份{f.servingG ? ` ${f.servingG}g` : ''} · {fmt(f.kcal)} kcal · P {fmt(f.protein)} · C {fmt(f.carbs)} · F {fmt(f.fat)}
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={`刪除 ${f.name}`}
                    onClick={() => void deleteCustom(f)}
                    className="w-11 shrink-0 inline-flex items-center justify-center text-text-3"
                  >
                    <MoreHorizontal size={18} aria-hidden="true" />
                  </button>
                </li>
              ))}
              {results.map(f => (
                <li key={f.id}>
                  <button
                    type="button"
                    onClick={() => pick({ kind: 'lib', food: f })}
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
          {valid && (
            <button type="button" onClick={() => setFormOpen(true)} className="w-full min-h-[44px] text-sm font-semibold text-primary-600">
              找不到？自己新增
            </button>
          )}
        </div>
      ) : null}
    </div>
  )
}

function CustomFoodForm({ initialName, onCancel, onSave }: {
  initialName: string
  onCancel: () => void
  onSave: (input: CustomFoodInput) => Promise<void>
}) {
  const [name, setName] = useState(initialName)
  const [basis, setBasis] = useState<'serving' | 'grams'>('serving')
  const [servingG, setServingG] = useState('')
  const [p, setP] = useState('')
  const [c, setC] = useState('')
  const [f, setF] = useState('')
  const [kcal, setKcal] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const nm = name.trim()
  const sg = parseNum(servingG)
  const pv = parseNum(p), cv = parseNum(c), fv = parseNum(f)
  const kv = parseNum(kcal)
  const ok = nm.length > 0 && nm.length <= CUSTOM_FOOD_NAME_MAX && pv != null && cv != null && fv != null
    && (basis === 'serving' || (sg != null && sg > 0))
  const autoKcal = pv != null && cv != null && fv != null ? Math.round(pv * 4 + cv * 4 + fv * 9) : null

  const save = async () => {
    if (!ok || saving) return
    setSaving(true)
    setError(null)
    try {
      await onSave({ name: nm, servingG: basis === 'grams' ? sg : null, protein: r1(pv!), carbs: r1(cv!), fat: r1(fv!), kcal: kv })
    } catch {
      setError('沒存進去，檢查一下網路再試一次')
      setSaving(false)
    }
  }

  const macro = (id: string, label: string, v: string, set: (s: string) => void) => (
    <div className="min-w-0">
      <label htmlFor={id} className="block text-xs text-text-3 mb-0.5">{label}</label>
      <input id={id} type="text" inputMode="decimal" value={v} onChange={e => set(numInput(e.target.value))} placeholder="0" className={`${fieldCls} text-center tabular-nums px-1`} />
    </div>
  )

  return (
    <div className="mt-2 rounded-[14px] border border-slate-200 p-3" role="group" aria-label="自己新增食物">
      <label htmlFor="cf-name" className="block text-sm font-semibold text-slate-700 mb-1">名稱</label>
      <input id="cf-name" type="text" value={name} maxLength={CUSTOM_FOOD_NAME_MAX} onChange={e => setName(e.target.value)} placeholder="例如：早餐店蛋餅" className={fieldCls} />

      <div className="flex items-center gap-1.5 mt-2" role="group" aria-label="每份">
        <span className="text-sm font-semibold text-slate-700 shrink-0">每份</span>
        <button type="button" aria-pressed={basis === 'serving'} onClick={() => setBasis('serving')} className={pillCls(basis === 'serving')}>1 份</button>
        <button type="button" aria-pressed={basis === 'grams'} onClick={() => setBasis('grams')} className={pillCls(basis === 'grams')}>填克數</button>
        {basis === 'grams' && (
          <div className="relative flex-1 min-w-0">
            <input aria-label="每份克數" type="text" inputMode="decimal" value={servingG} onChange={e => setServingG(numInput(e.target.value))} placeholder="0" className={`${fieldCls} text-center tabular-nums pr-6`} />
            <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-sm text-text-3 pointer-events-none">g</span>
          </div>
        )}
      </div>

      <p className="text-sm font-semibold text-slate-700 mt-2">這一份的</p>
      <div className="grid grid-cols-4 gap-1.5 mt-1">
        {macro('cf-p', '蛋白 g', p, setP)}
        {macro('cf-c', '碳水 g', c, setC)}
        {macro('cf-f', '脂肪 g', f, setF)}
        <div className="min-w-0">
          <label htmlFor="cf-kcal" className="block text-xs text-text-3 mb-0.5">kcal</label>
          <input id="cf-kcal" type="text" inputMode="decimal" value={kcal} onChange={e => setKcal(numInput(e.target.value))} placeholder={autoKcal != null ? String(autoKcal) : '自動'} className={`${fieldCls} text-center tabular-nums px-1`} />
        </div>
      </div>

      <div className="flex gap-2 mt-3">
        <button type="button" onClick={onCancel} className="flex-1 h-11 rounded-xl bg-page text-[15px] font-semibold text-slate-700">取消</button>
        <button type="button" onClick={save} disabled={!ok || saving} className="flex-[2] h-11 rounded-xl bg-primary-600 text-white text-[15px] font-semibold disabled:opacity-50">{saving ? '存檔中…' : '存起來並選用'}</button>
      </div>
      {error && <p role="alert" className="text-[13px] text-bad mt-2">{error}</p>}
      <p className="text-xs text-text-3 mt-2">存在你的帳號，換手機也找得到</p>
    </div>
  )
}
