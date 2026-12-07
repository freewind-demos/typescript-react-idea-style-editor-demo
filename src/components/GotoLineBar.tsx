// src/components/GotoLineBar.tsx
// 内嵌跳转指定行输入条：支持 "行号" 或 "行号:列号" 格式，回车跳转、Esc 关闭

import React, { useEffect, useRef, useState } from 'react'

// 跳转行输入条属性
export interface GotoLineBarProps {
  currentLine: number
  currentColumn: number
  totalLines: number
  focusTick: number
  onJump: (line: number, column: number) => void
  onClose: () => void
}

// 解析 "18" 或 "18:5" 为 1-based 行号与列号
function parseLineColumnInput(raw: string): { line: number; column: number } | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const match = /^(\d+)(?::(\d+))?$/.exec(trimmed)
  if (!match) return null
  const line = Math.max(1, Number.parseInt(match[1], 10))
  const column = match[2] ? Math.max(1, Number.parseInt(match[2], 10)) : 1
  return { line, column }
}

export const GotoLineBar: React.FC<GotoLineBarProps> = ({
  currentLine,
  currentColumn,
  totalLines,
  focusTick,
  onJump,
  onClose,
}) => {
  const [value, setValue] = useState(`${currentLine}:${currentColumn}`)
  const inputRef = useRef<HTMLInputElement | null>(null)

  // 每次打开或重复触发时预填当前行列并全选聚焦
  useEffect(() => {
    setValue(`${currentLine}:${currentColumn}`)
    const timer = window.setTimeout(() => {
      const input = inputRef.current
      if (input) {
        input.focus()
        input.select()
      }
    }, 0)
    return () => window.clearTimeout(timer)
  }, [focusTick, currentLine, currentColumn])

  const parsed = parseLineColumnInput(value)

  const submitJump = () => {
    if (!parsed) return
    onJump(parsed.line, parsed.column)
  }

  return (
    <div className="idea-search-bar">
      <div className="idea-search-row">
        <span className="idea-goto-label">行:列</span>

        <input
          ref={inputRef}
          type="text"
          className="idea-input idea-input-sm"
          aria-label="跳转到行:列"
          placeholder={`1 ~ ${totalLines}（如 18 或 18:5）`}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              e.stopPropagation()
              submitJump()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              onClose()
            }
          }}
        />

        <span className="idea-search-count">共 {totalLines} 行</span>

        <button type="button" className="idea-btn" disabled={!parsed} onClick={submitJump}>
          跳转
        </button>

        <div className="idea-spacer" />

        <button type="button" className="idea-btn idea-btn-ghost" title="关闭" onClick={onClose}>
          ✕
        </button>
      </div>
    </div>
  )
}
