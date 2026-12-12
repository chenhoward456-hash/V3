'use client'

import { memo } from 'react'
import { daysUntilDateTW } from '@/lib/date-utils'
import { projectMetricToDate, projectWeightVerdict, metricSlopePerWeek } from '@/lib/comp-projection'

interface BodyPoint { date: string; weight: number | null; body_fat: number | null }

interface CompWarRoomProps {
  bodyData: BodyPoint[]
  competitionDate: string | null
  targetWeight: number | null
  targetBodyFat: number | null
  prepPhase?: string | null
}

// 投影邏輯抽到 @/lib/comp-projection（與教練端 /admin 備賽倒數共用，確保判斷一致）
const projectMetric = projectMetricToDate

/** 最近一筆非空值（不管多久前都拿，用來顯示「現在」） */
function latest(rows: { date: string; value: number | null }[]): number | null {
  const v = rows.filter(r => r.value != null).sort((a, b) => b.date.localeCompare(a.date))
  return v.length ? (v[0].value as number) : null
}

function CompWarRoomInner({ bodyData, competitionDate, targetWeight, targetBodyFat, prepPhase }: CompWarRoomProps) {
  if (!competitionDate) return null
  const daysLeft = daysUntilDateTW(competitionDate)
  if (daysLeft < 0) return null
  // 備賽後期低碳 → 肝醣+水分下降 → InBody 肌肉偏低、體脂%被高估 → 體脂量測越來越不準
  const latePrep = daysLeft <= 28 || prepPhase === 'peak_week'

  const wRows = bodyData.map(b => ({ date: b.date, value: b.weight }))
  const bfRows = bodyData.map(b => ({ date: b.date, value: b.body_fat }))
  // 體重變化快 → 看近 21 天；體脂量得少、變化慢 → 放寬到 60 天
  // 體重：走共用的 projectWeightVerdict（14 天窗、容差 1.0kg）→ 與教練端 /admin 備賽倒數完全一致
  const wv = projectWeightVerdict(wRows, competitionDate, targetWeight)
  const w = wv ? { projected: wv.projected, slopePerWeek: wv.slopePerWeek } : null
  // 距賽超過 12 週時 projectWeightVerdict 回 null（外推不可信）——這時仍要給速率，
  // 否則有天天量的人會看到「多記幾天才能預測趨勢」，那是說謊。
  const slopeOnly = wv ? null : metricSlopePerWeek(wRows)
  const wj = wv ? { ok: wv.onTrack, gap: wv.gap } : null
  const bf = projectMetric(bfRows, competitionDate, 60)
  const curWeight = latest(wRows)
  const curBf = latest(bfRows)

  // 體脂判定（cut：越低越好；±0.3 容差）— 僅作參考，後期量測失真
  const judge = (proj: number | null, target: number | null) => {
    if (proj == null || target == null) return null
    const gap = proj - target
    if (gap <= 0.3) return { ok: true, gap }
    return { ok: false, gap }
  }
  const bfj = bf ? judge(bf.projected, targetBodyFat) : null

  // 判定「會不會準時」以體重為主（天天量、可靠）。體脂是目標但 InBody 量測會失真，不當紅燈主依據。
  let level: 'on' | 'tight' | 'miss' | 'far' | 'insufficient' = 'insufficient'
  if (wj) {
    if (wj.ok) level = 'on'
    else if (wj.gap > 2 || daysLeft <= 14) level = 'miss'
    else level = 'tight'
  } else if (bfj && !latePrep) {
    // 沒體重投影、又非後期 → 退而用體脂(仍標caveat)
    level = bfj.ok ? 'on' : bfj.gap > 1.5 ? 'miss' : 'tight'
  } else if (slopeOnly != null) {
    // 距賽 >12 週：不預測比賽日，但資料是夠的 —— 不能標「資料不足」（跟首頁「7 天平均／連續 N 天」打架）
    level = 'far'
  }

  // 組合白話結論（體重主、體脂輔且標明量測限制）
  const parts: string[] = []
  if (wj) parts.push(wj.ok ? '體重會準時達標' : `體重還差 ${wj.gap.toFixed(1)}kg、要加速`)
  else if (slopeOnly != null) parts.push(`離比賽還遠，先看每週速率（${slopeOnly > 0 ? '+' : ''}${slopeOnly.toFixed(1)} kg/週）`)
  else if (curWeight != null) parts.push('體重資料不足、多記幾天')
  if (bfj) parts.push(bfj.ok ? '體脂趨勢也到位' : `體脂目標還差 ${bfj.gap.toFixed(1)}%（量測僅參考）`)
  const headline = parts.join('；')

  const styles = {
    on: { pill: 'bg-emerald-100 text-emerald-700', dot: 'bg-emerald-500', label: '進度達標' },
    tight: { pill: 'bg-amber-100 text-amber-700', dot: 'bg-amber-500', label: '要加速' },
    miss: { pill: 'bg-rose-100 text-rose-700', dot: 'bg-rose-500', label: '來不及' },
    far: { pill: 'bg-slate-100 text-slate-600', dot: 'bg-slate-400', label: '還早' },
    insufficient: { pill: 'bg-slate-100 text-slate-500', dot: 'bg-slate-300', label: '資料不足' },
  }[level]

  const weightGap = curWeight != null && targetWeight != null ? Math.abs(curWeight - targetWeight) : null

  return (
    
    <div className="bg-white border border-slate-200 rounded-2xl p-5 mb-4">
      {/* 2026-12-12 Howard 拍板：墨色主卡只給首頁與今日課表；作戰室改白卡（拿掉 student-progress-panel 深色覆寫） */}
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <span className="text-base font-semibold text-gray-900">備賽作戰室</span>
          <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-medium ${styles.pill}`}><span className={`inline-block w-2 h-2 rounded-full ${styles.dot}`} />{styles.label}</span>
        </div>
        <div className="text-right">
          <span className="text-2xl font-bold text-gray-900 tabular-nums">{daysLeft}</span>
          <span className="text-xs text-gray-400 ml-0.5">天</span>
        </div>
      </div>

      {headline && (
        <p className="text-sm text-gray-700 mb-3 leading-snug">會不會準時上台？<span className="font-semibold">{headline}</span></p>
      )}

      {/* 體重（主、可靠）+ 體脂（次、參考） */}
      <div className="space-y-2">
        <div className="bg-slate-50 rounded-xl p-3">
          {/* 目標比現在重（增肌段的階段目標）就不叫「上台」，免得跟上台範圍混在一起（第七輪 4-7） */}
          <p className="text-[11px] text-gray-400 mb-0.5">體重 · 現在 → {curWeight != null && targetWeight != null && targetWeight > curWeight ? '目標' : '上台'}{(w?.slopePerWeek ?? slopeOnly) != null ? `（${(w?.slopePerWeek ?? slopeOnly)! > 0 ? '+' : ''}${(w?.slopePerWeek ?? slopeOnly)!.toFixed(1)} kg/週）` : ''}</p>
          <p className="text-sm text-gray-700">
            <span className="font-bold text-gray-900 tabular-nums">{curWeight != null ? curWeight.toFixed(1) : '--'}</span>
            <span className="text-gray-400"> → {targetWeight ?? '--'} kg</span>
            {weightGap != null && weightGap > 0 && <span className="text-gray-400">（差 {weightGap.toFixed(1)}）</span>}
          </p>
          {w?.projected != null ? (
            <p className={`text-xs mt-1 font-medium ${wj ? (wj.ok ? 'text-emerald-700' : 'text-rose-700') : 'text-gray-500'}`}>
              比賽日預測 <span className="tabular-nums">{w.projected.toFixed(1)} kg</span>{wj ? (wj.ok ? ' ✓ 達標' : `（仍差 ${(w.projected - (targetWeight ?? 0)).toFixed(1)}）`) : ''}
            </p>
          ) : slopeOnly != null ? (
            <p className="text-xs mt-1 text-gray-500">距比賽還有 {daysLeft} 天，現在看速率就好 — 預測太遠不準</p>
          ) : (
            <p className="text-xs mt-1 text-text-3">多記幾天才能預測趨勢</p>
          )}
        </div>
        {(curBf != null || bf) && (
          <div className="flex items-baseline justify-between text-sm px-1">
            <span className="text-xs text-gray-400">體脂 · 參考</span>
            <span className="text-gray-600 tabular-nums">{curBf != null ? curBf.toFixed(1) : '--'} → {targetBodyFat ?? '--'}%{!latePrep && bf?.projected != null ? ` · 預測 ${bf.projected.toFixed(1)}%` : ''}</span>
          </div>
        )}
      </div>

      {(curBf != null || bf) && (
        <p className="text-xs text-amber-700 mt-3 leading-snug">
          體脂 InBody 量{latePrep ? '，備賽後期' : ''}低碳→肝醣與水分↓→<b>體脂%被高估</b>，以體重＋外觀＋教練判斷為準。
        </p>
      )}
      {level === 'insufficient' && curBf == null && !bf && (
        <p className="text-xs text-gray-400 mt-3">持續每天記體重，累積 ~1 週系統就能預測你比賽日會落在哪。</p>
      )}
    </div>
  )
}

// 首屏卡片：props 由 page.tsx 穩定引用（EMPTY_ARRAY），memo 擋掉父層 state 變動引起的重繪
export default memo(CompWarRoomInner)
