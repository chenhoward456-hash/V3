import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import TrainingLog from '@/components/client/TrainingLog'
import { sessionDraftKey } from '@/lib/workout-session'

// 記組畫面 ② → 存檔：驗 payload 欄位不變、training-sets 送當天全部組、草稿存/清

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
let calls: Call[] = []

function setupFetch(savedToday: any[] = []) {
  calls = []
  globalThis.fetch = vi.fn(async (url: any, init?: RequestInit) => {
    const u = String(url)
    calls.push({ url: u, init })
    const json = (body: any) => ({ ok: true, json: async () => body })
    if (u.startsWith('/api/training-readiness')) return json({ recommendedIntensity: 'high', recoveryScore: 90, reasons: [], suggestion: '' }) as any
    if (u.startsWith('/api/training-sets-range')) return json({ success: true, data: [] }) as any
    if (u.startsWith('/api/training-sets') && (!init || init.method !== 'POST')) {
      return json({ success: true, data: {
        sets: savedToday,
        lastSameType: { date: '2026-11-26', sets: [
          { exercise_name: '傳統硬舉', set_number: 1, weight: 140, reps: 6 },
          { exercise_name: '傳統硬舉', set_number: 2, weight: 140, reps: 6 },
        ] },
        lastByExercise: { 槓鈴划船: { exercise_name: '槓鈴划船', weight: 80, reps: 8, num_sets: 2, date: '2026-11-26', muscle_group: null } },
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
    setupFetch([{ exercise_name: '傳統硬舉', set_number: 1, weight: 140, reps: 6, rpe: 8, is_main_lift: true, muscle_group: null }])
    renderLog()

    fireEvent.click(screen.getByText(/記錄每一組/))
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument())
    // 硬舉已存 1 組＋課表剩下的槓鈴划船 2 組 → 第一張展開的是硬舉？已完成 1/1 → 展開划船
    await waitFor(() => expect(screen.getByRole('heading', { name: '槓鈴划船' })).toBeInTheDocument())

    // 上次 80×8 已帶入 → 只點 ✓
    fireEvent.click(screen.getAllByRole('button', { name: '第 1 組完成' })[0])
    await waitFor(() => expect(window.localStorage.getItem(sessionDraftKey('test-client', DATE))).not.toBeNull())
    expect(screen.getByRole('timer')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '完成訓練 · 存檔' }))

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
      { exercise_name: '傳統硬舉', muscle_group: null, set_number: 1, weight: 140, reps: 6, rpe: 8, is_main_lift: true },
      { exercise_name: '槓鈴划船', muscle_group: null, set_number: 1, weight: 80, reps: 8, rpe: null, is_main_lift: false },
    ])

    await waitFor(() => expect(window.localStorage.getItem(sessionDraftKey('test-client', DATE))).toBeNull())
  })

  it('加動作：輸入俗名出動作庫建議（名稱＋器材），選了填入 name_zh；仍可自由輸入', async () => {
    setupFetch()
    renderLog()
    fireEvent.click(screen.getByText(/記錄每一組/))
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
    expect(screen.queryByRole('listbox', { name: '動作建議' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '加入' }))
    expect(await screen.findByRole('heading', { name: '自創動作X' })).toBeInTheDocument()
  })

  it('關掉再開，進行中的組還在（草稿）', async () => {
    setupFetch([])
    const { unmount } = renderLog()
    fireEvent.click(screen.getByText(/記錄每一組/))
    await waitFor(() => expect(screen.getByRole('heading', { name: '傳統硬舉' })).toBeInTheDocument())
    fireEvent.click(screen.getAllByRole('button', { name: '第 1 組完成' })[0])
    await waitFor(() => expect(window.localStorage.getItem(sessionDraftKey('test-client', DATE))).not.toBeNull())
    unmount()

    renderLog()
    expect(screen.getByText(/有一場還沒存的訓練（已勾 1 組）/)).toBeInTheDocument()
    fireEvent.click(screen.getByText(/接著記每一組/))
    await waitFor(() => expect(screen.getByText(/1/, { selector: 'b' })).toBeInTheDocument())
    expect(screen.getAllByRole('button', { name: '取消第 1 組完成' }).length).toBe(1)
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
    renderLog()
    fireEvent.click(screen.getByText(/記錄每一組/))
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
    renderLog()
    fireEvent.click(screen.getByText(/記錄每一組/))
    await waitFor(() => expect(screen.getByText(/還沒讀到今天已存的組/)).toBeInTheDocument())
    expect(screen.getByRole('button', { name: /勾完至少一組才能存/ })).toBeDisabled()
  })
})
