// 課表分化的共用邏輯：把 training_plan.days[].label 映射到 training_type
//
// 單一真相（紅線 6）：app/c/[clientId]/page.tsx 的 todayPlanType 預設值、
// components/client/TodayWorkout.tsx 的分化切換都用這支，別在別處再寫一份 regex。

/**
 * 把課表某一天的 label（例：「Push Day」「拉日」「腿」）映射到 training_type。
 * 對不到回 null（呼叫端自行決定要不要當 rest 或忽略）。
 */
// training_type → 中文簡稱 + emoji（跟 components/client/types.ts 的 TRAINING_TYPES 對齊，
// 抽這份是為了 lib 層不反向依賴 components）
const TYPE_DISPLAY: Record<string, { zh: string; emoji: string }> = {
  push: { zh: '推', emoji: '🫸' },
  pull: { zh: '拉', emoji: '🫷' },
  legs: { zh: '腿', emoji: '🦵' },
  full_body: { zh: '全身', emoji: '🏋️' },
  upper_body: { zh: '上肢', emoji: '🤸' },
  cardio: { zh: '有氧', emoji: '🏃' },
  chest: { zh: '胸', emoji: '💪' },
  shoulder: { zh: '肩', emoji: '🏔️' },
  arms: { zh: '手臂', emoji: '💪🏼' },
  rest: { zh: '休息', emoji: '😴' },
}

/**
 * 把課表某一天的 label（例：「Push Day」）顯示成中文簡稱。
 * 對不到 training_type 時回原 label（保留教練自訂命名）。
 */
export function splitDisplayLabel(label: string | null | undefined, withEmoji = false): string {
  // 舉重日：type 借 full_body 只為了算重訓日碳水，顯示一律保留教練取的名字（「D3 舉重日」），不寫「全身」
  if (isWeightliftingLabel(label)) {
    const name = planDayLabelParts(label).name
    return withEmoji ? `🏋️ ${name}` : name
  }
  const type = labelToTrainingType(label)
  const d = type ? TYPE_DISPLAY[type] : null
  if (!d) return label || ''
  return withEmoji ? `${d.emoji} ${d.zh}` : d.zh
}

// 奧林匹克舉重（抓舉／挺舉）。training_type 沒有專屬值（CHECK 只允許 push/pull/legs/full_body/
// upper_body/cardio/rest/chest/shoulder/arms，見 docs/SCHEMA.md），借 full_body 讓 isWeightTraining=true。
const WEIGHTLIFTING_RE = /舉重|抓舉|挺舉|奧運|weightlifting|olympic|snatch/i

// 判斷分化只看 label 正文，不看括號裡的補充說明：
// 「D2 推A 上胸 + 寬肩 + 三頭（週二·舉重日前一天刻意不練背）」括號裡的「舉重日」「背」是註記，不是這天練什麼
// （2026-12-02 走查：被判成舉重日 → 跟 D3 一起算全身日兩次 → 主卡變「D3 舉重日·週四」）。
// 整個 label 都在括號裡（去掉就空了）才退回看原文。
function labelBody(label: string | null | undefined): string {
  const raw = (label || '').trim()
  return raw.replace(/[（(][^（）()]*[）)]/g, '').trim() || raw
}

export function isWeightliftingLabel(label: string | null | undefined): boolean {
  return !!label && WEIGHTLIFTING_RE.test(labelBody(label))
}

export function labelToTrainingType(label: string | null | undefined): string | null {
  const l = labelBody(label).toLowerCase()
  if (!l) return null
  if (WEIGHTLIFTING_RE.test(l)) return 'full_body'
  if (/upper|上肢/.test(l)) return 'upper_body'
  if (/lower|下肢/.test(l)) return 'legs'
  if (/push|推/.test(l)) return 'push'
  if (/pull|拉|背/.test(l)) return 'pull'
  if (/leg|腿/.test(l)) return 'legs'
  if (/chest|胸/.test(l)) return 'chest'
  if (/shoulder|肩/.test(l)) return 'shoulder'
  if (/arm|手臂|二頭|三頭/.test(l)) return 'arms'
  if (/full|全身/.test(l)) return 'full_body'
  if (/cardio|有氧|跑/.test(l)) return 'cardio'
  if (/rest|休息/.test(l)) return 'rest'
  return null
}

// ─────────────────────────────────────────────
// 主項（compound lift）
// ─────────────────────────────────────────────
// 一個訓練類型的「預設主項」。舊的 training_logs 沒有 compound_lift 欄位，
// 讀取時視為這裡的預設值——當初就是照這張表顯示的。
export const DEFAULT_COMPOUND_LIFT: Record<string, string> = {
  push: '臥推', pull: '槓鈴划船', legs: '深蹲',
  chest: '臥推', shoulder: '肩推', arms: '彎舉',
  full_body: '深蹲', upper_body: '臥推',
}

// 課表某一天的主項＝第一個「正式」動作。暖身／posing／真空不算。
// ⚠️ 單一真相：TrainingLog 的主項顯示與 QuickActions 的一格記重量都走這支，別各寫一份 regex。
const NON_MAIN_LIFT = /^90\/90|posing|真空|暖身|warm/i
export function mainLiftOfPlanDay(
  day: { exercises?: { name?: string }[] } | null | undefined
): string | null {
  const ex = day?.exercises?.find((e) => e?.name && !NON_MAIN_LIFT.test(e.name))
  return ex?.name ?? null
}

// 這筆訓練紀錄的主項是哪個動作。
// ⚠️ 同一個分化可以排兩天（拉A 槓鈴划船 / 拉B 加重引體），主項不同。
// 只用 training_type 比對會把兩個不同動作的重量混成同一條進步曲線。
export function compoundLiftOf(
  log: { compound_lift?: string | null; training_type?: string | null }
): string | null {
  if (log.compound_lift) return log.compound_lift
  return (log.training_type && DEFAULT_COMPOUND_LIFT[log.training_type]) || null
}

// ─────────────────────────────────────────────
// 課表某一天（依星期）排的是什麼
// ─────────────────────────────────────────────
// ⚠️ 學員切到過去日期補記時，dow 要用「正在看的那天」的星期，不是今天
// （app/c/[clientId]/StudentDashboard.tsx 的 todayPlanType／quickMainLift 都走這兩支）。
type PlanLike<D> = { days?: D[] | null } | null | undefined

export function planDayOf<D extends { dayOfWeek: number }>(plan: PlanLike<D>, dow: number): D | null {
  return plan?.days?.find((d) => d.dayOfWeek === dow) ?? null
}

/** 課表在這個星期排的 training_type；課表沒排 → 'rest'；沒課表 → null */
export function scheduledTrainingType(
  plan: PlanLike<{ dayOfWeek: number; label?: string | null }>,
  dow: number
): string | null {
  if (!plan?.days?.length) return null
  const day = planDayOf(plan, dow)
  if (!day) return 'rest'
  return labelToTrainingType(day.label)
}

// ─────────────────────────────────────────────
// 課表 label 裡教練註明的「也可以在哪幾天練」（軟排程）
// ─────────────────────────────────────────────
// 例：「D3 舉重日 · 抓舉 + 挺舉（南屯：週三或週四）」排在 dayOfWeek=4，但週三也可以練。
// ⚠️ 單一真相：TodayWorkout 主卡／分化 chip、學員頁計畫分頁預設都走這裡，別在元件裡再寫 regex。
// 只影響「顯示哪堂課、預設開哪個分頁」——碳水仍跟 dayOfWeek／實際紀錄走（見 scheduledTrainingType）。

const DOW_CHAR: Record<string, number> = {
  一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7,
  '1': 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7,
}
const DAY_PREFIX = '(?:週|周|星期|禮拜)'
const DAY_CHAR = '[一二三四五六日天1-7]'
const DAY_SEP = '\\s*(?:或是|或|／|/|、|,|，|跟|和|or)\\s*'
// 「週三或週四」「週三／週四」「週三、週四」「週三或四」都吃
// （省略「週」字頭時只認中文星期字，免得「週三, 2 組」把 2 當週二）
const DAY_GROUP_RE = new RegExp(`${DAY_PREFIX}${DAY_CHAR}(?:${DAY_SEP}(?:${DAY_PREFIX}${DAY_CHAR}|[一二三四五六日天]))*`, 'gi')
const DAY_CHAR_RE = new RegExp(DAY_CHAR, 'g')
const DAY_PREFIX_RE = new RegExp(DAY_PREFIX, 'g')

/** label 裡提到的星期（1=週一 … 7=週日），去重、照出現順序。例：「週三或週四」→ [3, 4] */
export function parseLabelDays(label: string | null | undefined): number[] {
  if (!label) return []
  const out: number[] = []
  for (const m of label.match(DAY_GROUP_RE) ?? []) {
    // 先拿掉「星期／禮拜」字頭（「星期」的「期」不是星期字，但「禮拜」「星期」本身都不含 DAY_CHAR）
    for (const ch of m.replace(DAY_PREFIX_RE, ' ').match(DAY_CHAR_RE) ?? []) {
      const d = DOW_CHAR[ch]
      if (d && !out.includes(d)) out.push(d)
    }
  }
  return out
}

/**
 * 這個星期沒有剛好排在這天的課，但某一天的 label 註明「也可以在這天練」→ 回那一天；否則 null。
 * 例：課表 dayOfWeek=4「…（週三或週四）」，dow=3 → 回週四那堂；dow=2 → null；dow=4 → null（本來就排）。
 */
export function alternatePlanDayFor<D extends { dayOfWeek: number; label?: string | null }>(
  plan: PlanLike<D>,
  dow: number
): D | null {
  if (!plan?.days?.length) return null
  if (planDayOf(plan, dow)) return null
  return plan.days.find((d) => d.dayOfWeek !== dow && parseLabelDays(d.label).includes(dow)) ?? null
}

/**
 * 把 label 拆成短名＋括號裡的補充說明，給 chip 兩行顯示用（不截字）。
 * 「D3 舉重日 · 抓舉 + 挺舉（南屯：週三或週四）」→ { name: 'D3 舉重日', hint: '南屯：週三或週四' }
 */
export function planDayLabelParts(label: string | null | undefined): { name: string; hint: string | null } {
  const raw = (label || '').trim()
  const paren = raw.match(/[（(]([^（）()]*)[）)]/)
  const hint = paren ? paren[1].trim() || null : null
  const name = labelBody(raw).split(/\s*[·・]\s*/)[0].trim()
  return { name: name || raw, hint }
}
