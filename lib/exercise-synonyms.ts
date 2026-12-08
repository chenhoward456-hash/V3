/**
 * 動作名稱同義詞（集中一份）。同一組裡的名稱＝同一個動作。
 *
 * 用在：
 *   - 記組畫面：今天已存的組 vs 課表動作（名稱是同義詞就當同一個動作，不會再把課表那個補成「沒做」）
 *   - MCP log_sets：AI 助理記的名稱是當天課表某動作的同義詞 → 存成課表上的名稱
 *
 * 擴充：在 EXERCISE_SYNONYM_GROUPS 加一組（或在既有那組加名稱）就好。
 * 每組第一個＝慣用名（課表上最常寫的那個），但比對不看順序；MCP 存檔一律用「課表上實際寫的名稱」。
 * ⚠️ 只放「確定是同一個動作」的名稱。像「側飛鳥」在動作庫是後三角（俯身反向飛鳥）的別名，
 *    跟「器械側平舉」不是同一個動作，不要放進來。
 */
export const EXERCISE_SYNONYM_GROUPS: ReadonlyArray<readonly string[]> = [
  ['器械側平舉', '器械側飛鳥'],
  ['蝴蝶機夾胸', 'Hammer 器械夾胸'],
]

/** 比對用的正規化：全形轉半形（NFKC）、去掉所有空白、英文小寫 */
export function normalizeExerciseName(name: string | null | undefined): string {
  return String(name ?? '').normalize('NFKC').replace(/\s+/g, '').toLowerCase()
}

const KEY_OF = new Map<string, string>()
for (const group of EXERCISE_SYNONYM_GROUPS) {
  const key = normalizeExerciseName(group[0])
  for (const n of group) {
    const k = normalizeExerciseName(n)
    if (k && !KEY_OF.has(k)) KEY_OF.set(k, key)
  }
}

/** 比對鍵：同義詞回同一個鍵；不在表裡 → 正規化後的名稱本身 */
export function exerciseKey(name: string | null | undefined): string {
  const n = normalizeExerciseName(name)
  return KEY_OF.get(n) ?? n
}

/** 兩個名稱是不是同一個動作（一字不差、只差空白／全半形／大小寫、或在同義詞表同一組） */
export function isSameExercise(a: string | null | undefined, b: string | null | undefined): boolean {
  const ka = exerciseKey(a)
  return ka !== '' && ka === exerciseKey(b)
}

/** 在一串候選名稱（例：當天課表動作）裡找跟 name 是同一個動作的那個；沒有回 null。候選依序先到先贏 */
export function findSameExercise(name: string | null | undefined, candidates: readonly (string | null | undefined)[]): string | null {
  const k = exerciseKey(name)
  if (!k) return null
  for (const c of candidates) {
    if (c && c.trim() && exerciseKey(c) === k) return c.trim()
  }
  return null
}
