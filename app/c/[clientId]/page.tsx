import { preload } from 'react-dom'
import StudentDashboard from './StudentDashboard'

// 學員首頁：server component 外殼，只負責「趁瀏覽器還在下載 JS 時就先抓資料」。
// 原本要等 JS 下載 + hydrate 完，SWR 才開始打 /api/clients；這裡在 HTML 就發 preload，
// 讓 API 跟 JS 平行下載。實際畫面/邏輯全在 StudentDashboard（'use client'，內容未改）。
//
// ⚠️ URL 必須與實際 fetch 的字串「完全一致」才吃得到預載：
//   - hooks/useClientData.ts 的 SWR key：`/api/clients?clientId=${clientId}`（未 encode）
//   - components/ConsentGate.tsx：`/api/consent?clientId=${encodeURIComponent(clientId)}`
// 兩邊都是預設 fetch(url)（mode cors、credentials same-origin）→ 對應 crossOrigin 'anonymous'。
const CLIENT_ID_RE = /^[a-zA-Z0-9_-]{8,20}$/

export default async function Page({ params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params
  if (CLIENT_ID_RE.test(clientId)) {
    preload(`/api/clients?clientId=${clientId}`, { as: 'fetch', crossOrigin: 'anonymous' })
    preload(`/api/consent?clientId=${encodeURIComponent(clientId)}`, { as: 'fetch', crossOrigin: 'anonymous' })
  }
  return <StudentDashboard />
}
