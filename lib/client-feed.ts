/**
 * 「為你更新」卡片流 (For-You Feed)
 *
 * 把儀表板從「給看」變「主動講」：純函式，吃學員既有資料，
 * 產出報喜報憂、有人味的更新卡片。三個觸發來源：
 *   1. 血檢趨勢（analyzeLabs）— 進步報喜、偏離報憂
 *   2. 回檢提醒（next_checkup_date）
 *   3. macro 自動調整說明（macro_adjustment_log 最新一筆 system 調整）
 *
 * 不依賴 DB、不依賴 push 配額；component 只負責渲染。
 */

import { analyzeLabs, type LabResultRow } from './lab-trend-analyzer'
import { getTaiwanDate } from './date-utils'

export type FeedTone = 'good' | 'warn' | 'alert' | 'info'

export interface FeedCard {
  /** 事件穩定 id：資料變了會產生新 id，舊的關掉不影響新卡 */
  id: string
  tone: FeedTone
  icon: string
  title: string
  body: string
  cta?: { label: string; href: string }
}

export interface MacroAdjustmentRow {
  applied_at: string
  applied_by: string | null
  trigger_source: string | null
  old_macros: Record<string, unknown> | null
  new_macros: Record<string, unknown> | null
  reason: string | null
}

export interface CoachMessageRow {
  id: string
  title: string | null
  body: string
  mode: string | null
  created_at: string
}

export interface ClientFeedInput {
  labs: LabResultRow[]
  gender?: '男性' | '女性'
  nextCheckupDate?: string | null
  macroAdjustment?: MacroAdjustmentRow | null
  /** 最近一則教練週度訊息（點推播進來要看得到完整內容） */
  coachMessage?: CoachMessageRow | null
  /** 學員 unique_code：有的話「新血檢入庫」卡帶「看完整報告」連結 */
  clientCode?: string
  /** 體重紀錄（新到舊或舊到新都可，內部自己排）——用來產「今天記錄的回聲」卡 */
  bodyData?: Array<{ date: string; weight: number | string | null }>
  /** 目標體重：有的話回聲卡會講「距離目標還有多少」 */
  targetWeight?: number | string | null
  /** 覆寫「今天」，方便測試；預設為現在 */
  today?: string
}

function daysBetween(fromISO: string, toISO: string): number {
  const a = new Date(fromISO + 'T00:00:00').getTime()
  const b = new Date(toISO + 'T00:00:00').getTime()
  return Math.round((b - a) / (1000 * 60 * 60 * 24))
}

function num(v: unknown): number | null {
  const n = typeof v === 'string' ? parseFloat(v) : typeof v === 'number' ? v : NaN
  return Number.isFinite(n) ? n : null
}

function pickCalories(m: Record<string, unknown> | null): number | null {
  if (!m) return null
  return num(m.calories) ?? num(m.calories_target) ?? num(m.kcal)
}
function pickCarbs(m: Record<string, unknown> | null): number | null {
  if (!m) return null
  return num(m.carbs) ?? num(m.carbs_target)
}

/**
 * 產出「為你更新」卡片，已排序（最該講的在前）並上限 4 張。
 */
/**
 * 一張卡的內文上限（字）。
 *
 * 這不是排版偏好，是**產品紀律**：首頁的卡是「一句話 + 一個動作」，
 * 需要三百字才講得完的東西不屬於這裡（那是報告頁或教練訊息）。
 * Howard 2026-09-19 看到被 gate 的那張卡：「字那麼多看得很躁…我根本不想看」。
 */
export const MAX_CARD_BODY = 60

export function buildClientFeed(input: ClientFeedInput): FeedCard[] {
  // 台灣日期（不是 UTC）：UTC 的話台灣 00:00–08:00 會把昨天當今天，「你今天記了 X kg」講錯日（2026-12 第八輪走查）
  const today = input.today || getTaiwanDate()
  const cards: FeedCard[] = []

  // ── 1. 血檢趨勢 ───────────────────────────────
  const findings = analyzeLabs(input.labs || [], { gender: input.gender })

  const wins = findings.filter(f => f.severity === 'improving' && f.previousValue != null)
  const criticals = findings.filter(f => f.severity === 'critical')
  const attentions = findings.filter(f => f.severity === 'attention')

  // 報憂：alert 等級（最多 2）
  for (const f of criticals.slice(0, 2)) {
    cards.push({
      id: `lab_alert_${f.testName}_${f.latestDate}_${f.latestValue}`,
      tone: 'alert',
      icon: '🩸',
      title: `${f.testName} 要盯一下`,
      body: `目前 ${f.latestValue}${f.unit ? ' ' + f.unit : ''}${f.optimalText ? `，最佳 ${f.optimalText}` : ''} · 持續追蹤`,
    })
  }

  // 報喜：顯著進步（最多 2）
  for (const f of wins.slice(0, 2)) {
    const dir = f.previousValue != null && f.latestValue < f.previousValue ? '降到' : '升到'
    const pct = f.changePercent != null ? Math.abs(Math.round(f.changePercent)) : null
    cards.push({
      id: `lab_win_${f.testName}_${f.latestDate}_${f.latestValue}`,
      tone: 'good',
      icon: '🎉',
      title: `${f.testName} 進步了！`,
      body: `${f.previousValue} ${dir} ${f.latestValue}${f.unit ? ' ' + f.unit : ''}${pct != null ? `（+${pct}%）` : ''}`,
    })
  }

  // 報憂：attention 等級（最多 1，避免洗版）
  for (const f of attentions.slice(0, 1)) {
    cards.push({
      id: `lab_warn_${f.testName}_${f.latestDate}_${f.latestValue}`,
      tone: 'warn',
      icon: '🩸',
      title: `${f.testName} 稍微偏離`,
      body: `目前 ${f.latestValue}${f.unit ? ' ' + f.unit : ''}${f.optimalText ? `，最佳 ${f.optimalText}` : ''} · 留意即可`,
    })
  }

  const latestLabDate = input.labs.reduce<string | null>(
    (acc, r) => (acc == null || r.date > acc ? r.date : acc), null)

  // ── 1.5 新血檢入庫回聲 ─────────────────────────
  // 全綠的新批次原本一聲不吭（只有紅字/進步/偏離會跳卡）→ 學員抽了血、系統看過了，
  // 卻沒有任何回應。原則：每筆輸入都要有回聲。14 天內的最新批次若沒被其他血檢卡提過，補一張。
  if (latestLabDate) {
    const sinceLab = daysBetween(latestLabDate, today)
    const batchCount = input.labs.filter(r => r.date === latestLabDate).length
    const batchMentioned = cards.some(c => c.id.startsWith('lab_') && c.id.includes(latestLabDate))
    if (sinceLab >= 0 && sinceLab <= 14 && batchCount > 0 && !batchMentioned) {
      cards.push({
        id: `lab_new_${latestLabDate}_${batchCount}`,
        tone: 'good',
        icon: '🩸',
        title: '新血檢已入庫',
        body: `${latestLabDate} 的 ${batchCount} 項結果都看過了，沒有需要警示的項目`,
        ...(input.clientCode ? { cta: { label: '看完整報告', href: `/c/${input.clientCode}/report` } } : {}),
      })
    }
  }

  // ── 2. 回檢提醒 ───────────────────────────────
  // 回檢日之後已有新血檢進來＝這次回檢已完成，別再喊「過期快去抽血」
  // （教練後台逾期警示照跑，提醒教練設下一次日期；學員端不重複嘮叨）
  const checkupFulfilled = !!(input.nextCheckupDate && latestLabDate && latestLabDate >= input.nextCheckupDate)
  if (input.nextCheckupDate && !checkupFulfilled) {
    const d = daysBetween(today, input.nextCheckupDate)
    if (d < 0) {
      cards.push({
        id: `checkup_${input.nextCheckupDate}`,
        tone: 'warn',
        icon: '📅',
        title: '回檢日過囉',
        body: `回檢日（${input.nextCheckupDate}）已過 ${-d} 天 · 安排抽血看最新變化`,
      })
    } else if (d <= 21) {
      cards.push({
        id: `checkup_${input.nextCheckupDate}`,
        tone: 'info',
        icon: '📅',
        title: d === 0 ? '今天是回檢日' : '回檢日快到了',
        body: d === 0
          ? `今天（${input.nextCheckupDate}）是回檢日，記得抽血`
          : `${input.nextCheckupDate} · 還有 ${d} 天`,
      })
    }
  }

  // ── 3. macro 自動調整說明 ─────────────────────
  const adj = input.macroAdjustment
  if (adj && (adj.applied_by === 'system' || adj.trigger_source === 'trajectory' || adj.trigger_source === 'tdee_weekly')) {
    const appliedDate = adj.applied_at.slice(0, 10)
    const within = daysBetween(appliedDate, today)
    // ⚠️ 2026-09-19：「沒有新資訊」的卡只在第一天算消息，第二天起就是噪音。
    //
    // cron 每天都會寫一筆 log，所以「目標維持不變」「目標沒有動」這種卡
    // 在 7 天窗裡會**連續出現七天**，每天跟學員講同一句話。
    // Howard 的原話：「每天做的事情基本上都一樣，我到底要這系統幹嘛」——
    // 一個每天重複「沒事發生」的介面，正是他說他不想打開的那個東西。
    // （而且這張卡是我一小時前才加的，剛好犯了同一個病。）
    //
    // 真的有改到數字的調整 → 保留 7 天窗（那是他會想回頭看的事實）。
    // 沒改到數字（gate / 執行落差）→ 只給 1 天。
    const isNoChange = (adj.new_macros as Record<string, unknown> | null)?._blocked === true
      || (adj.new_macros as Record<string, unknown> | null)?._skipped === true
    const windowDays = isNoChange ? 1 : 7
    if (within >= 0 && within <= windowDays) {
      const oldCal = pickCalories(adj.old_macros)
      const newCal = pickCalories(adj.new_macros)
      const oldC = pickCarbs(adj.old_macros)
      const newC = pickCarbs(adj.new_macros)
      const parts: string[] = []
      if (oldCal != null && newCal != null && oldCal !== newCal) parts.push(`熱量 ${oldCal}→${newCal} kcal`)
      if (oldC != null && newC != null && oldC !== newC) parts.push(`碳水 ${oldC}→${newC} g`)
      // ⚠️ 2026-09-14：cron 對「引擎想調但決定不調」的情況**也會寫一筆 log**
      // （`new_macros: { _skipped: true, would_have_been: ... }`，見 app/api/cron/daily/route.ts
      // 的執行落差閘門）。那種 row 一樣是 applied_by=system + trigger_source=trajectory，
      // 於是整個被當成「調整了」渲染給學員看。實測 林宥任 的畫面上長這樣：
      //
      //   標題「你的目標自動調整了」
      //   內文「營養目標 · 原因：軌跡建議調整但**未套用**（執行落差）：…」
      //
      // 標題說調了、內文說沒調，同一張卡自相矛盾，而且「軌跡／執行落差／處方」
      // 是引擎內部詞彙，不是學員的話。分成兩種卡，並且把內部前綴拿掉。
      const skipped = (adj.new_macros as Record<string, unknown> | null)?._skipped === true
      // ⚠️ 2026-09-19：第二條同病的路徑。安全層擋掉調整時（`_blocked`）寫的 reason 是
      // 「軌跡建議調整但被安全層 gate：Cutting gate blocked (score 31): 🟡 游離睪固酮次優
      //  （72.8 pg/mL…）；🚨 荷爾蒙軸多指標異常…；🟢 胰島素敏感度頂尖…（含嚴重異常地板 -9）」
      // —— 三百多字的引擎內部推理，整串印在學員首頁上。Howard 的原話：
      // 「字那麼多看得很躁，也沒有什麼分段，很靠北，我根本不想看」。
      //
      // 這種 reason **不可能**靠清前綴變成人話（它本來就不是寫給學員看的），
      // 所以不轉述，只講學員需要知道的那一件事：目標沒動 + 為什麼 + 去哪看細節。
      const blocked = (adj.new_macros as Record<string, unknown> | null)?._blocked === true
      const reasonRaw = (adj.reason ?? '').replace(/^軌跡建議調整但未套用（執行落差）：\s*/, '').trim()

      if (blocked) {
        cards.push({
          id: `macro_${adj.applied_at}`,
          tone: 'info',
          icon: '🎯',
          title: '目標維持不變',
          body: '引擎本來要調，但你的健康數據顯示現在不適合',
          ...(input.clientCode ? { cta: { label: '看原因', href: `/c/${input.clientCode}/health/timeline` } } : {}),
        })
      } else if (skipped) {
        // 沒有可讀的理由就整張不出 —— 「你的目標沒有變」本身不是資訊
        if (!reasonRaw) {
          // 什麼都不推
        } else {
          cards.push({
            id: `macro_${adj.applied_at}`,
            tone: 'info',
            icon: '🎯',
            title: '你的目標沒有動，這是原因',
            body: reasonRaw,
          })
        }
      } else {
        const changeStr = parts.length ? parts.join('、') : '營養目標'
        const reasonStr = reasonRaw ? `原因：${reasonRaw}` : '系統依你的進度自動微調。'
        cards.push({
          id: `macro_${adj.applied_at}`,
          tone: 'info',
          icon: '🎯',
          title: '你的目標自動調整了',
          body: `${changeStr} · ${reasonStr}`,
        })
      }
    }
  }

  // ── 今天記錄的回聲 ──────────────────────────
  // 為什麼要有這張卡：記錄產生的回饋原本只有一個 toast，飛走就什麼都沒留。
  // 學員下次打開時，畫面上沒有任何「我上次來留下的東西」——這是不回來的理由之一
  // （打開 App 的四個理由：只有這裡有／這裡最快／它會叫我／上次留了東西在那）。
  // 這張卡把「他的紀錄」變成「他的答案」，而且留到明天，不是閃一下。
  // 誠實原則：資料不夠就不講。只有 1 筆不談平均、沒目標不談距離。
  const bw = (input.bodyData ?? [])
    .map(b => ({ date: b.date, weight: num(b.weight) }))
    .filter((b): b is { date: string; weight: number } => b.weight != null)
    .sort((a, b) => a.date.localeCompare(b.date))

  const todayEntry = bw.find(b => b.date === today)
  if (todayEntry) {
    const prior = bw.filter(b => b.date < today)
    const prev = prior[prior.length - 1]
    const bits: string[] = []

    if (prev) {
      const diff = todayEntry.weight - prev.weight
      const gap = daysBetween(prev.date, today)
      const sign = diff > 0 ? '+' : ''
      bits.push(`比${gap === 1 ? '昨天' : `上次（${gap} 天前）`} ${sign}${diff.toFixed(1)}`)
    }

    // 7 天平均：含今天往前 7 天，至少 3 筆才有意義
    const weekAgo = new Date(new Date(today + 'T00:00:00').getTime() - 6 * 86_400_000)
      .toISOString().slice(0, 10)
    const week = bw.filter(b => b.date >= weekAgo && b.date <= today)
    if (week.length >= 3) {
      const avg = week.reduce((sum, b) => sum + b.weight, 0) / week.length
      bits.push(`7 天平均 ${avg.toFixed(1)}（${week.length} 筆）`)
    }

    const target = num(input.targetWeight)
    if (target != null) {
      const remain = todayEntry.weight - target
      if (Math.abs(remain) >= 0.1) bits.push(`距目標 ${target} 還有 ${Math.abs(remain).toFixed(1)}`)
      else bits.push(`已達目標 ${target}`)
    }

    cards.push({
      id: `logged_weight_${today}_${todayEntry.weight}`,
      tone: 'info',
      icon: '⚖️',
      title: `你今天記了 ${todayEntry.weight} kg`,
      body: bits.length > 0
        ? bits.join(' · ')
        : '這是你的起點，之後所有判斷都跟它比',
    })
  }

  // ── 排序：按「要不要行動」而非「色調嚴重度」——管家先講該做的事、監看/報喜沉下去 ──
  // 回檢過期/今天(去抽血) → 目標調整了(要知道) → 回檢快到/偏離(多留意) → 要盯一下(純監看) → 進步了(報喜無動作)
  // 只動排序，不改任何血檢閾值/判讀/文字。上限 4。
  const priority = (c: FeedCard): number => {
    if (c.id.startsWith('checkup_')) return c.tone === 'warn' ? 0 : 2 // 過期/今天=0；快到=2
    if (c.id.startsWith('macro_')) return 1
    if (c.id.startsWith('logged_')) return 1  // 今天的紀錄回聲：他剛做的事，要看得到
    if (c.id.startsWith('lab_warn_')) return 2
    if (c.id.startsWith('lab_alert_')) return 3 // 「要盯一下·持續追蹤」＝純監看，讓給有動作的
    if (c.id.startsWith('lab_new_')) return 3   // 入庫回聲＝告知＋看報告，排在行動項後面
    if (c.id.startsWith('lab_win_')) return 4
    return 3
  }
  cards.sort((a, b) => priority(a) - priority(b))
  // ⚠️ 2026-09-19 結構性防線：**沒有任何一張卡可以在首頁倒一面牆。**
  //
  // 這是第三次同一種事故（`_skipped`、`_blocked`，都是把引擎內部推理直接當 body）。
  // 前兩次都是逐條去修產生端，但產生端會一直長出來 —— 任何人加一條新的
  // macro_adjustment_log reason，就又是一次。所以在出口統一把關。
  //
  // 超長就截斷而不是整張丟掉：卡片標題本身通常仍然有效
  // （「目標維持不變」是真的），壞的只有那串轉述。
  return cards.slice(0, 4).map(c => ({
    ...c,
    body: c.body.length > MAX_CARD_BODY ? c.body.slice(0, MAX_CARD_BODY - 1).trimEnd() + '…' : c.body,
  }))
}
