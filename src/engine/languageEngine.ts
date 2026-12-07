// src/engine/languageEngine.ts
// 多语言分析引擎：统一封装 TypeScript、Python、Go、Markdown 与纯文本的高亮、AST 扩选、括号匹配、大纲提取与格式化

import {
  BracketMatchInfo,
  HighlightSpan,
  LanguageMode,
  OutlineItem,
  SelectionRange,
  SyntaxTokenCategory,
  TextEditResult,
  TextRange,
} from '../types/editor'
import { formatTypeScriptCode } from './codeFormatter'
import {
  collapsed,
  computeLineBounds,
  lineAndColumn,
  normalizeSelections,
  offsetAt,
  toOrderedRange,
  wordRangeAt,
} from './textEditingEngine'
import {
  findEnclosingOpenBracket,
  findMatchingBracketInSource,
  pickExpandedCandidate,
  TsAstEngine,
} from './tsAstEngine'

// 统一语言分析器接口
export interface LanguageAnalyzer {
  readonly commentPrefix: string
  parse(text: string): void
  currentNodeType(selection: SelectionRange): string
  highlightSpans(): HighlightSpan[]
  expandedRange(selection: SelectionRange): SelectionRange
  enclosingOpenBracketLocation(offset: number): number | null
  matchingBracket(offset: number): BracketMatchInfo | null
  outlineItems(): OutlineItem[]
  formatCode(text: string, selections: SelectionRange[]): TextEditResult
}

// 通用轻量词法单元
interface SimpleToken {
  kind: 'comment' | 'string' | 'number' | 'keyword' | 'type' | 'identifier' | 'operator' | 'punctuation'
  start: number
  end: number
  value: string
}

// 扫描通用括号对区间（跳过非代码区间），用于扩选时增加内部及外围括号层
function collectBracketPairRanges(source: string, nonCodeRanges: readonly TextRange[]): TextRange[] {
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

// MARK: - TypeScript 适配器

class TypeScriptAnalyzer implements LanguageAnalyzer {
  readonly commentPrefix = '//'
  private readonly engine = new TsAstEngine()

  parse(text: string): void {
    this.engine.parse(text)
  }

  currentNodeType(selection: SelectionRange): string {
    return this.engine.currentNodeType(selection)
  }

  highlightSpans(): HighlightSpan[] {
    return this.engine.highlightSpans()
  }

  expandedRange(selection: SelectionRange): SelectionRange {
    return this.engine.expandedRange(selection)
  }

  enclosingOpenBracketLocation(offset: number): number | null {
    return this.engine.enclosingOpenBracketLocation(offset)
  }

  matchingBracket(offset: number): BracketMatchInfo | null {
    return this.engine.matchingBracket(offset)
  }

  outlineItems(): OutlineItem[] {
    return this.engine.outlineItems()
  }

  formatCode(text: string, selections: SelectionRange[]): TextEditResult {
    return formatTypeScriptCode(text, selections)
  }
}

// MARK: - Python 词法、语法高亮、缩进大纲与格式化

const PY_KEYWORDS = new Set([
  'from',
  'import',
  'as',
  'class',
  'def',
  'return',
  'if',
  'elif',
  'else',
  'for',
  'in',
  'while',
  'with',
  'try',
  'except',
  'finally',
  'raise',
  'pass',
  'break',
  'continue',
  'and',
  'or',
  'not',
  'is',
  'lambda',
  'yield',
  'async',
  'await',
  'True',
  'False',
  'None',
  'self',
])

const PY_TYPES = new Set(['int', 'str', 'float', 'bool', 'list', 'dict', 'tuple', 'set', 'Any'])

function tokenizePython(text: string): { tokens: SimpleToken[]; nonCodeRanges: TextRange[] } {
  const tokens: SimpleToken[] = []
  const nonCodeRanges: TextRange[] = []
  let i = 0

  while (i < text.length) {
    const ch = text[i]
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1
      continue
    }

    // 井号单行注释
    if (ch === '#') {
      const start = i
      while (i < text.length && text[i] !== '\n') i += 1
      tokens.push({ kind: 'comment', start, end: i, value: text.slice(start, i) })
      nonCodeRanges.push({ start, end: i })
      continue
    }

    // 装饰器 @name
    if (ch === '@') {
      const start = i
      i += 1
      while (i < text.length && /[A-Za-z0-9_.]/.test(text[i])) i += 1
      tokens.push({ kind: 'type', start, end: i, value: text.slice(start, i) })
      continue
    }

    // 带前缀字符串（f"...", r"...", b"..."）或普通引号串
    const strPrefix =
      /[fFrRbBuU]/.test(ch) && (text[i + 1] === '"' || text[i + 1] === "'")
    if (strPrefix || ch === '"' || ch === "'") {
      const start = i
      if (strPrefix) i += 1
      const quote = text[i]
      const isTriple = text.slice(i, i + 3) === quote.repeat(3)
      i += isTriple ? 3 : 1
      while (i < text.length) {
        if (text[i] === '\\') {
          i += Math.min(2, text.length - i)
          continue
        }
        if (isTriple) {
          if (text.slice(i, i + 3) === quote.repeat(3)) {
            i += 3
            break
          }
        } else if (text[i] === quote || text[i] === '\n') {
          if (text[i] === quote) i += 1
          break
        }
        i += 1
      }
      tokens.push({ kind: 'string', start, end: i, value: text.slice(start, i) })
      nonCodeRanges.push({ start, end: i })
      continue
    }

    if (/[0-9]/.test(ch)) {
      const start = i
      while (i < text.length && /[0-9._]/.test(text[i])) i += 1
      tokens.push({ kind: 'number', start, end: i, value: text.slice(start, i) })
      continue
    }

    if (/[A-Za-z_]/.test(ch)) {
      const start = i
      while (i < text.length && /[A-Za-z0-9_]/.test(text[i])) i += 1
      const value = text.slice(start, i)
      const kind: SimpleToken['kind'] = PY_KEYWORDS.has(value)
        ? 'keyword'
        : PY_TYPES.has(value)
          ? 'type'
          : 'identifier'
      tokens.push({ kind, start, end: i, value })
      continue
    }

    const start = i
    i += 1
    if ('{}()[]:;,.'.includes(ch)) {
      tokens.push({ kind: 'punctuation', start, end: i, value: ch })
    } else {
      tokens.push({ kind: 'operator', start, end: i, value: ch })
    }
  }

  return { tokens, nonCodeRanges }
}

// 解析 Python 缩进块区间（用于扩选与当前上下文节点识别）
function extractPythonBlocks(text: string): { type: string; start: number; end: number }[] {
  const lines = text.split('\n')
  const bounds = computeLineBounds(text)
  const blocks: { type: string; start: number; end: number }[] = []

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim()
    const match = /^(?:async\s+)?(class|def)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(trimmed)
    if (!match) continue
    const baseIndent = lines[i].length - lines[i].trimStart().length
    let endLine = i
    for (let j = i + 1; j < lines.length; j += 1) {
      const nextTrimmed = lines[j].trim()
      if (!nextTrimmed || nextTrimmed.startsWith('#')) continue
      const nextIndent = lines[j].length - lines[j].trimStart().length
      if (nextIndent <= baseIndent) break
      endLine = j
    }
    blocks.push({
      type: match[1] === 'class' ? 'class_definition' : 'function_definition',
      start: bounds[i].start + baseIndent,
      end: bounds[endLine].end,
    })
  }

  return blocks
}

// 轻量 Python 格式化：按行首缩进（4 空格）对齐并保留字符串/注释
function formatPythonCode(text: string, selections: SelectionRange[]): TextEditResult {
  const norm = normalizeSelections(selections, text.length)
  const rawLines = text.split('\n')
  const outLines: string[] = []
  let consecutiveBlank = 0

  for (let i = 0; i < rawLines.length; i += 1) {
    const raw = rawLines[i].replace(/[ \t]+$/, '')
    if (raw.trim().length === 0) {
      if (outLines.length > 0 && consecutiveBlank < 2 && i < rawLines.length - 1) {
        outLines.push('')
        consecutiveBlank += 1
      }
      continue
    }
    consecutiveBlank = 0
    // 将 Tab 缩进规整为 4 空格
    const indentSpaces = raw.match(/^[ \t]*/)?.[0].replace(/\t/g, '    ') ?? ''
    const rest = raw.trimStart()
    outLines.push(indentSpaces + rest)
  }

  const newText = outLines.join('\n').replace(/\n+$/, '') + (text.endsWith('\n') ? '\n' : '')
  const nextSelections = norm.map((sel) => {
    const lc = lineAndColumn(sel.active, text)
    return collapsed(offsetAt(lc.line, lc.column, newText))
  })
  return { text: newText, selections: normalizeSelections(nextSelections, newText.length) }
}

class PythonAnalyzer implements LanguageAnalyzer {
  readonly commentPrefix = '#'
  private source = ''
  private tokens: SimpleToken[] = []
  private nonCodeRanges: TextRange[] = []
  private blocks: { type: string; start: number; end: number }[] = []

  parse(text: string): void {
    this.source = text
    const lexed = tokenizePython(text)
    this.tokens = lexed.tokens
    this.nonCodeRanges = lexed.nonCodeRanges
    this.blocks = extractPythonBlocks(text)
  }

  currentNodeType(selection: SelectionRange): string {
    const ordered = toOrderedRange(selection, this.source.length)
    const tok = this.tokens.find((t) => ordered.start >= t.start && ordered.end <= t.end)
    if (tok?.kind === 'comment') return 'comment'
    if (tok?.kind === 'string') return 'string_literal'
    const innerBlock = [...this.blocks]
      .reverse()
      .find((b) => ordered.start >= b.start && ordered.end <= b.end)
    if (innerBlock) return innerBlock.type
    if (tok?.kind === 'identifier') return 'identifier'
    return 'module'
  }

  highlightSpans(): HighlightSpan[] {
    const spans: HighlightSpan[] = []
    for (let i = 0; i < this.tokens.length; i += 1) {
      const tok = this.tokens[i]
      const prev = this.tokens[i - 1]
      const next = this.tokens[i + 1]
      let category: SyntaxTokenCategory | null = null

      if (tok.kind === 'comment') category = 'comment'
      else if (tok.kind === 'string') category = 'string'
      else if (tok.kind === 'number') category = 'number'
      else if (tok.kind === 'keyword') category = 'keyword'
      else if (tok.kind === 'type') category = 'type'
      else if (tok.kind === 'operator') category = 'operator'
      else if (tok.kind === 'identifier') {
        if (prev?.value === 'class') category = 'type'
        else if (next?.value === '(' || prev?.value === 'def') category = 'function'
        else if (prev?.value === '.') category = 'property'
        else if (/^[A-Z]/.test(tok.value)) category = 'type'
      }

      if (category && tok.end > tok.start) {
        spans.push({ start: tok.start, end: tok.end, category })
      }
    }
    return spans
  }

  expandedRange(selection: SelectionRange): SelectionRange {
    const ordered = toOrderedRange(selection, this.source.length)
    const candidates: TextRange[] = []
    if (ordered.start === ordered.end) {
      const word = wordRangeAt(ordered.start, this.source)
      if (word) candidates.push(word)
    }
    for (const tok of this.tokens) {
      if (ordered.start >= tok.start && ordered.end <= tok.end) {
        candidates.push({ start: tok.start, end: tok.end })
      }
    }
    candidates.push(...collectBracketPairRanges(this.source, this.nonCodeRanges))
    for (const b of this.blocks) {
      candidates.push({ start: b.start, end: b.end })
    }
    const { line } = lineAndColumn(ordered.start, this.source)
    const bounds = computeLineBounds(this.source)
    if (bounds[line]) candidates.push(bounds[line])
    if (this.source.length > 0) candidates.push({ start: 0, end: this.source.length })
    return pickExpandedCandidate(selection, candidates, this.source.length)
  }

  enclosingOpenBracketLocation(offset: number): number | null {
    return findEnclosingOpenBracket(offset, this.source, this.nonCodeRanges)
  }

  matchingBracket(offset: number): BracketMatchInfo | null {
    return findMatchingBracketInSource(offset, this.source, this.nonCodeRanges)
  }

  outlineItems(): OutlineItem[] {
    const items: OutlineItem[] = []
    const lines = this.source.split('\n')
    const bounds = computeLineBounds(this.source)
    let activeClassIndent: number | null = null
    let seq = 0

    for (let i = 0; i < lines.length; i += 1) {
      const raw = lines[i]
      const trimmed = raw.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      const indent = raw.length - raw.trimStart().length

      if (activeClassIndent !== null && indent <= activeClassIndent) {
        activeClassIndent = null
      }

      const classMatch = /^class\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(trimmed)
      if (classMatch) {
        const offset = bounds[i].start + raw.indexOf(classMatch[1])
        seq += 1
        items.push({ id: `py-${seq}`, name: classMatch[1], kind: 'class', depth: 0, offset, line: i + 1 })
        activeClassIndent = indent
        continue
      }

      const defMatch = /^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(trimmed)
      if (defMatch) {
        const depth = activeClassIndent !== null && indent > activeClassIndent ? 1 : 0
        const kind = depth === 1 ? 'method' : 'function'
        const offset = bounds[i].start + raw.indexOf(defMatch[1])
        seq += 1
        items.push({ id: `py-${seq}`, name: defMatch[1], kind, depth, offset, line: i + 1 })
        continue
      }

      // 类体一级属性声明（如 prefix: str）或顶层变量赋值（如 sample_items = ...）
      if (activeClassIndent !== null && indent === activeClassIndent + 4) {
        const fieldMatch = /^([A-Za-z_][A-Za-z0-9_]*)\s*(?::|=)/.exec(trimmed)
        if (fieldMatch && !trimmed.startsWith('return ')) {
          const offset = bounds[i].start + raw.indexOf(fieldMatch[1])
          seq += 1
          items.push({ id: `py-${seq}`, name: fieldMatch[1], kind: 'property', depth: 1, offset, line: i + 1 })
        }
      } else if (indent === 0) {
        const varMatch = /^([A-Za-z_][A-Za-z0-9_]*)\s*(?::[^=]+)?=/.exec(trimmed)
        if (varMatch) {
          const offset = bounds[i].start + raw.indexOf(varMatch[1])
          seq += 1
          items.push({ id: `py-${seq}`, name: varMatch[1], kind: 'variable', depth: 0, offset, line: i + 1 })
        }
      }
    }

    return items
  }

  formatCode(text: string, selections: SelectionRange[]): TextEditResult {
    return formatPythonCode(text, selections)
  }
}

// MARK: - Go 词法、结构体/方法大纲与格式化

const GO_KEYWORDS = new Set([
  'package',
  'import',
  'type',
  'struct',
  'interface',
  'func',
  'var',
  'const',
  'if',
  'else',
  'for',
  'range',
  'switch',
  'case',
  'default',
  'return',
  'defer',
  'go',
  'select',
  'chan',
  'map',
  'make',
  'len',
  'append',
  'true',
  'false',
  'nil',
])

const GO_TYPES = new Set([
  'string',
  'int',
  'int64',
  'float64',
  'bool',
  'byte',
  'rune',
  'error',
  'any',
])

function tokenizeGo(text: string): { tokens: SimpleToken[]; nonCodeRanges: TextRange[] } {
  const tokens: SimpleToken[] = []
  const nonCodeRanges: TextRange[] = []
  let i = 0

  while (i < text.length) {
    const ch = text[i]
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1
      continue
    }

    if (ch === '/' && text[i + 1] === '/') {
      const start = i
      while (i < text.length && text[i] !== '\n') i += 1
      tokens.push({ kind: 'comment', start, end: i, value: text.slice(start, i) })
      nonCodeRanges.push({ start, end: i })
      continue
    }

    if (ch === '/' && text[i + 1] === '*') {
      const start = i
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1
      if (i < text.length) i += 2
      tokens.push({ kind: 'comment', start, end: i, value: text.slice(start, i) })
      nonCodeRanges.push({ start, end: i })
      continue
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch
      const start = i
      i += 1
      while (i < text.length) {
        if (quote !== '`' && text[i] === '\\') {
          i += Math.min(2, text.length - i)
          continue
        }
        if (text[i] === quote || (quote !== '`' && text[i] === '\n')) {
          if (text[i] === quote) i += 1
          break
        }
        i += 1
      }
      tokens.push({ kind: 'string', start, end: i, value: text.slice(start, i) })
      nonCodeRanges.push({ start, end: i })
      continue
    }

    if (/[0-9]/.test(ch)) {
      const start = i
      while (i < text.length && /[0-9._xXa-fA-F]/.test(text[i])) i += 1
      tokens.push({ kind: 'number', start, end: i, value: text.slice(start, i) })
      continue
    }

    if (/[A-Za-z_]/.test(ch)) {
      const start = i
      while (i < text.length && /[A-Za-z0-9_]/.test(text[i])) i += 1
      const value = text.slice(start, i)
      const kind: SimpleToken['kind'] = GO_KEYWORDS.has(value)
        ? 'keyword'
        : GO_TYPES.has(value)
          ? 'type'
          : 'identifier'
      tokens.push({ kind, start, end: i, value })
      continue
    }

    if (text.startsWith(':=', i)) {
      tokens.push({ kind: 'operator', start: i, end: i + 2, value: ':=' })
      i += 2
      continue
    }

    const start = i
    i += 1
    if ('{}()[]:;,.'.includes(ch)) {
      tokens.push({ kind: 'punctuation', start, end: i, value: ch })
    } else {
      tokens.push({ kind: 'operator', start, end: i, value: ch })
    }
  }

  return { tokens, nonCodeRanges }
}

class GoAnalyzer implements LanguageAnalyzer {
  readonly commentPrefix = '//'
  private source = ''
  private tokens: SimpleToken[] = []
  private nonCodeRanges: TextRange[] = []

  parse(text: string): void {
    this.source = text
    const lexed = tokenizeGo(text)
    this.tokens = lexed.tokens
    this.nonCodeRanges = lexed.nonCodeRanges
  }

  currentNodeType(selection: SelectionRange): string {
    const ordered = toOrderedRange(selection, this.source.length)
    const tok = this.tokens.find((t) => ordered.start >= t.start && ordered.end <= t.end)
    if (tok?.kind === 'comment') return 'comment'
    if (tok?.kind === 'string') return 'string_literal'
    if (tok?.kind === 'keyword') return tok.value
    if (tok?.kind === 'type') return 'type_identifier'
    if (tok?.kind === 'identifier') return 'identifier'
    return 'source_file'
  }

  highlightSpans(): HighlightSpan[] {
    const spans: HighlightSpan[] = []
    for (let i = 0; i < this.tokens.length; i += 1) {
      const tok = this.tokens[i]
      const prev = this.tokens[i - 1]
      const next = this.tokens[i + 1]
      let category: SyntaxTokenCategory | null = null

      if (tok.kind === 'comment') category = 'comment'
      else if (tok.kind === 'string') category = 'string'
      else if (tok.kind === 'number') category = 'number'
      else if (tok.kind === 'keyword') category = 'keyword'
      else if (tok.kind === 'type') category = 'type'
      else if (tok.kind === 'operator') category = 'operator'
      else if (tok.kind === 'identifier') {
        if (prev?.value === 'type') category = 'type'
        else if (next?.value === '(') category = 'function'
        else if (prev?.value === '.' || next?.value === ':') category = 'property'
        else if (/^[A-Z]/.test(tok.value)) category = 'type'
      }

      if (category && tok.end > tok.start) {
        spans.push({ start: tok.start, end: tok.end, category })
      }
    }
    return spans
  }

  expandedRange(selection: SelectionRange): SelectionRange {
    const ordered = toOrderedRange(selection, this.source.length)
    const candidates: TextRange[] = []
    if (ordered.start === ordered.end) {
      const word = wordRangeAt(ordered.start, this.source)
      if (word) candidates.push(word)
    }
    for (const tok of this.tokens) {
      if (ordered.start >= tok.start && ordered.end <= tok.end) {
        candidates.push({ start: tok.start, end: tok.end })
      }
    }
    candidates.push(...collectBracketPairRanges(this.source, this.nonCodeRanges))
    const { line } = lineAndColumn(ordered.start, this.source)
    const bounds = computeLineBounds(this.source)
    if (bounds[line]) candidates.push(bounds[line])
    if (this.source.length > 0) candidates.push({ start: 0, end: this.source.length })
    return pickExpandedCandidate(selection, candidates, this.source.length)
  }

  enclosingOpenBracketLocation(offset: number): number | null {
    return findEnclosingOpenBracket(offset, this.source, this.nonCodeRanges)
  }

  matchingBracket(offset: number): BracketMatchInfo | null {
    return findMatchingBracketInSource(offset, this.source, this.nonCodeRanges)
  }

  outlineItems(): OutlineItem[] {
    const items: OutlineItem[] = []
    const lines = this.source.split('\n')
    const bounds = computeLineBounds(this.source)
    let inStruct = false
    let seq = 0

    for (let i = 0; i < lines.length; i += 1) {
      const raw = lines[i]
      const trimmed = raw.trim()
      if (!trimmed || trimmed.startsWith('//')) continue

      if (inStruct) {
        if (trimmed.startsWith('}')) {
          inStruct = false
          continue
        }
        const fieldMatch = /^([A-Za-z_][A-Za-z0-9_]*)\s+/.exec(trimmed)
        if (fieldMatch) {
          const offset = bounds[i].start + raw.indexOf(fieldMatch[1])
          seq += 1
          items.push({ id: `go-${seq}`, name: fieldMatch[1], kind: 'property', depth: 1, offset, line: i + 1 })
        }
        continue
      }

      const structMatch = /^type\s+([A-Za-z_][A-Za-z0-9_]*)\s+(struct|interface)\b/.exec(trimmed)
      if (structMatch) {
        const offset = bounds[i].start + raw.indexOf(structMatch[1])
        seq += 1
        items.push({
          id: `go-${seq}`,
          name: structMatch[1],
          kind: structMatch[2] === 'interface' ? 'interface' : 'struct',
          depth: 0,
          offset,
          line: i + 1,
        })
        if (trimmed.includes('{') && !trimmed.includes('}')) {
          inStruct = true
        }
        continue
      }

      const methodMatch = /^func\s*\([^)]+\)\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(trimmed)
      if (methodMatch) {
        const offset = bounds[i].start + raw.indexOf(methodMatch[1])
        seq += 1
        items.push({ id: `go-${seq}`, name: methodMatch[1], kind: 'method', depth: 0, offset, line: i + 1 })
        continue
      }

      const funcMatch = /^func\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(trimmed)
      if (funcMatch) {
        const offset = bounds[i].start + raw.indexOf(funcMatch[1])
        seq += 1
        items.push({ id: `go-${seq}`, name: funcMatch[1], kind: 'function', depth: 0, offset, line: i + 1 })
        continue
      }

      const varMatch = /^(?:var|const)\s+([A-Za-z_][A-Za-z0-9_]*)\b/.exec(trimmed)
      if (varMatch && raw[0] !== '\t' && raw[0] !== ' ') {
        const offset = bounds[i].start + raw.indexOf(varMatch[1])
        seq += 1
        items.push({ id: `go-${seq}`, name: varMatch[1], kind: 'variable', depth: 0, offset, line: i + 1 })
      }
    }

    return items
  }

  formatCode(text: string, selections: SelectionRange[]): TextEditResult {
    return formatTypeScriptCode(text, selections)
  }
}

// MARK: - Markdown 词法高亮、章节大纲与段落/章节扩选分析器

interface MarkdownHeading {
  line: number
  level: number
  title: string
  lineStart: number
  titleOffset: number
}

const FENCE_KEYWORDS = new Set([
  'interface',
  'type',
  'const',
  'let',
  'var',
  'function',
  'return',
  'if',
  'else',
  'for',
  'import',
  'export',
  'boolean',
  'number',
  'string',
])

class MarkdownAnalyzer implements LanguageAnalyzer {
  readonly commentPrefix = '//'
  private source = ''
  private spans: HighlightSpan[] = []
  private headings: MarkdownHeading[] = []
  private fenceBlocks: { outer: TextRange; inner: TextRange }[] = []
  private fenceLineSet = new Set<number>()
  private inlineTokenRanges: TextRange[] = []
  private nonCodeRanges: TextRange[] = []

  parse(text: string): void {
    this.source = text
    this.spans = []
    this.headings = []
    this.fenceBlocks = []
    this.fenceLineSet = new Set<number>()
    this.inlineTokenRanges = []
    this.nonCodeRanges = []

    const lines = text.split('\n')
    const bounds = computeLineBounds(text)
    let lastEnd = 0

    const pushSpan = (start: number, end: number, category: SyntaxTokenCategory) => {
      if (end <= start || start < lastEnd) return
      this.spans.push({ start, end, category })
      lastEnd = end
    }

    const emitFenceCodeLine = (line: string, lineStart: number) => {
      let i = 0
      while (i < line.length) {
        const ch = line[i]
        if (ch === ' ' || ch === '\t') {
          i += 1
          continue
        }
        if ((ch === '/' && line[i + 1] === '/') || (ch === '#' && (i === 0 || /\s/.test(line[i - 1])))) {
          pushSpan(lineStart + i, lineStart + line.length, 'comment')
          return
        }
        if (ch === '"' || ch === '\'' || ch === '`') {
          const quote = ch
          const start = i
          i += 1
          while (i < line.length && line[i] !== quote) {
            if (line[i] === '\\') i += 2
            else i += 1
          }
          if (i < line.length) i += 1
          pushSpan(lineStart + start, lineStart + i, 'string')
          continue
        }
        if (ch >= '0' && ch <= '9') {
          const start = i
          while (i < line.length && /[0-9._]/.test(line[i])) i += 1
          pushSpan(lineStart + start, lineStart + i, 'number')
          continue
        }
        if (/[A-Za-z_]/.test(ch)) {
          const start = i
          while (i < line.length && /[A-Za-z0-9_-]/.test(line[i])) i += 1
          const word = line.slice(start, i)
          if (FENCE_KEYWORDS.has(word)) {
            pushSpan(lineStart + start, lineStart + i, 'keyword')
          } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word)) {
            pushSpan(lineStart + start, lineStart + i, 'type')
          }
          continue
        }
        if ('=+-*/&|!<>?:;,.()[]{}'.includes(ch)) {
          pushSpan(lineStart + i, lineStart + i + 1, 'operator')
        }
        i += 1
      }
    }

    const emitInlineTokens = (line: string, lineStart: number, startIdx: number, endIdx: number) => {
      let i = startIdx
      while (i < endIdx) {
        // HTML 注释 <!-- ... -->
        if (line.startsWith('<!--', i)) {
          const close = line.indexOf('-->', i + 4)
          const end = close !== -1 && close + 3 <= endIdx ? close + 3 : endIdx
          pushSpan(lineStart + i, lineStart + end, 'comment')
          this.inlineTokenRanges.push({ start: lineStart + i, end: lineStart + end })
          this.nonCodeRanges.push({ start: lineStart + i, end: lineStart + end })
          i = end
          continue
        }

        // 行内代码 `...`
        if (line[i] === '`') {
          const close = line.indexOf('`', i + 1)
          if (close !== -1 && close < endIdx) {
            pushSpan(lineStart + i, lineStart + close + 1, 'string')
            this.inlineTokenRanges.push({ start: lineStart + i, end: lineStart + close + 1 })
            if (close > i + 1) {
              this.inlineTokenRanges.push({ start: lineStart + i + 1, end: lineStart + close })
            }
            i = close + 1
            continue
          }
        }

        // 粗斜体 / 粗体 / 斜体
        if (line.startsWith('***', i)) {
          const close = line.indexOf('***', i + 3)
          if (close !== -1 && close + 3 <= endIdx) {
            pushSpan(lineStart + i, lineStart + close + 3, 'keyword')
            this.inlineTokenRanges.push({ start: lineStart + i, end: lineStart + close + 3 })
            i = close + 3
            continue
          }
        }
        if (line.startsWith('**', i)) {
          const close = line.indexOf('**', i + 2)
          if (close !== -1 && close + 2 <= endIdx) {
            pushSpan(lineStart + i, lineStart + close + 2, 'keyword')
            this.inlineTokenRanges.push({ start: lineStart + i, end: lineStart + close + 2 })
            i = close + 2
            continue
          }
        }
        if (line[i] === '*' && i + 1 < endIdx && !/\s/.test(line[i + 1])) {
          const close = line.indexOf('*', i + 1)
          if (close !== -1 && close < endIdx) {
            pushSpan(lineStart + i, lineStart + close + 1, 'type')
            this.inlineTokenRanges.push({ start: lineStart + i, end: lineStart + close + 1 })
            i = close + 1
            continue
          }
        }

        // 删除线 ~~...~~
        if (line.startsWith('~~', i)) {
          const close = line.indexOf('~~', i + 2)
          if (close !== -1 && close + 2 <= endIdx) {
            pushSpan(lineStart + i, lineStart + close + 2, 'comment')
            this.inlineTokenRanges.push({ start: lineStart + i, end: lineStart + close + 2 })
            i = close + 2
            continue
          }
        }

        // 图片 ![alt](url) 与链接 [text](url)
        const isImg = line[i] === '!' && line[i + 1] === '['
        if (isImg || line[i] === '[') {
          const bracketStart = isImg ? i + 1 : i
          const bracketEnd = line.indexOf(']', bracketStart + 1)
          if (bracketEnd !== -1 && bracketEnd + 1 < endIdx && line[bracketEnd + 1] === '(') {
            const parenEnd = line.indexOf(')', bracketEnd + 2)
            if (parenEnd !== -1 && parenEnd < endIdx) {
              if (isImg) pushSpan(lineStart + i, lineStart + i + 1, 'operator')
              pushSpan(lineStart + bracketStart, lineStart + bracketStart + 1, 'operator')
              pushSpan(lineStart + bracketStart + 1, lineStart + bracketEnd, 'function')
              pushSpan(lineStart + bracketEnd, lineStart + bracketEnd + 2, 'operator')
              pushSpan(lineStart + bracketEnd + 2, lineStart + parenEnd, 'string')
              pushSpan(lineStart + parenEnd, lineStart + parenEnd + 1, 'operator')
              this.inlineTokenRanges.push({ start: lineStart + i, end: lineStart + parenEnd + 1 })
              i = parenEnd + 1
              continue
            }
          }
          // 脚注定义与引用 [^1]
          if (line[i + 1] === '^' && bracketEnd !== -1 && bracketEnd < endIdx) {
            pushSpan(lineStart + i, lineStart + bracketEnd + 1, 'property')
            this.inlineTokenRanges.push({ start: lineStart + i, end: lineStart + bracketEnd + 1 })
            i = bracketEnd + 1
            continue
          }
        }

        // 裸链接 https://...
        if (line.startsWith('https://', i) || line.startsWith('http://', i)) {
          let end = i
          while (end < endIdx && !/[\s)]/.test(line[end])) end += 1
          pushSpan(lineStart + i, lineStart + end, 'string')
          this.inlineTokenRanges.push({ start: lineStart + i, end: lineStart + end })
          i = end
          continue
        }

        // GFM 表格竖线分隔符
        if (line[i] === '|') {
          pushSpan(lineStart + i, lineStart + i + 1, 'operator')
          i += 1
          continue
        }

        i += 1
      }
    }

    let activeFence: { marker: string; startLine: number; startOffset: number } | null = null

    for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
      const raw = lines[lineIdx]
      const lineStart = bounds[lineIdx].start
      const lineEnd = bounds[lineIdx].end
      const trimmed = raw.trim()

      // 围栏代码块边界与内部代码
      const fenceMatch = /^(\s*)(`{3,}|~{3,})(.*)$/.exec(raw)
      if (activeFence) {
        this.fenceLineSet.add(lineIdx)
        if (fenceMatch && fenceMatch[2].startsWith(activeFence.marker[0]) && fenceMatch[3].trim() === '') {
          const fenceStart = lineStart + fenceMatch[1].length
          pushSpan(fenceStart, lineEnd, 'operator')
          const outer = { start: activeFence.startOffset, end: lineEnd }
          const innerStart = bounds[activeFence.startLine].end + 1
          const innerEnd = Math.max(innerStart, lineStart - 1)
          const inner = { start: innerStart, end: innerEnd }
          this.fenceBlocks.push({ outer, inner })
          this.nonCodeRanges.push(outer)
          activeFence = null
        } else {
          emitFenceCodeLine(raw, lineStart)
        }
        continue
      }

      if (fenceMatch) {
        this.fenceLineSet.add(lineIdx)
        const markerStart = lineStart + fenceMatch[1].length
        const markerEnd = markerStart + fenceMatch[2].length
        pushSpan(markerStart, markerEnd, 'operator')
        if (fenceMatch[3].trim().length > 0) {
          const langOffset = markerEnd + (fenceMatch[3].length - fenceMatch[3].trimStart().length)
          pushSpan(langOffset, langOffset + fenceMatch[3].trim().length, 'type')
        }
        activeFence = { marker: fenceMatch[2], startLine: lineIdx, startOffset: markerStart }
        continue
      }

      if (!trimmed) continue

      // 水平分隔线 --- / *** / ===
      if (/^(?:---+|===+|\*\*\*+)$/.test(trimmed)) {
        const start = lineStart + raw.indexOf(trimmed)
        pushSpan(start, start + trimmed.length, 'operator')
        continue
      }

      // ATX 各级标题 # ...
      const headingMatch = /^(\s*)(#{1,6})\s+(.+)$/.exec(raw)
      if (headingMatch) {
        const hashStart = lineStart + headingMatch[1].length
        const hashEnd = hashStart + headingMatch[2].length
        const titleStart = lineStart + raw.indexOf(headingMatch[3], headingMatch[1].length + headingMatch[2].length)
        pushSpan(hashStart, hashEnd, 'operator')
        pushSpan(titleStart, lineEnd, 'function')
        this.headings.push({
          line: lineIdx,
          level: headingMatch[2].length,
          title: headingMatch[3].trim(),
          lineStart,
          titleOffset: titleStart,
        })
        continue
      }

      // GFM 表格对齐分隔行 | :--- | :---: |
      if (/^\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{0,}:?\s*\|?$/.test(trimmed) && trimmed.includes('|')) {
        const start = lineStart + raw.indexOf(trimmed)
        pushSpan(start, start + trimmed.length, 'operator')
        continue
      }

      // 引用块 > > ...
      const quoteMatch = /^(\s*(?:>\s*)+)/.exec(raw)
      if (quoteMatch) {
        pushSpan(lineStart, lineStart + quoteMatch[1].length, 'operator')
        emitInlineTokens(raw, lineStart, quoteMatch[1].length, raw.length)
        continue
      }

      // 无序列表 / 有序列表 / 任务复选框 [x]
      const listMatch = /^(\s*)(?:([-*+])|(\d+\.))\s+(?:\[([ xX])\])?/.exec(raw)
      if (listMatch) {
        const indentLen = listMatch[1].length
        const marker = listMatch[2] ?? listMatch[3]
        const markerStart = lineStart + indentLen
        pushSpan(markerStart, markerStart + marker.length, 'keyword')
        if (listMatch[4] !== undefined) {
          const checkIdx = raw.indexOf('[', indentLen + marker.length)
          if (checkIdx !== -1) {
            pushSpan(lineStart + checkIdx, lineStart + checkIdx + 3, 'type')
          }
        }
        emitInlineTokens(raw, lineStart, listMatch[0].length, raw.length)
        continue
      }

      // 脚注定义行 [^1]: ...
      const footnoteDef = /^(\[\^[^\]]+\]:)/.exec(trimmed)
      if (footnoteDef) {
        const start = lineStart + raw.indexOf(footnoteDef[1])
        pushSpan(start, start + footnoteDef[1].length, 'property')
        emitInlineTokens(raw, lineStart, raw.indexOf(footnoteDef[1]) + footnoteDef[1].length, raw.length)
        continue
      }

      emitInlineTokens(raw, lineStart, 0, raw.length)
    }

    // 兜底：若文件末尾存在未闭合围栏，也记录已扫描区段
    if (activeFence) {
      const lastBound = bounds[bounds.length - 1]
      const outer = { start: activeFence.startOffset, end: lastBound.end }
      this.fenceBlocks.push({ outer, inner: outer })
      this.nonCodeRanges.push(outer)
    }
  }

  currentNodeType(selection: SelectionRange): string {
    const ordered = toOrderedRange(selection, this.source.length)
    const { line } = lineAndColumn(ordered.start, this.source)
    if (this.fenceLineSet.has(line)) return 'code_fence'
    const rawLine = this.source.split('\n')[line] ?? ''
    const trimmed = rawLine.trimStart()
    if (/^#{1,6}\s+/.test(trimmed)) return 'heading'
    if (trimmed.startsWith('>')) return 'blockquote'
    if (/^(?:[-*+]|\d+\.)\s+/.test(trimmed)) return 'list_item'
    if (trimmed.startsWith('|')) return 'table_row'
    if (trimmed.startsWith('<!--')) return 'html_comment'
    return ordered.end > ordered.start ? 'selection' : 'markdown'
  }

  highlightSpans(): HighlightSpan[] {
    return this.spans
  }

  expandedRange(selection: SelectionRange): SelectionRange {
    const ordered = toOrderedRange(selection, this.source.length)
    const candidates: TextRange[] = []
    if (ordered.start === ordered.end) {
      const word = wordRangeAt(ordered.start, this.source)
      if (word) candidates.push(word)
    }

    candidates.push(...this.inlineTokenRanges)
    candidates.push(...collectBracketPairRanges(this.source, []))

    for (const block of this.fenceBlocks) {
      if (block.inner.end > block.inner.start) candidates.push(block.inner)
      candidates.push(block.outer)
    }

    const lines = this.source.split('\n')
    const bounds = computeLineBounds(this.source)
    const { line } = lineAndColumn(ordered.start, this.source)
    if (bounds[line]) {
      candidates.push(bounds[line])
      if (lines[line].trim().length > 0 && !this.fenceLineSet.has(line)) {
        let pStart = line
        while (pStart > 0 && lines[pStart - 1].trim().length > 0 && !this.fenceLineSet.has(pStart - 1)) {
          pStart -= 1
        }
        let pEnd = line
        while (
          pEnd < lines.length - 1 &&
          lines[pEnd + 1].trim().length > 0 &&
          !this.fenceLineSet.has(pEnd + 1)
        ) {
          pEnd += 1
        }
        candidates.push({ start: bounds[pStart].start, end: bounds[pEnd].end })
      }
    }

    // 所属 Markdown 章节层：从最近前置标题起，直到下一个同级或更高级别标题前
    const currentHeadingIdx = (() => {
      let found = -1
      for (let i = 0; i < this.headings.length; i += 1) {
        if (this.headings[i].line <= line) found = i
        else break
      }
      return found
    })()

    if (currentHeadingIdx >= 0) {
      const startHeading = this.headings[currentHeadingIdx]
      let sectionEnd = this.source.length
      for (let j = currentHeadingIdx + 1; j < this.headings.length; j += 1) {
        if (this.headings[j].level <= startHeading.level) {
          sectionEnd = Math.max(startHeading.lineStart, this.headings[j].lineStart - 1)
          break
        }
      }
      candidates.push({ start: startHeading.lineStart, end: sectionEnd })
    }

    if (this.source.length > 0) candidates.push({ start: 0, end: this.source.length })
    return pickExpandedCandidate(selection, candidates, this.source.length)
  }

  enclosingOpenBracketLocation(offset: number): number | null {
    return findEnclosingOpenBracket(offset, this.source, [])
  }

  matchingBracket(offset: number): BracketMatchInfo | null {
    return findMatchingBracketInSource(offset, this.source, [])
  }

  outlineItems(): OutlineItem[] {
    return this.headings.map((h, idx) => ({
      id: `md-${idx + 1}`,
      name: h.title,
      kind: 'heading',
      depth: Math.min(2, Math.max(0, h.level - 1)),
      offset: h.titleOffset,
      line: h.line + 1,
    }))
  }

  formatCode(text: string, selections: SelectionRange[]): TextEditResult {
    const norm = normalizeSelections(selections, text.length)
    const rawLines = text.split('\n')
    const outLines: string[] = []
    let blankRun = 0
    let inFence = false

    for (let i = 0; i < rawLines.length; i += 1) {
      const line = rawLines[i]
      if (/^\s*(?:`{3,}|~{3,})/.test(line)) {
        inFence = !inFence
        blankRun = 0
        outLines.push(line.replace(/[ \t]+$/, ''))
        continue
      }
      if (inFence) {
        blankRun = 0
        outLines.push(line.replace(/[ \t]+$/, ''))
        continue
      }
      const trimmedEnd = line.replace(/[ \t]+$/, '')
      if (trimmedEnd.length === 0) {
        if (outLines.length > 0 && blankRun === 0 && i < rawLines.length - 1) {
          outLines.push('')
          blankRun = 1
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
}

// MARK: - 纯文本分析器（无语法染色、不按 Markdown 解析，支持段落扩选与基础括号匹配）

class PlainTextAnalyzer implements LanguageAnalyzer {
  readonly commentPrefix = '//'
  private source = ''

  parse(text: string): void {
    this.source = text
  }

  currentNodeType(selection: SelectionRange): string {
    const ordered = toOrderedRange(selection, this.source.length)
    return ordered.end > ordered.start ? 'selection' : 'plain_text'
  }

  highlightSpans(): HighlightSpan[] {
    return []
  }

  expandedRange(selection: SelectionRange): SelectionRange {
    const ordered = toOrderedRange(selection, this.source.length)
    const candidates: TextRange[] = []
    if (ordered.start === ordered.end) {
      const word = wordRangeAt(ordered.start, this.source)
      if (word) candidates.push(word)
    }

    candidates.push(...collectBracketPairRanges(this.source, []))

    const lines = this.source.split('\n')
    const bounds = computeLineBounds(this.source)
    const { line } = lineAndColumn(ordered.start, this.source)
    if (bounds[line]) {
      candidates.push(bounds[line])

      // 连续非空行组成自然段落层
      if (lines[line].trim().length > 0) {
        let pStart = line
        while (pStart > 0 && lines[pStart - 1].trim().length > 0) pStart -= 1
        let pEnd = line
        while (pEnd < lines.length - 1 && lines[pEnd + 1].trim().length > 0) pEnd += 1
        candidates.push({ start: bounds[pStart].start, end: bounds[pEnd].end })
      }
    }

    if (this.source.length > 0) candidates.push({ start: 0, end: this.source.length })
    return pickExpandedCandidate(selection, candidates, this.source.length)
  }

  enclosingOpenBracketLocation(offset: number): number | null {
    return findEnclosingOpenBracket(offset, this.source, [])
  }

  matchingBracket(offset: number): BracketMatchInfo | null {
    return findMatchingBracketInSource(offset, this.source, [])
  }

  outlineItems(): OutlineItem[] {
    // 真正的纯文本不包含程序符号或标题结构
    return []
  }

  formatCode(text: string, selections: SelectionRange[]): TextEditResult {
    const norm = normalizeSelections(selections, text.length)
    const rawLines = text.split('\n')
    const outLines: string[] = []
    let blankRun = 0

    for (let i = 0; i < rawLines.length; i += 1) {
      const trimmedEnd = rawLines[i].replace(/[ \t]+$/, '')
      if (trimmedEnd.length === 0) {
        if (outLines.length > 0 && blankRun === 0 && i < rawLines.length - 1) {
          outLines.push('')
          blankRun = 1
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
}

// 工厂方法：按当前语言模式构造对应的分析引擎实例
export function createLanguageAnalyzer(mode: LanguageMode): LanguageAnalyzer {
  switch (mode) {
    case 'typescript':
      return new TypeScriptAnalyzer()
    case 'python':
      return new PythonAnalyzer()
    case 'go':
      return new GoAnalyzer()
    case 'markdown':
      return new MarkdownAnalyzer()
    case 'text':
      return new PlainTextAnalyzer()
  }
}
