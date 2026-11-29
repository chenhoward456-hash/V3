'use client'

// DailyCheckIn 的打卡率趨勢圖：獨立成檔以便 next/dynamic 延後載 recharts，
// 打卡按鈕不必等圖表套件下載。內容與原本 inline 版本完全相同。
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell } from 'recharts'

export default function SupplementRateChart({ data, rateColor }: { data: { date: string; rate: number }[]; rateColor: (rate: number) => string }) {
  return (
    <ResponsiveContainer width="100%" height={160}>
      <BarChart data={data}>
        <CartesianGrid strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey="date" fontSize={11} tickLine={false} />
        <YAxis domain={[0, 100]} ticks={[0, 50, 100]} fontSize={11} tickFormatter={(v) => `${v}%`} tickLine={false} />
        <Tooltip formatter={(value) => [`${value}%`, '打卡率']} />
        <Bar dataKey="rate" radius={[4, 4, 0, 0]}>
          {data.map((entry, index) => (
            <Cell key={index} fill={rateColor(entry.rate)} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  )
}
