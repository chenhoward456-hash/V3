import { describe, it, expect } from 'vitest'
import { mergeDraftWithSaved, savedSetIds, type SessionSetRow } from '@/lib/workout-session'

const draftRow = (name: string, extra: Partial<SessionSetRow> = {}): SessionSetRow => ({
  id: `d-${name}`, exercise_name: name, muscle_group: '', weight: 100, reps: 5, rpe: null,
  is_main_lift: false, done: true, touched: true, prevWeight: null, prevReps: null, ...extra,
})
const saved = (id: string, name: string, n = 1) => ({ id, exercise_name: name, set_number: n, weight: 100, reps: 5 })

describe('savedSetIds', () => {
  it('只收非空字串 id', () => {
    expect(savedSetIds([{ id: 'a' }, { id: '' }, { id: null }, {}, { id: 3 }, { id: 'b' }])).toEqual(['a', 'b'])
  })
})

describe('mergeDraftWithSaved', () => {
  it('新版草稿：草稿載入過的組不重複顯示；之後才進 DB 的組（同名動作也算）接在後面', () => {
    const draft = { rows: [draftRow('傳統硬舉')], loadedIds: ['s1'] }
    const out = mergeDraftWithSaved(draft, [saved('s1', '傳統硬舉'), saved('s2', '傳統硬舉', 2), saved('s3', '引體向上')], [], {})
    expect(out.rows.map(r => r.exercise_name)).toEqual(['傳統硬舉', '傳統硬舉', '引體向上'])
    expect(out.rows.slice(1).every(r => r.done)).toBe(true)
    expect(out.loadedIds).toEqual(['s1', 's2', 's3'])
  })

  it('舊草稿（沒 loadedIds）：照舊規則，同名動作以草稿為準', () => {
    const draft = { rows: [draftRow('傳統硬舉')] }
    const out = mergeDraftWithSaved(draft, [saved('s1', '傳統硬舉'), saved('s3', '引體向上')], [], {})
    expect(out.rows.map(r => r.exercise_name)).toEqual(['傳統硬舉', '引體向上'])
    expect(out.loadedIds).toEqual(['s1', 's3'])
  })
})

describe('mergeDraftWithSaved — 過期草稿', () => {
  it('草稿記得的組已被別的分頁換掉 → 同名動作以草稿為準，不顯示兩份；別的動作照補', () => {
    const draft = { rows: [draftRow('傳統硬舉'), draftRow('傳統硬舉', { id: 'd2' })], loadedIds: ['old1', 'old2'] }
    const out = mergeDraftWithSaved(draft, [saved('new1', '傳統硬舉'), saved('new2', '傳統硬舉', 2), saved('mcp', '引體向上')], [], {})
    expect(out.rows.map(r => r.exercise_name)).toEqual(['傳統硬舉', '傳統硬舉', '引體向上'])
    expect(out.loadedIds).toEqual(['new1', 'new2', 'mcp'])
  })
})

describe('reconcileLoadedIds（存檔結果不明時）', () => {
  const sent = [
    { exercise_name: '傳統硬舉', set_number: 1, weight: 140, reps: 6, rpe: 8, note: null },
    { exercise_name: '傳統硬舉', set_number: 2, weight: 140, reps: 6, rpe: 8, note: null },
  ]
  it('存檔其實成功（舊列已刪）→ 認領跟送出內容一樣的新列，MCP 追加的不算', async () => {
    const { reconcileLoadedIds } = await import('@/lib/workout-session')
    const db = [
      { id: 'mcp', exercise_name: '傳統硬舉', set_number: 3, weight: 150, reps: 3, rpe: null, note: null },
      { id: 'n1', exercise_name: '傳統硬舉', set_number: 1, weight: '140', reps: 6, rpe: '8', note: null },
      { id: 'n2', exercise_name: '傳統硬舉', set_number: 2, weight: 140, reps: 6, rpe: 8, note: '' },
    ]
    expect(reconcileLoadedIds(db, ['old1', 'old2'], sent)).toEqual(['n1', 'n2'])
  })
  it('存檔沒成功（舊列還在、沒有新列）→ 維持舊列', async () => {
    const { reconcileLoadedIds } = await import('@/lib/workout-session')
    const db = [
      { id: 'old1', exercise_name: '傳統硬舉', set_number: 1, weight: 140, reps: 6, rpe: 8, note: null },
      { id: 'mcp', exercise_name: '引體向上', set_number: 1, weight: null, reps: 10, rpe: null, note: null },
    ]
    expect(reconcileLoadedIds(db, ['old1'], sent.slice(0, 1))).toEqual(['old1'])
  })
  it('note 被伺服器清過字元也認得出來', async () => {
    const { reconcileLoadedIds } = await import('@/lib/workout-session')
    const one = { exercise_name: '深蹲', set_number: 1, weight: 100, reps: 5, rpe: null, note: '膝蓋<痛>' }
    expect(reconcileLoadedIds([{ id: 'a', ...one, note: '膝蓋痛' }], ['old'], [one])).toEqual(['a'])
  })
  it('同內容只認領送出的份數', async () => {
    const { reconcileLoadedIds } = await import('@/lib/workout-session')
    const one = { exercise_name: '深蹲', set_number: 1, weight: 100, reps: 5, rpe: null, note: null }
    const db = [{ id: 'a', ...one }, { id: 'b', ...one }]
    expect(reconcileLoadedIds(db, [], [one])).toEqual(['a'])
  })
})
