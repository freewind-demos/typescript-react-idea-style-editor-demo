// src/engine/textEditingEngine.ts
// 纯函数式文本与多光标变换引擎：实现行操作、词导航、普通打字/退格、IDEA 可逆多光标与全篇检索

import { findColumnAtX, measurePrefixWidth } from '../editor/textMeasure'
import {
  CaretDirection,
  ColumnCaretAnchor,
  HorizontalDirection,
  SelectionRange,
  TextEditResult,
  TextRange,
} from '../types/editor'

// 将偏移量安全裁剪到 [0, limit] 范围内
export function clampOffset(offset: number, limit: number): number {
  return Math.min(Math.max(offset, 0), Math.max(0, limit))
}

// 将带方向的选区转换为有序区间 [start, end]
export function toOrderedRange(sel: SelectionRange, limit?: number): TextRange {
  const a = limit === undefined ? sel.anchor : clampOffset(sel.anchor, limit)
  const b = limit === undefined ? sel.active : clampOffset(sel.active, limit)
  return { start: Math.min(a, b), end: Math.max(a, b) }
}

// 从有序区间构造折叠光标（长度为 0）
export function collapsed(offset: number): SelectionRange {
  return { anchor: offset, active: offset }
}

// 规范化并合并重叠或重复的多光标选区，保证按起始位置升序排列
export function normalizeSelections(selections: SelectionRange[], limit: number): SelectionRange[] {
  if (selections.length === 0) {
    return [collapsed(0)]
  }

  // 先裁剪并按起始位置排序
  const clamped = selections
    .map((sel) => ({
      anchor: clampOffset(sel.anchor, limit),
      active: clampOffset(sel.active, limit),
    }))
    .sort((a, b) => {
      const ra = toOrderedRange(a)
      const rb = toOrderedRange(b)
      return ra.start !== rb.start ? ra.start - rb.start : ra.end - rb.end
    })

  // 合并重叠区间或相同位置的光标，避免同一字符被多个光标重复修改
  const merged: SelectionRange[] = []
  for (const current of clamped) {
    const prev = merged[merged.length - 1]
    if (!prev) {
      merged.push(current)
      continue
    }

    const prevRange = toOrderedRange(prev)
    const currRange = toOrderedRange(current)
    const isSameCaret = prevRange.start === prevRange.end && currRange.start === currRange.end && prevRange.start === currRange.start
    const isOverlapping = currRange.start < prevRange.end

    if (isSameCaret || isOverlapping) {
      const start = Math.min(prevRange.start, currRange.start)
      const end = Math.max(prevRange.end, currRange.end)
      const forward = current.active >= current.anchor
      merged[merged.length - 1] = forward ? { anchor: start, active: end } : { anchor: end, active: start }
    } else {
      merged.push(current)
    }
  }

  return merged
}

// 计算全文每行的起止偏移（不含结尾 \n）
export function computeLineBounds(text: string): TextRange[] {
  const bounds: TextRange[] = []
  let lineStart = 0

  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      bounds.push({ start: lineStart, end: i })
      lineStart = i + 1
    }
  }

  // 追加最后一行（即使末尾为 \n 也会有一个空的尾行）
  bounds.push({ start: lineStart, end: text.length })
  return bounds
}

// 将字符偏移转换为 0-based (line, column)
export function lineAndColumn(offset: number, text: string): { line: number; column: number } {
  const safe = clampOffset(offset, text.length)
  let line = 0
  let lineStart = 0

  for (let i = 0; i < safe; i += 1) {
    if (text.charCodeAt(i) === 10) {
      line += 1
      lineStart = i + 1
    }
  }

  return { line, column: safe - lineStart }
}

// 将 0-based (line, column) 还原为字符偏移，自动夹紧到目标行有效长度内
export function offsetAt(line: number, column: number, text: string): number {
  const lines = computeLineBounds(text)
  const safeLine = clampOffset(line, lines.length - 1)
  const bound = lines[safeLine]
  const lineLength = bound.end - bound.start
  return bound.start + clampOffset(column, lineLength)
}

// 判断字符是否为标识符/单词字符（字母、数字、下划线、$、中文等非空白非标点字符）
function isWordCharCode(code: number): boolean {
  if (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 95 || // _
    code === 36 // $
  ) {
    return true
  }
  // 将中文等常见汉字区间视作单词字符，方便中文字符串内选词
  return code >= 0x4e00 && code <= 0x9fff
}

// 判断字符是否为空白字符
function isWhitespaceCode(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13
}

// 对字符分类：0 空白、1 单词字符、2 标点符号
function charCategory(code: number): number {
  if (isWhitespaceCode(code)) return 0
  if (isWordCharCode(code)) return 1
  return 2
}

// 查找指定位置所在的单词范围
export function wordRangeAt(offset: number, text: string): TextRange | null {
  if (text.length === 0) return null

  const safe = clampOffset(offset, text.length)
  let anchor = Math.min(safe, text.length - 1)

  // 若光标紧挨单词右侧，则回退一格捕获该单词
  if (!isWordCharCode(text.charCodeAt(anchor)) && anchor > 0 && isWordCharCode(text.charCodeAt(anchor - 1))) {
    anchor -= 1
  }

  if (!isWordCharCode(text.charCodeAt(anchor))) {
    return null
  }

  let start = anchor
  while (start > 0 && isWordCharCode(text.charCodeAt(start - 1))) {
    start -= 1
  }

  let end = anchor + 1
  while (end < text.length && isWordCharCode(text.charCodeAt(end))) {
    end += 1
  }

  return { start, end }
}

// 取得某行开头连续空白字符长度
function leadingIndentLength(text: string, bound: TextRange): number {
  let pos = bound.start
  while (pos < bound.end && (text[pos] === ' ' || text[pos] === '\t')) {
    pos += 1
  }
  return pos - bound.start
}

// 取得某行开头缩进字符串
function leadingIndentString(text: string, bound: TextRange): string {
  return text.slice(bound.start, bound.start + leadingIndentLength(text, bound))
}

// MARK: - 导航与词跳转（支持全部激活光标同步移动）

// IDEA Smart Home：若光标不在首个非空白字符处，先跳到首个非空白处；若已在，则跳到第 0 列
export function moveToLineStart(text: string, selections: SelectionRange[], extendSelection = false): SelectionRange[] {
  const bounds = computeLineBounds(text)
  return normalizeSelections(selections, text.length).map((sel) => {
    const { line } = lineAndColumn(sel.active, text)
    const bound = bounds[line]
    const smartOffset = bound.start + leadingIndentLength(text, bound)
    const target = sel.active === smartOffset ? bound.start : smartOffset
    return extendSelection ? { anchor: sel.anchor, active: target } : collapsed(target)
  })
}

// 跳到当前行尾（换行符之前）
export function moveToLineEnd(text: string, selections: SelectionRange[], extendSelection = false): SelectionRange[] {
  const bounds = computeLineBounds(text)
  return normalizeSelections(selections, text.length).map((sel) => {
    const { line } = lineAndColumn(sel.active, text)
    const target = bounds[line].end
    return extendSelection ? { anchor: sel.anchor, active: target } : collapsed(target)
  })
}

// 跳到文件头（支持按住选中修饰键延伸当前主选区）
export function moveToFileStart(
  text = '',
  selections: SelectionRange[] = [],
  extendSelection = false,
): SelectionRange[] {
  if (!extendSelection) {
    return [collapsed(0)]
  }
  const norm = normalizeSelections(selections, text.length)
  const anchor = norm[0]?.anchor ?? 0
  return [{ anchor, active: 0 }]
}

// 跳到文件尾（支持按住选中修饰键延伸当前主选区）
export function moveToFileEnd(
  text: string,
  selections: SelectionRange[] = [],
  extendSelection = false,
): SelectionRange[] {
  if (!extendSelection) {
    return [collapsed(text.length)]
  }
  const norm = normalizeSelections(selections, text.length)
  const anchor = norm[norm.length - 1]?.anchor ?? 0
  return [{ anchor, active: text.length }]
}

// 计算从某偏移向左跳一个词的新偏移
function stepWordLeft(text: string, offset: number): number {
  let pos = clampOffset(offset, text.length)
  while (pos > 0 && isWhitespaceCode(text.charCodeAt(pos - 1))) {
    pos -= 1
  }
  if (pos > 0) {
    const cat = charCategory(text.charCodeAt(pos - 1))
    while (pos > 0 && charCategory(text.charCodeAt(pos - 1)) === cat) {
      pos -= 1
    }
  }
  return pos
}

// 计算从某偏移向右跳一个词的新偏移
function stepWordRight(text: string, offset: number): number {
  let pos = clampOffset(offset, text.length)
  while (pos < text.length && isWhitespaceCode(text.charCodeAt(pos))) {
    pos += 1
  }
  if (pos < text.length) {
    const cat = charCategory(text.charCodeAt(pos))
    while (pos < text.length && charCategory(text.charCodeAt(pos)) === cat) {
      pos += 1
    }
  }
  return pos
}

// 向前跳一个词
export function moveWordLeft(text: string, selections: SelectionRange[], extendSelection = false): SelectionRange[] {
  return normalizeSelections(selections, text.length).map((sel) => {
    const next = stepWordLeft(text, sel.active)
    return extendSelection ? { anchor: sel.anchor, active: next } : collapsed(next)
  })
}

// 向后跳一个词
export function moveWordRight(text: string, selections: SelectionRange[], extendSelection = false): SelectionRange[] {
  return normalizeSelections(selections, text.length).map((sel) => {
    const next = stepWordRight(text, sel.active)
    return extendSelection ? { anchor: sel.anchor, active: next } : collapsed(next)
  })
}

// 左右移动单字符（支持 Shift 扩选，并在无 Shift 时按选区边界折叠）
export function moveHorizontally(
  direction: HorizontalDirection,
  text: string,
  selections: SelectionRange[],
  extendSelection: boolean,
): SelectionRange[] {
  const norm = normalizeSelections(selections, text.length).map((sel) => {
    const range = toOrderedRange(sel)
    if (!extendSelection && range.start !== range.end) {
      return collapsed(direction === 'left' ? range.start : range.end)
    }
    const delta = direction === 'left' ? -1 : 1
    const nextActive = clampOffset(sel.active + delta, text.length)
    return extendSelection ? { anchor: sel.anchor, active: nextActive } : collapsed(nextActive)
  })
  return normalizeSelections(norm, text.length)
}

// 上下移动光标（按视觉水平像素坐标跨行对齐，支持 Shift 扩选与多光标同步升降）
export function moveVertically(
  direction: CaretDirection,
  text: string,
  selections: SelectionRange[],
  extendSelection: boolean,
  fontSpec: string,
): SelectionRange[] {
  const bounds = computeLineBounds(text)
  const lines = text.split('\n')
  const norm = normalizeSelections(selections, text.length).map((sel) => {
    const { line, column } = lineAndColumn(sel.active, text)
    const nextLine = direction === 'up' ? Math.max(0, line - 1) : Math.min(bounds.length - 1, line + 1)
    let nextOffset: number
    if (nextLine === line) {
      nextOffset = direction === 'up' ? 0 : text.length
    } else {
      const targetX = measurePrefixWidth(lines[line] ?? '', column, fontSpec)
      const targetCol = findColumnAtX(lines[nextLine] ?? '', targetX, fontSpec)
      nextOffset = bounds[nextLine].start + targetCol
    }
    return extendSelection ? { anchor: sel.anchor, active: nextOffset } : collapsed(nextOffset)
  })
  return normalizeSelections(norm, text.length)
}

// MARK: - 行编辑操作（支持多光标）

// 收集选区覆盖到的不重复行号（升序）
function uniqueSelectedLines(text: string, selections: SelectionRange[]): number[] {
  const norm = normalizeSelections(selections, text.length)
  const lineSet = new Set<number>()

  for (const sel of norm) {
    const range = toOrderedRange(sel)
    const startLine = lineAndColumn(range.start, text).line
    let endLine = lineAndColumn(range.end, text).line
    // 若非空选区恰好落在下一行第 0 列，不把下一行算作选中行
    if (range.end > range.start && lineAndColumn(range.end, text).column === 0) {
      endLine = Math.max(startLine, endLine - 1)
    }
    for (let l = startLine; l <= endLine; l += 1) {
      lineSet.add(l)
    }
  }

  return Array.from(lineSet).sort((a, b) => a - b)
}

// 删除光标所在整行（支持多光标，同一行仅删一次）
export function deleteLines(text: string, selections: SelectionRange[]): TextEditResult {
  const lines = text.split('\n')
  const targetLines = uniqueSelectedLines(text, selections)
  const norm = normalizeSelections(selections, text.length)
  const primaryCol = lineAndColumn(norm[0].active, text).column

  // 从后往前删除行，避免索引偏移
  for (let i = targetLines.length - 1; i >= 0; i -= 1) {
    const lineIdx = targetLines[i]
    if (lines.length === 1) {
      lines[0] = ''
    } else {
      lines.splice(lineIdx, 1)
    }
  }

  const newText = lines.join('\n')
  // 计算删除后各光标尽量保持在原行原列的位置
  let removedBefore = 0
  const nextSelections = targetLines.map((origLine) => {
    const adjustedLine = Math.min(origLine - removedBefore, lines.length - 1)
    removedBefore += 1
    return collapsed(offsetAt(adjustedLine, primaryCol, newText))
  })

  return {
    text: newText,
    selections: normalizeSelections(nextSelections, newText.length),
  }
}

// 复制当前行到下方（保留光标在复制行中的列偏移）
export function duplicateLines(text: string, selections: SelectionRange[]): TextEditResult {
  const lines = text.split('\n')
  const norm = normalizeSelections(selections, text.length)
  const targetLines = uniqueSelectedLines(text, norm)
  let insertedCount = 0
  const nextCarets: { line: number; column: number }[] = []

  for (const origLine of targetLines) {
    const currentIdx = origLine + insertedCount
    // 取原始行内对应的首个光标列号
    const matching = norm.find((sel) => lineAndColumn(sel.active, text).line === origLine)
    const col = matching ? lineAndColumn(matching.active, text).column : 0
    lines.splice(currentIdx + 1, 0, lines[currentIdx])
    insertedCount += 1
    nextCarets.push({ line: currentIdx + 1, column: col })
  }

  const newText = lines.join('\n')
  const nextSelections = nextCarets.map((c) => collapsed(offsetAt(c.line, c.column, newText)))
  return { text: newText, selections: normalizeSelections(nextSelections, newText.length) }
}

// 在光标处把当前行折成两行，光标留在原位置不变（IDEA Split Line 语义）
export function splitLines(text: string, selections: SelectionRange[]): TextEditResult {
  const norm = normalizeSelections(selections, text.length)
  const bounds = computeLineBounds(text)
  let resultText = ''
  let cursorPos = 0
  const newCarets: number[] = []

  // 从前往后拼接文本并记录每个折行前原光标的精确偏移
  for (const sel of norm) {
    const range = toOrderedRange(sel)
    const { line } = lineAndColumn(range.start, text)
    const indent = leadingIndentString(text, bounds[line])
    resultText += text.slice(cursorPos, range.start)
    newCarets.push(resultText.length)
    resultText += '\n' + indent
    cursorPos = range.end
  }

  resultText += text.slice(cursorPos)
  return {
    text: resultText,
    selections: newCarets.map(collapsed),
  }
}

// 合并当前行与下一行，自动把下一行的前导空白折叠成单个空格
export function joinLines(text: string, selections: SelectionRange[]): TextEditResult {
  const lines = text.split('\n')
  const targetLines = uniqueSelectedLines(text, selections)
  const newCarets: { line: number; column: number }[] = []
  let mergedCount = 0

  for (const origLine of targetLines) {
    const idx = origLine - mergedCount
    if (idx < 0 || idx >= lines.length - 1) {
      const col = lines[Math.max(0, Math.min(idx, lines.length - 1))].length
      newCarets.push({ line: Math.max(0, Math.min(idx, lines.length - 1)), column: col })
      continue
    }

    const first = lines[idx].replace(/\s+$/, '')
    const second = lines[idx + 1].trimStart()
    const separator = first.length > 0 && second.length > 0 ? ' ' : ''
    const caretCol = first.length
    lines.splice(idx, 2, first + separator + second)
    mergedCount += 1
    newCarets.push({ line: idx, column: caretCol })
  }

  const newText = lines.join('\n')
  const nextSelections = newCarets.map((c) => collapsed(offsetAt(c.line, c.column, newText)))
  return { text: newText, selections: normalizeSelections(nextSelections, newText.length) }
}

// 在当前行下方插入保持同等缩进的新行，并把光标移入新行缩进末尾
export function insertLineBelow(text: string, selections: SelectionRange[]): TextEditResult {
  const lines = text.split('\n')
  const targetLines = uniqueSelectedLines(text, selections)
  let inserted = 0
  const nextCarets: { line: number; column: number }[] = []

  for (const origLine of targetLines) {
    const idx = origLine + inserted
    const indentMatch = lines[idx].match(/^[ \t]*/)
    const indent = indentMatch ? indentMatch[0] : ''
    lines.splice(idx + 1, 0, indent)
    inserted += 1
    nextCarets.push({ line: idx + 1, column: indent.length })
  }

  const newText = lines.join('\n')
  const nextSelections = nextCarets.map((c) => collapsed(offsetAt(c.line, c.column, newText)))
  return { text: newText, selections: normalizeSelections(nextSelections, newText.length) }
}

// 在当前行上方插入保持同等缩进的新行，并把光标移入新行缩进末尾
export function insertLineAbove(text: string, selections: SelectionRange[]): TextEditResult {
  const lines = text.split('\n')
  const targetLines = uniqueSelectedLines(text, selections)
  let inserted = 0
  const nextCarets: { line: number; column: number }[] = []

  for (const origLine of targetLines) {
    const idx = origLine + inserted
    const indentMatch = lines[idx].match(/^[ \t]*/)
    const indent = indentMatch ? indentMatch[0] : ''
    lines.splice(idx, 0, indent)
    inserted += 1
    nextCarets.push({ line: idx, column: indent.length })
  }

  const newText = lines.join('\n')
  const nextSelections = nextCarets.map((c) => collapsed(offsetAt(c.line, c.column, newText)))
  return { text: newText, selections: normalizeSelections(nextSelections, newText.length) }
}

// 向上或向下移动当前光标所在行或选区覆盖行块
export function moveLines(direction: CaretDirection, text: string, selections: SelectionRange[]): TextEditResult {
  const lines = text.split('\n')
  const norm = normalizeSelections(selections, text.length)
  if (lines.length <= 1) {
    return { text, selections: norm }
  }

  const selectedLines = uniqueSelectedLines(text, norm)
  const startLine = selectedLines[0]
  const endLine = selectedLines[selectedLines.length - 1]
  let lineDelta = 0

  if (direction === 'up') {
    if (startLine <= 0) return { text, selections: norm }
    const moving = lines.splice(startLine, endLine - startLine + 1)
    lines.splice(startLine - 1, 0, ...moving)
    lineDelta = -1
  } else {
    if (endLine >= lines.length - 1) return { text, selections: norm }
    const moving = lines.splice(startLine, endLine - startLine + 1)
    lines.splice(startLine + 1, 0, ...moving)
    lineDelta = 1
  }

  const newText = lines.join('\n')
  const nextSelections = norm.map((sel) => {
    const anchorLC = lineAndColumn(sel.anchor, text)
    const activeLC = lineAndColumn(sel.active, text)
    const nextAnchor = offsetAt(anchorLC.line + lineDelta, anchorLC.column, newText)
    const nextActive = offsetAt(activeLC.line + lineDelta, activeLC.column, newText)
    return { anchor: nextAnchor, active: nextActive }
  })

  return { text: newText, selections: normalizeSelections(nextSelections, newText.length) }
}

// MARK: - 常规多光标文本输入、退格、换行与缩进

// 在全部选区处同时替换为指定文本（粘贴行数恰好等于光标数时，按行一对一分配）
export function replaceSelections(text: string, selections: SelectionRange[], inserted: string): TextEditResult {
  const norm = normalizeSelections(selections, text.length)
  const pastedLines = inserted.split('\n')
  const distributeByLine = norm.length > 1 && pastedLines.length === norm.length

  let result = ''
  let cursorPos = 0
  const nextSelections: SelectionRange[] = []

  norm.forEach((sel, index) => {
    const range = toOrderedRange(sel)
    const chunk = distributeByLine ? pastedLines[index] : inserted
    result += text.slice(cursorPos, range.start) + chunk
    const caretOffset = result.length
    nextSelections.push(collapsed(caretOffset))
    cursorPos = range.end
  })

  result += text.slice(cursorPos)
  return { text: result, selections: nextSelections }
}

// 多光标向后退格删除（若选区非空则删选区，若为空则删光标前一个字符）
export function deleteBackward(text: string, selections: SelectionRange[], byWord = false): TextEditResult {
  const norm = normalizeSelections(selections, text.length)
  let result = ''
  let cursorPos = 0
  const nextSelections: SelectionRange[] = []

  for (const sel of norm) {
    const range = toOrderedRange(sel)
    let deleteStart = range.start
    if (range.start === range.end) {
      deleteStart = byWord ? stepWordLeft(text, range.start) : Math.max(0, range.start - 1)
    }

    // 防止连续两个紧密相邻的光标越过上一个光标已经消费的字符
    deleteStart = Math.max(deleteStart, cursorPos)
    result += text.slice(cursorPos, deleteStart)
    nextSelections.push(collapsed(result.length))
    cursorPos = range.end
  }

  result += text.slice(cursorPos)
  return { text: result, selections: normalizeSelections(nextSelections, result.length) }
}

// 多光标向前删除（Delete 键）
export function deleteForward(text: string, selections: SelectionRange[], byWord = false): TextEditResult {
  const norm = normalizeSelections(selections, text.length)
  let result = ''
  let cursorPos = 0
  const nextSelections: SelectionRange[] = []

  for (const sel of norm) {
    const range = toOrderedRange(sel)
    let deleteEnd = range.end
    if (range.start === range.end) {
      deleteEnd = byWord ? stepWordRight(text, range.end) : Math.min(text.length, range.end + 1)
    }

    result += text.slice(cursorPos, range.start)
    nextSelections.push(collapsed(result.length))
    cursorPos = Math.max(cursorPos, deleteEnd)
  }

  result += text.slice(cursorPos)
  return { text: result, selections: normalizeSelections(nextSelections, result.length) }
}

// 多光标回车换行，自动沿用当前行前导缩进，并在 {|} 之间多缩进两格
export function insertNewline(text: string, selections: SelectionRange[]): TextEditResult {
  const norm = normalizeSelections(selections, text.length)
  const bounds = computeLineBounds(text)
  let result = ''
  let cursorPos = 0
  const nextSelections: SelectionRange[] = []

  for (const sel of norm) {
    const range = toOrderedRange(sel)
    const { line } = lineAndColumn(range.start, text)
    const baseIndent = leadingIndentString(text, bounds[line])
    const charBefore = range.start > 0 ? text[range.start - 1] : ''
    const charAfter = range.end < text.length ? text[range.end] : ''
    const extraIndent = charBefore === '{' ? '  ' : ''

    result += text.slice(cursorPos, range.start)
    if (charBefore === '{' && charAfter === '}') {
      const insertion = '\n' + baseIndent + extraIndent
      result += insertion
      const caretOffset = result.length
      result += '\n' + baseIndent
      nextSelections.push(collapsed(caretOffset))
    } else {
      result += '\n' + baseIndent + extraIndent
      nextSelections.push(collapsed(result.length))
    }
    cursorPos = range.end
  }

  result += text.slice(cursorPos)
  return { text: result, selections: normalizeSelections(nextSelections, result.length) }
}

// 多光标 / 选区缩进或反缩进（Tab / Shift+Tab）
export function indentSelections(text: string, selections: SelectionRange[], unindent: boolean): TextEditResult {
  const norm = normalizeSelections(selections, text.length)
  const hasMultiLineOrSelection = norm.some((sel) => sel.anchor !== sel.active)

  // 无选区且非反缩进时，在每个光标处直接插入 2 个空格
  if (!unindent && !hasMultiLineOrSelection) {
    return replaceSelections(text, norm, '  ')
  }

  const lines = text.split('\n')
  const targetLines = uniqueSelectedLines(text, norm)
  const lineDeltas = new Map<number, number>()

  for (const lineIdx of targetLines) {
    if (unindent) {
      if (lines[lineIdx].startsWith('  ')) {
        lines[lineIdx] = lines[lineIdx].slice(2)
        lineDeltas.set(lineIdx, -2)
      } else if (lines[lineIdx].startsWith('\t') || lines[lineIdx].startsWith(' ')) {
        lines[lineIdx] = lines[lineIdx].slice(1)
        lineDeltas.set(lineIdx, -1)
      }
    } else {
      lines[lineIdx] = '  ' + lines[lineIdx]
      lineDeltas.set(lineIdx, 2)
    }
  }

  const newText = lines.join('\n')
  const nextSelections = norm.map((sel) => {
    const anchorLC = lineAndColumn(sel.anchor, text)
    const activeLC = lineAndColumn(sel.active, text)
    const anchorDelta = lineDeltas.get(anchorLC.line) ?? 0
    const activeDelta = lineDeltas.get(activeLC.line) ?? 0
    return {
      anchor: offsetAt(anchorLC.line, Math.max(0, anchorLC.column + anchorDelta), newText),
      active: offsetAt(activeLC.line, Math.max(0, activeLC.column + activeDelta), newText),
    }
  })

  return { text: newText, selections: normalizeSelections(nextSelections, newText.length) }
}

// 读取当前选区文本（供复制到剪贴板使用；无选区时遵循 IDEA 惯例复制去重后的当前整行）
export function extractSelectedText(text: string, selections: SelectionRange[]): string {
  const norm = normalizeSelections(selections, text.length)
  const nonEmpty = norm.filter((sel) => sel.anchor !== sel.active)
  if (nonEmpty.length === 0) {
    if (text.length === 0) return ''
    const bounds = computeLineBounds(text)
    const targetLines = uniqueSelectedLines(text, norm)
    return `${targetLines.map((lineIdx) => text.slice(bounds[lineIdx].start, bounds[lineIdx].end)).join('\n')}\n`
  }
  return nonEmpty
    .map((sel) => {
      const r = toOrderedRange(sel)
      return text.slice(r.start, r.end)
    })
    .join('\n')
}

// 剪切当前选区：存在非空选区时仅删除各选区；全部为折叠光标时遵循 IDEA 惯例剪切去重后的当前整行
export function cutSelections(
  text: string,
  selections: SelectionRange[],
): { clipboardText: string; result: TextEditResult } {
  const norm = normalizeSelections(selections, text.length)
  const clipboardText = extractSelectedText(text, norm)
  const nonEmpty = norm.filter((sel) => sel.anchor !== sel.active)
  if (nonEmpty.length === 0) {
    return {
      clipboardText,
      result: deleteLines(text, norm),
    }
  }

  let nextText = ''
  let cursorPos = 0
  const nextSelections: SelectionRange[] = []
  for (const sel of norm) {
    const range = toOrderedRange(sel)
    const start = Math.max(range.start, cursorPos)
    nextText += text.slice(cursorPos, start)
    nextSelections.push(collapsed(nextText.length))
    cursorPos = Math.max(cursorPos, range.end)
  }
  nextText += text.slice(cursorPos)

  return {
    clipboardText,
    result: {
      text: nextText,
      selections: normalizeSelections(nextSelections, nextText.length),
    },
  }
}

// MARK: - IDEA 风格首尾锚点可逆列扩展多光标

// 向下或向上增减列光标：按视觉水平像素坐标对齐，反向按键时收缩 headLine
export function updateColumnCarets(
  direction: CaretDirection,
  text: string,
  currentSelections: SelectionRange[],
  anchorState: ColumnCaretAnchor | null,
  fontSpec: string,
): { selections: SelectionRange[]; nextAnchor: ColumnCaretAnchor } {
  const bounds = computeLineBounds(text)
  const lines = text.split('\n')
  const primary = currentSelections[0] ?? collapsed(0)
  const primaryLC = lineAndColumn(primary.active, text)

  const anchor: ColumnCaretAnchor = anchorState
    ? { ...anchorState }
    : {
        anchorLine: primaryLC.line,
        headLine: primaryLC.line,
        targetX: measurePrefixWidth(lines[primaryLC.line] ?? '', primaryLC.column, fontSpec),
      }

  if (direction === 'down') {
    if (anchor.headLine < bounds.length - 1) {
      anchor.headLine += 1
    }
  } else if (anchor.headLine > 0) {
    anchor.headLine -= 1
  }

  const lower = Math.min(anchor.anchorLine, anchor.headLine)
  const upper = Math.max(anchor.anchorLine, anchor.headLine)
  const selections: SelectionRange[] = []

  for (let lineIdx = lower; lineIdx <= upper; lineIdx += 1) {
    const col = findColumnAtX(lines[lineIdx] ?? '', anchor.targetX, fontSpec)
    selections.push(collapsed(bounds[lineIdx].start + col))
  }

  return { selections, nextAnchor: anchor }
}

// MARK: - 选中文本全篇高亮与查找匹配

// 查找当前选区或光标所在单词在全文中的所有出现位置（至少出现 2 次才返回）
export function occurrenceRanges(selection: SelectionRange, text: string): TextRange[] {
  const ordered = toOrderedRange(selection, text.length)
  let target: TextRange | null = null

  if (ordered.end > ordered.start) {
    target = ordered
  } else {
    target = wordRangeAt(ordered.start, text)
  }

  if (!target || target.end <= target.start) {
    return []
  }

  const needle = text.slice(target.start, target.end)
  if (needle.trim().length === 0 || needle.includes('\n')) {
    return []
  }

  const matches = searchRanges(needle, text)
  return matches.length >= 2 ? matches : []
}

// 在全文中精确检索子串的所有位置
export function searchRanges(query: string, text: string): TextRange[] {
  if (!query) return []

  const results: TextRange[] = []
  let pos = 0

  while (pos <= text.length - query.length) {
    const found = text.indexOf(query, pos)
    if (found === -1) break
    results.push({ start: found, end: found + query.length })
    pos = found + Math.max(1, query.length)
  }

  return results
}

// 切换行注释（支持 // 或 # 前缀）：若非空行全部已注释则取消，否则统一在最小共同缩进处添加注释
export function toggleLineComments(
  text: string,
  selections: SelectionRange[],
  commentPrefix = '//',
): TextEditResult {
  const lines = text.split('\n')
  const norm = normalizeSelections(selections, text.length)
  const targetLines = uniqueSelectedLines(text, norm)
  const nonEmptyLines = targetLines.filter((idx) => lines[idx].trim().length > 0)
  const checkLines = nonEmptyLines.length > 0 ? nonEmptyLines : targetLines
  const markerWithSpace = `${commentPrefix} `

  const allCommented = checkLines.every((idx) => lines[idx].trimStart().startsWith(commentPrefix))
  const lineAdjustments = new Map<number, { colThreshold: number; delta: number }>()

  if (allCommented) {
    for (const idx of checkLines) {
      const line = lines[idx]
      const indentLen = line.length - line.trimStart().length
      const hasSpaceAfter = line.slice(indentLen).startsWith(markerWithSpace)
      const removeLen = hasSpaceAfter ? markerWithSpace.length : commentPrefix.length
      lines[idx] = line.slice(0, indentLen) + line.slice(indentLen + removeLen)
      lineAdjustments.set(idx, { colThreshold: indentLen, delta: -removeLen })
    }
  } else {
    let minIndent = Infinity
    for (const idx of checkLines) {
      const indentLen = lines[idx].length - lines[idx].trimStart().length
      if (indentLen < minIndent) minIndent = indentLen
    }
    if (!Number.isFinite(minIndent)) minIndent = 0

    for (const idx of targetLines) {
      const line = lines[idx]
      const pad = line.length < minIndent ? ' '.repeat(minIndent - line.length) : ''
      const insertAt = Math.min(minIndent, line.length)
      lines[idx] = line.slice(0, insertAt) + pad + markerWithSpace + line.slice(insertAt)
      lineAdjustments.set(idx, { colThreshold: minIndent, delta: pad.length + markerWithSpace.length })
    }
  }

  const newText = lines.join('\n')
  const adjustOffset = (offset: number): number => {
    const lc = lineAndColumn(offset, text)
    const adj = lineAdjustments.get(lc.line)
    if (!adj) return offsetAt(lc.line, lc.column, newText)
    const nextCol =
      adj.delta > 0
        ? lc.column >= adj.colThreshold
          ? lc.column + adj.delta
          : lc.column
        : lc.column > adj.colThreshold
          ? Math.max(adj.colThreshold, lc.column + adj.delta)
          : lc.column
    return offsetAt(lc.line, nextCol, newText)
  }

  const nextSelections = norm.map((sel) => ({
    anchor: adjustOffset(sel.anchor),
    active: adjustOffset(sel.active),
  }))

  return {
    text: newText,
    selections: normalizeSelections(nextSelections, newText.length),
  }
}

// 多光标选中下一个相同匹配（无选区时先选中当前光标所在单词）
export function selectNextOccurrence(text: string, selections: SelectionRange[]): SelectionRange[] {
  const norm = normalizeSelections(selections, text.length)
  const first = norm[0] ?? collapsed(0)
  const firstOrdered = toOrderedRange(first, text.length)

  // 若仅有单折叠光标，首次按下优先选中光标所在单词
  if (norm.length === 1 && firstOrdered.start === firstOrdered.end) {
    const word = wordRangeAt(firstOrdered.start, text)
    return word ? [{ anchor: word.start, active: word.end }] : norm
  }

  // 取首个非空选区作为检索关键字
  const seed = norm.find((sel) => sel.anchor !== sel.active)
  if (!seed) return norm
  const seedOrdered = toOrderedRange(seed, text.length)
  const needle = text.slice(seedOrdered.start, seedOrdered.end)
  if (!needle) return norm

  const matches = searchRanges(needle, text)
  if (matches.length === 0) return norm

  const existingKeys = new Set(
    norm.map((sel) => {
      const r = toOrderedRange(sel, text.length)
      return `${r.start}:${r.end}`
    }),
  )

  const lastOrdered = toOrderedRange(norm[norm.length - 1], text.length)
  const candidates = [
    ...matches.filter((m) => m.start >= lastOrdered.end),
    ...matches.filter((m) => m.start < lastOrdered.end),
  ]

  const nextMatch = candidates.find((m) => !existingKeys.has(`${m.start}:${m.end}`))
  if (!nextMatch) return norm

  return normalizeSelections([...norm, { anchor: nextMatch.start, active: nextMatch.end }], text.length)
}

// 多光标选中全文中与当前选区或单词相同的全部匹配项
export function selectAllOccurrences(text: string, selections: SelectionRange[]): SelectionRange[] {
  const norm = normalizeSelections(selections, text.length)
  const primary = norm[0] ?? collapsed(0)
  const ordered = toOrderedRange(primary, text.length)

  let needle = ''
  if (ordered.end > ordered.start) {
    needle = text.slice(ordered.start, ordered.end)
  } else {
    const word = wordRangeAt(ordered.start, text)
    if (word) {
      needle = text.slice(word.start, word.end)
    }
  }

  if (!needle) return norm
  const matches = searchRanges(needle, text)
  if (matches.length === 0) return norm

  return normalizeSelections(
    matches.map((m) => ({ anchor: m.start, active: m.end })),
    text.length,
  )
}
