import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

// E4：學員端 nutrition 元件一律就地確認，不准再用系統跳框（window.confirm 的框上寫著網址，看起來像錯誤訊息）
const DIR = join(__dirname, '..', '..', 'components', 'client', 'nutrition')

function files(dir: string): string[] {
  return readdirSync(dir).flatMap(n => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? files(p) : /\.(tsx?|jsx?)$/.test(n) ? [p] : []
  })
}

describe('components/client/nutrition 不用 window.confirm', () => {
  it('沒有任何 confirm( 呼叫', () => {
    const list = files(DIR)
    expect(list.length).toBeGreaterThan(0)
    const hits = list.filter(p => /\bconfirm\s*\(/.test(readFileSync(p, 'utf8')))
    expect(hits).toEqual([])
  })
})
