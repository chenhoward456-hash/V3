import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { db, seedClients } from './helpers/fake-supabase'

vi.mock('@/lib/supabase', () => ({ createServiceSupabase: () => db }))
vi.mock('@/lib/auth-middleware', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/auth-middleware')>()
  return { ...actual, rateLimit: vi.fn(async () => ({ allowed: true, remaining: 10 })) }
})

import { GET } from '@/app/api/training-sets/route'
import { logsWroteTrainingSets } from '@/lib/mcp/set-source'

// 記組畫面「課表剩下的動作預設略過」只在這天有 AI 助理經 MCP 寫入的組時觸發。
// 判斷只用既有的 mcp_write_log（tool=log_sets、summary.input.date、written_row_ids 有 training_sets），不加欄位。

const DATE = '2026-12-08'
const id = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`
const setRow = (n: number, extra: Record<string, unknown> = {}) => ({
  id: id(n), client_id: 'client-a', date: DATE, exercise_name: '器械胸推', set_number: n,
  weight: 60, reps: 10, created_at: `2026-12-08T13:00:0${n}.000Z`, ...extra,
})
const mcpLog = (rowIds: number[], extra: Record<string, unknown> = {}) => ({
  write_id: `w-${rowIds.join('-')}-${Math.random()}`, client_id: 'client-a', tool: 'log_sets', status: 'done',
  written_row_ids: rowIds.map(n => ({ table: 'training_sets', id: id(n) })),
  summary: { input: { date: DATE, sets: [] } }, created_at: '2026-12-08T13:21:41.000Z', ...extra,
})
const get = async (clientId = 'code-a', date = DATE) => {
  const res = await GET(new NextRequest(`http://localhost/api/training-sets?clientId=${clientId}&date=${date}`))
  expect(res.status).toBe(200)
  return (await res.json()).data as { sets: unknown[]; mcpSetsToday: boolean }
}

beforeEach(() => {
  db.reset()
  seedClients()
})

describe('GET /api/training-sets — mcpSetsToday', () => {
  it('這天的組是 MCP log_sets 寫的 → true', async () => {
    db.rows('training_sets').push(setRow(1), setRow(2))
    db.rows('mcp_write_log').push(mcpLog([1, 2]))
    const d = await get()
    expect(d.sets).toHaveLength(2)
    expect(d.mcpSetsToday).toBe(true)
  })

  it('學員自己在網頁存的（沒有 MCP 紀錄）→ false', async () => {
    db.rows('training_sets').push(setRow(1), setRow(2))
    expect((await get()).mcpSetsToday).toBe(false)
  })

  it('混合：同一天有 MCP 組也有學員自己存的組 → true', async () => {
    db.rows('training_sets').push(setRow(1), setRow(2, { exercise_name: '蝴蝶機夾胸' }))
    db.rows('mcp_write_log').push(mcpLog([1]))
    expect((await get()).mcpSetsToday).toBe(true)
  })

  it('MCP 寫的組之後被學員在網頁存檔取代（id 換掉）→ 這天仍算有 MCP 寫入', async () => {
    db.rows('training_sets').push(setRow(5), setRow(6))      // 網頁存檔後的新列
    db.rows('mcp_write_log').push(mcpLog([1, 2]))             // MCP 原本寫的列已不在
    expect((await get()).mcpSetsToday).toBe(true)
  })

  it('別天、別人、別的工具、失敗沒寫進組的 MCP 紀錄 → 不算', async () => {
    db.rows('training_sets').push(setRow(1))
    db.rows('mcp_write_log').push(
      mcpLog([1], { summary: { input: { date: '2026-12-07' } } }),
      mcpLog([1], { client_id: 'client-b' }),
      mcpLog([], { tool: 'log_training_session', written_row_ids: [{ table: 'training_logs', id: 'x' }] }),
      mcpLog([], { status: 'failed' }),
      mcpLog([1], { status: 'failed' }),
      mcpLog([], { written_row_ids: [{ table: 'training_logs', id: 'x' }] }),   // log_sets 只建了當天紀錄、組沒寫進去
    )
    expect((await get()).mcpSetsToday).toBe(false)
  })

  it('今天沒有任何組 → false，而且不查 mcp_write_log', async () => {
    db.rows('mcp_write_log').push(mcpLog([1]))
    expect((await get()).mcpSetsToday).toBe(false)
    expect(db.log.some(l => l.table === 'mcp_write_log')).toBe(false)
  })

  it('mcp_write_log 查詢失敗 → false（退回原行為：課表照常帶出、沒勾會確認），整支 API 不壞', async () => {
    db.rows('training_sets').push(setRow(1))
    db.rows('mcp_write_log').push(mcpLog([1]))
    db.failNext('mcp_write_log', 'select')
    const d = await get()
    expect(d.sets).toHaveLength(1)
    expect(d.mcpSetsToday).toBe(false)
  })
})

describe('logsWroteTrainingSets', () => {
  it('只認 written_row_ids 裡 table=training_sets 的列', () => {
    expect(logsWroteTrainingSets([{ written_row_ids: [{ table: 'training_sets', id: 'a' }] }])).toBe(true)
    expect(logsWroteTrainingSets([{ written_row_ids: [{ table: 'training_logs', id: 'a' }] }])).toBe(false)
    expect(logsWroteTrainingSets([{ written_row_ids: [] }, { written_row_ids: null }, {}])).toBe(false)
    expect(logsWroteTrainingSets([{ written_row_ids: 'oops' }, { written_row_ids: [null, 1] }])).toBe(false)
    expect(logsWroteTrainingSets(null)).toBe(false)
  })
})
