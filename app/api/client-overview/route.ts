import { NextRequest, NextResponse } from 'next/server'
import { verifyCoachAuth } from '@/lib/auth-middleware'
import { createServiceSupabase } from '@/lib/supabase'
import { workingSetsOnly } from '@/lib/training-set-kind'

const supabase = createServiceSupabase()

export async function GET(request: NextRequest) {
  const { authorized } = await verifyCoachAuth(request)

  const { searchParams } = new URL(request.url)
  const clientId = searchParams.get('clientId')

  if (!clientId) {
    return NextResponse.json({ error: 'clientId is required' }, { status: 400 })
  }

  try {
    // 支援 UUID 和 unique_code 兩種查詢方式
    const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clientId)
    // 教練可用 id 或 code 查任何人；非教練（學員自助看自己的報告）只能用「自己的 unique_code」查，
    // 用 UUID 查一律需教練權限（避免枚舉他人 id）。code 本身就是 bearer，與學員 dashboard 同一安全模型。
    if (!authorized && isUUID) {
      return NextResponse.json({ error: '未授權' }, { status: 401 })
    }
    const clientFields = '*'
    const clientRes = isUUID
      ? await supabase.from('clients').select(clientFields).eq('id', clientId).single()
      : await supabase.from('clients').select(clientFields).eq('unique_code', clientId).single()

    if (!clientRes.data) {
      return NextResponse.json({ error: '找不到學員資料' }, { status: 404 })
    }

    const realId = clientRes.data.id
    const sixtyDaysAgo = new Date()
    sixtyDaysAgo.setDate(sixtyDaysAgo.getDate() - 60)
    const sinceDate = sixtyDaysAgo.toISOString().split('T')[0]

    const ninetyDaysAgo = new Date()
    ninetyDaysAgo.setDate(ninetyDaysAgo.getDate() - 90)
    const sinceDate90 = ninetyDaysAgo.toISOString().split('T')[0]

    const today = new Date().toISOString().split('T')[0]
    const [suppRes, logsRes, wellRes, trainRes, bodyRes, labRes, nutritionRes, trainingSetsRes, notesRes] = await Promise.all([
      supabase.from('supplements').select('*').eq('client_id', realId).is('archived_at', null),
      supabase.from('supplement_logs').select('id, supplement_id, client_id, date, completed').eq('client_id', realId).gte('date', sinceDate).order('date', { ascending: true }),
      supabase.from('daily_wellness').select('*').eq('client_id', realId).gte('date', sinceDate).order('date', { ascending: true }),
      supabase.from('training_logs').select('id, client_id, date, training_type, rpe, duration, note').eq('client_id', realId).gte('date', sinceDate).order('date', { ascending: true }),
      supabase.from('body_composition').select('id, client_id, date, weight, height, body_fat').eq('client_id', realId).order('date', { ascending: false }).limit(365),
      supabase.from('lab_results').select('*').eq('client_id', realId).order('date', { ascending: false }),
      supabase.from('nutrition_logs').select('*').eq('client_id', realId).gte('date', sinceDate).order('date', { ascending: true }),
      supabase.from('training_sets').select('id, client_id, date, exercise_name, muscle_group, set_number, weight, reps, rpe, is_main_lift, note').eq('client_id', realId).gte('date', sinceDate90).order('date', { ascending: true }),
      // personal_notes weight ≥ 7 + 還在有效期內 — 給「動態調整建議」做個人化保護
      supabase.from('personal_notes').select('id, category, note, weight, relevant_until').eq('client_id', realId).gte('weight', 7).or(`relevant_until.is.null,relevant_until.gte.${today}`).order('weight', { ascending: false }),
    ])

    // 非教練（學員用自己的 code 看健康報告）不回教練私人筆記和 LINE userId（稽核 S-08）：
    // 報告頁（HealthReportDocument）用不到這兩樣，但任何拿到 code 的人都讀得到。
    const clientOut = authorized
      ? clientRes.data
      : (({ line_user_id: _lineId, ...rest }) => rest)(clientRes.data as Record<string, unknown>)

    return NextResponse.json({
      client: clientOut,
      supplements: suppRes.data || [],
      supplementLogs: logsRes.data || [],
      wellness: wellRes.data || [],
      trainingLogs: trainRes.data || [],
      // 最新 365 筆轉回舊→新（ascending+limit 會拿到最舊的，同 cron/daily E3）
      bodyData: [...(bodyRes.data || [])].reverse(),
      labResults: labRes.data || [],
      nutritionLogs: nutritionRes.data || [],
      // 只給統計用（e1RM／每週訓練量／肌群組數）→ 熱身組／計時動作先濾掉
      trainingSets: workingSetsOnly(trainingSetsRes.data),
      personalNotes: authorized ? (notesRes.data || []) : [],
    })
  } catch (err) {
    return NextResponse.json({ error: '伺服器錯誤' }, { status: 500 })
  }
}


// A successful coach detail view explicitly records this separate event.
export async function POST(request: NextRequest) {
  const { authorized } = await verifyCoachAuth(request)
  if (!authorized) return NextResponse.json({ error: '未授權' }, { status: 401 })
  try {
    const { action, clientId } = await request.json()
    if (action !== 'viewed' || typeof clientId !== 'string' || !clientId) return NextResponse.json({ error: '需要 action: viewed 和 clientId' }, { status: 400 })
    const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clientId)
    const { data: client, error: lookupError } = await supabase.from('clients').select('id').eq(isUUID ? 'id' : 'unique_code', clientId).single()
    if (lookupError || !client) return NextResponse.json({ error: '找不到學員資料' }, { status: 404 })
    const { error } = await supabase.from('clients').update({ coach_last_viewed_at: new Date().toISOString() }).eq('id', client.id)
    if (error) return NextResponse.json({ error: '查看紀錄儲存失敗' }, { status: 500 })
    return NextResponse.json({ success: true })
  } catch { return NextResponse.json({ error: '無效的 JSON' }, { status: 400 }) }
}
