import { describe, it, expect } from 'vitest'
import exercisesData from '@/data/libraries/exercises.json'
import {
  resolveExercise, normalizeExerciseName, countsAsVolume, expandAbbrev,
  EXERCISE_MUSCLE_MAP, type ExerciseEntry, type Resolved,
} from '@/lib/volume-audit'

/**
 * ⭐ 2026-11-30 動作庫（178 筆）接進 resolveExercise 的相容性測試。
 *
 * legacyResolve ＝ 接動作庫**之前**的 resolveExercise 原封不動複製一份（只靠 EXERCISE_MUSCLE_MAP）。
 * 拿它當基準比對，確保：
 *   1. map 裡每個 key 的結果完全沒變
 *   2. 既有測試裡出現過的動作名結果完全沒變
 *   3. 動作庫 178 個 name_zh＋全部 aliases 都解析得到
 *   4. 有變的名字全部點名登記在 CHANGED（只會是原本走 substring 或 null 的）
 */

/**
 * ⭐ 2026-11-30 Howard 口徑：接動作庫時一起補進 map 的 key（動作庫判法不同、要維持改前結果的 5 個＋箱跳不計量）。
 * 改前的 map 沒有它們 → legacy 基準要排除，才是真正的「改前」。
 */
const ADDED_WITH_LIBRARY = new Set(['傳統硬舉', '壺鈴硬舉', '後退弓箭步', '窄握槓鈴臥推', '寬握水平划船（上背）', '箱跳'])
const KEEP_LEGACY = ['傳統硬舉', '壺鈴硬舉', '後退弓箭步', '窄握槓鈴臥推', '寬握水平划船（上背）']

// ─── 改前實作快照（不要改這段）─────────────────────────────
const L_INDEX: Record<string, ExerciseEntry> = Object.fromEntries(
  Object.entries(EXERCISE_MUSCLE_MAP)
    .filter(([k]) => !ADDED_WITH_LIBRARY.has(k))
    .map(([k, v]) => [normalizeExerciseName(k), v]),
)
const L_KEYS_BY_LEN = Object.keys(L_INDEX).sort((a, b) => b.length - a.length)
const L_VOLUME_NEGATING = ['空槓', '徒手', 'pvc', '滾筒放鬆']

function legacyResolve(raw: string): Resolved | null {
  const n = normalizeExerciseName(raw)
  if (L_INDEX[n]) return { entry: L_INDEX[n], how: 'exact' }
  const stripped = n.replace(/[（(][^）)]*[）)]/g, '')
  if (stripped && L_INDEX[stripped]) return { entry: L_INDEX[stripped], how: 'stripped' }
  for (const cand of stripped.split(/或|\/|、/).map((x) => x.trim()).filter(Boolean)) {
    if (L_INDEX[cand]) return { entry: L_INDEX[cand], how: 'alt' }
  }
  for (const mod of L_VOLUME_NEGATING) {
    if (stripped.includes(mod)) return { entry: L_INDEX[mod], how: 'substring' }
  }
  let fallback: string | null = null
  for (const k of L_KEYS_BY_LEN) {
    if (k.length < 2 || !stripped.includes(k)) continue
    if (countsAsVolume(L_INDEX[k])) return { entry: L_INDEX[k], how: 'substring' }
    if (!fallback) fallback = k
  }
  if (fallback) return { entry: L_INDEX[fallback], how: 'substring' }
  const expanded = expandAbbrev(raw)
  if (expanded !== raw) {
    const hit = legacyResolve(expanded)
    if (hit) return hit
  }
  return null
}
// ────────────────────────────────────────────────────────────

const LIB = exercisesData as unknown as Array<{ name_zh: string; aliases?: string[] }>
const LIB_NAMES = Array.from(new Set(LIB.flatMap((r) => [r.name_zh, ...(r.aliases ?? [])])))

/** 既有測試（volume-audit / plan-health / workout-parse）裡出現過的動作名 */
const TEST_NAMES = [
  // volume-audit.test.ts
  '腿彎舉（坐姿）', '真空 Vacuum（古典細腰）', 'Cable 三頭', 'Lat pull down', '坐姿纜繩划船（窄握）',
  '繩索夾胸 或 蝴蝶機', '深蹲（或哈克蹲 / Smith 蹲）', '上斜啞鈴臥推', '直臂下壓',
  '槓鈴臥推（或 Smith 機）', '繩索側平舉', '繩索三頭下壓', '懸吊舉腿', '槓鈴划船 或 T-Bar 划船',
  '單臂啞鈴划船', '面拉 Face Pull', 'EZ 槓彎舉', '錘式彎舉', '腿推', '羅馬尼亞硬舉 RDL', '坐姿腿彎舉',
  '站姿提踵', '反向捲腹', '坐姿啞鈴肩推 或 肩推機', '反式蝴蝶機（後三角）', '啞鈴過頭三頭伸展',
  '上斜啞鈴彎舉', '引體向上（或高滑輪下拉，寬握）', '反握窄握滑輪下拉', '繩索捲腹（跪姿）', '腹輪 或 棒式',
  '⚠️ 累了先砍這天', '槓鈴深蹲', '胸推', '側平舉', '熊趴', '四足', '有氧', '單腳', '單腳提', '單腳站', '單腳蹄',
  '槓鈴划船', '划船', '槓鈴臥推', '反向北歐', '引體向上', '槓鈴肩推', '過頭三頭伸展',
  '空槓過頭深蹲（全蹲版的體檢）', '空槓抓舉第一拉 或 過頭深蹲（技術偷塞）', '前蹲 Front Squat',
  '抓舉（全蹲接 · 起手從膝上懸垂）', '翻（全蹲接 squat clean）', '雙槓撐體', '下胸撐體', 'dips',
  '飛鳥', '器械飛鳥', '機械飛鳥', '反向飛鳥', '後飛鳥', '上斜飛鳥', '坐姿夾胸', '滑輪下夾胸', '相撲硬舉',
  '平板臥推', '深蹲', '上斜臥推', '啞鈴側平舉', '繩索提拉', '羅馬椅',
  'DB BP', 'BB RDL', '器 SP', 'SA DB Row', 'SA DB RDL', 'SA Lunge', 'leg curl', 'leg press', 'leg extension',
  'calf raise', 'hip thrust', 'hip abduction', 'face pull', 'pull up', 'reverse fly', 'M Reverse Fly',
  'rear delt fly', 'rear delt', 'sissy squat',
  '地雷管深蹲推舉', '地雷管推', '地雷管肩推', '地雷管單臂推', 'landmine press', '地雷管後退弓箭步推',
  '地雷管 RDL', 'Landmine Row', 'landmine squat', 'landmine rdl',
  // plan-health.test.ts
  '坐姿划船', '腿彎舉', '某種沒人知道的怪動作XYZ', '跑步機', '空槓', '怪動作ABC', '二頭彎舉', '三頭下壓',
  '臀推', '提踵', '捲腹', '啞鈴肩推', '單腳站提踵', '空槓過頭深蹲', '徒手深蹲', '鐘擺蹲', '胸推機',
  '對握滑輪下拉', '熊爬', '臀推機', '上斜啞鈴推', '坐姿划船機', '後腳抬高分腿蹲', '農夫走路', '腿伸',
  // workout-parse.test.ts 端到端
  'DB SP 寬', '三頭下壓', '反手單邊划船',
]

const summarize = (r: Resolved | null) => {
  if (!r) return 'null'
  const e = r.entry
  return `${e.muscle}/${e.pattern}`
    + (e.volume === false ? ' 不計量' : '')
    + (e.overhead ? ' 過頭' : '')
    + (e.also?.length ? ` also:${e.also.join(',')}` : '')
}

/**
 * ⭐ 改前 vs 改後結果不同的名字（人工檢查用）。格式：名字 → [改前, 改後]
 * 新增或刪掉任何一條都要讓 Howard 看過。
 */
const CHANGED: Record<string, [string, string]> = {
  // ── 原本完全認不出來（null）→ 動作庫補上 ──
  '上挺': ['null', 'delts_front/olympic 不計量 also:triceps,quads'],
  '上膊': ['null', 'quads/olympic 不計量 also:back,traps'],
  '蹲式上膊': ['null', 'quads/olympic 不計量 also:back,traps'],
  '世界最佳伸展': ['null', 'core/prep 不計量'],
  '真空腹': ['null', 'core/posing 不計量'],
  '伏地挺身': ['null', 'chest/h_push'],
  '負重伏地挺身': ['null', 'chest/h_push'],
  '俄羅斯轉體': ['null', 'core/iso'],
  '帕洛夫推': ['null', 'core/iso also:chest'],
  '啞鈴仰臥上拉': ['null', 'back/v_pull 過頭 also:chest'],
  '啞鈴聳肩': ['null', 'traps/iso'],
  '槓鈴聳肩': ['null', 'traps/iso'],
  '槓鈴背蹲舉': ['null', 'quads/squat also:glutes'],
  '早安體前屈': ['null', 'hamstrings/hinge'],
  '繩索拉穿': ['null', 'glutes/hinge'],
  '臀橋': ['null', 'glutes/hinge'],
  '登階': ['null', 'quads/lunge'],
  // 箱跳：map 寫死（Howard 口徑：增強式跟原地彈跳一致，不算肌肥大組數）
  '箱跳': ['null', 'quads/squat 不計量'],
  '雪橇推': ['null', 'quads/carry'],
  // ── 原本靠子字串猜、動作庫判的部位或 pattern 不一樣 ──
  // （傳統硬舉／壺鈴硬舉／後退弓箭步／窄握槓鈴臥推／寬握水平划船（上背）＝ Howard 口徑維持改前，不在這裡）
  '三頭撐體': ['triceps/iso', 'triceps/h_push'],
  '槓鈴直立划船': ['back/h_pull also:biceps', 'delts_side/iso'],
  '繩索直立划船': ['back/h_pull also:biceps', 'delts_side/iso also:traps'],
  '腕彎舉': ['biceps/iso', 'forearms/iso'],
  '腿推機提踵': ['quads/squat also:glutes', 'calves/iso'],
}

describe('動作庫接進 resolveExercise：相容性', () => {
  it('1. EXERCISE_MUSCLE_MAP 每個（改前就有的）key 的結果跟改前完全相同', () => {
    for (const k of Object.keys(EXERCISE_MUSCLE_MAP)) {
      if (ADDED_WITH_LIBRARY.has(k)) continue
      expect(resolveExercise(k), k).toEqual(legacyResolve(k))
    }
  })

  it('1b. Howard 口徑：動作庫判法不同的 5 個維持改前結果（entry 全欄位相同）；箱跳不計量', () => {
    for (const n of KEEP_LEGACY) {
      const before = legacyResolve(n)
      expect(before?.how, n).toBe('substring')
      expect(resolveExercise(n)?.entry, n).toEqual(before!.entry)
      expect(resolveExercise(n)?.how, n).toBe('exact')
    }
    expect(resolveExercise('傳統硬舉')?.entry).toEqual(EXERCISE_MUSCLE_MAP['硬舉'])
    expect(resolveExercise('壺鈴硬舉')?.entry.muscle).toBe('hamstrings')
    const box = resolveExercise('箱跳')!.entry
    expect(box.volume).toBe(false)
    expect(countsAsVolume(box)).toBe(false)
    expect(countsAsVolume(resolveExercise('原地彈跳')!.entry)).toBe(false)
  })

  it('2. 既有測試裡的動作名結果不變（含「單腳站提踵」「空槓過頭深蹲」）', () => {
    // 比 entry（部位／pattern／also／overhead／volume 全部）。how 可能從 substring 變 library，下游沒人讀它。
    for (const n of TEST_NAMES) {
      expect(resolveExercise(n)?.entry ?? null, n).toEqual(legacyResolve(n)?.entry ?? null)
    }
    expect(resolveExercise('單腳站提踵')?.entry.muscle).toBe('calves')
    expect(resolveExercise('空槓過頭深蹲')?.entry.volume).toBe(false)
  })

  it('3. 動作庫 178 個 name_zh＋全部 aliases 都解析得到', () => {
    expect(LIB.length).toBe(178)
    const miss = LIB_NAMES.filter((n) => !resolveExercise(n))
    expect(miss).toEqual([])
  })

  it('4. 有變的名字全部登記在 CHANGED，且改前一定是 substring 或 null', () => {
    const universe = Array.from(new Set([...LIB_NAMES, ...Object.keys(EXERCISE_MUSCLE_MAP), ...TEST_NAMES]))
    const diff: Record<string, [string, string]> = {}
    for (const n of universe) {
      const before = legacyResolve(n)
      const after = resolveExercise(n)
      if (JSON.stringify(before?.entry ?? null) === JSON.stringify(after?.entry ?? null)) continue
      expect(before === null || before.how === 'substring', n).toBe(true)
      expect(after?.how, n).toBe(ADDED_WITH_LIBRARY.has(n) ? 'exact' : 'library')
      diff[n] = [summarize(before), summarize(after)]
    }
    expect(diff).toEqual(CHANGED)
  })
})

describe('動作庫 muscle_group 對應', () => {
  it('mobility → core/prep、cardio → core/cardio、other → core/posing，全部不計量', () => {
    for (const r of exercisesData as unknown as Array<{ name_zh: string; muscle_group: string }>) {
      if (!['mobility', 'cardio', 'other'].includes(r.muscle_group)) continue
      const e = resolveExercise(r.name_zh)!.entry
      expect(e.volume, r.name_zh).toBe(false)
      if (resolveExercise(r.name_zh)!.how !== 'library') continue
      expect(e.muscle, r.name_zh).toBe('core')
      expect(e.pattern, r.name_zh).toBe({ mobility: 'prep', cardio: 'cardio', other: 'posing' }[r.muscle_group])
    }
  })
  it('⚠️ map 的裁決永遠優先：「飛鳥」在動作庫掛在啞鈴飛鳥（胸）底下，仍然是肩中', () => {
    expect(resolveExercise('飛鳥')?.entry.muscle).toBe('delts_side')
    expect(resolveExercise('飛鳥')?.how).toBe('exact')
  })
})
