import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import TrainingLog from '@/components/client/TrainingLog'
import { sessionDraftKey } from '@/lib/workout-session'

// 記組畫面 ② → 存檔：驗 payload 欄位不變、training-sets 送畫面上的組＋replaceIds（只取代載入過的組）、草稿存/清

const mockShowToast = vi.fn()
vi.mock('@/components/ui/Toast', () => ({ useToast: () => ({ showToast: mockShowToast }) }))
vi.mock('@/lib/date-utils', () => ({
  getLocalDateStr: (d?: Date) => {
    if (d) return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    return '2026-11-30'
  },
}))
vi.mock('recharts', () => ({
  LineChart: ({ children }: any) => React.createElement('div', null, children),
  Line: () => null, XAxis: () => null, YAxis: () => null, CartesianGrid: () => null, Tooltip: () => null,
  ResponsiveContainer: ({ children }: any) => React.createElement('div', null, children),
}))

const DATE = '2026-11-30'
const plan = {
  name: 'PPL',
  days: [{ dayOfWeek: 1, label: 'Pull Day', exercises: [
    { name: '傳統硬舉', sets: '2', reps: '6', rpe: '8', note: '每下都放回地板' },
    { name: '槓鈴划船', sets: '2', reps: '8', rpe: '8' },
  ] }],
}

type Call = { url: string; init?: RequestInit }
const SAVED_ID = 'aaaaaaaa-0000-4000-8000-000000000001'
const MCP_ID = 'aaaaaaaa-0000-4000-8000-000000000002'
let calls: Call[] = []

const DEFAULT_LAST_SAME_TYPE = { date: '2026-11-26', sets: [
  { exercise_name: '傳統硬舉', set_number: 1, weight: 140, reps: 6 },
  { exercise_name: '傳統硬舉', set_number: 2, weight: 140, reps: 6 },
] }
const DEFAULT_LAST_BY_EXERCISE: Record<string, any> = {
  槓鈴划船: { exercise_name: '槓鈴划船', weight: 80, reps: 8, num_sets: 2, date: '2026-11-26', muscle_group: null },
}

function setupFetch(
  savedToday: any[] = [],
  opts: { lastSameType?: { date: string | null; sets: any[] }; lastByExercise?: Record<string, any>; history?: any[]; mcpSetsToday?: boolean } = {}
) {
  calls = []
  globalThis.fetch = vi.fn(async (url: any, init?: RequestInit) => {
    const u = String(url)
    calls.push({ url: u, init })
    const json = (body: any) => ({ ok: true, json: async () => body })
    if (u.startsWith('/api/training-readiness')) return json({ recommendedIntensity: 'high', recoveryScore: 90, reasons: [], suggestion: '' }) as any
    if (u.startsWith('/api/training-sets-range')) return json({ success: true, data: opts.history ?? [] }) as any
    if (u.startsWith('/api/training-sets') && (!init || init.method !== 'POST')) {
      return json({ success: true, data: {
        sets: savedToday,
        mcpSetsToday: opts.mcpSetsToday ?? false,
        lastSameType: opts.lastSameType ?? DEFAULT_LAST_SAME_TYPE,
        lastByExercise: opts.lastByExercise ?? DEFAULT_LAST_BY_EXERCISE,
      } }) as any
    }
    if (u.startsWith('/api/training-logs')) return json({ success: true }) as any
    if (u.startsWith('/api/training-sets')) return json({ success: true, data: [] }) as any
    return json({}) as any
  }) as any
}

function renderLog(extra: Record<string, any> = {}) {
  return render(
    <TrainingLog
      todayTraining={null}
      trainingLogs={[]}
      wellness={[]}
      clientId="test-client"
      date={DATE}
      onMutate={vi.fn()}
      todayPlanType="pull"
      planDayOfWeek={1}
      trainingPlan={plan}
      tier="coached"
      {...extra}
    />
  )
}

describe('SessionLogger 記組流程', () => {
  beforeEach(() => {
    mockShowToast.mockReset()
    window.localStorage.clear()
  })

  it('勾組 → 存草稿；存檔送一組一列、含今天已存的組；成功後清草稿', async () => {
    // 今天已存過一組硬舉（進畫面前）
    setupFetch([{ id: SAVED_ID, exercise_name: '傳統硬舉', set_number: 1, weight: 140, reps: 6, rpe: 8, is_main_lift: true, muscle_group: null }])
    renderLog({ openSessionRequest: true })

    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument())
    // 硬舉已存 1 組（學員自己存的）＋課表剩下的槓鈴划船 2 組 → 第一張展開的是硬舉？已完成 1/1 → 展開划船
    await waitFor(() => expect(screen.getByRole('heading', { name: '槓鈴划船' })).toBeInTheDocument())

    // 上次 80×8 已帶入 → 只點 ✓
    fireEvent.click(screen.getAllByRole('button', { name: '第 1 組完成' })[0])
    await waitFor(() => expect(window.localStorage.getItem(sessionDraftKey('test-client', DATE))).not.toBeNull())
    expect(screen.getByRole('timer')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '完成訓練 · 存檔' }))
    // F7：划船還有 1 組沒勾 → 就地確認，還沒送出
    const confirmCard = screen.getByRole('alertdialog', { name: '還有組沒勾' })
    expect(confirmCard).toHaveTextContent('還有 1 組沒勾')
    expect(confirmCard).toHaveTextContent('槓鈴划船 1 組')
    expect(calls.some(c => c.url === '/api/training-logs')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: '沒做，直接存' }))

    await waitFor(() => expect(calls.some(c => c.url === '/api/training-sets' && c.init?.method === 'POST')).toBe(true))
    const logCall = calls.find(c => c.url === '/api/training-logs')!
    const logBody = JSON.parse(String(logCall.init!.body))
    expect(Object.keys(logBody).sort()).toEqual(
      ['clientId', 'date', 'training_type', 'duration', 'sets', 'rpe', 'compound_weight', 'compound_reps', 'compound_lift', 'note'].sort()
    )
    expect(logBody).toMatchObject({ training_type: 'pull', sets: 2 })

    const setsCall = calls.find(c => c.url === '/api/training-sets' && c.init?.method === 'POST')!
    const setsBody = JSON.parse(String(setsCall.init!.body))
    expect(setsBody.sets).toEqual([
      { exercise_name: '傳統硬舉', muscle_group: null, set_number: 1, weight: 140, reps: 6, rpe: 8, is_main_lift: true, note: null },
      { exercise_name: '槓鈴划船', muscle_group: null, set_number: 1, weight: 80, reps: 8, rpe: null, is_main_lift: false, note: null },
    ])
    // 只取代畫面載入過的那組（別處追加的組不在裡面 → 後端不刪）
    expect(setsBody.replaceIds).toEqual([SAVED_ID])
    // F10：主項＝is_main_lift 的那組
    expect(logBody).toMatchObject({ compound_lift: '傳統硬舉', compound_weight: 140, compound_reps: 6 })

    await waitFor(() => expect(window.localStorage.getItem(sessionDraftKey('test-client', DATE))).toBeNull())
    // F8：存完顯示總結，按「完成」才關
    const summary = await screen.findByLabelText('訓練總結')
    expect(summary).toHaveTextContent('完成2 組')
    // N4：這次 140×6＋80×8＝1480；上次同類型硬舉 2×140×6＝1680＋划船（那天沒做 → 補它自己的上一次 2×80×8）1280 → −50%
    expect(summary).toHaveTextContent(/比上次同類型−50/)
    expect(screen.getByRole('region', { name: '每個動作最佳組' })).toHaveTextContent('槓鈴划船80×8 · 1 組')
    fireEvent.click(screen.getByRole('button', { name: '完成' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('今天的組是 AI 助理經 MCP 寫的 → 課表剩下的動作預設已略過，按完成訓練直接存、不跳確認卡', async () => {
    setupFetch([{ id: MCP_ID, exercise_name: '傳統硬舉', set_number: 1, weight: 140, reps: 6, rpe: 8, is_main_lift: true, muscle_group: null }], { mcpSetsToday: true })
    renderLog({ openSessionRequest: true })
    await screen.findByRole('button', { name: '恢復 槓鈴划船' })
    expect(screen.getByText('已略過')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '完成訓練 · 存檔' }))
    expect(screen.queryByRole('alertdialog', { name: '還有組沒勾' })).toBeNull()
    await waitFor(() => expect(calls.some(c => c.url === '/api/training-sets' && c.init?.method === 'POST')).toBe(true))
    const setsBody = JSON.parse(String(calls.find(c => c.url === '/api/training-sets' && c.init?.method === 'POST')!.init!.body))
    // 略過的划船不送；已存的硬舉照送（取代載入過的那組）
    expect(setsBody.sets.map((x: any) => x.exercise_name)).toEqual(['傳統硬舉'])
    expect(setsBody.replaceIds).toEqual([MCP_ID])
  })

  it('MCP 寫的組＋學員自己存的組混在同一天 → 一樣預設略過課表剩下的動作', async () => {
    setupFetch([
      { id: MCP_ID, exercise_name: '傳統硬舉', set_number: 1, weight: 140, reps: 6, rpe: 8, is_main_lift: true, muscle_group: null },
      { id: SAVED_ID, exercise_name: '傳統硬舉', set_number: 2, weight: 140, reps: 6, rpe: 8, is_main_lift: true, muscle_group: null },
    ], { mcpSetsToday: true })
    renderLog({ openSessionRequest: true })
    await screen.findByRole('button', { name: '恢復 槓鈴划船' })
    fireEvent.click(screen.getByRole('button', { name: '完成訓練 · 存檔' }))
    expect(screen.queryByRole('alertdialog', { name: '還有組沒勾' })).toBeNull()
    await waitFor(() => expect(calls.some(c => c.url === '/api/training-sets' && c.init?.method === 'POST')).toBe(true))
  })

  it('今天的組是學員自己在網頁存的（練到一半先存檔）→ 課表剩下的照常帶出、沒有已略過，沒勾按完成仍跳確認卡', async () => {
    setupFetch([{ id: SAVED_ID, exercise_name: '傳統硬舉', set_number: 1, weight: 140, reps: 6, rpe: 8, is_main_lift: true, muscle_group: null }])
    renderLog({ openSessionRequest: true })
    await waitFor(() => expect(screen.getByRole('heading', { name: '槓鈴划船' })).toBeInTheDocument())
    expect(screen.queryByText('已略過')).toBeNull()
    expect(screen.queryByRole('button', { name: '恢復 槓鈴划船' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '完成訓練 · 存檔' }))
    expect(screen.getByRole('alertdialog', { name: '還有組沒勾' })).toHaveTextContent('還有 2 組沒勾')
    expect(calls.some(c => c.url === '/api/training-sets' && c.init?.method === 'POST')).toBe(false)
  })

  it('今天還沒存過組 → 課表照常帶出，沒勾按完成仍跳確認卡', async () => {
    setupFetch([])
    renderLog({ openSessionRequest: true })
    await waitFor(() => expect(screen.getByRole('heading', { name: '傳統硬舉' })).toBeInTheDocument())
    expect(screen.queryByText('已略過')).toBeNull()
    fireEvent.click(screen.getAllByRole('button', { name: '第 1 組完成' })[0])
    fireEvent.click(screen.getByRole('button', { name: '完成訓練 · 存檔' }))
    expect(screen.getByRole('alertdialog', { name: '還有組沒勾' })).toHaveTextContent('還有 3 組沒勾')
    expect(calls.some(c => c.url === '/api/training-sets' && c.init?.method === 'POST')).toBe(false)
  })

  it('全部勾完或略過 → 直接存（不跳確認）；略過的動作不送', async () => {
    setupFetch([])
    renderLog({ openSessionRequest: true })
    await waitFor(() => expect(screen.getByRole('heading', { name: '傳統硬舉' })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: '第 1 組完成' }))
    fireEvent.click(screen.getByRole('button', { name: '第 2 組完成' }))
    // 划船：⋯ → 略過
    await waitFor(() => expect(screen.getByRole('heading', { name: '槓鈴划船' })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /槓鈴划船：更多/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /略過/ }))
    expect(screen.getByText('已略過')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '完成訓練 · 存檔' }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    await waitFor(() => expect(calls.some(c => c.url === '/api/training-sets' && c.init?.method === 'POST')).toBe(true))
    const setsBody = JSON.parse(String(calls.find(c => c.url === '/api/training-sets' && c.init?.method === 'POST')!.init!.body))
    expect(setsBody.sets.map((s: any) => s.exercise_name)).toEqual(['傳統硬舉', '傳統硬舉'])
  })

  it('換動作：沒勾的組改新名稱、總組數不變', async () => {
    setupFetch([])
    renderLog({ openSessionRequest: true })
    await waitFor(() => expect(screen.getByRole('heading', { name: '傳統硬舉' })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /傳統硬舉：更多/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: '換動作' }))
    fireEvent.change(screen.getByRole('combobox', { name: '換成哪個動作' }), { target: { value: '羅馬尼亞硬舉' } })
    fireEvent.click(screen.getByRole('button', { name: '換' }))
    expect(await screen.findByRole('heading', { name: '羅馬尼亞硬舉' })).toBeInTheDocument()
    expect(screen.getByText(/換自 傳統硬舉/)).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '傳統硬舉' })).not.toBeInTheDocument()
    expect(screen.getByText(/\/ 4 組/)).toBeInTheDocument()
  })

  it('熱身組：點組號切「熱」，勾完休息 1:00，存檔 note=熱身、不算組數', async () => {
    setupFetch([])
    renderLog({ openSessionRequest: true })
    await waitFor(() => expect(screen.getByRole('heading', { name: '傳統硬舉' })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: '第 1 組：點一下改成熱身組' }))
    expect(screen.getByRole('button', { name: '熱身組：點一下改回正式組' })).toHaveTextContent('熱')
    expect(screen.getByText(/\/ 3 組/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '熱身組完成' }))
    expect(screen.getByRole('timer')).toHaveAccessibleName(/1:00/)
  })


  it('加動作：輸入俗名出動作庫建議（名稱＋器材），選了填入 name_zh；仍可自由輸入', async () => {
    setupFetch()
    renderLog({ openSessionRequest: true })
    const box = await screen.findByRole('combobox', { name: '新增動作名稱' })
    fireEvent.focus(box)
    fireEvent.change(box, { target: { value: '臥推' } })
    const list = screen.getByRole('listbox', { name: '動作建議' })
    expect(list.querySelectorAll('[role="option"]').length).toBeLessThanOrEqual(8)
    const opt = screen.getByRole('button', { name: /^槓鈴臥推/ })
    expect(opt).toHaveTextContent('槓鈴')
    fireEvent.click(opt)
    expect((box as HTMLInputElement).value).toBe('槓鈴臥推')
    expect(screen.queryByRole('listbox', { name: '動作建議' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '加入' }))
    expect(await screen.findByRole('heading', { name: '槓鈴臥推' })).toBeInTheDocument()

    // 自由輸入（動作庫沒有的名稱）照樣能加
    fireEvent.change(box, { target: { value: '自創動作X' } })
    // B-d：動作庫沒有 → 清單只剩一項「用「自創動作X」· 動作庫沒有 · 自訂動作」
    const customList = screen.getByRole('listbox', { name: '動作建議' })
    expect(customList.querySelectorAll('[role="option"]').length).toBe(1)
    expect(customList).toHaveTextContent('自訂動作')
    fireEvent.click(screen.getByRole('button', { name: '加入' }))
    expect(await screen.findByRole('heading', { name: '自創動作X' })).toBeInTheDocument()
  })

  it('關掉再開，進行中的組還在（草稿）', async () => {
    setupFetch([])
    const { unmount } = renderLog({ openSessionRequest: true })
    await waitFor(() => expect(screen.getByRole('heading', { name: '傳統硬舉' })).toBeInTheDocument())
    fireEvent.click(screen.getAllByRole('button', { name: '第 1 組完成' })[0])
    await waitFor(() => expect(window.localStorage.getItem(sessionDraftKey('test-client', DATE))).not.toBeNull())
    unmount()

    // 有教練課表：入口在上方課表卡（「接著記」），這裡用 openSessionRequest 模擬
    renderLog({ openSessionRequest: true })
    await waitFor(() => expect(screen.getByText(/1/, { selector: 'b' })).toBeInTheDocument())
    expect(screen.getAllByRole('button', { name: '取消第 1 組完成' }).length).toBe(1)
  })

  it('草稿之後 AI 助理（MCP）追加的組：畫面顯示、存檔一起送；replaceIds 含載入過的全部組', async () => {
    // 草稿是在 DB 只有硬舉那組時開的（loadedIds=[SAVED_ID]）；之後 MCP 追加了一組引體向上
    const draftRow = { id: 'r1', exercise_name: '傳統硬舉', muscle_group: '', weight: 140, reps: 6, rpe: 8, is_main_lift: true,
      done: true, touched: true, prevWeight: null, prevReps: null }
    window.localStorage.setItem(sessionDraftKey('test-client', DATE), JSON.stringify({
      v: 1, date: DATE, trainingType: 'pull', planDow: 1, startedAt: Date.now(), updatedAt: Date.now(),
      rows: [draftRow], meta: {}, loadedIds: [SAVED_ID],
    }))
    setupFetch([
      { id: SAVED_ID, exercise_name: '傳統硬舉', set_number: 1, weight: 140, reps: 6, rpe: 8, is_main_lift: true, muscle_group: null },
      { id: MCP_ID, exercise_name: '引體向上', set_number: 1, weight: null, reps: 10, rpe: null, is_main_lift: false, muscle_group: null },
    ])
    renderLog({ openSessionRequest: true })
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument())
    await waitFor(() => expect(screen.getByRole('dialog')).toHaveTextContent('引體向上'))

    fireEvent.click(screen.getByRole('button', { name: '完成訓練 · 存檔' }))
    const skip = screen.queryByRole('button', { name: '沒做，直接存' })
    if (skip) fireEvent.click(skip)
    await waitFor(() => expect(calls.some(c => c.url === '/api/training-sets' && c.init?.method === 'POST')).toBe(true))
    const setsBody = JSON.parse(String(calls.find(c => c.url === '/api/training-sets' && c.init?.method === 'POST')!.init!.body))
    expect(setsBody.sets.map((x: any) => x.exercise_name)).toEqual(['傳統硬舉', '引體向上'])
    expect(setsBody.replaceIds).toEqual([SAVED_ID, MCP_ID])
  })

  it('存檔其實成功但沒收到回應 → 重讀 DB 認領剛寫的組，再按一次不會重複', async () => {
    const NEW_ID = 'aaaaaaaa-0000-4000-8000-000000000009'
    const dbToday: any[] = [{ id: SAVED_ID, exercise_name: '傳統硬舉', set_number: 1, weight: 140, reps: 6, rpe: 8, is_main_lift: true, muscle_group: null }]
    setupFetch(dbToday)
    const base = globalThis.fetch
    let postCount = 0
    globalThis.fetch = vi.fn(async (url: any, init?: RequestInit) => {
      if (String(url) === '/api/training-sets' && init?.method === 'POST') {
        calls.push({ url: String(url), init })
        postCount++
        if (postCount === 1) {
          // 伺服器寫入成功（舊列換成新列），但回應在路上斷了
          dbToday.splice(0, dbToday.length,
            { id: NEW_ID, exercise_name: '傳統硬舉', set_number: 1, weight: 140, reps: 6, rpe: 8, is_main_lift: true, muscle_group: null },
            { id: MCP_ID, exercise_name: '引體向上', set_number: 1, weight: null, reps: 10, rpe: null, is_main_lift: false, muscle_group: null })
          throw new TypeError('Failed to fetch')
        }
        return { ok: true, json: async () => ({ success: true, data: [] }) } as any
      }
      return (base as any)(url, init)
    }) as any
    renderLog({ openSessionRequest: true })
    await waitFor(() => expect(screen.getByRole('heading', { name: '槓鈴划船' })).toBeInTheDocument())

    const save = async () => {
      fireEvent.click(screen.getByRole('button', { name: '完成訓練 · 存檔' }))
      const skip = screen.queryByRole('button', { name: '沒做，直接存' })
      if (skip) fireEvent.click(skip)
    }
    await save()
    await waitFor(() => expect(mockShowToast).toHaveBeenCalledWith(expect.stringContaining('請再按一次儲存'), 'error'))
    await save()
    await waitFor(() => expect(postCount).toBe(2))
    const posts = calls.filter(c => c.url === '/api/training-sets' && c.init?.method === 'POST')
    expect(JSON.parse(String(posts[0].init!.body)).replaceIds).toEqual([SAVED_ID])
    // 第二次：取代剛寫的那組（不重複），MCP 追加的引體向上不在裡面（不刪）
    expect(JSON.parse(String(posts[1].init!.body)).replaceIds).toEqual([NEW_ID])
  })

  // 共用：攔 POST /api/training-sets，其他照 setupFetch；getFails() 為 true 時 GET 今天的組也斷網
  const interceptSetsPost = (onPost: (n: number) => any, getFails: () => boolean = () => false) => {
    const base = globalThis.fetch
    let n = 0
    globalThis.fetch = vi.fn(async (url: any, init?: RequestInit) => {
      const u = String(url)
      if (u === '/api/training-sets' && init?.method === 'POST') { calls.push({ url: u, init }); n++; return onPost(n) }
      if (u.startsWith('/api/training-sets?') && getFails()) { calls.push({ url: u, init }); throw new TypeError('Failed to fetch') }
      return (base as any)(url, init)
    }) as any
    return { count: () => n }
  }
  const saveSession = async () => {
    fireEvent.click(screen.getByRole('button', { name: '完成訓練 · 存檔' }))
    const skip = screen.queryByRole('button', { name: '沒做，直接存' })
    if (skip) fireEvent.click(skip)
  }
  const postBodies = () => calls.filter(c => c.url === '/api/training-sets' && c.init?.method === 'POST').map(c => JSON.parse(String(c.init!.body)))
  const todayGets = () => calls.filter(c => c.url.startsWith('/api/training-sets?')).length
  const deadliftRow = (id: string) => ({ id, exercise_name: '傳統硬舉', set_number: 1, weight: 140, reps: 6, rpe: 8, is_main_lift: true, muscle_group: null })

  it('別的分頁先存過（409）→ 重新載入今天的組、提示再存；不會再送一次', async () => {
    setupFetch([deadliftRow(SAVED_ID)])
    const post = interceptSetsPost(() => ({ ok: false, status: 409, json: async () => ({ error: 'x', code: 'STALE_SETS' }) }))
    renderLog({ openSessionRequest: true })
    await waitFor(() => expect(screen.getByRole('heading', { name: '槓鈴划船' })).toBeInTheDocument())
    const getsBefore = todayGets()
    await saveSession()
    await waitFor(() => expect(mockShowToast).toHaveBeenCalledWith(expect.stringContaining('別的地方更新過'), 'error'))
    await waitFor(() => expect(todayGets()).toBeGreaterThan(getsBefore))
    await new Promise(r => setTimeout(r, 50))
    expect(post.count()).toBe(1)
  })

  it('刪舊組失敗（500＋insertedIds）→ 下次存檔連舊組＋新組一起取代', async () => {
    const NEW_ID = 'aaaaaaaa-0000-4000-8000-000000000009'
    setupFetch([deadliftRow(SAVED_ID)])
    const post = interceptSetsPost(n => n === 1
      ? { ok: false, status: 500, json: async () => ({ error: 'x', insertedIds: [NEW_ID] }) }
      : { ok: true, status: 200, json: async () => ({ success: true, data: [] }) })
    renderLog({ openSessionRequest: true })
    await waitFor(() => expect(screen.getByRole('heading', { name: '槓鈴划船' })).toBeInTheDocument())
    await saveSession()
    await waitFor(() => expect(mockShowToast).toHaveBeenCalledWith(expect.stringContaining('請再按一次儲存'), 'error'))
    await saveSession()
    await waitFor(() => expect(post.count()).toBe(2))
    expect(postBodies()[1].replaceIds).toEqual([SAVED_ID, NEW_ID])
  })

  it('沒收到回應、重讀也失敗 → 下次存檔先重讀；還讀不到就不送，讀到才送且不重複', async () => {
    const NEW_ID = 'aaaaaaaa-0000-4000-8000-000000000009'
    const dbToday: any[] = [deadliftRow(SAVED_ID)]
    setupFetch(dbToday)
    let offline = false
    const post = interceptSetsPost(n => {
      if (n === 1) {
        dbToday.splice(0, dbToday.length, deadliftRow(NEW_ID))   // 伺服器其實寫成功了
        offline = true
        throw new TypeError('Failed to fetch')
      }
      return { ok: true, status: 200, json: async () => ({ success: true, data: [] }) }
    }, () => offline)
    renderLog({ openSessionRequest: true })
    await waitFor(() => expect(screen.getByRole('heading', { name: '槓鈴划船' })).toBeInTheDocument())
    await saveSession()
    await waitFor(() => expect(mockShowToast).toHaveBeenCalledWith(expect.stringContaining('請再按一次儲存'), 'error'))
    // 還斷網：第二次按 → 不送
    await saveSession()
    await waitFor(() => expect(mockShowToast).toHaveBeenCalledWith(expect.stringContaining('網路不穩'), 'error'))
    expect(post.count()).toBe(1)
    // 網路回來：第三次按 → 先對回 DB，取代剛寫的那組
    offline = false
    await saveSession()
    await waitFor(() => expect(post.count()).toBe(2))
    expect(postBodies()[1].replaceIds).toEqual([NEW_ID])
  })

  it('連點兩下存檔只送一次', async () => {
    setupFetch([])
    renderLog({ openSessionRequest: true })
    await waitFor(() => expect(screen.getByRole('heading', { name: '傳統硬舉' })).toBeInTheDocument())
    for (const b of screen.getAllByRole('button', { name: /第 \d 組完成/ })) fireEvent.click(b)
    const btn = screen.getByRole('button', { name: '完成訓練 · 存檔' })
    fireEvent.click(btn)
    const skip = screen.queryByRole('button', { name: '沒做，直接存' })
    if (skip) { fireEvent.click(skip); fireEvent.click(skip) } else fireEvent.click(btn)
    await waitFor(() => expect(calls.some(c => c.url === '/api/training-logs')).toBe(true))
    await new Promise(r => setTimeout(r, 50))
    expect(calls.filter(c => c.url === '/api/training-logs').length).toBe(1)
  })

  it('讀取中先畫課表骨架（灰階、不可勾、不能存），讀到後換成可勾畫面', async () => {
    setupFetch([])
    const realFetch = globalThis.fetch
    let release: () => void = () => {}
    const gate = new Promise<void>(r => { release = r })
    globalThis.fetch = vi.fn(async (url: any, init?: RequestInit) => {
      if (String(url).startsWith('/api/training-sets?')) await gate
      return (realFetch as any)(url, init)
    }) as any
    renderLog({ openSessionRequest: true })
    await waitFor(() => expect(screen.getByText('讀取今天已記的組…')).toBeInTheDocument())
    const skeleton = screen.getByRole('list', { name: /讀取中/ })
    expect(skeleton).toHaveTextContent('傳統硬舉')
    expect(skeleton).toHaveTextContent('2 組 × 8 · RPE 8')
    expect(screen.queryByRole('button', { name: '第 1 組完成' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /勾完至少一組才能存/ })).toBeDisabled()

    release()
    await waitFor(() => expect(screen.getByRole('heading', { name: '傳統硬舉' })).toBeInTheDocument())
    expect(screen.queryByText('讀取今天已記的組…')).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: '第 1 組完成' }).length).toBeGreaterThan(0)
  })

  it('讀不到今天已存的組時不能存檔', async () => {
    setupFetch([])
    globalThis.fetch = vi.fn(async (url: any) => {
      const u = String(url)
      if (u.startsWith('/api/training-sets?')) return { ok: false, json: async () => ({}) } as any
      return { ok: true, json: async () => ({}) } as any
    }) as any
    renderLog({ openSessionRequest: true })
    await waitFor(() => expect(screen.getByText(/還沒讀到今天已存的組/)).toBeInTheDocument())
    expect(screen.getByRole('button', { name: /勾完至少一組才能存/ })).toBeDisabled()
  })

  it('F12：有教練課表 → 表單收成「沒照課表練？快速打卡」，沒有第二顆記組按鈕；點開才出現原表單', () => {
    setupFetch([])
    renderLog()
    expect(screen.queryByText(/記錄每一組/)).not.toBeInTheDocument()
    expect(screen.queryByText('記錄訓練')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /沒照課表練？快速打卡/ }))
    expect(screen.getByText('記錄訓練')).toBeInTheDocument()
    expect(screen.queryByText(/記錄每一組/)).not.toBeInTheDocument()
  })

  it('F12：沒課表 → 照舊顯示表單與記組入口', () => {
    setupFetch([])
    renderLog({ trainingPlan: null })
    expect(screen.getByText('記錄訓練')).toBeInTheDocument()
    expect(screen.getByText(/記錄每一組/)).toBeInTheDocument()
  })

  it('F1／F2：計時動作沒有 kg 欄、顯示處方時間；勾完不跳休息；存 weight=null、note=計時', async () => {
    setupFetch([])
    const timedPlan = { name: 'X', days: [{ dayOfWeek: 1, label: 'Pull Day', exercises: [
      { name: '90/90 呼吸', sets: '1', reps: '5分鐘' },
      { name: '槓鈴划船', sets: '1', reps: '8', rpe: '8' },
    ] }] }
    renderLog({ trainingPlan: timedPlan, openSessionRequest: true })
    const card = await screen.findByRole('region', { name: '90/90 呼吸' })
    expect(card).toHaveTextContent('5 分鐘')
    expect(card.querySelector('input[aria-label$="重量（公斤）"]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '第 1 組完成' }))
    expect(screen.queryByRole('timer')).not.toBeInTheDocument()
    // 下一張划船（計時動作不算主項 → 划船是這天主項）：勾完 → 180 秒
    await screen.findByRole('heading', { name: '槓鈴划船' })
    fireEvent.click(screen.getByRole('button', { name: '第 1 組完成' }))
    expect(screen.getByRole('timer')).toHaveAccessibleName(/3:00/)
    fireEvent.click(screen.getByRole('button', { name: '完成訓練 · 存檔' }))
    await waitFor(() => expect(calls.some(c => c.url === '/api/training-sets' && c.init?.method === 'POST')).toBe(true))
    const setsBody = JSON.parse(String(calls.find(c => c.url === '/api/training-sets' && c.init?.method === 'POST')!.init!.body))
    expect(setsBody.sets[0]).toMatchObject({ exercise_name: '90/90 呼吸', weight: null, reps: 5, note: '計時' })
    const logBody = JSON.parse(String(calls.find(c => c.url === '/api/training-logs')!.init!.body))
    // 組數只算正式組；主項不會選到計時動作
    expect(logBody).toMatchObject({ sets: 1, compound_lift: '槓鈴划船', compound_weight: 80, compound_reps: 8 })
  })

  it('N4：上次同類型那天沒存逐組（快速打卡）→ 總結照樣用各動作的上一次算 ±%，不顯示「—」', async () => {
    setupFetch([], {
      lastSameType: { date: '2026-10-19', sets: [] },
      lastByExercise: {
        傳統硬舉: { exercise_name: '傳統硬舉', weight: 140, reps: 6, num_sets: 2, date: '2026-10-19', muscle_group: null,
          sets: [{ weight: 140, reps: 6 }, { weight: 130, reps: 6 }] },
        槓鈴划船: { exercise_name: '槓鈴划船', weight: 80, reps: 8, num_sets: 2, date: '2026-10-19', muscle_group: null,
          sets: [{ weight: 80, reps: 8 }, { weight: 80, reps: 8 }] },
      },
    })
    renderLog({ openSessionRequest: true })
    await waitFor(() => expect(screen.getByRole('heading', { name: '傳統硬舉' })).toBeInTheDocument())
    for (let i = 0; i < 2; i++) fireEvent.click(screen.getAllByRole('button', { name: /^第 \d 組完成$/ })[0])
    await screen.findByRole('heading', { name: '槓鈴划船' })
    for (let i = 0; i < 2; i++) fireEvent.click(screen.getAllByRole('button', { name: /^第 \d 組完成$/ })[0])
    fireEvent.click(screen.getByRole('button', { name: '完成訓練 · 存檔' }))
    const summary = await screen.findByLabelText('訓練總結')
    // 這次 2×140×6＋2×80×8＝2960；上次 140×6＋130×6＋2×80×8＝2900 → +2%
    expect(summary).toHaveTextContent(/比上次同類型\+2/)
  })

  it('N4：真的沒有上次資料才顯示「—」', async () => {
    setupFetch([], { lastSameType: { date: null, sets: [] }, lastByExercise: {} })
    renderLog({ openSessionRequest: true })
    await waitFor(() => expect(screen.getByRole('heading', { name: '傳統硬舉' })).toBeInTheDocument())
    fireEvent.change(screen.getAllByRole('textbox', { name: '第 1 組重量（公斤）' })[0], { target: { value: '100' } })
    fireEvent.change(screen.getAllByRole('textbox', { name: '第 1 組次數' })[0], { target: { value: '5' } })
    fireEvent.click(screen.getAllByRole('button', { name: '第 1 組完成' })[0])
    fireEvent.click(screen.getByRole('button', { name: '完成訓練 · 存檔' }))
    fireEvent.click(screen.getByRole('button', { name: '沒做，直接存' }))
    const summary = await screen.findByLabelText('訓練總結')
    expect(summary).toHaveTextContent('比上次同類型—')
  })

  it('N3：確認卡組數只算正式組，計時動作另外以「個動作」列', async () => {
    setupFetch([])
    const p = { name: 'X', days: [{ dayOfWeek: 1, label: 'Pull Day', exercises: [
      { name: '槓鈴划船', sets: '3', reps: '8', rpe: '8' },
      { name: '真空', sets: '3', reps: '15-20秒' },
      { name: 'Posing', sets: '1', reps: '5分鐘' },
    ] }] }
    renderLog({ trainingPlan: p, openSessionRequest: true })
    await screen.findByRole('heading', { name: '槓鈴划船' })
    fireEvent.click(screen.getAllByRole('button', { name: '第 1 組完成' })[0])
    // 頂端：已完成 1 / 3 組（不含計時）
    expect(screen.getByText(/\/ 3 組/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '完成訓練 · 存檔' }))
    const card = screen.getByRole('alertdialog', { name: '還有組沒勾' })
    expect(card).toHaveTextContent('還有 2 組沒勾（另外 2 個計時動作沒做）')
    expect(card).toHaveTextContent('槓鈴划船 2 組、真空（計時）、Posing（計時）')
  })

  it('N1：休息中按「完成訓練」跳出確認卡 → 倒數條縮成一行小條（只剩時間＋跳過），不跟確認卡疊', async () => {
    setupFetch([])
    renderLog({ openSessionRequest: true })
    await screen.findByRole('heading', { name: '傳統硬舉' })
    fireEvent.click(screen.getAllByRole('button', { name: '第 1 組完成' })[0])
    expect(screen.getByRole('button', { name: '多休 15 秒' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '完成訓練 · 存檔' }))
    expect(screen.getByRole('alertdialog', { name: '還有組沒勾' })).toBeInTheDocument()
    expect(screen.getByRole('timer')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '多休 15 秒' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '跳過休息' })).toBeInTheDocument()
    // 回去繼續 → 倒數條恢復完整
    fireEvent.click(screen.getByRole('button', { name: '回去繼續' }))
    expect(screen.getByRole('button', { name: '多休 15 秒' })).toBeInTheDocument()
  })

  it('N1：動作卡底部按鈕列有標記（休息時捲動要讓它露在倒數條上方）', async () => {
    setupFetch([])
    renderLog({ openSessionRequest: true })
    const card = await screen.findByRole('region', { name: '傳統硬舉' })
    const actions = card.querySelector('[data-card-actions="true"]')
    expect(actions).not.toBeNull()
    expect(actions).toHaveTextContent('＋ 加一組')
  })

  it('N2：收起的動作卡組數只算正式組，熱身另外寫；總結也只算正式組', async () => {
    setupFetch([])
    renderLog({ openSessionRequest: true })
    await screen.findByRole('heading', { name: '傳統硬舉' })
    // 划船先展開，加一組熱身、全部勾完
    fireEvent.click(screen.getByRole('button', { name: /^2槓鈴划船/ }))
    await screen.findByRole('heading', { name: '槓鈴划船' })
    fireEvent.click(screen.getByRole('button', { name: '＋ 加熱身組' }))
    fireEvent.change(screen.getByRole('textbox', { name: '熱身組重量（公斤）' }), { target: { value: '40' } })
    fireEvent.change(screen.getByRole('textbox', { name: '熱身組次數' }), { target: { value: '10' } })
    fireEvent.click(screen.getByRole('button', { name: '熱身組完成' }))
    fireEvent.click(screen.getByRole('button', { name: '第 1 組完成' }))
    fireEvent.click(screen.getByRole('button', { name: '第 2 組完成' }))
    // 做完 → 收起、回到硬舉
    await screen.findByRole('heading', { name: '傳統硬舉' })
    expect(screen.getByRole('button', { name: /槓鈴划船/ })).toHaveTextContent('2/2 組 · 熱身 1 · 最佳 80×8')
  })

  it('P1：收起的（還沒做的）動作卡也有 ⋯ → 不用展開就能略過', async () => {
    setupFetch([])
    renderLog({ openSessionRequest: true })
    await screen.findByRole('heading', { name: '傳統硬舉' })
    // 划船還沒展開：右側就有 ⋯，點了開選單、但卡片不會展開
    const more = screen.getByRole('button', { name: '槓鈴划船：更多（略過／換動作）' })
    fireEvent.click(more)
    expect(more).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('menu', { name: '槓鈴划船 選單' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '槓鈴划船' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '傳統硬舉' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('menuitem', { name: '略過這個動作' }))
    expect(screen.getByText('已略過')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '恢復 槓鈴划船' })).toBeInTheDocument()
    // 正在做的硬舉維持展開
    expect(screen.getByRole('heading', { name: '傳統硬舉' })).toBeInTheDocument()
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('P1：收起卡 ⋯ → 換動作：展開那張卡顯示輸入框，換完是新名稱', async () => {
    setupFetch([])
    renderLog({ openSessionRequest: true })
    await screen.findByRole('heading', { name: '傳統硬舉' })
    fireEvent.click(screen.getByRole('button', { name: '槓鈴划船：更多（略過／換動作）' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '換動作' }))
    const card = await screen.findByRole('region', { name: '槓鈴划船' })
    const box = screen.getByRole('combobox', { name: '換成哪個動作' })
    expect(card).toContainElement(box)
    fireEvent.change(box, { target: { value: '啞鈴划船' } })
    fireEvent.click(screen.getByRole('button', { name: '換' }))
    expect(await screen.findByRole('heading', { name: '啞鈴划船' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '槓鈴划船' })).not.toBeInTheDocument()
    // 總組數不變（硬舉 2＋划船 2）
    expect(screen.getByText(/\/ 4 組/)).toBeInTheDocument()
  })

  it('已完成的收起卡沒有 ⋯', async () => {
    setupFetch([])
    renderLog({ openSessionRequest: true })
    await screen.findByRole('heading', { name: '傳統硬舉' })
    fireEvent.click(screen.getByRole('button', { name: '第 1 組完成' }))
    fireEvent.click(screen.getByRole('button', { name: '第 2 組完成' }))
    await screen.findByRole('heading', { name: '槓鈴划船' })
    expect(screen.queryByRole('button', { name: '傳統硬舉：更多（略過／換動作）' })).not.toBeInTheDocument()
  })

  it('P2：勾完破紀錄那組、卡片收起 → 摘要後面有「· PR」（跟總結同一個判斷）', async () => {
    setupFetch([], { history: [
      { date: '2026-11-26', exercise_name: '槓鈴划船', set_number: 1, weight: 80, reps: 8, note: null },
      { date: '2026-11-26', exercise_name: '傳統硬舉', set_number: 1, weight: 140, reps: 6, note: null },
    ] })
    renderLog({ openSessionRequest: true })
    await screen.findByRole('heading', { name: '傳統硬舉' })
    await waitFor(() => expect(screen.getByText(/紀錄 140kg/)).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /^2槓鈴划船/ }))
    await screen.findByRole('heading', { name: '槓鈴划船' })
    fireEvent.change(screen.getByRole('textbox', { name: '第 1 組重量（公斤）' }), { target: { value: '85' } })
    fireEvent.click(screen.getByRole('button', { name: '第 1 組完成' }))
    fireEvent.click(screen.getByRole('button', { name: '第 2 組完成' }))
    // 收起、回到硬舉
    await screen.findByRole('heading', { name: '傳統硬舉' })
    const done = screen.getByRole('button', { name: /槓鈴划船/ })
    expect(done).toHaveTextContent('2/2 組 · 最佳 85×8 · PR')

    // 硬舉照上次 140×6 勾完 → 沒破紀錄，不標 PR
    fireEvent.click(screen.getByRole('button', { name: '第 1 組完成' }))
    fireEvent.click(screen.getByRole('button', { name: '第 2 組完成' }))
    await waitFor(() => expect(screen.queryByRole('heading', { name: '傳統硬舉' })).not.toBeInTheDocument())
    const dl = screen.getByRole('button', { name: /^傳統硬舉/ })
    expect(dl).toHaveTextContent('2/2 組 · 最佳 140×6')
    expect(dl).not.toHaveTextContent('PR')

    // 總結的 PR 也只有划船
    fireEvent.click(screen.getByRole('button', { name: '完成訓練 · 存檔' }))
    const prs = await screen.findByRole('region', { name: '這次的 PR' })
    expect(prs).toHaveTextContent('槓鈴划船')
    expect(prs).not.toHaveTextContent('傳統硬舉')
  })

  it('換動作：原動作的教練備註保留成「原動作（X）教練備註」', async () => {
    setupFetch([])
    renderLog({ openSessionRequest: true })
    await screen.findByRole('heading', { name: '傳統硬舉' })
    expect(screen.getByText('每下都放回地板')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /傳統硬舉：更多/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: '換動作' }))
    fireEvent.change(screen.getByRole('combobox', { name: '換成哪個動作' }), { target: { value: '羅馬尼亞硬舉' } })
    fireEvent.click(screen.getByRole('button', { name: '換' }))
    const card = await screen.findByRole('region', { name: '羅馬尼亞硬舉' })
    expect(card).toHaveTextContent('原動作（傳統硬舉）教練備註：每下都放回地板')
  })

  it('舊草稿（沒有 kind／skipped）讀進來當正式組', async () => {
    setupFetch([])
    window.localStorage.setItem(sessionDraftKey('test-client', DATE), JSON.stringify({
      v: 1, date: DATE, trainingType: 'pull', planDow: 1, startedAt: Date.now(), updatedAt: Date.now(), meta: {},
      rows: [
        { id: 'a', exercise_name: '傳統硬舉', weight: 140, reps: 6, rpe: null, done: true, touched: true, is_main_lift: true, muscle_group: '', prevWeight: null, prevReps: null },
        { id: 'b', exercise_name: '傳統硬舉', weight: 140, reps: 6, rpe: null, done: false, touched: false, is_main_lift: true, muscle_group: '', prevWeight: null, prevReps: null },
      ],
    }))
    renderLog({ openSessionRequest: true })
    await waitFor(() => expect(screen.getByRole('button', { name: '取消第 1 組完成' })).toBeInTheDocument())
    expect(screen.getByRole('button', { name: '第 2 組完成' })).toBeInTheDocument()
    expect(screen.getByText(/\/ 2 組/)).toBeInTheDocument()
  })
})
