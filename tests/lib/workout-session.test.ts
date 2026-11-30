import { describe, it, expect } from 'vitest'
import { expandSetRows } from '@/lib/training-set-rows'
import {
  rowsFromSaved,
  rowsFromPlan,
  editSetValue,
  toggleSetDone,
  addSetToExercise,
  fillFromPreviousSet,
  sessionRowsToPayload,
  sessionStats,
  bestE1rmByExercise,
  prevForSet,
  firstInt,
  formatWeightReps,
  formatPrescription,
  estimateSessionMinutes,
  defaultRestSeconds,
  formatClock,
  formatElapsed,
} from '@/lib/workout-session'

describe('workout-session 格式化', () => {
  it('firstInt 取第一個整數', () => {
    expect(firstInt('4')).toBe(4)
    expect(firstInt('10-12')).toBe(10)
    expect(firstInt('力竭前 2 下')).toBe(2)
    expect(firstInt('')).toBeNull()
    expect(firstInt(undefined)).toBeNull()
    expect(firstInt(3.6)).toBe(4)
  })

  it('formatWeightReps：有重量 W×R、沒重量 BW×R、都沒有 null', () => {
    expect(formatWeightReps(140, 6)).toBe('140×6')
    expect(formatWeightReps(82.5, 8)).toBe('82.5×8')
    expect(formatWeightReps(null, 9)).toBe('BW×9')
    expect(formatWeightReps(0, 9)).toBe('BW×9')
    expect(formatWeightReps(null, null)).toBeNull()
  })

  it('formatPrescription', () => {
    expect(formatPrescription('4', '6')).toBe('4 組 × 6')
    expect(formatPrescription('3', '力竭前 2 下')).toBe('3 組 × 力竭前 2 下')
    expect(formatPrescription('3', '')).toBe('3 組')
    expect(formatPrescription(undefined, '8')).toBe('8')
  })

  it('estimateSessionMinutes：17 組 ≈ 55 分鐘', () => {
    expect(estimateSessionMinutes(17)).toBe(55)
    expect(estimateSessionMinutes(0)).toBe(0)
    expect(estimateSessionMinutes(1)).toBe(5)
  })

  it('休息秒數：主項 180、其他 120', () => {
    expect(defaultRestSeconds(true)).toBe(180)
    expect(defaultRestSeconds(false)).toBe(120)
  })

  it('formatClock / formatElapsed', () => {
    expect(formatClock(84)).toBe('1:24')
    expect(formatClock(-3)).toBe('0:00')
    expect(formatElapsed(32 * 60 + 14)).toBe('32:14')
    expect(formatElapsed(3600 + 65)).toBe('1:01:05')
  })
})

describe('記組列（一組一列）', () => {
  const lastSameType = [
    { exercise_name: '槓鈴划船', set_number: 1, weight: 80, reps: 8 },
    { exercise_name: '槓鈴划船', set_number: 2, weight: 80, reps: 8 },
    { exercise_name: '槓鈴划船', set_number: 3, weight: 80, reps: 7 },
  ]
  const byEx = { 臉拉: { weight: 25, reps: 15, num_sets: 3, muscle_group: null } }

  it('prevForSet：同類型那天同位置優先，沒有再用該動作自己的上一次', () => {
    expect(prevForSet('槓鈴划船', 2, lastSameType, byEx)).toEqual({ weight: 80, reps: 7 })
    expect(prevForSet('槓鈴划船', 5, lastSameType, byEx)).toEqual({ weight: 80, reps: 7 })
    expect(prevForSet('臉拉', 0, lastSameType, byEx)).toEqual({ weight: 25, reps: 15 })
    expect(prevForSet('沒做過', 0, lastSameType, byEx)).toEqual({ weight: null, reps: null })
  })

  it('rowsFromPlan：照處方組數開列，帶上次數字，未完成', () => {
    const rows = rowsFromPlan([{ name: '槓鈴划船', sets: '4', reps: '8' }, { name: '臉拉', sets: '3', reps: '15' }], '槓鈴划船', lastSameType, byEx)
    expect(rows).toHaveLength(7)
    expect(rows.every(r => !r.done)).toBe(true)
    expect(rows[0]).toMatchObject({ exercise_name: '槓鈴划船', weight: 80, reps: 8, is_main_lift: true, prevWeight: 80 })
    expect(rows[2]).toMatchObject({ weight: 80, reps: 7 })
    expect(rows[4]).toMatchObject({ exercise_name: '臉拉', weight: 25, reps: 15, is_main_lift: false })
  })

  it('改第 1 組重量 → 後面沒勾、沒改過的組跟著改；已改過的不動', () => {
    let rows = rowsFromPlan([{ name: '槓鈴划船', sets: '4', reps: '8' }], null, lastSameType, byEx)
    rows = editSetValue(rows, rows[3].id, 'weight', 77.5)
    rows = editSetValue(rows, rows[0].id, 'weight', 82.5)
    expect(rows.map(r => r.weight)).toEqual([82.5, 82.5, 82.5, 77.5])
    // RPE 不連動
    rows = editSetValue(rows, rows[0].id, 'rpe', 8)
    expect(rows.map(r => r.rpe)).toEqual([8, null, null, null])
  })

  it('照上一組填、加一組', () => {
    let rows = rowsFromPlan([{ name: '槓鈴划船', sets: '2', reps: '8' }], null, [], {})
    rows = editSetValue(rows, rows[0].id, 'weight', 60)
    rows = editSetValue(rows, rows[0].id, 'rpe', 7)
    rows = toggleSetDone(rows, rows[0].id)
    rows = editSetValue(rows, rows[1].id, 'weight', 50)
    rows = fillFromPreviousSet(rows, '槓鈴划船')
    expect(rows[1]).toMatchObject({ weight: 60, reps: 8, rpe: 7 })
    rows = addSetToExercise(rows, '槓鈴划船')
    expect(rows).toHaveLength(3)
    expect(rows[2]).toMatchObject({ weight: 60, done: false, rpe: null, prevWeight: null })
  })

  it('存檔 payload：只送勾了的組、含進畫面前已存的組；格式跟 expandSetRows 一致', () => {
    const saved = [
      { exercise_name: '傳統硬舉', set_number: 1, weight: 140, reps: 6, rpe: 8, is_main_lift: true, muscle_group: '背' },
      { exercise_name: '傳統硬舉', set_number: 2, weight: 145, reps: 6, rpe: 9, is_main_lift: true, muscle_group: '背' },
    ]
    let rows = [
      ...rowsFromSaved(saved, [], {}),
      ...rowsFromPlan([{ name: '槓鈴划船', sets: '3', reps: '8' }], null, lastSameType, byEx),
    ]
    rows = toggleSetDone(rows, rows[2].id)
    rows = toggleSetDone(rows, rows[3].id)
    const payload = sessionRowsToPayload(rows)
    expect(payload).toHaveLength(4)
    expect(payload.map(p => `${p.exercise_name}#${p.set_number}`)).toEqual(['傳統硬舉#1', '傳統硬舉#2', '槓鈴划船#1', '槓鈴划船#2'])
    // 欄位與舊表單 expandSetRows 產出的相同，第五輪多帶 note（正式組 null；熱身／計時見 round5 測試）
    const legacy = expandSetRows([{ exercise_name: '傳統硬舉', muscle_group: '背', set_number: 1, num_sets: 1, weight: 140, reps: 6, rpe: 8, is_main_lift: true }])
    expect(Object.keys(payload[0]).sort()).toEqual([...Object.keys(legacy[0]), 'note'].sort())
    expect(payload[0]).toEqual({ ...legacy[0], note: null })
  })

  it('sessionStats：已完成、訓練量、比上次同進度', () => {
    let rows = rowsFromPlan([{ name: '槓鈴划船', sets: '2', reps: '8' }], null, lastSameType, byEx)
    rows = editSetValue(rows, rows[0].id, 'weight', 88)
    rows = toggleSetDone(rows, rows[0].id)
    expect(sessionStats(rows)).toMatchObject({ doneCount: 1, total: 2, tonnage: 704, deltaPct: 10 })
  })

  it('bestE1rmByExercise 只算指定日期之前', () => {
    const best = bestE1rmByExercise([
      { date: '2026-11-01', exercise_name: '臥推', weight: 100, reps: 3 },
      { date: '2026-11-30', exercise_name: '臥推', weight: 120, reps: 3 },
    ], '2026-11-30')
    expect(best['臥推']).toBeCloseTo(110)
  })
})
