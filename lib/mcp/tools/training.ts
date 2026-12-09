/**
 * 訓練寫入：log_training_session（training_logs）、log_sets（training_sets）。只追加、永不覆寫。
 *
 * 網頁的 POST /api/training-sets 是「整天覆蓋」（先 insert 新的再刪舊的），POST /api/training-logs 是整天 upsert；
 * 兩支都不能給 AI 用（只報一組就會把整天蓋掉）。這裡自己寫、只 insert：
 *   - training_logs：當天沒有才建立；已有 → 回現值、不改（type 不同也不改，回報既有 type）。
 *   - training_sets：每組一列；沒帶 set_number → 接在當天該動作最大組號之後；
 *     帶了 set_number 且當天同動作已有同組號 → conflict，整批都不寫（避免半套），回報既有值。
 *   - 同一天分多次呼叫照樣追加；絕不刪、不改既有組。
 */
import { z } from 'zod'
import { trainingLogSchema, trainingSetsSchema } from '@/lib/schemas/api'
import { withAudit, type WrittenRow } from '../audit'
import { resolveDate, spokenDate } from '../dates'
import { resolveExerciseName, muscleGroupForCustom } from '../libraries'
import { fail, type ToolContext, type ToolDef } from '../types'
import { planDayOf, alternatePlanDayFor, labelToTrainingType } from '@/lib/training-split'
import { findSameExercise, normalizeExerciseName } from '@/lib/exercise-synonyms'
import { DATE_PROP, REQUEST_ID_PROP, requestIdSchema, parseArgs, cleanText, fmt } from './common'

export const TRAINING_TYPES = ['push', 'pull', 'legs', 'full_body', 'upper_body', 'cardio', 'rest', 'chest', 'shoulder', 'arms'] as const
type TrainingType = (typeof TRAINING_TYPES)[number]

export const TYPE_ZH: Record<TrainingType, string> = {
  push: '推', pull: '拉', legs: '腿', full_body: '全身', upper_body: '上半身',
  cardio: '有氧', rest: '休息', chest: '胸', shoulder: '肩', arms: '手臂',
}
const typeDay = (t: string) => (t === 'rest' ? '休息日' : t === 'cardio' ? '有氧日' : `${TYPE_ZH[t as TrainingType] ?? t}日`)

const TYPE_PROP = {
  type: 'string',
  enum: TRAINING_TYPES,
  description: '訓練類型：push 推、pull 拉、legs 腿、full_body 全身、upper_body 上半身、cardio 有氧、rest 休息、chest 胸、shoulder 肩、arms 手臂',
}

const NOTE_MAX = 200

type SessionRow = { id: string; training_type: string; duration: number | null; rpe: number | null; note: string | null }

async function readSession(ctx: ToolContext, date: string): Promise<SessionRow | null | 'error'> {
  const { data, error } = await ctx.db
    .from('training_logs')
    .select('id, training_type, duration, rpe, note')
    .eq('client_id', ctx.caller.clientId)
    .eq('date', date)
    .maybeSingle()
  if (error) return 'error'
  return (data as SessionRow | null) ?? null
}

const sessionView = (s: SessionRow) => ({ training_type: s.training_type, duration_min: s.duration, rpe: s.rpe, note: s.note })

/** insert 一筆 training_logs；撞 UNIQUE(client_id,date)（同時有別的寫入）→ 重讀回既有那筆 */
async function insertSession(
  ctx: ToolContext, date: string, fields: { training_type: TrainingType; duration?: number | null; rpe?: number | null; note?: string | null },
): Promise<{ created: true; row: SessionRow } | { created: false; row: SessionRow } | null> {
  const rest = fields.training_type === 'rest'
  const record = {
    client_id: ctx.caller.clientId,
    date,
    training_type: fields.training_type,
    duration: rest ? null : fields.duration ?? null,
    rpe: rest ? null : fields.rpe ?? null,
    note: fields.note ?? null,
  }
  const { data, error } = await ctx.db.from('training_logs').insert(record).select('id, training_type, duration, rpe, note').single()
  if (!error && data) return { created: true, row: data as SessionRow }
  const again = await readSession(ctx, date)
  if (again && again !== 'error') return { created: false, row: again }
  return null
}

// ─────────────────────────── log_training_session ───────────────────────────

const sessionSchema = trainingLogSchema.omit({ clientId: true, date: true, sets: true, duration: true, note: true }).extend({
  date: z.string().optional(),
  duration_min: z.number().positive('訓練時長必須大於 0').max(600).optional().nullable(),
  note: z.string().max(NOTE_MAX).optional().nullable(),
  request_id: requestIdSchema,
})

export const logTrainingSessionTool: ToolDef = {
  name: 'log_training_session',
  title: '記今天的訓練（類型）',
  kind: 'write',
  description:
    '建立當天的訓練紀錄：訓練類型、時長（分鐘）、整體 RPE（1–10 主觀強度）、備註（主觀感受）。' +
    '一天只有一筆、只新增：那天已經有紀錄就不會覆寫，會回報現有內容（之後的組數照樣可以用 log_sets 掛上去）。' +
    '只是要記組數的話，直接用 log_sets 帶 training_type 就好，不必先呼叫這個。',
  inputSchema: {
    type: 'object',
    properties: {
      date: DATE_PROP,
      training_type: TYPE_PROP,
      duration_min: { type: 'number', exclusiveMinimum: 0, maximum: 600, description: '選填。訓練時長（分鐘）' },
      rpe: { type: 'number', minimum: 1, maximum: 10, description: '選填。整體 RPE（1–10，10＝完全力竭）' },
      note: { type: 'string', maxLength: NOTE_MAX, description: '選填。主觀感受／備註' },
      request_id: REQUEST_ID_PROP,
    },
    required: ['training_type'],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const p = parseArgs(sessionSchema, args)
    if (!p.ok) return p.outcome
    const { training_type, duration_min, rpe, request_id } = p.data
    const d = resolveDate(p.data.date, ctx.now)
    if ('error' in d) return fail(d.error)
    const date = d.date
    const when = spokenDate(date, ctx.now)
    const note = cleanText(p.data.note, NOTE_MAX)

    const existing = await readSession(ctx, date)
    if (existing === 'error') return fail('查詢訓練紀錄失敗，這次沒有寫入')
    if (existing) {
      const same = existing.training_type === training_type
      return {
        status: 'already_exists',
        message: `${when}已經記過${typeDay(existing.training_type)}${same ? '' : `（不是${typeDay(training_type)}）`}，沒有覆寫；之後的組數會掛在這一天。要改類型請到 V3 網頁。`,
        data: { date, current: sessionView(existing), attached: true },
      }
    }

    return withAudit(ctx, {
      tool: 'log_training_session',
      targetTables: ['training_logs'],
      requestId: request_id,
      input: { date, training_type, duration_min: duration_min ?? null, rpe: rpe ?? null, note },
    }, async () => {
      const r = await insertSession(ctx, date, { training_type, duration: duration_min, rpe, note })
      if (!r) return { ok: false, rows: [], outcome: fail('建立訓練紀錄失敗，這次沒有寫入') }
      if (!r.created) {
        return {
          ok: true,
          rows: [],
          outcome: { status: 'already_exists', message: `${when}已經記過${typeDay(r.row.training_type)}，沒有覆寫。`, data: { date, current: sessionView(r.row), attached: true } },
        }
      }
      const extra = [duration_min ? `${fmt(duration_min)} 分鐘` : '', rpe ? `RPE ${fmt(rpe)}` : ''].filter(Boolean).join('、')
      return {
        ok: true,
        rows: [{ table: 'training_logs', id: r.row.id }],
        outcome: { status: 'ok', message: `記好了：${when}${typeDay(training_type)}${extra ? `，${extra}` : ''}${note ? `（${note}）` : ''}。`, data: { date, session: sessionView(r.row) } },
      }
    })
  },
}

// ─────────────────────────── log_sets ───────────────────────────

// 範圍沿用網頁 POST /api/training-sets 的 schema（weight 0–9999、reps 0–999 整數、rpe 1–10、set_number 1–100）
const webSet = trainingSetsSchema.shape.sets.element.shape
const setSchema = z.object({
  exercise: z.string().trim().min(1).max(100),
  set_number: webSet.set_number.optional(),
  weight_kg: webSet.weight,
  reps: webSet.reps,
  rpe: webSet.rpe,
  note: z.string().max(NOTE_MAX).optional().nullable(),
  use_as_is: z.boolean().optional(),
})
const setsSchema = z.object({
  date: z.string().optional(),
  training_type: z.enum(TRAINING_TYPES).optional(),
  sets: z.array(setSchema).min(1).max(30),
  request_id: requestIdSchema,
})

type ExistingSet = { id: string; exercise_name: string; set_number: number; weight: number | null; reps: number | null; rpe: number | null; note: string | null }

type PlanDay = { dayOfWeek: number; label?: string | null; exercises?: Array<{ name?: string | null } | null> | null }

/** YYYY-MM-DD → 課表的星期（1=週一 … 7=週日） */
const planDowOf = (date: string) => { const d = new Date(`${date}T12:00:00Z`).getUTCDay(); return d === 0 ? 7 : d }

/**
 * 當天課表上的動作名稱（給同義詞改名用）。依序：當天排的那堂 → label 註明「也可以在這天練」的那堂 → 同訓練類型的其他堂。
 * 讀不到／沒課表 → []（只是不改名，不擋寫入）。
 */
async function planExerciseNames(ctx: ToolContext, date: string, trainingType: string | null): Promise<string[]> {
  const { data, error } = await ctx.db.from('clients').select('training_plan').eq('id', ctx.caller.clientId).maybeSingle()
  if (error || !data) return []
  const plan = (data as { training_plan?: { days?: PlanDay[] | null } | null }).training_plan
  const days = Array.isArray(plan?.days) ? plan!.days!.filter(d => d && typeof d.dayOfWeek === 'number') : []
  if (days.length === 0) return []
  const dow = planDowOf(date)
  const ordered: PlanDay[] = []
  const push = (d: PlanDay | null | undefined) => { if (d && !ordered.includes(d)) ordered.push(d) }
  push(planDayOf({ days }, dow))
  push(alternatePlanDayFor({ days }, dow))
  if (trainingType) for (const d of days) if (labelToTrainingType(d.label) === trainingType) push(d)
  const out: string[] = []
  for (const d of ordered) for (const ex of d.exercises ?? []) {
    const n = typeof ex?.name === 'string' ? ex.name.trim() : ''
    if (n && !out.includes(n)) out.push(n)
  }
  return out
}

/** 課表名稱的部位：動作庫對得到用動作庫的，否則從訓練量對照表推 */
function muscleGroupOfPlanName(name: string): string | null {
  const r = resolveExerciseName(name)
  return r.status === 'ok' ? r.exercise.muscle_group : muscleGroupForCustom(name)
}

export const logSetsTool: ToolDef = {
  name: 'log_sets',
  title: '記訓練組數',
  kind: 'write',
  description:
    '記錄重訓的組數（每組：動作、重量公斤、次數，可加 RPE 與備註）。只追加，不會刪除或覆蓋已經記的組。' +
    '可以順便帶 training_type：那天還沒有訓練紀錄就自動建立（例如 chest＝胸日）；已經有就掛上去、不改。' +
    'exercise 用口語名稱即可（伺服器對到動作庫標準名；對不到回 needs_choice／not_found，不寫）。' +
    '名稱若是當天課表某動作的同義詞（例：器械側飛鳥＝課表的器械側平舉），會存成課表上的名稱，回傳的 data.renamed 會列出改了哪些；use_as_is 的組照原名存、不改。' +
    'set_number 選填：使用者有說「第幾組」才帶（例如只報第 2、3 組）；沒帶就自動接在那天該動作最後一組之後。' +
    '帶的組號那天已經記過 → 回 conflict，整批都不寫。缺重量或次數 → 回 needs_fields，不寫。' +
    '徒手動作（引體、伏地挺身等）重量請明確帶 0。主觀感受（例如「有點力竭」）放在該組的 note。' +
    '例：「今天練胸，平胸推 80 公斤，第二組 10 下、第三組 8 下有點力竭」→ training_type: chest、' +
    'sets: [{exercise:"平胸推", set_number:2, weight_kg:80, reps:10}, {exercise:"平胸推", set_number:3, weight_kg:80, reps:8, note:"有點力竭"}]。',
  inputSchema: {
    type: 'object',
    properties: {
      date: DATE_PROP,
      training_type: { ...TYPE_PROP, description: `選填。${TYPE_PROP.description}。那天還沒有訓練紀錄時用它建立；已有就不改` },
      sets: {
        type: 'array',
        minItems: 1,
        maxItems: 30,
        description: '要記的組，依做的順序',
        items: {
          type: 'object',
          properties: {
            exercise: { type: 'string', minLength: 1, maxLength: 100, description: '動作名稱（口語即可，例如「平胸推」）' },
            set_number: { type: 'integer', minimum: 1, maximum: 100, description: '選填。使用者說的「第幾組」；沒說就不要帶' },
            weight_kg: { type: 'number', minimum: 0, maximum: 9999, description: '重量（公斤）。徒手＝0（要明確帶 0）' },
            reps: { type: 'integer', minimum: 0, maximum: 999, description: '次數' },
            rpe: { type: 'number', minimum: 1, maximum: 10, description: '選填。這組的 RPE（1–10）' },
            note: { type: 'string', maxLength: NOTE_MAX, description: '選填。這組的主觀感受，例如「有點力竭」' },
            use_as_is: { type: 'boolean', description: '選填。動作庫對不到、且使用者確認要用這個名字記時才設 true' },
          },
          required: ['exercise', 'weight_kg', 'reps'],
          additionalProperties: false,
        },
      },
      request_id: REQUEST_ID_PROP,
    },
    required: ['sets'],
    additionalProperties: false,
  },
  async run(args, ctx) {
    // 先抓「缺重量／次數」：這是要問使用者的，不是參數錯誤
    const rawSets = Array.isArray((args as { sets?: unknown })?.sets) ? ((args as { sets: unknown[] }).sets) : null
    if (rawSets) {
      const missing = rawSets.flatMap((s, i) => {
        const o = (s ?? {}) as Record<string, unknown>
        const miss = [o.weight_kg == null ? 'weight_kg' : null, o.reps == null ? 'reps' : null].filter(Boolean) as string[]
        return miss.length ? [{ index: i, exercise: typeof o.exercise === 'string' ? o.exercise : null, set_number: typeof o.set_number === 'number' ? o.set_number : null, missing: miss }] : []
      })
      if (missing.length > 0) {
        const say = missing.map(m => `${m.exercise ?? '這個動作'}${m.set_number ? `第 ${m.set_number} 組` : ''}缺${m.missing.map(x => (x === 'weight_kg' ? '重量' : '次數')).join('和')}`)
        return { status: 'needs_fields', message: `還沒記：${say.join('；')}。幾公斤、幾下？（徒手請說 0 公斤）`, data: { missing } }
      }
    }

    const p = parseArgs(setsSchema, args)
    if (!p.ok) return p.outcome
    const { training_type, sets, request_id } = p.data
    const d = resolveDate(p.data.date, ctx.now)
    if ('error' in d) return fail(d.error)
    const date = d.date
    const when = spokenDate(date, ctx.now)
    const clientId = ctx.caller.clientId

    // 1) 動作對名稱（有任何一個對不到就整批不寫）
    // 名稱是當天課表某動作的同義詞（lib/exercise-synonyms.ts）→ 存成課表上的名稱，記組畫面才對得上、不會把課表那個當成沒做。
    // use_as_is（使用者確認要用這個名字記）→ 照原名存，不改。
    const planNames = sets.some(s => !s.use_as_is) ? await planExerciseNames(ctx, date, training_type ?? null) : []
    const names = new Map<string, { name: string; muscle_group: string | null }>()
    const renamed: { from: string; to: string }[] = []
    const noteRename = (from: string, to: string) => {
      if (normalizeExerciseName(from) !== normalizeExerciseName(to) && !renamed.some(x => x.from === from)) renamed.push({ from, to })
    }
    const choice: unknown[] = []
    const notFound: unknown[] = []
    for (const s of sets) {
      const key = `${s.exercise}|${s.use_as_is ? 1 : 0}`
      if (names.has(key)) continue
      const planHit = s.use_as_is ? null : findSameExercise(s.exercise, planNames)
      if (planHit) {
        names.set(key, { name: planHit, muscle_group: muscleGroupOfPlanName(planHit) })
        noteRename(s.exercise, planHit)
        continue
      }
      const r = resolveExerciseName(s.exercise)
      if (r.status === 'ok') {
        const viaPlan = s.use_as_is ? null : findSameExercise(r.exercise.name_zh, planNames)
        if (viaPlan && viaPlan !== r.exercise.name_zh) {
          names.set(key, { name: viaPlan, muscle_group: r.exercise.muscle_group })
          noteRename(s.exercise, viaPlan)
        } else names.set(key, { name: r.exercise.name_zh, muscle_group: r.exercise.muscle_group })
      } else if (s.use_as_is) {
        const name = cleanText(s.exercise, 100)
        if (!name) return fail('動作名稱無效')
        names.set(key, { name, muscle_group: muscleGroupForCustom(name) })
      } else if (r.status === 'needs_choice') choice.push({ exercise: s.exercise, candidates: r.candidates })
      else notFound.push({ exercise: s.exercise, muscle_hint: r.muscle_hint })
    }
    if (choice.length || notFound.length) {
      const msg = [
        ...choice.map(c => { const x = c as { exercise: string; candidates: { name_zh: string }[] }; return `「${x.exercise}」是${x.candidates.map(k => k.name_zh).join('、')}的哪一個？` }),
        ...notFound.map(c => `動作庫找不到「${(c as { exercise: string }).exercise}」，要換個說法，還是就用這個名字記？`),
      ]
      return { status: choice.length ? 'needs_choice' : 'not_found', message: `這次沒有寫入：${msg.join(' ')}`, data: { needs_choice: choice, not_found: notFound } }
    }

    // 2) 讀當天既有組數，算組號、找衝突
    const { data: existingRows, error: exErr } = await ctx.db
      .from('training_sets')
      .select('id, exercise_name, set_number, weight, reps, rpe, note')
      .eq('client_id', clientId)
      .eq('date', date)
    if (exErr) return fail('查詢當天組數失敗，這次沒有寫入')
    const existing = (existingRows ?? []) as ExistingSet[]

    const planned = sets.map(s => {
      const ex = names.get(`${s.exercise}|${s.use_as_is ? 1 : 0}`)!
      return { ...s, exercise_name: ex.name, muscle_group: ex.muscle_group, note: cleanText(s.note, NOTE_MAX) }
    })
    const used = new Map<string, Set<number>>()
    const usedOf = (n: string) => { let u = used.get(n); if (!u) { u = new Set(existing.filter(e => e.exercise_name === n).map(e => Number(e.set_number))); used.set(n, u) } return u }
    const conflicts: unknown[] = []
    const dupInBatch = new Map<string, Set<number>>()
    for (const s of planned) {
      if (s.set_number == null) continue
      const hit = existing.find(e => e.exercise_name === s.exercise_name && Number(e.set_number) === s.set_number)
      const batch = dupInBatch.get(s.exercise_name) ?? new Set<number>()
      if (hit) conflicts.push({ exercise: s.exercise_name, set_number: s.set_number, existing: { weight_kg: hit.weight, reps: hit.reps, rpe: hit.rpe, note: hit.note } })
      else if (batch.has(s.set_number)) conflicts.push({ exercise: s.exercise_name, set_number: s.set_number, existing: null, reason: '同一次呼叫裡重複的組號' })
      batch.add(s.set_number)
      dupInBatch.set(s.exercise_name, batch)
    }
    if (conflicts.length > 0) {
      const say = conflicts.map(c => {
        const x = c as { exercise: string; set_number: number; existing: { weight_kg: number | null; reps: number | null } | null }
        return x.existing ? `${x.exercise}第 ${x.set_number} 組已經記過（${fmt(Number(x.existing.weight_kg ?? 0))}kg × ${x.existing.reps ?? '?'} 下）` : `${x.exercise}第 ${x.set_number} 組重複了`
      })
      return { status: 'conflict', message: `這次整批都沒有寫入：${say.join('；')}。要改請到 V3 網頁；要再加一組就不要指定組號。`, data: { conflicts } }
    }
    for (const s of planned) if (s.set_number != null) usedOf(s.exercise_name).add(s.set_number)
    const withNumbers = planned.map(s => {
      if (s.set_number != null) return { ...s, set_number: s.set_number }
      const u = usedOf(s.exercise_name)
      const n = (u.size ? Math.max(...u) : 0) + 1
      u.add(n)
      return { ...s, set_number: n }
    })
    if (withNumbers.some(s => s.set_number > 100)) return fail('組號超過 100，這次沒有寫入')

    // 3) 當天的訓練紀錄
    const session = await readSession(ctx, date)
    if (session === 'error') return fail('查詢訓練紀錄失敗，這次沒有寫入')

    return withAudit(ctx, {
      tool: 'log_sets',
      targetTables: session || !training_type ? ['training_sets'] : ['training_logs', 'training_sets'],
      requestId: request_id,
      input: { date, training_type: training_type ?? null, sets: withNumbers.map(s => ({ exercise: s.exercise_name, set_number: s.set_number, weight_kg: s.weight_kg, reps: s.reps, rpe: s.rpe ?? null, note: s.note })) },
    }, async () => {
      const rows: WrittenRow[] = []
      let sessionNote = ''
      let sessionInfo: Record<string, unknown> = { status: 'missing' }
      let dayType: string | null = null
      if (session) {
        dayType = session.training_type
        sessionInfo = { status: 'existing', ...sessionView(session) }
        if (training_type && training_type !== session.training_type) sessionNote = `（${when}原本記的是${typeDay(session.training_type)}，沒有改。）`
      } else if (training_type) {
        const r = await insertSession(ctx, date, { training_type })
        if (!r) return { ok: false, rows, outcome: fail('建立當天訓練紀錄失敗，組數也沒有寫入') }
        if (r.created) rows.push({ table: 'training_logs', id: r.row.id })
        dayType = r.row.training_type
        sessionInfo = { status: r.created ? 'created' : 'existing', ...sessionView(r.row) }
        if (!r.created && r.row.training_type !== training_type) sessionNote = `（${when}原本記的是${typeDay(r.row.training_type)}，沒有改。）`
      } else {
        sessionNote = `${when}還沒記訓練類型，要補的話告訴我是推、拉、腿還是哪一種。`
      }

      // 動作順序：跟網頁一樣用 created_at 逐列 +1ms（新的一批一定排在既有組之後）
      const baseMs = Date.now()
      const insertRows = withNumbers.map((s, i) => ({
        created_at: new Date(baseMs + i).toISOString(),
        client_id: clientId,
        date,
        exercise_name: s.exercise_name,
        muscle_group: s.muscle_group,
        set_number: s.set_number,
        weight: s.weight_kg,
        reps: s.reps,
        rpe: s.rpe ?? null,
        is_main_lift: false,
        note: s.note,
      }))
      const { data: inserted, error } = await ctx.db.from('training_sets').insert(insertRows).select('id')
      if (error || !inserted) {
        const residue = rows.length ? '（當天訓練紀錄已建立，組數沒寫進去）' : ''
        return { ok: false, rows, outcome: fail(`寫入組數失敗，這次組數沒有寫入${residue}`) }
      }
      for (const r of inserted as { id: string }[]) rows.push({ table: 'training_sets', id: r.id })

      const head = dayType ? `${when}${typeDay(dayType)}，` : `${when}`
      const renameNote = renamed.length > 0
        ? `（照課表的名稱記：${renamed.map(x => `「${x.from}」記成「${x.to}」`).join('、')}。）`
        : ''
      return {
        ok: true,
        rows,
        outcome: {
          status: 'ok',
          message: `記好了：${head}${spokenSets(withNumbers)}。${renameNote}${sessionNote}`,
          data: {
            date,
            session: sessionInfo,
            ...(renamed.length > 0 ? { renamed } : {}),
            sets: withNumbers.map(s => ({ exercise: s.exercise_name, muscle_group: s.muscle_group, set_number: s.set_number, weight_kg: s.weight_kg, reps: s.reps, rpe: s.rpe ?? null, note: s.note })),
          },
        },
      }
    })
  },
}

/** 「槓鈴臥推 80kg 第 2 組 10 下、第 3 組 8 下（有點力竭）；深蹲 …」重量沒變就不重念 */
function spokenSets(sets: { exercise_name: string; set_number: number; weight_kg?: number | null; reps?: number | null; rpe?: number | null; note: string | null }[]): string {
  const groups: { name: string; items: typeof sets }[] = []
  for (const s of sets) {
    const last = groups[groups.length - 1]
    if (last && last.name === s.exercise_name) last.items.push(s)
    else groups.push({ name: s.exercise_name, items: [s] })
  }
  return groups.map(g => {
    let prevW: number | null | undefined
    const parts = g.items.map(s => {
      const w = s.weight_kg ?? 0
      const wStr = w !== prevW ? `${w === 0 ? '徒手' : `${fmt(w)}kg`} ` : ''
      prevW = w
      return `${wStr}第 ${s.set_number} 組 ${s.reps} 下${s.rpe ? ` RPE ${fmt(s.rpe)}` : ''}${s.note ? `（${s.note}）` : ''}`
    })
    return `${g.name} ${parts.join('、')}`
  }).join('；')
}
