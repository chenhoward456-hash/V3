/**
 * 學員端顯示的教練備註：濾掉教練內部作業文字（走查 2026-12-02 #4）。
 * 不改 DB 內容；教練端（admin）照舊看完整備註。
 *
 * 規則（穩定、可預期）：
 * 1. 依頂層分隔（；; 換行）切段——括號裡的分號不算（「（動作庫無史密斯版，暫掛槓鈴臀推；備註保留器材）」是一段）。
 * 2. 每段先拿掉「含內部標記」的括號（「每天都做（Howard 語音：抬腿捲腹）」→「每天都做」）。
 * 3. 拿掉括號後仍含內部標記 → 整段不給學員看。
 * 內部標記：Howard、待確認／待 X 確認、暫掛、動作庫無／動作庫沒有、若不做可刪、語音、內部。
 */
export const INTERNAL_NOTE_RX = /howard|待[^；;，,。]{0,8}確認|暫掛|動作庫(?:無|沒有)|若不做可刪|語音|內部/i

const OPEN = '（('
const CLOSE = '）)'

/** 依頂層分隔符切段（括號內的不切） */
function splitTopLevel(note: string): string[] {
  const out: string[] = []
  let depth = 0
  let buf = ''
  for (const ch of note) {
    if (OPEN.includes(ch)) depth += 1
    else if (CLOSE.includes(ch)) depth = Math.max(0, depth - 1)
    if (depth === 0 && (ch === '；' || ch === ';' || ch === '\n')) {
      out.push(buf)
      buf = ''
      continue
    }
    buf += ch
  }
  out.push(buf)
  return out
}

/** 拿掉含內部標記的括號段（只處理最外層括號） */
function stripInternalParens(seg: string): string {
  let out = ''
  let depth = 0
  let group = ''
  for (const ch of seg) {
    if (OPEN.includes(ch)) {
      depth += 1
      group += ch
      continue
    }
    if (depth > 0) {
      group += ch
      if (CLOSE.includes(ch)) {
        depth -= 1
        if (depth === 0) {
          if (!INTERNAL_NOTE_RX.test(group)) out += group
          group = ''
        }
      }
      continue
    }
    out += ch
  }
  return out + group // 括號沒關好 → 原樣接回去（下一步整段檢查仍會擋內部字）
}

/** 學員端要顯示的備註；全部是內部文字 → null */
export function studentFacingNote(note: string | null | undefined): string | null {
  if (note == null) return null
  const raw = String(note).trim()
  if (!raw) return null
  if (!INTERNAL_NOTE_RX.test(raw)) return raw
  const kept = splitTopLevel(raw)
    .map(seg => stripInternalParens(seg).trim())
    .filter(seg => seg && !INTERNAL_NOTE_RX.test(seg))
    .map(seg => seg.replace(/[，,、：:]+$/, '').trim())
    .filter(Boolean)
  return kept.length ? kept.join('；') : null
}
