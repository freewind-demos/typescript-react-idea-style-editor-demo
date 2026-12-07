// src/components/IdeaEditor.tsx
// 纯 React 代码编辑器表面：自研行号槽、多图层高亮、语法着色渲染、多光标绘制、鼠标拖选与 IME 组合输入支持

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  computeLineBounds,
  extractSelectedText,
  lineAndColumn,
  normalizeSelections,
  toOrderedRange,
  wordRangeAt,
} from '../engine/textEditingEngine'
import {
  computeLineRect,
  DEFAULT_EDITOR_FONT_SPEC,
  EDITOR_FONT_FAMILY,
  EDITOR_FONT_SIZE,
  EDITOR_LINE_HEIGHT,
  EDITOR_PADDING_X,
  EDITOR_PADDING_Y,
  findColumnAtX,
  LineHighlightRect,
  measurePrefixWidth,
} from '../editor/textMeasure'
import { extractModifiers } from '../keymap/keymapModels'
import { HighlightSpan, KeyModifier, SelectionRange, TextRange } from '../types/editor'

// 编辑器组件输入属性
export interface IdeaEditorProps {
  text: string
  selections: SelectionRange[]
  syntaxSpans: HighlightSpan[]
  occurrenceRanges: TextRange[]
  searchRanges: TextRange[]
  activeSearchIndex: number | null
  bracketRanges: TextRange[]
  selectionModifier: KeyModifier | null
  isFocused: boolean
  focusRequestTick: number
  onSelectionsChange: (next: SelectionRange[]) => void
  onTextInput: (inserted: string) => void
  onBackspace: (byWord: boolean) => void
  onForwardDelete: (byWord: boolean) => void
  onNewline: () => void
  onIndent: (unindent: boolean) => void
  onHorizontalArrow: (direction: 'left' | 'right', extend: boolean) => void
  onVerticalArrow: (direction: 'up' | 'down', extend: boolean) => void
  onSelectAll: () => void
  onCutSelection: () => void
  onPaste: (pasted: string) => void
  onUndo: () => void
  onRedo: () => void
  onFocusChange: (focused: boolean) => void
  onFontSpecResolved?: (fontSpec: string) => void
}

// 将单行文本按语法高亮区间拆分成 React 片段
function renderHighlightedLine(
  lineText: string,
  lineBound: TextRange,
  spans: HighlightSpan[],
  startSpanIndex: { current: number },
): React.ReactNode {
  if (lineText.length === 0) {
    return '\u200b'
  }

  // 跳过完全在当前行之前的语法片段
  while (
    startSpanIndex.current < spans.length &&
    spans[startSpanIndex.current].end <= lineBound.start
  ) {
    startSpanIndex.current += 1
  }

  const parts: React.ReactNode[] = []
  let localPos = 0
  let idx = startSpanIndex.current

  while (idx < spans.length && spans[idx].start < lineBound.end) {
    const span = spans[idx]
    const spanStart = Math.max(localPos, span.start - lineBound.start)
    const spanEnd = Math.min(lineText.length, span.end - lineBound.start)

    if (spanStart > localPos) {
      parts.push(lineText.slice(localPos, spanStart))
    }
    if (spanEnd > spanStart) {
      parts.push(
        <span key={`${spanStart}-${span.category}`} className={`tok-${span.category}`}>
          {lineText.slice(spanStart, spanEnd)}
        </span>,
      )
      localPos = spanEnd
    }

    // 若片段延展到后续行，则保留指针供下一行继续使用
    if (span.end > lineBound.end) {
      startSpanIndex.current = idx
      break
    }
    idx += 1
    startSpanIndex.current = idx
  }

  if (localPos < lineText.length) {
    parts.push(lineText.slice(localPos))
  }

  return parts
}

export const IdeaEditor: React.FC<IdeaEditorProps> = ({
  text,
  selections,
  syntaxSpans,
  occurrenceRanges,
  searchRanges,
  activeSearchIndex,
  bracketRanges,
  selectionModifier,
  isFocused,
  focusRequestTick,
  onSelectionsChange,
  onTextInput,
  onBackspace,
  onForwardDelete,
  onNewline,
  onIndent,
  onHorizontalArrow,
  onVerticalArrow,
  onSelectAll,
  onCutSelection,
  onPaste,
  onUndo,
  onRedo,
  onFocusChange,
  onFontSpecResolved,
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const codeLayerRef = useRef<HTMLDivElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)

  // 运行时实际解析字体字符串（随系统字体回退链自动对齐）
  const [fontSpec, setFontSpec] = useState(DEFAULT_EDITOR_FONT_SPEC)
  // 输入法组合态标记与当前候选中字符
  const [isComposing, setIsComposing] = useState(false)
  const [compositionText, setCompositionText] = useState('')
  // 每次交互递增，重置光标闪烁相位，打字/移动时光标常亮
  const [blinkEpoch, setBlinkEpoch] = useState(0)

  // 鼠标拖拽选区状态
  const dragStateRef = useRef<{
    anchorOffset: number
    baseSelections: SelectionRange[]
    isMultiAppend: boolean
  } | null>(null)

  // 按行切分文本与起止偏移
  const lines = useMemo(() => text.split('\n'), [text])
  const lineBounds = useMemo(() => computeLineBounds(text), [text])
  const normSelections = useMemo(() => normalizeSelections(selections, text.length), [selections, text.length])

  // 当文本或选区变化时重置闪烁计时，保证操作时光标清晰可见
  useEffect(() => {
    setBlinkEpoch((prev) => prev + 1)
  }, [text, selections])

  // 读取 DOM 实际计算字体（不含 line-height），保证 Canvas 测量与屏幕排版 100% 像素对齐
  useLayoutEffect(() => {
    if (codeLayerRef.current) {
      const style = window.getComputedStyle(codeLayerRef.current)
      const resolved = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
      setFontSpec(resolved)
      onFontSpecResolved?.(resolved)
    }
  }, [onFontSpecResolved])

  // 外部请求恢复焦点（延后到下一帧，防止按钮或输入框的 Enter 按键事件串入隐藏 textarea）
  useEffect(() => {
    if (focusRequestTick > 0) {
      const rafId = window.requestAnimationFrame(() => {
        textareaRef.current?.focus({ preventScroll: true })
      })
      return () => window.cancelAnimationFrame(rafId)
    }
  }, [focusRequestTick])

  // 计算所有活跃光标像素位置与所在行集合
  const caretPositions = useMemo(() => {
    return normSelections.map((sel, index) => {
      const lc = lineAndColumn(sel.active, text)
      const lineText = lines[lc.line] ?? ''
      const x = EDITOR_PADDING_X + measurePrefixWidth(lineText, lc.column, fontSpec)
      const y = EDITOR_PADDING_Y + lc.line * EDITOR_LINE_HEIGHT
      return { index, line: lc.line, column: lc.column, x, y }
    })
  }, [normSelections, text, lines, fontSpec])

  // 收集当前有光标停留的行号集合，用于当前行浅底高亮与行号加亮
  const activeLines = useMemo(() => new Set(caretPositions.map((c) => c.line)), [caretPositions])

  // 主光标像素位置（用于隐藏 textarea 跟随定位与滚动跟随）
  const primaryCaret = caretPositions[0] ?? {
    index: 0,
    line: 0,
    column: 0,
    x: EDITOR_PADDING_X,
    y: EDITOR_PADDING_Y,
  }

  // 主光标超出可视区域时自动平滑滚动入视口
  useEffect(() => {
    const container = scrollRef.current
    if (!container) return

    const gutterWidth = 54
    const viewTop = container.scrollTop
    const viewBottom = viewTop + container.clientHeight
    const caretTop = primaryCaret.y
    const caretBottom = caretTop + EDITOR_LINE_HEIGHT

    if (caretTop < viewTop + EDITOR_PADDING_Y) {
      container.scrollTop = Math.max(0, caretTop - EDITOR_PADDING_Y)
    } else if (caretBottom > viewBottom - EDITOR_PADDING_Y) {
      container.scrollTop = caretBottom - container.clientHeight + EDITOR_PADDING_Y
    }

    const viewLeft = container.scrollLeft
    const codeViewportWidth = Math.max(120, container.clientWidth - gutterWidth)
    if (primaryCaret.x < viewLeft + EDITOR_PADDING_X) {
      container.scrollLeft = Math.max(0, primaryCaret.x - EDITOR_PADDING_X)
    } else if (primaryCaret.x > viewLeft + codeViewportWidth - 24) {
      container.scrollLeft = primaryCaret.x - codeViewportWidth + 32
    }
  }, [primaryCaret.x, primaryCaret.y])

  // 根据鼠标窗口坐标命中对应的全文字符偏移
  const offsetFromClientPoint = useCallback(
    (clientX: number, clientY: number): number => {
      const layer = codeLayerRef.current
      if (!layer) return 0
      const rect = layer.getBoundingClientRect()
      const relX = clientX - rect.left - EDITOR_PADDING_X
      const relY = clientY - rect.top - EDITOR_PADDING_Y
      const lineIdx = Math.min(Math.max(0, Math.floor(relY / EDITOR_LINE_HEIGHT)), lines.length - 1)
      const col = findColumnAtX(lines[lineIdx] ?? '', relX, fontSpec)
      return lineBounds[lineIdx].start + col
    },
    [lines, lineBounds, fontSpec],
  )

  // 鼠标按下：支持单击定位、双击选词、三击选行、Alt+点击增删光标与拖选
  const handleMouseDown = (event: React.MouseEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    textareaRef.current?.focus({ preventScroll: true })

    const clickedOffset = offsetFromClientPoint(event.clientX, event.clientY)

    // 双击选中当前单词
    if (event.detail === 2) {
      const word = wordRangeAt(clickedOffset, text)
      if (word) {
        onSelectionsChange([{ anchor: word.start, active: word.end }])
        return
      }
    }

    // 三击选中整行
    if (event.detail >= 3) {
      const { line } = lineAndColumn(clickedOffset, text)
      const bound = lineBounds[line]
      const end = bound.end < text.length ? bound.end + 1 : bound.end
      onSelectionsChange([{ anchor: bound.start, active: end }])
      return
    }

    // Alt + 点击切换或追加独立光标（IDEA 常用交互）
    if (event.altKey) {
      const existingIndex = normSelections.findIndex((sel) => {
        const ordered = toOrderedRange(sel)
        return ordered.start === ordered.end && ordered.start === clickedOffset
      })
      if (existingIndex >= 0 && normSelections.length > 1) {
        const next = normSelections.filter((_, idx) => idx !== existingIndex)
        onSelectionsChange(next)
        return
      }
      const next = [...normSelections, { anchor: clickedOffset, active: clickedOffset }]
      onSelectionsChange(next)
      dragStateRef.current = {
        anchorOffset: clickedOffset,
        baseSelections: normSelections,
        isMultiAppend: true,
      }
      return
    }

    // Shift + 点击从当前主光标锚点延伸选区
    if (event.shiftKey) {
      const anchor = normSelections[0]?.anchor ?? 0
      onSelectionsChange([{ anchor, active: clickedOffset }])
      dragStateRef.current = {
        anchorOffset: anchor,
        baseSelections: [],
        isMultiAppend: false,
      }
      return
    }

    // 普通单击定位单光标
    onSelectionsChange([{ anchor: clickedOffset, active: clickedOffset }])
    dragStateRef.current = {
      anchorOffset: clickedOffset,
      baseSelections: [],
      isMultiAppend: false,
    }
  }

  // 监听全局 mousemove / mouseup 完成拖拽拉选
  useEffect(() => {
    const handleMouseMove = (event: MouseEvent) => {
      const drag = dragStateRef.current
      if (!drag) return
      const activeOffset = offsetFromClientPoint(event.clientX, event.clientY)
      const nextSel: SelectionRange = { anchor: drag.anchorOffset, active: activeOffset }
      if (drag.isMultiAppend) {
        onSelectionsChange([...drag.baseSelections, nextSel])
      } else {
        onSelectionsChange([nextSel])
      }
    }

    const handleMouseUp = () => {
      dragStateRef.current = null
    }

    window.addEventListener('mousemove', handleMouseMove)
    window.addEventListener('mouseup', handleMouseUp)
    return () => {
      window.removeEventListener('mousemove', handleMouseMove)
      window.removeEventListener('mouseup', handleMouseUp)
    }
  }, [offsetFromClientPoint, onSelectionsChange])

  // 隐藏 textarea 键盘处理（仅处理常规编辑键；自定义 IDEA 快捷键由全局监听器优先处理）
  const handleTextareaKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.defaultPrevented) {
      return
    }
    // 中文等输入法处于组合态时完全放行，不拦截候选词按键
    if (event.nativeEvent.isComposing || isComposing || event.keyCode === 229) {
      return
    }

    const hasCmdOrCtrl = event.metaKey || event.ctrlKey

    // 预填充并选中占位空格，确保无选区时浏览器也会稳定触发原生 copy / cut 剪贴板事件
    if (hasCmdOrCtrl && !event.altKey && !event.shiftKey && (event.code === 'KeyC' || event.code === 'KeyX')) {
      const ta = textareaRef.current
      if (ta) {
        ta.value = ' '
        ta.setSelectionRange(0, 1)
        window.setTimeout(() => {
          if (textareaRef.current && textareaRef.current.value === ' ') {
            textareaRef.current.value = ''
          }
        }, 0)
      }
      return
    }

    // 撤销 / 重做
    if (hasCmdOrCtrl && !event.altKey && event.code === 'KeyZ') {
      event.preventDefault()
      if (event.shiftKey) {
        onRedo()
      } else {
        onUndo()
      }
      return
    }

    // 全选（Cmd/Ctrl + A）
    if (hasCmdOrCtrl && !event.altKey && !event.shiftKey && event.code === 'KeyA') {
      event.preventDefault()
      onSelectAll()
      return
    }

    // 方向键导航与可配置“跳转选中修饰键”扩选（未被快捷键体系优先消费时生效）
    const isArrowKey =
      event.code === 'ArrowLeft' ||
      event.code === 'ArrowRight' ||
      event.code === 'ArrowUp' ||
      event.code === 'ArrowDown'

    if (isArrowKey) {
      const mods = extractModifiers(event.nativeEvent)
      const extend =
        selectionModifier !== null && mods.length === 1 && mods[0] === selectionModifier
      if (mods.length === 0 || extend) {
        event.preventDefault()
        if (event.code === 'ArrowLeft') onHorizontalArrow('left', extend)
        else if (event.code === 'ArrowRight') onHorizontalArrow('right', extend)
        else if (event.code === 'ArrowUp') onVerticalArrow('up', extend)
        else onVerticalArrow('down', extend)
        return
      }
    }

    // Backspace / Delete
    if (event.code === 'Backspace') {
      event.preventDefault()
      onBackspace(event.altKey || event.ctrlKey)
      return
    }
    if (event.code === 'Delete') {
      event.preventDefault()
      onForwardDelete(event.altKey || event.ctrlKey)
      return
    }

    // Enter 换行
    if (event.code === 'Enter' && !hasCmdOrCtrl && !event.altKey && !event.shiftKey) {
      event.preventDefault()
      onNewline()
      return
    }

    // Tab / Shift+Tab 缩进
    if (event.code === 'Tab' && !hasCmdOrCtrl && !event.altKey) {
      event.preventDefault()
      onIndent(event.shiftKey)
    }
  }

  // 处理直接字符输入（非 IME 组合态）
  const handleInputChange = (event: React.ChangeEvent<HTMLTextAreaElement>) => {
    if (isComposing) return
    const val = event.target.value
    event.target.value = ''
    if (val) {
      onTextInput(val)
    }
  }

  // 输入法开始组合（如拼音输入开始）
  const handleCompositionStart = () => {
    setIsComposing(true)
    setCompositionText('')
  }

  // 输入法更新候选串
  const handleCompositionUpdate = (event: React.CompositionEvent<HTMLTextAreaElement>) => {
    setCompositionText(event.data)
  }

  // 输入法确认上屏，清理临时框并一次性写入全部光标
  const handleCompositionEnd = (event: React.CompositionEvent<HTMLTextAreaElement>) => {
    setIsComposing(false)
    setCompositionText('')
    if (textareaRef.current) {
      textareaRef.current.value = ''
    }
    if (event.data) {
      onTextInput(event.data)
    }
  }

  // 接管剪贴板复制、剪切与粘贴（支持多光标）
  const handleCopy = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    event.preventDefault()
    event.currentTarget.value = ''
    event.clipboardData.setData('text/plain', extractSelectedText(text, normSelections))
  }

  const handleCut = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    event.preventDefault()
    event.currentTarget.value = ''
    event.clipboardData.setData('text/plain', extractSelectedText(text, normSelections))
    onCutSelection()
  }

  const handlePaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    event.preventDefault()
    const pasted = event.clipboardData.getData('text/plain')
    if (pasted) {
      onPaste(pasted)
    }
  }

  // 预计算每行需要叠加的背景高亮矩形（选区、选中词全篇高亮、搜索结果、括号配对）
  const selectionRectsByLine = useMemo(() => {
    return lines.map((lineText, lineIdx) => {
      const bound = lineBounds[lineIdx]
      const rects: LineHighlightRect[] = []
      for (const sel of normSelections) {
        const ordered = toOrderedRange(sel)
        const rect = computeLineRect(lineIdx, lineText, bound, ordered, fontSpec)
        if (rect) rects.push(rect)
      }
      return rects
    })
  }, [lines, lineBounds, normSelections, fontSpec])

  const occurrenceRectsByLine = useMemo(() => {
    return lines.map((lineText, lineIdx) => {
      const bound = lineBounds[lineIdx]
      const rects: LineHighlightRect[] = []
      for (const range of occurrenceRanges) {
        const rect = computeLineRect(lineIdx, lineText, bound, range, fontSpec)
        if (rect) rects.push(rect)
      }
      return rects
    })
  }, [lines, lineBounds, occurrenceRanges, fontSpec])

  const searchRectsByLine = useMemo(() => {
    return lines.map((lineText, lineIdx) => {
      const bound = lineBounds[lineIdx]
      const rects: { rect: LineHighlightRect; isActive: boolean }[] = []
      searchRanges.forEach((range, idx) => {
        const rect = computeLineRect(lineIdx, lineText, bound, range, fontSpec)
        if (rect) {
          rects.push({ rect, isActive: idx === activeSearchIndex })
        }
      })
      return rects
    })
  }, [lines, lineBounds, searchRanges, activeSearchIndex, fontSpec])

  const bracketRectsByLine = useMemo(() => {
    return lines.map((lineText, lineIdx) => {
      const bound = lineBounds[lineIdx]
      const rects: LineHighlightRect[] = []
      for (const range of bracketRanges) {
        const rect = computeLineRect(lineIdx, lineText, bound, range, fontSpec)
        if (rect) rects.push(rect)
      }
      return rects
    })
  }, [lines, lineBounds, bracketRanges, fontSpec])

  // 计算代码画布最大像素宽度，确保超长行水平滚动正常
  const maxLineWidth = useMemo(() => {
    let maxW = 0
    for (const lineText of lines) {
      const w = measurePrefixWidth(lineText, lineText.length, fontSpec)
      if (w > maxW) maxW = w
    }
    return Math.ceil(maxW + EDITOR_PADDING_X * 2 + 40)
  }, [lines, fontSpec])

  const spanCursor = { current: 0 }

  return (
    <div
      ref={scrollRef}
      className={`idea-editor-scroll ${isFocused ? 'is-focused' : ''}`}
      onMouseDown={handleMouseDown}
    >
      <div
        className="idea-editor-canvas"
        style={{
          minHeight: lines.length * EDITOR_LINE_HEIGHT + EDITOR_PADDING_Y * 2,
        }}
      >
        {/* 左侧固定行号槽 */}
        <div
          className="idea-gutter"
          style={{
            paddingTop: EDITOR_PADDING_Y,
            paddingBottom: EDITOR_PADDING_Y,
            fontFamily: EDITOR_FONT_FAMILY,
            fontSize: EDITOR_FONT_SIZE,
            lineHeight: `${EDITOR_LINE_HEIGHT}px`,
          }}
        >
          {lines.map((_, lineIdx) => (
            <div
              key={lineIdx}
              className={`idea-gutter-line ${activeLines.has(lineIdx) ? 'is-active' : ''}`}
              style={{ height: EDITOR_LINE_HEIGHT }}
            >
              {lineIdx + 1}
            </div>
          ))}
        </div>

        {/* 右侧代码绘制区：底色高亮层 + 文本语法层 + 多光标层 + 跟随隐藏输入框 */}
        <div
          ref={codeLayerRef}
          className="idea-code-layer"
          style={{
            minWidth: maxLineWidth,
            padding: `${EDITOR_PADDING_Y}px ${EDITOR_PADDING_X}px`,
            fontFamily: EDITOR_FONT_FAMILY,
            fontSize: EDITOR_FONT_SIZE,
            lineHeight: `${EDITOR_LINE_HEIGHT}px`,
          }}
        >
          {/* 隐藏输入框跟随主光标坐标，让中文输入法候选窗准确贴在光标下方 */}
          <textarea
            ref={textareaRef}
            className="idea-hidden-textarea"
            aria-label="代码编辑输入框"
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            style={{
              left: primaryCaret.x,
              top: primaryCaret.y,
            }}
            onKeyDown={handleTextareaKeyDown}
            onChange={handleInputChange}
            onCompositionStart={handleCompositionStart}
            onCompositionUpdate={handleCompositionUpdate}
            onCompositionEnd={handleCompositionEnd}
            onCopy={handleCopy}
            onCut={handleCut}
            onPaste={handlePaste}
            onFocus={() => onFocusChange(true)}
            onBlur={() => onFocusChange(false)}
          />

          {/* 逐行渲染当前行高亮、辅助底色、选区与语法着色 */}
          {lines.map((lineText, lineIdx) => {
            const bound = lineBounds[lineIdx]
            const isActiveLine = activeLines.has(lineIdx)
            const top = EDITOR_PADDING_Y + lineIdx * EDITOR_LINE_HEIGHT

            return (
              <div
                key={lineIdx}
                className={`idea-line-row ${isActiveLine ? 'is-active' : ''}`}
                style={{
                  top,
                  height: EDITOR_LINE_HEIGHT,
                  paddingLeft: EDITOR_PADDING_X,
                  paddingRight: EDITOR_PADDING_X,
                }}
              >
                {/* 1. 全篇相同标识符浅黄底色 */}
                {occurrenceRectsByLine[lineIdx].map((rect, rIdx) => (
                  <span
                    key={`occ-${rIdx}`}
                    className="idea-bg-occurrence"
                    style={{ left: EDITOR_PADDING_X + rect.left, width: rect.width }}
                  />
                ))}

                {/* 2. 查找匹配橙色底色（区分当前命中与普通命中） */}
                {searchRectsByLine[lineIdx].map((item, rIdx) => (
                  <span
                    key={`search-${rIdx}`}
                    className={item.isActive ? 'idea-bg-search-active' : 'idea-bg-search'}
                    style={{ left: EDITOR_PADDING_X + item.rect.left, width: item.rect.width }}
                  />
                ))}

                {/* 3. 光标旁配对括号高亮框 */}
                {bracketRectsByLine[lineIdx].map((rect, rIdx) => (
                  <span
                    key={`bracket-${rIdx}`}
                    className="idea-bg-bracket"
                    style={{ left: EDITOR_PADDING_X + rect.left, width: rect.width }}
                  />
                ))}

                {/* 4. 选区蓝底高亮 */}
                {selectionRectsByLine[lineIdx].map((rect, rIdx) => (
                  <span
                    key={`sel-${rIdx}`}
                    className="idea-bg-selection"
                    style={{ left: EDITOR_PADDING_X + rect.left, width: rect.width }}
                  />
                ))}

                {/* 5. 语法着色前景文本 */}
                <span className="idea-line-text">
                  {renderHighlightedLine(lineText, bound, syntaxSpans, spanCursor)}
                </span>
              </div>
            )
          })}

          {/* 6. 多光标竖线层（通过 key={blinkEpoch} 让每次编辑后重新从实线开始闪烁） */}
          {isFocused && (
            <div key={blinkEpoch} className="idea-carets-layer">
              {caretPositions.map((caret) => (
                <span
                  key={caret.index}
                  className={`idea-caret ${caret.index === 0 ? 'is-primary' : ''}`}
                  style={{
                    left: caret.x,
                    top: caret.y + 2,
                    height: EDITOR_LINE_HEIGHT - 4,
                  }}
                />
              ))}
            </div>
          )}

          {/* 7. 输入法组合态预编辑文本浮层 */}
          {isComposing && compositionText && (
            <span
              className="idea-ime-preedit"
              style={{
                left: primaryCaret.x,
                top: primaryCaret.y,
                height: EDITOR_LINE_HEIGHT,
                lineHeight: `${EDITOR_LINE_HEIGHT}px`,
              }}
            >
              {compositionText}
            </span>
          )}
        </div>
      </div>
    </div>
  )
}
