'use client'

// TrainingLog 的 RPE 趨勢圖：獨立成檔以便 next/dynamic 延後載 recharts，
// 不讓圖表套件擋住記組／勾選畫面。內容與原本 inline 版本完全相同。
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts'

export interface RpeChartPoint { date: string; RPE: number; type: string }

export default function RpeTrendChart({ data }: { data: RpeChartPoint[] }) {
  return (
    <ResponsiveContainer width="100%" height={200} minWidth={0}>
      <LineChart data={data}>
        <CartesianGrid strokeDasharray="3 3" />
        <XAxis dataKey="date" fontSize={11} />
        <YAxis domain={[0, 10]} ticks={[2, 4, 6, 8, 10]} fontSize={11} />
        <Tooltip
          formatter={(value: any, _name: any, props: any) => [
            `RPE ${value}（${props.payload.type}）`,
            ''
          ]}
        />
        <Line
          type="monotone"
          dataKey="RPE"
          stroke="#3D6E9E"
          strokeWidth={2}
          dot={{ r: 4, fill: '#3D6E9E', strokeWidth: 2, stroke: '#fff' }}
          activeDot={{ r: 6 }}
        />
      </LineChart>
    </ResponsiveContainer>
  )
}
