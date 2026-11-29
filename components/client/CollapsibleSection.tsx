'use client'

import { useState, useRef, useEffect } from 'react'
import { ChevronDown, Check } from 'lucide-react'

interface CollapsibleSectionProps {
  id: string
  icon?: string
  title: string
  isCompleted: boolean
  summaryLine?: string
  isToday: boolean
  defaultOpen?: boolean
  /** true 時強制展開（例：課表卡按「開始訓練」，記組畫面在這個區塊裡） */
  forceOpen?: boolean
  children: React.ReactNode
}

export default function CollapsibleSection({
  id,
  icon,
  title,
  isCompleted,
  summaryLine,
  isToday,
  defaultOpen,
  forceOpen,
  children,
}: CollapsibleSectionProps) {
  // Auto-collapse completed sections only when viewing today
  const shouldAutoCollapse = isToday && isCompleted && !defaultOpen
  const [isOpen, setIsOpen] = useState(!shouldAutoCollapse)
  const contentRef = useRef<HTMLDivElement>(null)
  const [contentHeight, setContentHeight] = useState<number | undefined>(undefined)

  // Update collapse state when completion status changes (only for today)
  useEffect(() => {
    if (isToday && isCompleted && !defaultOpen) {
      setIsOpen(false)
    }
  }, [isCompleted, isToday, defaultOpen])

  useEffect(() => {
    if (forceOpen) setIsOpen(true)
  }, [forceOpen])

  // Past dates: always expanded, no collapse behavior
  useEffect(() => {
    if (!isToday) {
      setIsOpen(true)
    }
  }, [isToday])

  // Measure content height for smooth animation
  useEffect(() => {
    if (contentRef.current) {
      const observer = new ResizeObserver((entries) => {
        for (const entry of entries) {
          setContentHeight(entry.contentRect.height)
        }
      })
      observer.observe(contentRef.current)
      return () => observer.disconnect()
    }
  }, [])

  const toggle = () => {
    if (!isToday) return // Don't allow collapse on past dates
    setIsOpen(prev => !prev)
  }

  // 延後掛載：折疊區塊首屏不渲染 children（重元件不 mount），第一次展開後才掛、之後保留。
  // 這是首屏提速關鍵——已完成日體重/飲食/補品/感受/訓練預設折疊，原本全在首屏 mount。
  const hasOpenedRef = useRef(false)
  if (isOpen || forceOpen) hasOpenedRef.current = true
  const shouldRenderChildren = isOpen || !!forceOpen || hasOpenedRef.current

  return (
    <div id={id} className="scroll-mt-4 mb-3">
      {/* Clickable header — only interactive on today */}
      {isToday && (
        <button
          onClick={toggle}
          className="w-full flex items-center gap-2 px-4 py-2.5 rounded-t-2xl bg-white border-b border-slate-200 hover:bg-gray-50 transition-colors"
          aria-expanded={isOpen}
          aria-controls={`${id}-content`}
        >
          {icon && <span className="text-base">{icon}</span>}
          <span className="text-sm font-semibold text-gray-800 flex-1 text-left">{title}</span>
          {isCompleted && (
            <span className="flex items-center justify-center w-5 h-5 rounded-full bg-emerald-100">
              <Check size={12} className="text-emerald-600" />
            </span>
          )}
          <ChevronDown
            size={16}
            className={`text-text-3 transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`}
          />
        </button>
      )}

      {/* Summary line — shown when collapsed + completed */}
      {isToday && !isOpen && isCompleted && summaryLine && (
        <button
          onClick={toggle}
          className="w-full text-left px-4 py-2 bg-emerald-50 rounded-b-2xl border-t-0"
        >
          <p className="text-xs text-emerald-700">{summaryLine}</p>
        </button>
      )}

      {/* Collapsible content */}
      <div
        id={`${id}-content`}
        className="overflow-hidden transition-[max-height] duration-300 ease-in-out"
        style={{
          maxHeight: isOpen ? (contentHeight != null ? `${contentHeight + 16}px` : '5000px') : '0px',
        }}
      >
        <div ref={contentRef}>
          {shouldRenderChildren && children}
        </div>
      </div>
    </div>
  )
}
