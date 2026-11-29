/**
 * 學員端訓練（課表卡 ① ／記組畫面 ②）共用的純函式。
 * 不碰網路、不碰 DB；localStorage 存取都包 try/catch（隱私模式／SSR 不炸）。
 */

/** 取字串裡第一個整數（"4"→4、"10-12"→10、"力竭前 2 下"→2）；沒有回 null */
export function firstInt(s: string | number | null | undefined): number | null {
  if (s == null) return null
  if (typeof s === 'number') return Number.isFinite(s) ? Math.round(s) : null
  const m = String(s).match(/\d+/)
  return m ? parseInt(m[0], 10) : null
}

/** 「上次 140×6」的數字部分。沒重量（自體重）顯示 BW×次數；兩個都沒有回 null */
export function formatWeightReps(weight: number | null | undefined, reps: number | null | undefined): string | null {
  const w = weight == null ? null : Number(weight)
  const r = reps == null ? null : Number(reps)
  if ((w == null || w === 0) && r == null) return null
  const wStr = w == null || w === 0 ? 'BW' : String(Number.isInteger(w) ? w : Math.round(w * 10) / 10)
  return r == null ? `${wStr}` : `${wStr}×${r}`
}

/** 課表一個動作的處方文字：「4 組 × 6」。只有其中一個時照有的顯示 */
export function formatPrescription(sets?: string | null, reps?: string | null): string {
  const s = (sets || '').trim()
  const r = (reps || '').trim()
  if (s && r) return `${s} 組 × ${r}`
  if (s) return `${s} 組`
  return r
}

/** 預估時間（分鐘）：每組含休息約 3.2 分鐘，取 5 的倍數 */
export function estimateSessionMinutes(totalSets: number): number {
  if (totalSets <= 0) return 0
  return Math.max(5, Math.round((totalSets * 3.2) / 5) * 5)
}

/** 組間休息預設秒數：主項 180、其他 120 */
export function defaultRestSeconds(isMainLift: boolean): number {
  return isMainLift ? 180 : 120
}

/** 秒數 → m:ss */
export function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds))
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${m}:${String(r).padStart(2, '0')}`
}

/** 經過時間 → mm:ss（滿一小時 h:mm:ss） */
export function formatElapsed(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s % 60
  const mm = String(m).padStart(2, '0')
  const ss = String(r).padStart(2, '0')
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}
