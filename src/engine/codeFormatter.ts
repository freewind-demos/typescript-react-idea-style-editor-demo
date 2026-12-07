// src/engine/codeFormatter.ts
// 轻量 TypeScript 代码格式化器：复用词法流统一缩进、操作符空格与空行折叠，跳过注释与字符串内容

import { SelectionRange, TextEditResult } from '../types/editor'
import {
  collapsed,
  computeLineBounds,
  lineAndColumn,
  normalizeSelections,
  offsetAt,
} from './textEditingEngine'
import { Token, tokenize } from './tsAstEngine'

// 需要前后留空格的二元操作符集合
const SPACED_OPERATORS = new Set([
  '=',
  ':=',
  '===',
  '!==',
  '==',
  '!=',
  '<=',
  '>=',
  '&&',
  '||',
  '??',
  '+',
  '-',
  '*',
  '/',
  '%',
  '<',
  '>',
  '+=',
  '-=',
  '*=',
  '/=',
  '=>',
])

// 判断字符位置是否属于一元正负号的前置上下文
function isUnaryPrefixContext(prev: Token | undefined): boolean {
  if (!prev) return true
  if (prev.kind === 'operator') return true
  if (prev.kind === 'keyword' && ['return', 'throw', 'case', 'in', 'of', 'typeof', 'await'].includes(prev.value)) {
    return true
  }
  return ['(', '[', '{', ',', ':', ';', '=>'].includes(prev.value)
}

// 判断 token 是否属于模板插值边界
function isTemplateBoundary(kind: Token['kind']): boolean {
  return kind === 'template_head' || kind === 'template_middle' || kind === 'template_tail'
}

// 判断在两个相邻行内 token 之间是否需要插入单个空格
function needsSpaceBetween(prev: Token, curr: Token, prevPrev: Token | undefined): boolean {
  // 模板插值 `${` 后与 `}` 前紧贴内部表达式
  if (prev.kind === 'template_head' || prev.kind === 'template_middle') return false
  if (curr.kind === 'template_middle' || curr.kind === 'template_tail') return false

  // 行内注释前留一格空格
  if (curr.kind === 'comment') return true

  // 标点紧贴规则
  if (prev.value === '(' || prev.value === '[' || prev.value === '.' || prev.value === '?.' || prev.value === '...') {
    return false
  }
  if (curr.value === ')' || curr.value === ']' || curr.value === ',' || curr.value === ';' || curr.value === ':' || curr.value === '.' || curr.value === '?.') {
    return false
  }
  if (curr.value === '[') {
    // 关键字后的数组字面量（如 return [）保留空格，下标/类型后缀（如 string[]、arr[0]）不留空格
    return prev.kind === 'keyword' || SPACED_OPERATORS.has(prev.value) || prev.value === ',' || prev.value === ':'
  }
  if (curr.value === '(') {
    // 控制语句关键字与 => / 操作符后留空格，函数名与方法调用前不留空格
    return (
      (prev.kind === 'keyword' && ['if', 'for', 'while', 'switch', 'catch', 'return'].includes(prev.value)) ||
      SPACED_OPERATORS.has(prev.value) ||
      prev.value === ',' ||
      prev.value === ':'
    )
  }

  // 一元运算符（!x、-1、++i）紧贴操作数
  if ((prev.value === '!' || prev.value === '~') && prev.kind === 'operator') return false
  if ((prev.value === '+' || prev.value === '-') && isUnaryPrefixContext(prevPrev)) return false
  if (prev.value === '++' || prev.value === '--' || curr.value === '++' || curr.value === '--') return false

  // 同行单行花括号留一格内边距（例如 { id: 1 }），空对象 {} 除外
  if (prev.value === '{') return curr.value !== '}'
  if (curr.value === '}') return prev.value !== '{'

  if (prev.value === ',' || prev.value === ':') return true
  if (curr.value === '{') return true
  if (SPACED_OPERATORS.has(prev.value) || SPACED_OPERATORS.has(curr.value)) return true
  if (isTemplateBoundary(prev.kind) || isTemplateBoundary(curr.kind)) return true

  return true
}

// 格式化单行内的非跨行代码 token 序列
function formatSingleLineTokens(lineTokens: Token[]): string {
  if (lineTokens.length === 0) return ''
  let out = lineTokens[0].value
  for (let i = 1; i < lineTokens.length; i += 1) {
    const prevPrev = lineTokens[i - 2]
    const prev = lineTokens[i - 1]
    const curr = lineTokens[i]
    if (needsSpaceBetween(prev, curr, prevPrev)) {
      out += ' '
    }
    out += curr.value
  }
  return out
}

// 对全文执行纯 TypeScript 格式化，并尽量保持各光标原有的行列坐标
export function formatTypeScriptCode(text: string, selections: SelectionRange[]): TextEditResult {
  const norm = normalizeSelections(selections, text.length)
  const rawLines = text.split('\n')
  const bounds = computeLineBounds(text)
  const { tokens } = tokenize(text)

  const formattedLines: string[] = []
  let indentDepth = 0
  let consecutiveBlankLines = 0
  let tokenCursor = 0

  for (let lineIdx = 0; lineIdx < rawLines.length; lineIdx += 1) {
    const bound = bounds[lineIdx]
    const rawLine = rawLines[lineIdx]

    // 跳过结束于本行之前的 token
    while (tokenCursor < tokens.length && tokens[tokenCursor].end <= bound.start) {
      tokenCursor += 1
    }

    // 检查是否被跨行注释或跨行字符串覆盖；跨行片段内部行保持原样以免破坏文本内容
    const crossingToken = tokens.find(
      (t) => t.start < bound.start && t.end > bound.start && (t.kind === 'comment' || t.kind === 'string' || t.kind.startsWith('template')),
    )
    if (crossingToken) {
      formattedLines.push(rawLine.replace(/[ \t]+$/, ''))
      consecutiveBlankLines = 0
      continue
    }

    // 收集完全位于本行内的 token
    const lineTokens: Token[] = []
    let idx = tokenCursor
    while (idx < tokens.length && tokens[idx].start < bound.end) {
      if (tokens[idx].end <= bound.end) {
        lineTokens.push(tokens[idx])
      }
      idx += 1
    }

    if (lineTokens.length === 0) {
      // 最多保留 1 个连续空行，且跳过文件首部空行
      if (formattedLines.length > 0 && consecutiveBlankLines === 0 && lineIdx < rawLines.length - 1) {
        formattedLines.push('')
        consecutiveBlankLines = 1
      }
      continue
    }

    consecutiveBlankLines = 0

    // 计算行首连续闭合括号数量用于提前回退本行缩进
    let leadingClosers = 0
    for (const tok of lineTokens) {
      if (tok.kind === 'comment') break
      if (tok.value === '}' || tok.value === ']' || tok.value === ')') {
        leadingClosers += 1
      } else {
        break
      }
    }

    // 统计本行开闭括号净变化以推导下一行缩进深度
    let netDelta = 0
    for (const tok of lineTokens) {
      if (tok.kind === 'comment' || tok.kind === 'string') continue
      if (tok.kind === 'template_head') {
        netDelta += 1
      } else if (tok.kind === 'template_tail') {
        netDelta -= 1
      } else if (tok.value === '{' || tok.value === '[' || tok.value === '(') {
        netDelta += 1
      } else if (tok.value === '}' || tok.value === ']' || tok.value === ')') {
        netDelta -= 1
      }
    }

    const lineIndentLevel = Math.max(0, indentDepth - leadingClosers)
    const indentPrefix = '  '.repeat(lineIndentLevel)
    const body = formatSingleLineTokens(lineTokens)
    formattedLines.push(indentPrefix + body)
    indentDepth = Math.max(0, indentDepth + netDelta)
  }

  // 统一保留单个结尾换行（与原示例保持一致）
  const newText =
    formattedLines.join('\n').replace(/\n+$/, '') + (text.endsWith('\n') ? '\n' : '')

  const nextSelections = norm.map((sel) => {
    const lc = lineAndColumn(sel.active, text)
    return collapsed(offsetAt(lc.line, lc.column, newText))
  })

  return {
    text: newText,
    selections: normalizeSelections(nextSelections, newText.length),
  }
}
