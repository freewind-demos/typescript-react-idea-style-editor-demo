// src/components/OutlinePopover.tsx
// 文件大纲浮层：不带过滤输入框，直接展示当前文件的完整符号/字段层级列表，支持键盘上下键与点击跳转

import React, { useEffect, useRef, useState } from 'react'
import { OutlineItem, OutlineItemKind } from '../types/editor'

// 符号类型对应的短字母徽章
const KIND_BADGE: Record<OutlineItemKind, string> = {
  interface: 'I',
  class: 'C',
  struct: 'S',
  property: 'P',
  method: 'M',
  function: 'F',
  variable: 'V',
  heading: 'H',
}

// 大纲浮层属性
export interface OutlinePopoverProps {
  fileName: string
  shortcutLabel: string
  items: OutlineItem[]
  currentOffset: number
  onSelect: (item: OutlineItem) => void
  onClose: () => void
}

export const OutlinePopover: React.FC<OutlinePopoverProps> = ({
  fileName,
  shortcutLabel,
  items,
  currentOffset,
  onSelect,
  onClose,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null)

  // 默认高亮距离当前光标最近的前置或首个大纲符号
  const initialIndex = (() => {
    if (items.length === 0) return -1
    let best = 0
    for (let i = 0; i < items.length; i += 1) {
      if (items[i].offset <= currentOffset) best = i
      else break
    }
    return best
  })()

  const [activeIndex, setActiveIndex] = useState<number>(initialIndex)

  // 打开时聚焦浮层以支持 ↑/↓/Enter/Esc 键盘操作
  useEffect(() => {
    const timer = window.setTimeout(() => {
      containerRef.current?.focus()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [])

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
      return
    }

    if (items.length === 0) return

    if (event.key === 'ArrowDown') {
      event.preventDefault()
      event.stopPropagation()
      setActiveIndex((idx) => (idx + 1) % items.length)
      return
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault()
      event.stopPropagation()
      setActiveIndex((idx) => (idx - 1 + items.length) % items.length)
      return
    }

    if (event.key === 'Enter' && activeIndex >= 0 && items[activeIndex]) {
      event.preventDefault()
      event.stopPropagation()
      onSelect(items[activeIndex])
    }
  }

  return (
    <div
      className="idea-outline-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose()
        }
      }}
    >
      <div
        ref={containerRef}
        className="idea-outline-popover"
        role="dialog"
        aria-modal="true"
        aria-label="文件大纲"
        tabIndex={-1}
        onKeyDown={handleKeyDown}
      >
        <div className="idea-outline-header">
          <span className="idea-outline-filename">{fileName}</span>
          {shortcutLabel && <span className="idea-outline-shortcut">{shortcutLabel}</span>}
          <div className="idea-spacer" />
          <button type="button" className="idea-btn idea-btn-ghost" title="关闭" onClick={onClose}>
            ✕
          </button>
        </div>

        <div className="idea-outline-list">
          {items.length === 0 ? (
            <div className="idea-outline-empty">当前文档暂无大纲符号</div>
          ) : (
            items.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                className={`idea-outline-item ${idx === activeIndex ? 'is-active' : ''}`}
                style={{ paddingLeft: 12 + item.depth * 18 }}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => onSelect(item)}
              >
                <span className={`idea-outline-badge kind-${item.kind}`}>
                  {KIND_BADGE[item.kind]}
                </span>
                <span className="idea-outline-name">{item.name}</span>
                <span className="idea-outline-line">:{item.line}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
