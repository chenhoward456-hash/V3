import { describe, it, expect } from 'vitest'
import { studentFacingNote } from '@/lib/coach-note-filter'

// 正式站 2026-12-02 走查 #4 的實際備註
describe('studentFacingNote：學員端不顯示教練內部備註', () => {
  it.each([
    ['沿用原暖身（呼吸計時，不算組數）；Howard 若不做可刪', '沿用原暖身（呼吸計時，不算組數）'],
    ['Howard：史密斯槓鈴臀推（動作庫無史密斯版，暫掛槓鈴臀推；備註保留器材）', null],
    ['Howard：腿勾；待確認坐姿／俯臥', null],
    ['每天都做（Howard 語音：抬腿捲腹）；動作名稱待確認 懸吊舉腿／反向捲腹', '每天都做'],
    ['上肢四大動作之一：待 Howard 確認（可改輔助引體向上）', null],
    ['待確認握法：反握窄握／對握', null],
    ['二頭一個動作；原課表為 EZ槓彎舉，待確認', '二頭一個動作'],
    ['待確認：啞鈴／繩索／反向蝴蝶機', null],
  ])('%s → %s', (raw, want) => {
    expect(studentFacingNote(raw)).toBe(want)
  })

  it('一般教練備註原樣顯示（含括號、分號）', () => {
    expect(studentFacingNote('選配：偶爾補，沒做可略過')).toBe('選配：偶爾補，沒做可略過')
    expect(studentFacingNote('頂端停 1 秒（感覺臀部）；下放 3 秒')).toBe('頂端停 1 秒（感覺臀部）；下放 3 秒')
    expect(studentFacingNote('  注意膝蓋方向 ')).toBe('注意膝蓋方向')
  })

  it('空值 → null；英文 howard 大小寫都擋', () => {
    expect(studentFacingNote(null)).toBeNull()
    expect(studentFacingNote('')).toBeNull()
    expect(studentFacingNote('ask howard')).toBeNull()
  })

  it('換行也當分段', () => {
    expect(studentFacingNote('慢放\n暫掛此名')).toBe('慢放')
  })
})
