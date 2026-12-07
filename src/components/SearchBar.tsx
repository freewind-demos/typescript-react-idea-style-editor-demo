// src/components/SearchBar.tsx
// 内嵌查找与替换条：支持实时计数、上下跳转、Enter/Shift+Enter 导航、单条替换与全部替换

import React, { useEffect, useRef } from 'react'

// 查找替换栏组件属性
export interface SearchBarProps {
  query: string
  replaceQuery: string
  isReplaceMode: boolean
  matchCount: number
  activeMatchIndex: number | null
  focusTick: number
  onQueryChange: (nextQuery: string) => void
  onReplaceQueryChange: (nextReplace: string) => void
  onToggleReplaceMode: () => void
  onFindPrev: () => void
  onFindNext: () => void
  onReplaceCurrent: () => void
  onReplaceAll: () => void
  onClose: () => void
}

export const SearchBar: React.FC<SearchBarProps> = ({
  query,
  replaceQuery,
  isReplaceMode,
  matchCount,
  activeMatchIndex,
  focusTick,
  onQueryChange,
  onReplaceQueryChange,
  onToggleReplaceMode,
  onFindPrev,
  onFindNext,
  onReplaceCurrent,
  onReplaceAll,
  onClose,
}) => {
  const findInputRef = useRef<HTMLInputElement | null>(null)

  // 每次打开查找条或触发查找命令时自动聚焦输入框并全选现有关键字
  useEffect(() => {
    const input = findInputRef.current
    if (input) {
      input.focus()
      input.select()
    }
  }, [focusTick])

  // 格式化匹配计数显示文本
  const statusText = (() => {
    if (!query) return '0 / 0'
    if (matchCount === 0) return '无匹配'
    return `${(activeMatchIndex ?? 0) + 1} / ${matchCount}`
  })()

  // 查找框按键：Enter 下一个、Shift+Enter 上一个、Escape 关闭
  const handleFindKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      if (event.shiftKey) {
        onFindPrev()
      } else {
        onFindNext()
      }
    } else if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
    }
  }

  return (
    <div className="idea-search-bar">
      <div className="idea-search-row">
        <input
          ref={findInputRef}
          type="text"
          className="idea-input"
          placeholder="查找..."
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={handleFindKeyDown}
        />

        <span className="idea-search-count">{statusText}</span>

        <button
          type="button"
          className="idea-btn idea-btn-icon"
          title="上一个"
          disabled={matchCount === 0}
          onClick={onFindPrev}
        >
          ↑
        </button>

        <button
          type="button"
          className="idea-btn idea-btn-icon"
          title="下一个"
          disabled={matchCount === 0}
          onClick={onFindNext}
        >
          ↓
        </button>

        <button
          type="button"
          className={`idea-btn ${isReplaceMode ? 'is-active' : ''}`}
          onClick={onToggleReplaceMode}
        >
          替换
        </button>

        <div className="idea-spacer" />

        <button type="button" className="idea-btn idea-btn-ghost" title="关闭" onClick={onClose}>
          ✕
        </button>
      </div>

      {isReplaceMode && (
        <div className="idea-search-row">
          <input
            type="text"
            className="idea-input"
            placeholder="替换为..."
            value={replaceQuery}
            onChange={(e) => onReplaceQueryChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                onClose()
              } else if (e.key === 'Enter') {
                e.preventDefault()
                onReplaceCurrent()
              }
            }}
          />

          <button
            type="button"
            className="idea-btn"
            disabled={activeMatchIndex === null}
            onClick={onReplaceCurrent}
          >
            替换
          </button>

          <button
            type="button"
            className="idea-btn"
            disabled={matchCount === 0}
            onClick={onReplaceAll}
          >
            全部替换
          </button>
        </div>
      )}
    </div>
  )
}
