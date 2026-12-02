import { describe, it, expect } from 'vitest'
import {
  type SessionSetRow,
  rowsFromPlan,
  toggleSetDone,
  addWarmupSet,
  skipExercise,
  editSetValue,
  remainingBreakdown,
  formatRemainingHeadline,
  formatRemainingItems,
  exerciseSetCounts,
  formatCollapsedLine,
  restScrollDelta,
  previousSessionTonnage,
  buildSessionSummary,
  sessionStats,
  metaForReplacement,
  exerciseSessionPr,
} from '@/lib/workout-session'

// 第五輪走查 N1–N4＋換動作備註

const doneAll = (rows: SessionSetRow[], name: string) => rows.map(r => (r.exercise_name === name ? { ...r, done: true } : r))

describe('N3 確認卡：組數只算正式組、計時動作另列「個動作」', () => {
  // 頂端 19 組正式組、勾了 12；另有真空 3 組、Posing 1 組（計時）
  const plan = [
    { name: '引體向上', sets: '4', reps: '8' },
    { name: '槓鈴划船', sets: '5', reps: '8' },
    { name: '面拉', sets: '4', reps: '15' },
    { name: 'EZ槓彎舉', sets: '3', reps: '10' },
    { name: '錘式彎舉', sets: '3', reps: '12' },
    { name: '真空', sets: '3', reps: '呼氣縮15-20秒' },
    { name: 'Posing', sets: '1', reps: '5分鐘' },
  ]
  let rows = rowsFromPlan(plan, null, [], {})
  rows = doneAll(rows, '引體向上')
  rows = doneAll(rows, '槓鈴划船')
  const facePull = rows.filter(r => r.exercise_name === '面拉').slice(0, 3).map(r => r.id)
  rows = rows.map(r => (facePull.includes(r.id) ? { ...r, done: true } : r))

  it('頂端 12/19，確認卡「還有 7 組沒勾（另外 2 個計時動作沒做）」', () => {
    const st = sessionStats(rows)
    expect([st.doneCount, st.total]).toEqual([12, 19])
    const b = remainingBreakdown(rows)
    expect(b.workSets).toBe(7)
    expect(b.timedExercises).toBe(2)
    expect(formatRemainingHeadline(b)).toBe('還有 7 組沒勾（另外 2 個計時動作沒做）')
    expect(formatRemainingItems(b)).toBe('面拉 1 組、EZ槓彎舉 3 組、錘式彎舉 3 組、真空（計時）、Posing（計時）')
  })

  it('只剩計時動作／只剩熱身／沒計時時的寫法', () => {
    let r = rowsFromPlan([{ name: '划船', sets: '2', reps: '8' }, { name: '真空', sets: '3', reps: '15秒' }], null, [], {})
    r = doneAll(r, '划船')
    expect(formatRemainingHeadline(remainingBreakdown(r))).toBe('還有 1 個計時動作沒做')
    let w = rowsFromPlan([{ name: '划船', sets: '2', reps: '8' }], null, [], {})
    w = doneAll(w, '划船')
    w = addWarmupSet(w, '划船')
    const bw = remainingBreakdown(w)
    expect(formatRemainingHeadline(bw)).toBe('還有熱身 1 組沒勾')
    expect(formatRemainingItems(bw)).toBe('划船 熱身 1 組')
    const n = rowsFromPlan([{ name: '划船', sets: '2', reps: '8' }], null, [], {})
    expect(formatRemainingHeadline(remainingBreakdown(n))).toBe('還有 2 組沒勾')
  })

  it('略過的組不算', () => {
    let r = rowsFromPlan([{ name: '划船', sets: '2', reps: '8' }, { name: '面拉', sets: '3', reps: '15' }], null, [], {})
    r = skipExercise(r, '面拉')
    expect(remainingBreakdown(r).workSets).toBe(2)
    expect(formatRemainingItems(remainingBreakdown(r))).toBe('划船 2 組')
  })
})

describe('N2 收起的動作卡：組數只算正式組、熱身另寫', () => {
  it('「4/4 組 · 熱身 1 · 最佳 75×6」；沒熱身不寫熱身', () => {
    let r = rowsFromPlan([{ name: '槓鈴划船', sets: '4', reps: '6' }], null, [], {})
    r = addWarmupSet(r, '槓鈴划船')
    r = r.map(x => ({ ...x, done: true }))
    expect(exerciseSetCounts(r, '槓鈴划船')).toEqual({ workDone: 4, workTotal: 4, warmupDone: 1, warmupTotal: 1, dropDone: 0, dropTotal: 0, skipped: 0 })
    expect(formatCollapsedLine(r, '槓鈴划船', { timed: false, best: '75×6' })).toBe('4/4 組 · 熱身 1 · 最佳 75×6')
    const plain = rowsFromPlan([{ name: '面拉', sets: '3', reps: '15' }], null, [], {}).map(x => ({ ...x, done: true }))
    expect(formatCollapsedLine(plain, '面拉', { timed: false, best: '25×15' })).toBe('3/3 組 · 最佳 25×15')
  })
  it('計時動作只寫「完成」；略過照寫', () => {
    const t = rowsFromPlan([{ name: '真空', sets: '3', reps: '15秒' }], null, [], {}).map(x => ({ ...x, done: true }))
    expect(formatCollapsedLine(t, '真空', { timed: true })).toBe('完成')
    let s = rowsFromPlan([{ name: '划船', sets: '3', reps: '8' }], null, [], {})
    s = toggleSetDone(s, s[0].id)
    s = skipExercise(s, '划船')
    expect(formatCollapsedLine(s, '划船', { timed: false, best: '80×8' })).toBe('1/1 組 · 最佳 80×8 · 略過 2 組')
  })
})

describe('N1 休息時捲動量 restScrollDelta', () => {
  // 視窗：頂列下緣 100、底部列上緣 700
  const base = { topLimit: 100, bottomLimit: 700 }
  it('下一組那列看得到、但按鈕列被倒數條蓋住 → 往下捲到按鈕列露出來', () => {
    expect(restScrollDelta({ ...base, headingTop: 150, focusTop: 560, focusBottom: 608, cardBottom: 760 })).toBe(60)
  })
  it('都看得到 → 不動', () => {
    expect(restScrollDelta({ ...base, headingTop: 150, focusTop: 400, focusBottom: 448, cardBottom: 600 })).toBe(0)
  })
  it('卡片太高放不下標題 → 犧牲標題，下一組＋按鈕列優先', () => {
    expect(restScrollDelta({ ...base, headingTop: 200, focusTop: 700, focusBottom: 748, cardBottom: 900 })).toBe(200)
  })
  it('按鈕列跟下一組距離比可視區還大 → 只保證下一組那列', () => {
    // 要露出按鈕列得捲 700，那樣下一組會跑到頂列上面 → 改成只讓下一組可見（本來就可見 → 不動）
    expect(restScrollDelta({ ...base, headingTop: 120, focusTop: 650, focusBottom: 698, cardBottom: 1400 })).toBe(0)
  })
  it('卡片在頂列上面（學員往下滑過頭）→ 往上捲回來，按鈕列仍留在倒數條上方', () => {
    expect(restScrollDelta({ ...base, headingTop: -100, focusTop: 50, focusBottom: 98, cardBottom: 200 })).toBe(-200)
  })
  it('確認卡出現（底部列變高、上緣 450）→ 把卡片底部捲到可見', () => {
    expect(restScrollDelta({ topLimit: 100, bottomLimit: 450, headingTop: 150, focusTop: 380, focusBottom: 428, cardBottom: 560 })).toBe(110)
  })
})

describe('N4 總結「比上次同類型」', () => {
  const plan = [{ name: '槓鈴划船', sets: '2', reps: '8' }, { name: '面拉', sets: '2', reps: '15' }]
  const done = (rows: SessionSetRow[]) => rows.map(r => ({ ...r, done: true }))

  it('上次同類型那天有逐組 → 用那天整場正式組（熱身不算）', () => {
    const last = [
      { exercise_name: '槓鈴划船', weight: 80, reps: 8 }, { exercise_name: '槓鈴划船', weight: 80, reps: 8 },
      { exercise_name: '面拉', weight: 25, reps: 15 }, { exercise_name: '面拉', weight: 25, reps: 15 },
      { exercise_name: '槓鈴划船', weight: 40, reps: 10, note: '熱身' },
    ]
    expect(previousSessionTonnage(['槓鈴划船', '面拉'], last, {})).toBe(1280 + 750)
  })

  it('上次同類型那天沒存逐組（快速打卡）→ 補各動作自己的上一次；有 sets 用 sets、沒有用 weight×reps×num_sets', () => {
    const byEx = {
      槓鈴划船: { weight: 80, reps: 8, num_sets: 2, sets: [{ weight: 80, reps: 8 }, { weight: 75, reps: 8 }] },
      面拉: { weight: 25, reps: 15, num_sets: 2 },
    }
    expect(previousSessionTonnage(['槓鈴划船', '面拉'], [], byEx)).toBe(640 + 600 + 750)
  })

  it('上次同類型那天只做了一部分動作 → 其他動作補它自己的上一次', () => {
    const last = [{ exercise_name: '槓鈴划船', weight: 80, reps: 8 }]
    const byEx = { 槓鈴划船: { weight: 999, reps: 1, num_sets: 9 }, 面拉: { weight: 25, reps: 15, num_sets: 2 } }
    expect(previousSessionTonnage(['槓鈴划船', '面拉'], last, byEx)).toBe(640 + 750)
  })

  it('buildSessionSummary：lastTypeRows 空但有 lastByExercise → 一定有 ±%（跟頂端「比上次同一進度」同一個來源）', () => {
    const byEx = { 槓鈴划船: { weight: 80, reps: 8, num_sets: 2 }, 面拉: { weight: 25, reps: 15, num_sets: 2 } }
    let rows = done(rowsFromPlan(plan, null, [], byEx))
    rows = editSetValue(rows, rows[0].id, 'weight', 85)
    expect(sessionStats(rows).deltaPct).not.toBeNull()
    const s = buildSessionSummary(rows, { startedAt: null, now: 0, lastTypeRows: [], lastByExercise: byEx, records: {} })
    // editSetValue 對已勾的組不往後帶 → 這次 85×8＋80×8＋25×15×2＝2070；上次 1280＋750＝2030
    expect(s.deltaPct).toBe(Math.round(((2070 - 2030) / 2030) * 100))
  })

  it('真的沒有上次資料 → null（畫面顯示「—」）', () => {
    const rows = done(rowsFromPlan(plan, null, [], {})).map(r => ({ ...r, weight: 50, reps: 10 }))
    expect(buildSessionSummary(rows, { startedAt: null, now: 0, lastTypeRows: [], lastByExercise: {}, records: {} }).deltaPct).toBeNull()
  })

  it('這次沒做的動作不拿來補上次的基準', () => {
    const byEx = { 槓鈴划船: { weight: 80, reps: 8, num_sets: 2 }, 面拉: { weight: 25, reps: 15, num_sets: 2 } }
    let rows = rowsFromPlan(plan, null, [], byEx)
    rows = doneAll(rows, '槓鈴划船')
    rows = skipExercise(rows, '面拉')
    const s = buildSessionSummary(rows, { startedAt: null, now: 0, lastTypeRows: [], lastByExercise: byEx, records: {} })
    expect(s.deltaPct).toBe(0)
  })
})

describe('換動作保留原動作教練備註', () => {
  it('note 清空、replacedNote 帶原備註；連換兩次追回最初那個', () => {
    const src = { rx: '4 組 × 15', rpe: '8', note: '肘高過肩', timed: null }
    const m1 = metaForReplacement(src, '面拉')
    expect(m1).toMatchObject({ rx: '4 組 × 15', note: null, replacedFrom: '面拉', replacedNote: '肘高過肩' })
    const m2 = metaForReplacement(m1, '彈力帶面拉')
    expect(m2).toMatchObject({ replacedFrom: '面拉', replacedNote: '肘高過肩' })
    expect(metaForReplacement({ rx: '', rpe: null, note: null }, 'X').replacedNote).toBeNull()
  })
})

describe('exerciseSessionPr：收起卡「· PR」與總結「這次的 PR」同一把尺', () => {
  const plan = [{ name: '槓鈴划船', sets: '2', reps: '8' }]
  const base = rowsFromPlan(plan, null, [], {})
  const rec = { bestE1rm: 80 * (1 + 8 / 30), maxWeight: 80 }

  it('e1RM 破紀錄 → by e1rm；跟 buildSessionSummary.prs 一致', () => {
    const rows = doneAll(base, '槓鈴划船').map((r, i) => ({ ...r, weight: i === 0 ? 85 : 80, reps: 8 }))
    const pr = exerciseSessionPr(rows, '槓鈴划船', rec)
    expect(pr).toEqual({ name: '槓鈴划船', weight: 85, reps: 8, by: 'e1rm' })
    const s = buildSessionSummary(rows, { startedAt: null, now: 0, lastTypeRows: [], records: { 槓鈴划船: rec } })
    expect(s.prs).toEqual([pr])
  })

  it('e1RM 沒破、但重量破紀錄 → by weight', () => {
    const rows = doneAll(base, '槓鈴划船').map((r, i) => ({ ...r, weight: i === 0 ? 82.5 : 80, reps: i === 0 ? 2 : 8 }))
    expect(exerciseSessionPr(rows, '槓鈴划船', rec)).toMatchObject({ by: 'weight', weight: 82.5 })
  })

  it('沒破、第一次做（沒紀錄）、沒勾、熱身組 → null', () => {
    const same = doneAll(base, '槓鈴划船').map(r => ({ ...r, weight: 80, reps: 8 }))
    expect(exerciseSessionPr(same, '槓鈴划船', rec)).toBeNull()
    expect(exerciseSessionPr(same.map(r => ({ ...r, weight: 100 })), '槓鈴划船', undefined)).toBeNull()
    expect(exerciseSessionPr(base.map(r => ({ ...r, weight: 100, reps: 8 })), '槓鈴划船', rec)).toBeNull()
    const warm = addWarmupSet(same, '槓鈴划船').map(r => (r.kind === 'warmup' ? { ...r, weight: 120, reps: 8, done: true } : r))
    expect(exerciseSessionPr(warm, '槓鈴划船', rec)).toBeNull()
  })
})
