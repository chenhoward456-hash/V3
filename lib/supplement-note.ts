/**
 * 補品打卡畫面要顯示的「教練備註」。
 *
 * 2026-12 第八輪走查：教練寫在 coach_rationale 的注意事項（例：TMG「⚠️ 早＋晚合計每天 <4 g」、
 * 肌酸「⚠️ 會讓 eGFR 算低」）只出現在血檢時間軸頁，學員每天打卡的畫面看不到。
 *
 * 規則：
 *   - 有 ⚠️ → 從 ⚠️ 開始那段當注意事項（warning: true），前面的「為什麼吃」先不放，避免一張卡塞太多字
 *   - 沒有 ⚠️ 但寫了劑量上限（<4 g、≤400mg、不要超過）→ 也算注意事項
 *   - 其他 → 一般備註（warning: false）
 *   - 開頭的「同上：」拿掉（在打卡清單裡沒有「上」可以對照）
 */
export interface SupplementNote {
  text: string
  warning: boolean
}

// 劑量上限：「<4 g」「≤ 400mg」這種「比較符號＋數字＋劑量單位」才算；「同半胱胺酸 ≤8」是血檢數字，不算
const LIMIT_RE = /[<＜≤]\s*\d+(?:\.\d+)?\s*(?:g|mg|mcg|μg|IU|顆|粒|錠|ml)(?![a-zA-Z])|不要超過|別超過|不可超過/i

export function supplementNote(rationale: string | null | undefined): SupplementNote | null {
  if (!rationale) return null
  let text = rationale.trim().replace(/^同上[：:]\s*/, '')
  if (!text) return null
  const warnIdx = text.indexOf('⚠️')
  if (warnIdx >= 0) {
    text = text.slice(warnIdx).replace(/^⚠️\s*/, '').trim()
    return text ? { text, warning: true } : null
  }
  return { text, warning: LIMIT_RE.test(text) }
}
