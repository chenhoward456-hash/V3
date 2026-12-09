/**
 * 極簡的記憶體版 supabase-js（只支援 meal-entries／saved-meals／custom-foods 路由用到的鏈）：
 * from().select/insert/update/delete + eq/in/gte/lt/lte/is/order/limit + single/maybeSingle + await。
 * 篩選欄位可用 jsonb 路徑（例：eq('summary->input->>date', '2026-12-08')）。
 * failNext(table, op, skip?) 讓下一次（或放行 skip 次後）該表的該操作回 error，用來測二步寫入的補償。
 */

type Row = Record<string, any>
type Op = 'select' | 'insert' | 'update' | 'delete'

let seq = 0
const uid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`

export function createFakeDb() {
  const tables: Record<string, Row[]> = {}
  const failures: { table: string; op: Op; skip: number; code?: string }[] = []
  const log: { table: string; op: Op; payload?: unknown; filters: [string, string, unknown][] }[] = []

  const t = (name: string) => (tables[name] ??= [])

  class Query implements PromiseLike<{ data: any; error: any; count?: number | null }> {
    op: Op = 'select'
    payload: any
    filters: [string, string, unknown][] = []
    cols: string | null = null
    returnRows = false
    countHead = false
    orders: { col: string; asc: boolean }[] = []
    limitN: number | null = null
    mode: 'many' | 'single' | 'maybe' = 'many'
    constructor(public table: string) {}

    select(cols = '*', opts?: { count?: string; head?: boolean }) {
      if (this.op === 'select') this.cols = cols
      else { this.returnRows = true; this.cols = cols }
      if (opts?.head) this.countHead = true
      return this
    }
    insert(rows: Row | Row[]) { this.op = 'insert'; this.payload = rows; return this }
    update(patch: Row) { this.op = 'update'; this.payload = patch; return this }
    delete() { this.op = 'delete'; return this }
    eq(col: string, v: unknown) { this.filters.push(['eq', col, v]); return this }
    in(col: string, v: unknown[]) { this.filters.push(['in', col, v]); return this }
    gte(col: string, v: unknown) { this.filters.push(['gte', col, v]); return this }
    lt(col: string, v: unknown) { this.filters.push(['lt', col, v]); return this }
    lte(col: string, v: unknown) { this.filters.push(['lte', col, v]); return this }
    is(col: string, v: unknown) { this.filters.push(['is', col, v]); return this }
    order(col: string, o?: { ascending?: boolean }) { this.orders.push({ col, asc: o?.ascending !== false }); return this }
    limit(n: number) { this.limitN = n; return this }
    single() { this.mode = 'single'; return this }
    maybeSingle() { this.mode = 'maybe'; return this }

    // 欄位支援 jsonb 路徑（'summary->input->>date'）：'->' 取物件、'->>' 取成字串
    private val(r: Row, col: string) {
      if (!col.includes('->')) return r[col]
      const parts = col.split(/->>?/)
      let cur: any = r[parts[0]]
      for (const p of parts.slice(1)) cur = cur == null ? undefined : cur[p]
      return col.includes('->>') && cur != null ? String(cur) : cur
    }
    private match(r0: Row) {
      return this.filters.every(([k, col, v]) => {
        const r = { [col]: this.val(r0, col) } as Row
        if (k === 'eq') return r[col] === v
        if (k === 'in') return (v as unknown[]).includes(r[col])
        if (k === 'gte') return r[col] != null && r[col] >= (v as never)
        if (k === 'lt') return r[col] != null && r[col] < (v as never)
        if (k === 'lte') return r[col] != null && r[col] <= (v as never)
        if (k === 'is') return (r[col] ?? null) === v
        return true
      })
    }
    private project(r: Row) {
      if (!this.cols || this.cols.trim() === '*') return { ...r }
      const out: Row = {}
      for (const c of this.cols.split(',').map(s => s.trim()).filter(Boolean)) out[c] = r[c] ?? null
      return out
    }
    private exec(): { data: any; error: any; count?: number | null } {
      log.push({ table: this.table, op: this.op, payload: this.payload, filters: this.filters })
      const fi = failures.findIndex(f => f.table === this.table && f.op === this.op)
      if (fi >= 0 && failures[fi].skip > 0) {
        failures[fi].skip--
      } else if (fi >= 0) {
        const f = failures.splice(fi, 1)[0]
        return { data: null, error: { message: `forced ${this.op} failure on ${this.table}`, ...(f.code ? { code: f.code } : {}) } }
      }
      const rows = t(this.table)
      let result: Row[]
      if (this.op === 'insert') {
        const list = Array.isArray(this.payload) ? this.payload : [this.payload]
        result = list.map((r: Row) => ({ id: uid(), created_at: new Date(Date.now() + seq).toISOString(), ...r }))
        rows.push(...result)
        if (!this.returnRows) return { data: null, error: null }
      } else if (this.op === 'update') {
        result = rows.filter(r => this.match(r))
        for (const r of result) Object.assign(r, this.payload)
        if (!this.returnRows) return { data: null, error: null }
      } else if (this.op === 'delete') {
        result = rows.filter(r => this.match(r))
        tables[this.table] = rows.filter(r => !this.match(r))
        if (!this.returnRows) return { data: null, error: null }
      } else {
        result = rows.filter(r => this.match(r))
        if (this.countHead) return { data: null, error: null, count: result.length }
      }
      if (this.orders.length) {
        result = [...result].sort((a, b) => {
          for (const o of this.orders) {
            if (a[o.col] === b[o.col]) continue
            return (a[o.col] < b[o.col] ? -1 : 1) * (o.asc ? 1 : -1)
          }
          return 0
        })
      }
      if (this.limitN != null) result = result.slice(0, this.limitN)
      const data = result.map(r => this.project(r))
      if (this.mode === 'single') {
        return data.length === 1 ? { data: data[0], error: null } : { data: null, error: { message: 'not single' } }
      }
      if (this.mode === 'maybe') return { data: data[0] ?? null, error: null }
      return { data, error: null }
    }
    then<A = any, B = never>(ok?: ((v: any) => A | PromiseLike<A>) | null, bad?: ((e: any) => B | PromiseLike<B>) | null) {
      return Promise.resolve(this.exec()).then(ok, bad)
    }
  }

  return {
    tables,
    log,
    from: (name: string) => new Query(name),
    /** skip：先放行幾次同表同操作再失敗（例：skip 1 ＝ 第 2 次 update 才失敗，用來測「補償也失敗」） */
    failNext: (table: string, op: Op, skip = 0, code?: string) => { failures.push({ table, op, skip, code }) },
    reset() {
      for (const k of Object.keys(tables)) delete tables[k]
      failures.length = 0
      log.length = 0
    },
    rows: (name: string) => t(name),
  }
}

export const db = createFakeDb()

/** 兩個學員：A（自己）、B（別人）；C 停用、D 過期 */
export function seedClients() {
  db.rows('clients').push(
    { id: 'client-a', unique_code: 'code-a', is_active: true, expires_at: null },
    { id: 'client-b', unique_code: 'code-b', is_active: true, expires_at: null },
    { id: 'client-c', unique_code: 'code-c', is_active: false, expires_at: null },
    { id: 'client-d', unique_code: 'code-d', is_active: true, expires_at: '2020-01-01T00:00:00Z' },
  )
}
