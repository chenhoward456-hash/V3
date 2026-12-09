/**
 * 2026-12-08 Howard 胸日：AI 助理經 MCP 補登 29 組，打開記組畫面時課表上名稱對不上的動作被當成沒做接在下面，
 * 按「完成訓練」跳「還有 N 組沒勾」。這裡鎖住：
 *  - 這天的組是 MCP 寫的（skipRest）→ 課表剩下的動作預設「已略過」，remainingBreakdown 為空
 *  - 學員自己在網頁存過組（沒 skipRest）→ 課表剩下的照常帶出、沒勾仍會確認
 *  - 今天沒存過組 → 維持原行為（課表照常帶出、沒勾仍會確認）
 *  - 同義詞比對（器械側飛鳥＝器械側平舉、Hammer 器械夾胸＝蝴蝶機夾胸）
 */
import { describe, it, expect } from 'vitest'
import {
  rowsForSavedDay,
  rowsFromPlan,
  remainingBreakdown,
  savedToPlanNames,
  unskipExercise,
  mergeDraftWithSaved,
} from '@/lib/workout-session'
import { exerciseKey, isSameExercise, findSameExercise, normalizeExerciseName, EXERCISE_SYNONYM_GROUPS } from '@/lib/exercise-synonyms'

// 12/8 胸日課表（D2）
const PLAN = [
  { name: '90/90 呼吸 + 左側承重（Left AIC 暖身）', sets: '1', reps: '5分鐘' },
  { name: '史密斯上斜臥推', sets: '4', reps: '6-8' },
  { name: '史密斯臥推', sets: '3', reps: '8-10' },
  { name: '站姿槓鈴肩推', sets: '3', reps: '8' },
  { name: '器械胸推', sets: '3', reps: '10' },
  { name: '蝴蝶機夾胸', sets: '3', reps: '12-15' },
  { name: '繩索過頭三頭伸展', sets: '3', reps: '12' },
  { name: '器械側平舉', sets: '3', reps: '15' },
  { name: '懸吊舉腿', sets: '3', reps: '12' },
]

const set = (exercise_name: string, set_number: number, weight = 20, reps = 10) =>
  ({ id: `${exercise_name}-${set_number}`, exercise_name, set_number, weight, reps, rpe: null, note: null })

// 12/8 MCP 實際存下的名稱（每個動作取 3 組就夠）
const SAVED = [
  ...['上斜啞鈴臥推', '啞鈴對握上斜胸推', '器械上斜胸推', '器械胸推', 'Hammer 器械夾胸', '繩索過頭三頭伸展', '站姿槓鈴肩推', '器械側飛鳥']
    .flatMap(n => [1, 2, 3].map(i => set(n, i))),
]

describe('這天的組是 AI 助理經 MCP 寫的（skipRest）→ 課表剩下的動作自動略過', () => {
  const rows = rowsForSavedDay(SAVED, PLAN, '史密斯上斜臥推', [], {}, { skipRest: true })

  it('已存的組全部算完成、照原樣在前面', () => {
    const savedRows = rows.slice(0, SAVED.length)
    expect(savedRows.every(r => r.done && !r.skipped)).toBe(true)
    expect(savedRows.map(r => r.exercise_name)).toEqual(SAVED.map(s => s.exercise_name))
  })

  it('課表上沒對應已存組的動作接在後面、全部 skipped（同義詞的不補）', () => {
    const extra = rows.slice(SAVED.length)
    expect([...new Set(extra.map(r => r.exercise_name))]).toEqual([
      '90/90 呼吸 + 左側承重（Left AIC 暖身）',
      '史密斯上斜臥推',
      '史密斯臥推',
      '懸吊舉腿',
    ])
    expect(extra.every(r => r.skipped === true && !r.done)).toBe(true)
    // 蝴蝶機夾胸／器械側平舉 已經用同義詞存過 → 不補
    expect(extra.some(r => r.exercise_name === '蝴蝶機夾胸' || r.exercise_name === '器械側平舉')).toBe(false)
  })

  it('remainingBreakdown 為空 → 按完成訓練不跳確認卡', () => {
    const b = remainingBreakdown(rows)
    expect(b.items).toEqual([])
    expect(b.workSets).toBe(0)
    expect(b.timedExercises).toBe(0)
    expect(b.warmupSets).toBe(0)
  })

  it('可恢復：恢復某個動作後，它的組回到「沒勾」、會被確認卡算進去', () => {
    const back = unskipExercise(rows, '懸吊舉腿')
    const b = remainingBreakdown(back)
    expect(b.items).toEqual([{ name: '懸吊舉腿', work: 3, warmup: 0, timed: 0 }])
  })

  it('沒有課表 → 只有已存的組', () => {
    expect(rowsForSavedDay(SAVED, [], null, [], {}, { skipRest: true })).toHaveLength(SAVED.length)
  })
})

describe('學員自己在網頁存過組（練到一半先存檔）→ 課表剩下的照常帶出', () => {
  const rows = rowsForSavedDay(SAVED, PLAN, '史密斯上斜臥推', [], {})
  const extra = rows.slice(SAVED.length)

  it('剩下的動作沒有略過、都沒勾（同義詞的照樣不重複補）', () => {
    expect([...new Set(extra.map(r => r.exercise_name))]).toEqual([
      '90/90 呼吸 + 左側承重（Left AIC 暖身）',
      '史密斯上斜臥推',
      '史密斯臥推',
      '懸吊舉腿',
    ])
    expect(extra.some(r => r.skipped)).toBe(false)
    expect(extra.every(r => !r.done)).toBe(true)
  })

  it('remainingBreakdown 列出剩下的 → 按完成訓練會跳確認卡', () => {
    const b = remainingBreakdown(rows)
    expect(b.workSets).toBe(4 + 3 + 3)
    expect(b.timedExercises).toBe(1)
    expect(b.items.map(i => i.name)).toContain('懸吊舉腿')
  })

  it('skipRest: false 跟不給一樣', () => {
    // 列 id 每次隨機產生 → 拿掉 id 再比
    const noId = (rs: typeof rows) => rs.map(({ id: _id, ...r }) => r)
    expect(noId(rowsForSavedDay(SAVED, PLAN, '史密斯上斜臥推', [], {}, { skipRest: false }))).toEqual(noId(rows))
  })
})

describe('今天沒存過組 → 維持原行為', () => {
  it('課表照常帶出、都沒勾、沒有略過，確認卡會列出全部', () => {
    const rows = rowsFromPlan(PLAN, '史密斯上斜臥推', [], {})
    expect(rows.some(r => r.skipped)).toBe(false)
    expect(rows.every(r => !r.done)).toBe(true)
    const b = remainingBreakdown(rows)
    expect(b.workSets).toBe(4 + 3 + 3 + 3 + 3 + 3 + 3 + 3)
    expect(b.timedExercises).toBe(1)
  })
})

describe('草稿路徑（mergeDraftWithSaved）不受影響', () => {
  it('草稿列照原樣（沒勾的課表列不會被自動略過），之後才進 DB 的組接在後面', () => {
    const draftRows = rowsFromPlan(PLAN.slice(1, 3), null, [], {})
    const loaded = [set('史密斯上斜臥推', 1)]
    const later = set('器械側飛鳥', 1)
    const r = mergeDraftWithSaved({ rows: draftRows, loadedIds: loaded.map(s => s.id) }, [...loaded, later], [], {})
    expect(r.rows.slice(0, draftRows.length)).toEqual(draftRows)
    expect(r.rows.slice(draftRows.length).map(x => x.exercise_name)).toEqual(['器械側飛鳥'])
    expect(r.rows.some(x => x.skipped)).toBe(false)
    expect(remainingBreakdown(r.rows).workSets).toBe(7)
  })
})

describe('動作同義詞', () => {
  it('必備的兩組', () => {
    expect(isSameExercise('器械側飛鳥', '器械側平舉')).toBe(true)
    expect(isSameExercise('Hammer 器械夾胸', '蝴蝶機夾胸')).toBe(true)
  })

  it('空白／全半形／大小寫不影響', () => {
    expect(isSameExercise('hammer器械夾胸', '蝴蝶機夾胸')).toBe(true)
    expect(isSameExercise('ＨＡＭＭＥＲ　器械夾胸', 'Hammer 器械夾胸')).toBe(true)
    expect(normalizeExerciseName(' 器械 側平舉 ')).toBe('器械側平舉')
  })

  it('不是同義詞的不混（側飛鳥在動作庫是後三角，跟器械側平舉不同）', () => {
    expect(isSameExercise('側飛鳥', '器械側平舉')).toBe(false)
    expect(isSameExercise('器械胸推', '蝴蝶機夾胸')).toBe(false)
    expect(isSameExercise('', '')).toBe(false)
  })

  it('同一個名稱不會出現在兩組（擴充時防呆）', () => {
    const all = EXERCISE_SYNONYM_GROUPS.flat().map(normalizeExerciseName)
    expect(new Set(all).size).toBe(all.length)
    for (const g of EXERCISE_SYNONYM_GROUPS) expect(new Set(g.map(exerciseKey)).size).toBe(1)
  })

  it('findSameExercise 從課表找對應名稱；savedToPlanNames 只列寫法不同的', () => {
    const planNames = PLAN.map(p => p.name)
    expect(findSameExercise('器械側飛鳥', planNames)).toBe('器械側平舉')
    expect(findSameExercise('啞鈴臥推', planNames)).toBeNull()
    expect(savedToPlanNames(['器械側飛鳥', 'Hammer 器械夾胸', '器械胸推', '上斜啞鈴臥推'], planNames)).toEqual({
      '器械側飛鳥': '器械側平舉',
      'Hammer 器械夾胸': '蝴蝶機夾胸',
    })
  })
})
