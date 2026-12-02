import React from 'react'
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import QuickActions from '@/components/client/QuickActions'

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
const sections = [
  { id: 'body', icon: '⚖️', label: 'Weight', completed: false },
  { id: 'nutrition', icon: '🍽️', label: 'Nutrition', completed: false },
  { id: 'training', icon: '🏋️', label: 'Training', completed: true },
  { id: 'wellness', icon: '💚', label: 'Wellness', completed: false },
]

// 加分區預設收起來 → 要先點開才看得到補品／感受／訓練／跳明細按鈕
const openBonus = () => fireEvent.click(screen.getByText('加分（可選）'))

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------
describe('QuickActions', () => {
  it('renders all actions (completed and uncompleted)', () => {
    render(<QuickActions enabledSections={sections} onNavigate={vi.fn()} />)
    openBonus()

    expect(screen.getByText('Weight')).toBeInTheDocument()
    expect(screen.getByText('Nutrition')).toBeInTheDocument()
    expect(screen.getByText('Wellness')).toBeInTheDocument()
    // Training is completed but still shown (with a check icon)
    expect(screen.getByText('Training')).toBeInTheDocument()
  })

  it('calls onNavigate with the correct section id when clicked', () => {
    const onNavigate = vi.fn()
    render(<QuickActions enabledSections={sections} onNavigate={onNavigate} />)
    openBonus()

    fireEvent.click(screen.getByText('Weight'))
    expect(onNavigate).toHaveBeenCalledWith('body')

    fireEvent.click(screen.getByText('Wellness'))
    expect(onNavigate).toHaveBeenCalledWith('wellness')

    expect(onNavigate).toHaveBeenCalledTimes(2)
  })

  it('no longer shows a x/y progress bar or "all done" — all sections done is not the bar', () => {
    const allDone = sections.map(s => ({ ...s, completed: true }))
    render(<QuickActions enabledSections={allDone} onNavigate={vi.fn()} />)
    openBonus()

    expect(screen.queryByText('今天全部完成')).not.toBeInTheDocument()
    expect(screen.queryByText(/今天完成/)).not.toBeInTheDocument()
  })

  it('keeps the weight input outside the bonus area, and bonus rows collapsed by default', () => {
    render(
      <QuickActions
        enabledSections={sections}
        onNavigate={vi.fn()}
        showQuickWeight
        onQuickWeight={vi.fn().mockResolvedValue(true)}
        showQuickSupplements
        onQuickSupplements={vi.fn().mockResolvedValue(true)}
        bonusSlot={<div>nutrition-intake-card</div>}
      />
    )

    // 體重：不用點開就在
    expect(screen.getByLabelText('今天體重 (kg)')).toBeInTheDocument()
    // 加分：預設收起來
    expect(screen.queryByText('今天補品')).not.toBeInTheDocument()
    expect(screen.queryByText('Weight')).not.toBeInTheDocument()
    expect(screen.queryByText('nutrition-intake-card')).not.toBeInTheDocument()

    openBonus()
    expect(screen.getByText('今天補品')).toBeInTheDocument()
    expect(screen.getByText('Weight')).toBeInTheDocument()
    expect(screen.getByText('nutrition-intake-card')).toBeInTheDocument()
  })

  it('2026-12-02：必做說明跟體重輸入框同一張卡；「＋ 記一餐」排在體重卡後面、加分區外面', () => {
    render(
      <QuickActions
        enabledSections={sections}
        onNavigate={vi.fn()}
        showQuickWeight
        onQuickWeight={vi.fn().mockResolvedValue(true)}
        mustDoSlot={<p>今天只有一件必做 · 量早晨體重</p>}
        afterWeightSlot={<div data-testid="meal-entry">＋ 記一餐</div>}
      />
    )
    const card = screen.getByTestId('quick-weight-card')
    const mustDo = screen.getByText(/今天只有一件必做/)
    const input = screen.getByLabelText('今天體重 (kg)')
    expect(card).toContainElement(mustDo)
    expect(card).toContainElement(input)
    // 中間沒有夾記一餐：記一餐不在體重卡裡，且在卡片之後
    const meal = screen.getByTestId('meal-entry')
    expect(card).not.toContainElement(meal)
    expect(card.compareDocumentPosition(meal) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // 加分區還收著，記一餐照樣看得到
    expect(screen.queryByText('Weight')).not.toBeInTheDocument()
    expect(meal).toBeVisible()
    // 體重列右邊留空給右下角 AI 顧問浮動鈕，「記錄」不會被蓋住
    expect(screen.getByTestId('quick-weight-row').className).toMatch(/\bpr-14\b/)
  })

  it('2026-12-02 正式站（375×667）：順序＝必做體重卡 →「＋ 記一餐」→ 一句判定（headlineSlot）→ 加分區', () => {
    render(
      <QuickActions
        enabledSections={sections}
        onNavigate={vi.fn()}
        showQuickWeight
        onQuickWeight={vi.fn().mockResolvedValue(true)}
        mustDoSlot={<p>今天只有一件必做 · 量早晨體重</p>}
        afterWeightSlot={<div data-testid="meal-entry">＋ 記一餐</div>}
        headlineSlot={<section data-testid="headline">有在記錄，保持</section>}
      />
    )
    const card = screen.getByTestId('quick-weight-card')
    const meal = screen.getByTestId('meal-entry')
    const headline = screen.getByTestId('headline')
    const bonus = screen.getByText('加分（可選）')
    const follows = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(follows(card, meal)).toBe(true)
    expect(follows(meal, headline)).toBe(true)
    expect(follows(headline, bonus)).toBe(true)
    // 判定卡不在體重卡裡，也沒被收進加分區
    expect(card).not.toContainElement(headline)
    expect(headline).toBeVisible()
  })

  it('opens the bonus area by default when bonusDefaultOpen is set', () => {
    render(<QuickActions enabledSections={sections} onNavigate={vi.fn()} bonusDefaultOpen />)
    expect(screen.getByText('Weight')).toBeInTheDocument()
  })

  it('renders nothing when enabledSections is empty', () => {
    const { container } = render(
      <QuickActions enabledSections={[]} onNavigate={vi.fn()} />
    )

    expect(container.innerHTML).toBe('')
  })

  it('renders icons alongside labels', () => {
    render(<QuickActions enabledSections={sections} onNavigate={vi.fn()} />)
    openBonus()

    expect(screen.getByText('⚖️')).toBeInTheDocument()
    expect(screen.getByText('🍽️')).toBeInTheDocument()
    expect(screen.getByText('💚')).toBeInTheDocument()
  })
})
