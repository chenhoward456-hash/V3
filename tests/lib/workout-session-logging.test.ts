import { describe, it, expect, beforeEach } from 'vitest'
import {
  type SessionSetRow,
  rowsFromPlan,
  rowsFromSaved,
  sessionStats,
  sessionRowsToPayload,
  planSetTotals,
  isAddonExercise,
  markAddonRows,
  addDropSet,
  moveExercise,
  applyExerciseOrder,
  removeExercise,
  replaceExercise,
  addExercise,
  editSetValue,
  toggleSetDone,
  toggleWarmup,
  exerciseOrder,
  remainingBreakdown,
  formatCollapsedLine,
  buildSessionSummary,
  readSessionDraft,
  writeSessionDraft,
  draftDoneCount,
  clearSessionDraft,
} from '@/lib/workout-session'
import { isWorkingSet, DROP_SET_NOTE } from '@/lib/training-set-kind'

// 正式站課表（2026-12-02 走查）：週三腿日、週五上肢、週二胸日
const WARM = { name: '90/90 呼吸 + 左側承重（Left AIC 暖身）', sets: '1', reps: '5分鐘', note: '沿用原暖身（呼吸計時，不算組數）；Howard 若不做可刪' }
const ABS = { name: '懸吊舉腿', sets: '3', reps: '8-15', note: '每天都做（Howard 語音：抬腿捲腹）；動作名稱待確認 懸吊舉腿／反向捲腹' }
const LAT = { name: '器械側平舉', sets: '3', reps: '8-15', note: '選配：偶爾補，沒做可略過' }
const ex = (name: string, note?: string) => ({ name, sets: '3', reps: '8-15', ...(note ? { note } : {}) })
const LEG = [WARM, ex('槓鈴臀推'), ex('保加利亞分腿蹲'), ex('啞鈴羅馬尼亞硬舉'), ex('腿伸屈'), ex('坐姿腿彎舉'), ex('髖外展機'), ABS]
const UPPER = [WARM, ex('引體向上', '上肢四大動作之一：待 Howard 確認'), ex('槓鈴臥推'), ex('站姿槓鈴肩推'), ex('EZ槓彎舉'), LAT, ABS]
const CHEST = [WARM, ex('史密斯上斜臥推'), ex('史密斯臥推'), ex('站姿槓鈴肩推'), ex('器械胸推'), ex('蝴蝶機夾胸'), ex('繩索過頭三頭伸展'), LAT, ABS]

const done = (rows: SessionSetRow[], name: string, n = Infinity) => {
  let k = 0
  return rows.map(r => (r.exercise_name === name && k++ < n ? { ...r, done: true, weight: r.weight ?? 50, reps: r.reps ?? 10 } : r))
}

describe('加做（A#3）：選配與每天都做的腹肌不算主動作數、主卡組數', () => {
  it('isAddonExercise：備註含選配／每天都做／可略過、名稱含（選配）、optional:true', () => {
    expect(isAddonExercise(LAT)).toBe(true)
    expect(isAddonExercise(ABS)).toBe(true)
    expect(isAddonExercise({ name: '器械側平舉（選配）' })).toBe(true)
    expect(isAddonExercise({ name: '面拉', optional: true })).toBe(true)
    expect(isAddonExercise(ex('槓鈴臀推'))).toBe(false)
    expect(isAddonExercise(WARM)).toBe(false)
  })

  it('上肢：主動作 4 個、12 組；加做 2 個 6 組；計時暖身不算動作', () => {
    expect(planSetTotals(UPPER)).toEqual({ workSets: 12, allSets: 19, mainExercises: 4, addonExercises: 2, addonSets: 6 })
  })

  it('腿／胸日同一口徑（懸吊舉腿、選配都算加做）', () => {
    expect(planSetTotals(LEG)).toMatchObject({ workSets: 18, mainExercises: 6, addonExercises: 1, addonSets: 3 })
    expect(planSetTotals(CHEST)).toMatchObject({ workSets: 18, mainExercises: 6, addonExercises: 2, addonSets: 6 })
  })

  it('#258 不破：主卡組數＝記組畫面 sessionStats.total（同一支函式）', () => {
    for (const day of [LEG, UPPER, CHEST]) {
      const rows = rowsFromPlan(day, null, [], {})
      expect(sessionStats(rows).total).toBe(planSetTotals(day).workSets)
    }
  })

  it('記組畫面：加做的組不算 x / N、不算進度，但勾了算訓練量、照樣存成正式組', () => {
    let rows = rowsFromPlan(UPPER, null, [], {})
    rows = done(rows, '懸吊舉腿', 1)
    const st = sessionStats(rows)
    expect(st.doneCount).toBe(0)
    expect(st.total).toBe(12)
    expect(st.addonDone).toBe(1)
    expect(st.addonTotal).toBe(6)
    expect(st.progressDone).toBe(0)
    expect(st.tonnage).toBe(50 * 8) // 處方 8-15 → 預填 8 次
    expect(st.anyDone).toBe(true)
    const p = sessionRowsToPayload(rows)
    expect(p).toHaveLength(1)
    expect(isWorkingSet(p[0])).toBe(true)
    // 加做沒勾 → 不擋存檔確認
    const allMain = UPPER.filter(e => !isAddonExercise(e)).reduce((r, e) => done(r, e.name), rowsFromPlan(UPPER, null, [], {}))
    expect(remainingBreakdown(allMain).items).toEqual([])
  })

  it('DB 讀回的列用 markAddonRows 依課表標回加做', () => {
    const saved = [{ exercise_name: '懸吊舉腿', set_number: 1, weight: 0, reps: 12 }, { exercise_name: '槓鈴臥推', set_number: 1, weight: 80, reps: 8 }]
    const rows = markAddonRows(rowsFromSaved(saved, [], {}), new Set(['懸吊舉腿']))
    expect(rows.find(r => r.exercise_name === '懸吊舉腿')?.addon).toBe(true)
    expect(rows.find(r => r.exercise_name === '槓鈴臥推')?.addon).toBeFalsy()
    expect(sessionStats(rows).doneCount).toBe(1)
  })
})

describe('B-b 遞減組：不算組數、不算進度、不算訓練量，存 note=遞減', () => {
  const base = () => done(rowsFromPlan([ex('槓鈴臥推')], '槓鈴臥推', [], {}), '槓鈴臥推')

  it('addDropSet 接在動作最後一列後；計時動作不加', () => {
    const rows = addDropSet(base(), '槓鈴臥推')
    expect(rows).toHaveLength(4)
    expect(rows[3].kind).toBe('drop')
    const timed = rowsFromPlan([WARM], null, [], {})
    expect(addDropSet(timed, WARM.name)).toBe(timed)
  })

  it('sessionStats：遞減組勾了也不算組數／進度／訓練量；另計 dropDone', () => {
    let rows = addDropSet(base(), '槓鈴臥推')
    rows = editSetValue(rows, rows[3].id, 'weight', 40)
    rows = editSetValue(rows, rows[3].id, 'reps', 12)
    rows = toggleSetDone(rows, rows[3].id)
    const st = sessionStats(rows)
    expect(st.doneCount).toBe(3)
    expect(st.total).toBe(3)
    expect(st.progressTotal).toBe(3)
    expect(st.dropDone).toBe(1)
    expect(st.tonnage).toBe(3 * 50 * 8)
    expect(formatCollapsedLine(rows, '槓鈴臥推', { timed: false })).toBe('3/3 組 · 遞減 1')
  })

  it('存檔 note=遞減 → isWorkingSet=false（所有統計自動排除）；DB 讀回仍是遞減組', () => {
    let rows = addDropSet(base(), '槓鈴臥推')
    rows = toggleSetDone(rows, rows[3].id)
    const p = sessionRowsToPayload(rows)
    expect(p[3]).toMatchObject({ set_number: 4, note: DROP_SET_NOTE })
    expect(isWorkingSet(p[3])).toBe(false)
    const back = rowsFromSaved(p, [], {})
    expect(back[3].kind).toBe('drop')
    expect(sessionStats(back).doneCount).toBe(3)
  })

  it('改正式組重量不會往後帶到遞減組；點「遞」改回正式組', () => {
    let rows = addDropSet(rowsFromPlan([ex('槓鈴臥推')], null, [], {}), '槓鈴臥推')
    rows = editSetValue(rows, rows[0].id, 'weight', 90)
    expect(rows[1].weight).toBe(90)
    expect(rows[3].weight).toBeNull()
    rows = toggleWarmup(rows, rows[3].id)
    expect(rows[3].kind).toBe('work')
  })

  it('遞減組沒勾不擋存檔確認', () => {
    const rows = addDropSet(base(), '槓鈴臥推')
    expect(remainingBreakdown(rows).items).toEqual([])
  })

  it('總結：完成組數不含遞減，另列 dropDone', () => {
    let rows = addDropSet(base(), '槓鈴臥推')
    rows = toggleSetDone(rows, rows[3].id)
    const s = buildSessionSummary(rows, { startedAt: null, now: 0, lastTypeRows: [], records: {} })
    expect(s.doneCount).toBe(3)
    expect(s.dropDone).toBe(1)
  })
})

describe('B-a 換順序：組跟著動作走', () => {
  const plan = () => done(rowsFromPlan([ex('A'), ex('B'), ex('C')], null, [], {}), 'B', 2)

  it('往上移：B 整塊搬到 A 前面，id／勾選／數字不變', () => {
    const rows = plan()
    const bIds = rows.filter(r => r.exercise_name === 'B').map(r => [r.id, r.done])
    const moved = moveExercise(rows, 'B', -1)
    expect(exerciseOrder(moved)).toEqual(['B', 'A', 'C'])
    expect(moved.filter(r => r.exercise_name === 'B').map(r => [r.id, r.done])).toEqual(bIds)
    expect(moved).toHaveLength(rows.length)
    expect(sessionStats(moved)).toEqual(sessionStats(rows))
  })

  it('到頂／到底不動；不存在的動作不動', () => {
    const rows = plan()
    expect(moveExercise(rows, 'A', -1)).toBe(rows)
    expect(moveExercise(rows, 'C', 1)).toBe(rows)
    expect(moveExercise(rows, 'Z', 1)).toBe(rows)
    expect(exerciseOrder(moveExercise(rows, 'A', 1))).toEqual(['B', 'A', 'C'])
  })

  it('換序後存檔：set_number 仍以動作為單位連續（組不錯位），陣列順序＝畫面順序', () => {
    const moved = moveExercise(plan(), 'B', -1)
    const p = sessionRowsToPayload(moved)
    expect(p.map(x => [x.exercise_name, x.set_number])).toEqual([['B', 1], ['B', 2]])
  })

  it('applyExerciseOrder：名單外的動作接在後面、重複名稱只取一次', () => {
    const rows = plan()
    expect(exerciseOrder(applyExerciseOrder(rows, ['C', 'C', 'X']))).toEqual(['C', 'A', 'B'])
  })
})

describe('B-c 換動作：保留或刪除已記組', () => {
  const rows = () => done(rowsFromPlan([ex('面拉')], null, [], {}), '面拉', 2)
  const last = { 反向飛鳥: { weight: 8, reps: 15, num_sets: 3, muscle_group: 'shoulders' } }

  it('保留（預設）：已勾 2 組留在原名，沒勾的 1 組改新名、帶新動作上次值', () => {
    const r = replaceExercise(rows(), '面拉', '反向飛鳥', [], last)
    expect(r.filter(x => x.exercise_name === '面拉' && x.done)).toHaveLength(2)
    const nw = r.filter(x => x.exercise_name === '反向飛鳥')
    expect(nw).toHaveLength(1)
    expect(nw[0]).toMatchObject({ weight: 8, reps: 15, done: false, muscle_group: 'shoulders' })
    expect(sessionStats(r).total).toBe(3)
  })

  it('刪除：3 格全部改新名、取消勾選，組數不變（0/3）', () => {
    const r = replaceExercise(rows(), '面拉', '反向飛鳥', [], last, { keepDone: false })
    expect(r.every(x => x.exercise_name === '反向飛鳥' && !x.done)).toBe(true)
    expect(r).toHaveLength(3)
    expect(sessionStats(r)).toMatchObject({ doneCount: 0, total: 3 })
    expect(sessionRowsToPayload(r)).toEqual([])
  })

  it('動作庫肌群：上次沒紀錄時用 muscleOf', () => {
    const r = replaceExercise(rows(), '面拉', '自創拉', [], {}, { keepDone: false, muscleOf: () => 'back' })
    expect(r[0].muscle_group).toBe('back')
  })
})

describe('B-f 刪除整個動作', () => {
  it('removeExercise 拿掉該動作所有列（元件端配復原：保存原 rows）', () => {
    const rows = rowsFromPlan([ex('A'), ex('B')], null, [], {})
    const r = removeExercise(rows, 'A')
    expect(exerciseOrder(r)).toEqual(['B'])
    expect(rows).toHaveLength(6) // 原陣列不被改（復原靠它）
  })
})

describe('B-e／B-g 臨時加動作：帶上次值（預填）＋肌群；預填不算完成', () => {
  const byEx = { 啞鈴彎舉: { weight: 12, reps: 10, num_sets: 4, muscle_group: 'arms' } }

  it('組數＝上次組數、kg／次數預填上次、肌群帶上次；都沒勾', () => {
    const r = addExercise([], '啞鈴彎舉', { lastByExercise: byEx })
    expect(r).toHaveLength(4)
    expect(r[0]).toMatchObject({ weight: 12, reps: 10, prevWeight: 12, done: false, touched: false, muscle_group: 'arms', kind: 'work' })
  })

  it('沒上次：3 組空白，肌群用動作庫；自訂名稱照樣加', () => {
    const r = addExercise([], '自創動作X', { muscleOf: () => null })
    expect(r).toHaveLength(3)
    expect(r[0]).toMatchObject({ weight: null, reps: null, muscle_group: '' })
    expect(addExercise([], '槓鈴臥推', { muscleOf: () => 'chest' })[0].muscle_group).toBe('chest')
  })

  it('已在畫面上的動作不重複加；舊呼叫 addExercise(rows, name, 3) 仍可用', () => {
    const r = addExercise([], 'A', 2)
    expect(r).toHaveLength(2)
    expect(addExercise(r, 'A')).toBe(r)
  })

  it('預填不影響完成判定：doneCount／anyDone／payload 都只看勾', () => {
    const r = addExercise(rowsFromPlan([ex('槓鈴臥推')], null, [], { 槓鈴臥推: { weight: 80, reps: 8, num_sets: 3 } }), '啞鈴彎舉', { lastByExercise: byEx })
    expect(r[0].weight).toBe(80)
    const st = sessionStats(r)
    expect(st.doneCount).toBe(0)
    expect(st.anyDone).toBe(false)
    expect(sessionRowsToPayload(r)).toEqual([])
    // 加的動作算進 x / N（是學員要做的），勾了進存檔（→ 歷史、統計）
    expect(st.total).toBe(7)
    const saved = sessionRowsToPayload(toggleSetDone(r, r[3].id))
    expect(saved).toEqual([expect.objectContaining({ exercise_name: '啞鈴彎舉', set_number: 1, weight: 12, reps: 10, muscle_group: 'arms' })])
  })
})

describe('B-h 草稿：存→讀往返（含遞減組／加做／順序）', () => {
  beforeEach(() => window.localStorage.clear())

  it('寫入後重讀內容一致，草稿完成組數只算勾的', () => {
    let rows = moveExercise(rowsFromPlan(UPPER, null, [], {}), '懸吊舉腿', -1)
    rows = addDropSet(done(rows, '槓鈴臥推', 1), '槓鈴臥推')
    writeSessionDraft('c1', { v: 1, date: '2026-12-02', trainingType: 'upper', planDow: 5, startedAt: 1, updatedAt: 2, rows, meta: {} })
    const d = readSessionDraft('c1', '2026-12-02')
    expect(d?.rows).toEqual(rows)
    expect(exerciseOrder(d!.rows).slice(-2)).toEqual(['懸吊舉腿', '器械側平舉'])
    expect(d!.rows.some(r => r.kind === 'drop')).toBe(true)
    expect(draftDoneCount('c1', '2026-12-02')).toBe(1)
    clearSessionDraft('c1', '2026-12-02')
    expect(readSessionDraft('c1', '2026-12-02')).toBeNull()
  })

  it('舊草稿（沒有 kind／addon）讀進來當正式組', () => {
    const old = { v: 1, date: 'd', trainingType: null, planDow: null, startedAt: 1, updatedAt: 1, meta: {}, rows: [{ id: 'x', exercise_name: 'A', muscle_group: '', weight: 50, reps: 5, rpe: null, is_main_lift: false, done: true, touched: true, prevWeight: null, prevReps: null }] }
    window.localStorage.setItem('v3:session:c2:d', JSON.stringify(old))
    const d = readSessionDraft('c2', 'd')!
    expect(sessionStats(d.rows)).toMatchObject({ doneCount: 1, total: 1 })
  })
})
