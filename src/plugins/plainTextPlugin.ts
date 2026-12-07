// src/plugins/plainTextPlugin.ts
// 内置纯文本语言插件：零第三方依赖，提供基于自然段落的 AST 扩选、基础括号匹配与纯文本默认示例

import {
  collectBracketPairRanges,
  doesLineCrossAnyScope,
  findEnclosingOpenBracket,
  findMatchingBracketInSource,
  pickExpandedCandidate,
} from '../engine/astUtils'
import { LanguageAnalyzer, LanguagePlugin } from '../engine/editorPlugins'
import { computeLineBounds, lineAndColumn, toOrderedRange, wordRangeAt } from '../engine/textEditingEngine'
import { PLAIN_TEXT_SAMPLE } from '../sample/codeSample'
import { BracketMatchInfo, HighlightSpan, OutlineItem, SelectionRange, TextRange } from '../types/editor'

// 纯文本分析器（不做语法染色与 Markdown 猜测，始终可靠可用）
export class PlainTextAnalyzer implements LanguageAnalyzer {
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
      if (!doesLineCrossAnyScope(bounds[line], candidates)) {
        candidates.push(bounds[line])
      }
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
    return []
  }
}

// 创建纯文本插件描述符（仅保留词/行/段扩选与基础括号跳转，不占用注释、大纲、格式化快捷键）
export function createPlainTextPlugin(): LanguagePlugin {
  return {
    id: 'text',
    label: '纯文本',
    fileName: 'notes.txt',
    sample: PLAIN_TEXT_SAMPLE,
    capabilities: [],
    createAnalyzer: () => new PlainTextAnalyzer(),
  }
}
