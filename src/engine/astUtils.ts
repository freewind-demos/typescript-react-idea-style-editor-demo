// src/engine/astUtils.ts
// 共享基础括号匹配、扩选区间挑选与行尾空白规整工具（无第三方解析依赖，供纯文本与语言插件共同复用）

import { BracketMatchInfo, SelectionRange, TextEditResult, TextRange } from '../types/editor'
import { collapsed, lineAndColumn, normalizeSelections, offsetAt, toOrderedRange } from './textEditingEngine'

const OPEN_BRACKETS = new Set(['(', '[', '{'])
const CLOSE_BRACKETS = new Set([')', ']', '}'])
const MATCH_PAIRS: Record<string, string> = {
  '(': ')',
  '[': ']',
  '{': '}',
  ')': '(',
  ']': '[',
  '}': '{',
}

// 查找位于指定非代码区间之外的最近外层左括号偏移
export function findEnclosingOpenBracket(
  offset: number,
  source: string,
  nonCodeRanges: readonly TextRange[],
): number | null {
  const isNonCode = (idx: number) => nonCodeRanges.some((r) => idx >= r.start && idx < r.end)
  const closeStack: string[] = []
  let i = Math.min(offset, source.length) - 1

  while (i >= 0) {
    if (isNonCode(i)) {
      i -= 1
      continue
    }
    const ch = source[i]
    if (CLOSE_BRACKETS.has(ch)) {
      closeStack.push(ch)
    } else if (OPEN_BRACKETS.has(ch)) {
      const expectedClose = MATCH_PAIRS[ch]
      if (closeStack.length > 0 && closeStack[closeStack.length - 1] === expectedClose) {
        closeStack.pop()
      } else {
        return i
      }
    }
    i -= 1
  }

  return null
}

// 判断偏移是否处于括号本身或其内侧，返回成对括号偏移与目标跳转位置
export function findMatchingBracketInSource(
  offset: number,
  source: string,
  nonCodeRanges: readonly TextRange[],
): BracketMatchInfo | null {
  const isNonCode = (idx: number) => nonCodeRanges.some((r) => idx >= r.start && idx < r.end)
  const checkPositions = [offset, offset - 1]

  for (const pos of checkPositions) {
    if (pos < 0 || pos >= source.length || isNonCode(pos)) continue
    const ch = source[pos]
    if (!OPEN_BRACKETS.has(ch) && !CLOSE_BRACKETS.has(ch)) continue

    const isOpen = OPEN_BRACKETS.has(ch)
    const targetChar = MATCH_PAIRS[ch]
    const step = isOpen ? 1 : -1
    let depth = 0
    let idx = pos + step

    while (idx >= 0 && idx < source.length) {
      if (!isNonCode(idx)) {
        const cur = source[idx]
        if (cur === ch) {
          depth += 1
        } else if (cur === targetChar) {
          if (depth === 0) {
            return {
              openLocation: isOpen ? pos : idx,
              closeLocation: isOpen ? idx : pos,
              targetLocation: idx,
            }
          }
          depth -= 1
        }
      }
      idx += step
    }
  }

  return null
}

// 扫描源码中的通用括号对区间（跳过非代码区间），用于扩选时增加括号内外两层
export function collectBracketPairRanges(source: string, nonCodeRanges: readonly TextRange[]): TextRange[] {
  const ranges: TextRange[] = []
  const stack: { ch: string; start: number }[] = []
  const isNonCode = (idx: number) => nonCodeRanges.some((r) => idx >= r.start && idx < r.end)

  for (let i = 0; i < source.length; i += 1) {
    if (isNonCode(i)) continue
    const ch = source[i]
    if (ch === '(' || ch === '[' || ch === '{') {
      stack.push({ ch, start: i })
    } else if (ch === ')' || ch === ']' || ch === '}') {
      const expected = ch === ')' ? '(' : ch === ']' ? '[' : '{'
      for (let s = stack.length - 1; s >= 0; s -= 1) {
        if (stack[s].ch === expected) {
          const openStart = stack[s].start
          stack.length = s
          ranges.push({ start: openStart, end: i + 1 })
          if (i > openStart + 1) {
            ranges.push({ start: openStart + 1, end: i })
          }
          break
        }
      }
    }
  }

  return ranges
}

const SINGLE_CHAR_PUNCTUATION = new Set(['(', ')', '[', ']', '{', '}', ';', ','])

// 判断是否为独立的单字符语法标点叶节点（如孤立的 `{`、`}`），避免扩选停在单个括号字符上
export function isStandalonePunctuationToken(isNamed: boolean, text: string): boolean {
  return !isNamed && text.length === 1 && SINGLE_CHAR_PUNCTUATION.has(text)
}

// 判断单行范围是否与已有 AST 节点或配对括号区间发生跨边界部分重叠
// 若当前行包含跨行块/表达式的起止边界（如 `export class Foo {`），直接选整行会破坏语法结构
export function doesLineCrossAnyScope(line: TextRange, scopes: readonly TextRange[]): boolean {
  return scopes.some(
    (s) =>
      (s.start >= line.start && s.start < line.end && s.end > line.end) ||
      (s.start < line.start && s.end > line.start && s.end <= line.end),
  )
}

// 从候选区间列表中挑出严格包含并大于当前选区的最小区间（保留选区方向）
export function pickExpandedCandidate(
  selection: SelectionRange,
  candidates: readonly TextRange[],
  textLength: number,
): SelectionRange {
  const ordered = toOrderedRange(selection, textLength)
  const curLen = ordered.end - ordered.start

  const strictlyLarger = candidates.filter(
    (c) =>
      c.start <= ordered.start &&
      c.end >= ordered.end &&
      c.end - c.start > curLen &&
      (c.start < ordered.start || c.end > ordered.end),
  )

  if (strictlyLarger.length === 0) {
    return selection
  }

  strictlyLarger.sort((a, b) => a.end - a.start - (b.end - b.start))
  const best = strictlyLarger[0]
  return selection.active < selection.anchor
    ? { anchor: best.end, active: best.start }
    : { anchor: best.start, active: best.end }
}

// 轻量行尾空白清理（用于未挂载 Prettier 插件的语言或纯文本兜底格式化）
export function trimTrailingWhitespaceAndBlanks(
  text: string,
  selections: SelectionRange[],
  maxConsecutiveBlankLines = 1,
): TextEditResult {
  const norm = normalizeSelections(selections, text.length)
  const rawLines = text.split('\n')
  const outLines: string[] = []
  let blankRun = 0

  for (let i = 0; i < rawLines.length; i += 1) {
    const trimmedEnd = rawLines[i].replace(/[ \t]+$/, '')
    if (trimmedEnd.length === 0) {
      if (outLines.length > 0 && blankRun < maxConsecutiveBlankLines && i < rawLines.length - 1) {
        outLines.push('')
        blankRun += 1
      }
      continue
    }
    blankRun = 0
    outLines.push(trimmedEnd)
  }

  const newText = outLines.join('\n').replace(/\n+$/, '') + (text.endsWith('\n') ? '\n' : '')
  const nextSelections = norm.map((sel) => {
    const lc = lineAndColumn(sel.active, text)
    return collapsed(offsetAt(lc.line, lc.column, newText))
  })
  return { text: newText, selections: normalizeSelections(nextSelections, newText.length) }
}
