import { describe, it, expect } from 'vitest'
import {
  type SessionSetRow,
  rowsFromPlan,
  rowsFromSaved,
  editSetValue,
  toggleSetDone,
  toggleWarmup,
  addWarmupSet,
  skipExercise,
  unskipExercise,
  replaceExercise,
  remainingSets,
  sessionStats,
  sessionRowsToPayload,
  restSecondsFor,
  timedPrescription,
  isTechniqueRpe,
  pickCompoundLift,
  sessionDurationMinutes,
  buildSessionSummary,
  exerciseRecords,
  formatRecordLine,
  isPrSet,
  bestE1rmByExercise,
  bestWorkingSet,
} from '@/lib/workout-session'
import { isWorkingSet, workingSetsOnly } from '@/lib/training-set-kind'
import { computeTrainingProgress } from '@/lib/training-progress'
import { actualVolume } from '@/lib/volume-audit'
import { strengthByMonth } from '@/lib/longevity-lens'

const lastSameType = [
  { exercise_name: '槓鈴划船', set_number: 1, weight: 80, reps: 8 },
  { exercise_name: '槓鈴划船', set_number: 2, weight: 80, reps: 8 },
]
const byEx = {
  彈力帶面拉: { weight: null, reps: 20, num_sets: 3, muscle_group: '肩' },
  面拉: { weight: 25, reps: 15, num_sets: 3, muscle_group: '肩' },
}

const mark = (rows: SessionSetRow[], i: number) => toggleSetDone(rows, rows[i].id)

describe('F1 計時動作判定', () => {
  it('處方含 分鐘／秒 → 計時；一般次數不是', () => {
    expect(timedPrescription('1', '5分鐘')).toBe('5 分鐘')
    expect(timedPrescription('1', '10-15分鐘')).toBe('10-15 分鐘')
    expect(timedPrescription('3', '呼氣縮15-20秒')).toBe('15-20 秒')
    expect(timedPrescription('5分鐘', '')).toBe('5 分鐘')
    expect(timedPrescription('4', '8-10')).toBeNull()
    expect(timedPrescription('3', '力竭前 2 下')).toBeNull()
  })

  it('rowsFromPlan：計時動作 weight=null、reps=處方第一個數字、不帶上次；存檔 note=計時', () => {
    const rows = rowsFromPlan([{ name: '90/90 呼吸', sets: '1', reps: '5分鐘' }, { name: '真空', sets: '3', reps: '呼氣縮15-20秒' }], null, [], {})
    expect(rows).toHaveLength(4)
    expect(rows.every(r => r.kind === 'timed' && r.weight == null && r.prevWeight == null)).toBe(true)
    expect(rows[0].reps).toBe(5)
    expect(rows[1].reps).toBe(15)
    const payload = sessionRowsToPayload(mark(rows, 0))
    expect(payload).toEqual([expect.objectContaining({ exercise_name: '90/90 呼吸', weight: null, reps: 5, note: '計時' })])
  })
})

describe('F2 restSecondsFor', () => {
  const base = { exercise_name: '槓鈴划船', is_main_lift: false }
  it('計時不休息、熱身組 60、暖身動作 60、RPE≤5 技術練習 60、主項 180、輔助 120', () => {
    expect(restSecondsFor({ ...base, kind: 'timed' }, null)).toBeNull()
    expect(restSecondsFor(base, { rpe: null, timed: '5 分鐘' })).toBeNull()
    expect(restSecondsFor({ ...base, kind: 'warmup' }, null)).toBe(60)
    expect(restSecondsFor({ ...base, exercise_name: '肩關節活動度' }, null)).toBe(60)
    expect(restSecondsFor({ ...base, exercise_name: '空槓抓舉第一拉' }, { rpe: '4', timed: null })).toBe(60)
    expect(restSecondsFor({ ...base, is_main_lift: true }, { rpe: '8', timed: null })).toBe(180)
    expect(restSecondsFor(base, { rpe: '7-8', timed: null })).toBe(120)
    // 舊草稿沒有 kind → 當正式組
    expect(restSecondsFor({ exercise_name: '臥推', is_main_lift: true }, undefined)).toBe(180)
  })
  it('isTechniqueRpe：上限 ≤5 才算', () => {
    expect(isTechniqueRpe('4')).toBe(true)
    expect(isTechniqueRpe('4-5')).toBe(true)
    expect(isTechniqueRpe('5-6')).toBe(false)
    expect(isTechniqueRpe(null)).toBe(false)
  })
})

describe('F6 熱身組', () => {
  it('改熱身組的數字不往後帶', () => {
    let rows = rowsFromPlan([{ name: '槓鈴划船', sets: '3', reps: '8' }], null, [], {})
    rows = toggleWarmup(rows, rows[0].id)
    rows = editSetValue(rows, rows[0].id, 'weight', 40)
    expect(rows.map(r => r.weight)).toEqual([40, null, null])
  })

  it('改正式組的數字不會帶到後面的熱身組（editSetValue 不覆蓋熱身組）', () => {
    let rows = rowsFromPlan([{ name: '槓鈴划船', sets: '3', reps: '8' }], null, [], {})
    rows = toggleWarmup(rows, rows[1].id)
    rows = editSetValue(rows, rows[0].id, 'weight', 80)
    expect(rows.map(r => r.weight)).toEqual([80, null, 80])
  })

  it('＋加熱身組插在第 1 組前；存檔 note=熱身、不算組數／訓練量', () => {
    let rows = rowsFromPlan([{ name: '槓鈴划船', sets: '2', reps: '8' }], null, lastSameType, {})
    rows = addWarmupSet(rows, '槓鈴划船')
    expect(rows[0].kind).toBe('warmup')
    rows = editSetValue(rows, rows[0].id, 'weight', 40)
    rows = editSetValue(rows, rows[0].id, 'reps', 10)
    expect(rows[1].weight).toBe(80) // 正式組沒被 40 帶走
    rows = mark(rows, 0)
    rows = mark(rows, 1)
    const s = sessionStats(rows)
    expect(s).toMatchObject({ doneCount: 1, total: 2, tonnage: 640, progressDone: 2, progressTotal: 3 })
    const payload = sessionRowsToPayload(rows)
    expect(payload.map(p => [p.set_number, p.note])).toEqual([[1, '熱身'], [2, null]])
  })

  it('rowsFromSaved 讀回 note=熱身／計時 → kind；「上次」只對正式組算', () => {
    const rows = rowsFromSaved([
      { exercise_name: '槓鈴划船', set_number: 1, weight: 40, reps: 10, note: '熱身' },
      { exercise_name: '槓鈴划船', set_number: 2, weight: 85, reps: 8, note: null },
    ], lastSameType, {})
    expect(rows.map(r => r.kind)).toEqual(['warmup', 'work'])
    expect(rows[1].prevWeight).toBe(80)
  })
})

describe('F4 略過', () => {
  it('略過＝沒勾的組標略過、不算剩餘、不存；恢復回來', () => {
    let rows = rowsFromPlan([{ name: '面拉', sets: '3', reps: '15' }, { name: '彎舉', sets: '2', reps: '10' }], null, [], byEx)
    rows = mark(rows, 0)
    rows = skipExercise(rows, '面拉')
    expect(rows.filter(r => r.skipped)).toHaveLength(2)
    expect(remainingSets(rows)).toEqual([{ name: '彎舉', count: 2 }])
    // 面拉 1 組已勾 + 彎舉 2 組；略過的 2 組不算
    expect(sessionStats(rows)).toMatchObject({ doneCount: 1, total: 3, progressTotal: 3 })
    expect(sessionRowsToPayload(rows)).toHaveLength(1)
    rows = unskipExercise(rows, '面拉')
    expect(remainingSets(rows)).toEqual([{ name: '面拉', count: 2 }, { name: '彎舉', count: 2 }])
  })
})

describe('F5 換動作', () => {
  it('沒勾的組改新名稱、已勾的保留原名；總組數不變；用新名稱的上次重算', () => {
    let rows = rowsFromPlan([{ name: '面拉', sets: '3', reps: '15' }, { name: 'EZ槓彎舉', sets: '2', reps: '10' }], null, [], byEx)
    rows = mark(rows, 0)
    const before = rows.length
    rows = replaceExercise(rows, '面拉', '彈力帶面拉', [], byEx)
    expect(rows).toHaveLength(before)
    expect(rows.slice(0, 3).map(r => r.exercise_name)).toEqual(['面拉', '彈力帶面拉', '彈力帶面拉'])
    expect(rows[0]).toMatchObject({ done: true, weight: 25 })
    expect(rows[1]).toMatchObject({ weight: null, reps: 20, prevReps: 20, done: false, touched: false, muscle_group: '肩' })
    expect(remainingSets(rows)).toEqual([{ name: '彈力帶面拉', count: 2 }, { name: 'EZ槓彎舉', count: 2 }])
  })
  it('換成同名或空白 → 不動', () => {
    const rows = rowsFromPlan([{ name: '面拉', sets: '2', reps: '15' }], null, [], byEx)
    expect(replaceExercise(rows, '面拉', '  ', [], byEx)).toBe(rows)
    expect(replaceExercise(rows, '面拉', '面拉', [], byEx)).toBe(rows)
  })
})

describe('F7 remainingSets', () => {
  it('依動作順序列出還沒勾、沒略過的組數', () => {
    let rows = rowsFromPlan([{ name: '臥推', sets: '2', reps: '8' }, { name: '面拉', sets: '2', reps: '15' }, { name: 'EZ槓彎舉', sets: '2', reps: '10' }], null, [], {})
    rows = mark(rows, 0)
    rows = mark(rows, 1)
    expect(remainingSets(rows)).toEqual([{ name: '面拉', count: 2 }, { name: 'EZ槓彎舉', count: 2 }])
  })
})

describe('sessionStats 排除熱身／計時', () => {
  it('計時動作勾完不算已完成組數、不算訓練量', () => {
    let rows = [
      ...rowsFromPlan([{ name: '90/90 呼吸', sets: '1', reps: '5分鐘' }], null, [], {}),
      ...rowsFromPlan([{ name: '臥推', sets: '1', reps: '5' }], null, [], {}),
    ]
    rows = editSetValue(rows, rows[1].id, 'weight', 100)
    rows = mark(rows, 0)
    rows = mark(rows, 1)
    expect(sessionStats(rows)).toMatchObject({ doneCount: 1, total: 1, tonnage: 500, progressDone: 2, progressTotal: 2 })
  })
})

describe('F10 pickCompoundLift', () => {
  const mk = (name: string, w: number, r: number, extra: Partial<SessionSetRow> = {}): SessionSetRow => ({
    id: `${name}${w}${r}`, exercise_name: name, muscle_group: '', weight: w, reps: r, rpe: null, is_main_lift: false,
    done: true, touched: true, prevWeight: null, prevReps: null, kind: 'work', ...extra,
  })
  it('is_main_lift 的正式組優先', () => {
    const rows = [mk('空槓抓舉第一拉', 20, 5), mk('槓鈴划船', 80, 8, { is_main_lift: true }), mk('硬舉', 140, 5)]
    expect(pickCompoundLift(rows, {})).toEqual({ name: '槓鈴划船', weight: 80, reps: 8 })
  })
  it('沒有主項 → e1RM 最高；排除熱身、計時、RPE≤5 技術練習', () => {
    const rows = [
      mk('空槓抓舉第一拉', 200, 5),
      mk('硬舉', 300, 5, { kind: 'warmup' }),
      mk('槓鈴划船', 80, 8),
      mk('羅馬尼亞硬舉', 100, 8),
      mk('Posing', 0, 1, { kind: 'timed' }),
    ]
    expect(pickCompoundLift(rows, { 空槓抓舉第一拉: { rpe: '4', timed: null } })).toEqual({ name: '羅馬尼亞硬舉', weight: 100, reps: 8 })
  })
  it('全部都是熱身／技術 → null', () => {
    expect(pickCompoundLift([mk('空槓抓舉第一拉', 20, 5)], { 空槓抓舉第一拉: { rpe: '4', timed: null } })).toBeNull()
  })
})

describe('F9 sessionDurationMinutes', () => {
  const t0 = 1_700_000_000_000
  it('round((現在−開始)/60000)、上限 240、學員填的優先、不到 1 分鐘 null', () => {
    expect(sessionDurationMinutes(t0, t0 + 8 * 60000 + 20000)).toBe(8)
    expect(sessionDurationMinutes(t0, t0 + 8 * 60000 + 40000)).toBe(9)
    expect(sessionDurationMinutes(t0, t0 + 400 * 60000)).toBe(240)
    expect(sessionDurationMinutes(t0, t0 + 30 * 60000, 55)).toBe(55)
    expect(sessionDurationMinutes(t0, t0 + 10000)).toBeNull()
    expect(sessionDurationMinutes(null, t0)).toBeNull()
  })
})

describe('F8 總結／F11 紀錄', () => {
  const history = [
    { date: '2026-11-20', exercise_name: '槓鈴划船', weight: 80, reps: 8 },
    { date: '2026-11-26', exercise_name: '槓鈴划船', weight: 70, reps: 8 },
    { date: '2026-11-26', exercise_name: '槓鈴划船', weight: 100, reps: 1, note: '熱身' },
  ]
  it('exerciseRecords：上次最佳＝最近那天的最佳組；紀錄＝歷史最重（熱身不算）', () => {
    const rec = exerciseRecords(history, '2026-11-30')
    expect(rec['槓鈴划船']).toMatchObject({ lastDate: '2026-11-26', lastBest: { weight: 70, reps: 8 }, maxWeight: 80 })
    expect(formatRecordLine(rec['槓鈴划船'])).toBe('上次最佳 70×8 · 紀錄 80kg')
    expect(formatRecordLine(undefined)).toBeNull()
    expect(bestE1rmByExercise(history, '2026-11-30')['槓鈴划船']).toBeCloseTo(80 * (1 + 8 / 30))
  })

  it('buildSessionSummary：組數／訓練量只算正式組、比上次 %、PR、每個動作最佳組', () => {
    let rows = rowsFromPlan([{ name: '槓鈴划船', sets: '2', reps: '8' }, { name: '90/90 呼吸', sets: '1', reps: '5分鐘' }], null, lastSameType, {})
    rows = addWarmupSet(rows, '槓鈴划船')
    rows = editSetValue(rows, rows[0].id, 'weight', 40)
    rows = editSetValue(rows, rows[0].id, 'reps', 10)
    rows = editSetValue(rows, rows[1].id, 'weight', 85)
    rows = rows.map(r => ({ ...r, done: true }))
    const rec = exerciseRecords(history, '2026-11-30')
    expect(isPrSet(rows[1], rec['槓鈴划船'].bestE1rm)).toBe(true)
    expect(isPrSet(rows[0], rec['槓鈴划船'].bestE1rm)).toBe(false) // 熱身不算 PR
    expect(bestWorkingSet(rows, '槓鈴划船')?.weight).toBe(85)
    const t0 = 1_700_000_000_000
    const lastTypeRows = [...lastSameType, { exercise_name: '槓鈴划船', set_number: 3, weight: 40, reps: 10, note: '熱身' }]
    const s = buildSessionSummary(rows, { startedAt: t0, now: t0 + 42 * 60000, lastTypeRows, records: rec })
    expect(s.minutes).toBe(42)
    expect(s.doneCount).toBe(2)
    expect(s.tonnage).toBe(85 * 8 * 2)
    expect(s.deltaPct).toBe(Math.round(((1360 - 1280) / 1280) * 100))
    expect(s.prs).toEqual([{ name: '槓鈴划船', weight: 85, reps: 8, by: 'e1rm' }])
    expect(s.bestSets).toEqual([
      { name: '槓鈴划船', weight: 85, reps: 8, sets: 2, timed: false },
      { name: '90/90 呼吸', weight: null, reps: null, sets: 1, timed: true },
    ])
  })
})

describe('統計排除 note=熱身／計時（training-set-kind）', () => {
  const sets = [
    { date: '2026-11-20', exercise_name: '槓鈴臥推', weight: 40, reps: 10, is_main_lift: true, note: '熱身' },
    { date: '2026-11-20', exercise_name: '槓鈴臥推', weight: 100, reps: 5, is_main_lift: true, note: null },
    { date: '2026-11-20', exercise_name: '平板支撐', weight: null, reps: 1, is_main_lift: false, note: '計時' },
    { date: '2026-11-20', exercise_name: '槓鈴臥推', weight: 100, reps: 5, is_main_lift: true, note: '自己的備註' },
  ]
  it('isWorkingSet／workingSetsOnly', () => {
    expect(isWorkingSet({ note: null })).toBe(true)
    expect(isWorkingSet({})).toBe(true)
    expect(isWorkingSet({ note: ' 熱身 ' })).toBe(false)
    expect(workingSetsOnly(sets)).toHaveLength(2)
  })
  it('computeTrainingProgress／actualVolume／strengthByMonth 都不算熱身／計時', () => {
    const p = computeTrainingProgress(sets, { now: '2026-11-21' })
    const all = computeTrainingProgress(workingSetsOnly(sets), { now: '2026-11-21' })
    expect(p).toEqual(all)
    expect(actualVolume(sets)).toEqual(actualVolume(workingSetsOnly(sets)))
    const s = strengthByMonth(sets.map(x => ({ ...x, weight: x.weight, reps: x.reps })))
    expect(s).toEqual(strengthByMonth(workingSetsOnly(sets)))
    expect(s).toHaveLength(1)
  })
})
