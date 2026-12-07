// src/plugins/treeSitter/treeSitterAnalyzer.ts
// 基于 web-tree-sitter 的通用多语言分析器：通过官方 highlights.scm 查询驱动高亮，
// 并直接利用 Tree-sitter 具体语法树（CST）驱动 AST 扩选、括号注释隔离与大纲提取（含 Markdown 双树与代码块注入）

import { Node, Tree } from 'web-tree-sitter'
import {
  collectBracketPairRanges,
  doesLineCrossAnyScope,
  findEnclosingOpenBracket,
  findMatchingBracketInSource,
  isStandalonePunctuationToken,
  pickExpandedCandidate,
} from '../../engine/astUtils'
import { LanguageAnalyzer } from '../../engine/editorPlugins'
import { computeLineBounds, lineAndColumn, toOrderedRange, wordRangeAt } from '../../engine/textEditingEngine'
import {
  BracketMatchInfo,
  HighlightSpan,
  OutlineItem,
  OutlineItemKind,
  SelectionRange,
  SyntaxTokenCategory,
  TextRange,
} from '../../types/editor'
import {
  getCachedTreeSitterLanguage,
  getSharedTreeSitterParser,
  loadTreeSitterLanguage,
  resolveFenceLanguageId,
  SupportedTreeSitterLangId,
} from './treeSitterRuntime'

export type TreeSitterTargetLang = 'typescript' | 'python' | 'go' | 'markdown'

interface WeightedHighlightSpan {
  start: number
  end: number
  category: SyntaxTokenCategory
  order: number
}

interface InjectedSubTree {
  langId: SupportedTreeSitterLangId
  tree: Tree
}

// 将官方 highlights.scm 的 capture 名称映射为编辑器统一配色语义类别
function mapCaptureToCategory(captureName: string): SyntaxTokenCategory | null {
  if (captureName.startsWith('comment') || captureName === 'text.strike') return 'comment'
  if (
    captureName.startsWith('string') ||
    captureName === 'escape' ||
    captureName === 'text.literal' ||
    captureName === 'text.uri'
  ) {
    return 'string'
  }
  if (captureName.startsWith('keyword') || captureName === 'text.strong') return 'keyword'
  if (
    captureName.startsWith('type') ||
    captureName === 'constructor' ||
    captureName === 'text.emphasis'
  ) {
    return 'type'
  }
  if (
    captureName.startsWith('function') ||
    captureName === 'text.title' ||
    captureName === 'text.reference'
  ) {
    return 'function'
  }
  if (captureName === 'number' || captureName.startsWith('constant')) return 'number'
  if (
    captureName === 'property' ||
    captureName === 'variable.builtin' ||
    captureName === 'variable.parameter'
  ) {
    return 'property'
  }
  if (
    captureName === 'operator' ||
    captureName.startsWith('punctuation')
  ) {
    return 'operator'
  }
  return null
}

// 扫描线将嵌套/重叠的 Tree-sitter capture 压平为严格升序且互不重叠的 HighlightSpan[]
// 规则：区间更窄（最内层子节点）优先；同等宽度时，后匹配（更具体的 .scm 规则或内嵌注入）优先
function flattenWeightedSpans(rawSpans: readonly WeightedHighlightSpan[]): HighlightSpan[] {
  if (rawSpans.length === 0) return []

  const pointSet = new Set<number>()
  for (const s of rawSpans) {
    if (s.end > s.start) {
      pointSet.add(s.start)
      pointSet.add(s.end)
    }
  }
  const points = Array.from(pointSet).sort((a, b) => a - b)
  if (points.length < 2) return []

  const byStart = [...rawSpans].filter((s) => s.end > s.start).sort((a, b) => a.start - b.start)
  const active: WeightedHighlightSpan[] = []
  let spanCursor = 0
  const result: HighlightSpan[] = []

  for (let i = 0; i < points.length - 1; i += 1) {
    const segStart = points[i]
    const segEnd = points[i + 1]
    if (segEnd <= segStart) continue

    while (spanCursor < byStart.length && byStart[spanCursor].start <= segStart) {
      active.push(byStart[spanCursor])
      spanCursor += 1
    }
    for (let a = active.length - 1; a >= 0; a -= 1) {
      if (active[a].end <= segStart) {
        active.splice(a, 1)
      }
    }
    if (active.length === 0) continue

    let winner = active[0]
    let winnerLen = winner.end - winner.start
    for (let a = 1; a < active.length; a += 1) {
      const cand = active[a]
      const candLen = cand.end - cand.start
      if (candLen < winnerLen || (candLen === winnerLen && cand.order > winner.order)) {
        winner = cand
        winnerLen = candLen
      }
    }

    const prev = result[result.length - 1]
    if (prev && prev.end === segStart && prev.category === winner.category) {
      prev.end = segEnd
    } else {
      result.push({ start: segStart, end: segEnd, category: winner.category })
    }
  }

  return result
}

const DELIMITER_PAIRS = new Set(['()', '[]', '{}', '<>', '""', "''", '``'])

// 收集节点内的“非代码区间”（注释与字符串主体），供括号配对时跳过，但放行模板插值 `${...}` / `{...}`
function collectNonCodeRanges(node: Node, out: TextRange[]): void {
  const t = node.type
  if (t === 'comment' || t === 'line_comment' || t === 'block_comment') {
    out.push({ start: node.startIndex, end: node.endIndex })
    return
  }

  if (
    t === 'string_fragment' ||
    t === 'string_content' ||
    t === 'raw_string_literal' ||
    t === 'regex_pattern'
  ) {
    out.push({ start: node.startIndex, end: node.endIndex })
    return
  }

  if (t === 'string' || t === 'template_string' || t === 'interpreted_string_literal') {
    const hasInterpolation = node.namedChildren.some(
      (c) =>
        c.type === 'template_substitution' ||
        c.type === 'interpolation' ||
        c.type === 'string_content' ||
        c.type === 'string_fragment',
    )
    if (!hasInterpolation) {
      out.push({ start: node.startIndex, end: node.endIndex })
      return
    }
  }

  for (let i = 0; i < node.childCount; i += 1) {
    const child = node.child(i)
    if (child) collectNonCodeRanges(child, out)
  }
}

// 判断给定节点是否直接位于顶层或允许的容器内
function hasDirectAncestor(node: Node, ancestorTypes: ReadonlySet<string>, stopTypes: ReadonlySet<string>): boolean {
  let cur = node.parent
  while (cur) {
    if (ancestorTypes.has(cur.type)) return true
    if (stopTypes.has(cur.type)) return false
    cur = cur.parent
  }
  return false
}

// 利用 Tree-sitter 语法树提取结构化文件大纲条目
function extractOutlineFromTree(langId: TreeSitterTargetLang, root: Node): OutlineItem[] {
  const items: OutlineItem[] = []
  let seq = 0

  const pushItem = (nameNode: Node | null, kind: OutlineItemKind, depth: number) => {
    if (!nameNode) return
    const name = nameNode.text.trim()
    if (!name) return
    seq += 1
    items.push({
      id: `${langId}-${seq}`,
      name,
      kind,
      depth,
      offset: nameNode.startIndex,
      line: nameNode.startPosition.row + 1,
    })
  }

  if (langId === 'typescript') {
    const visitTs = (node: Node, memberDepth: number) => {
      switch (node.type) {
        case 'interface_declaration':
          pushItem(node.childForFieldName('name'), 'interface', 0)
          for (const c of node.namedChildren) visitTs(c, 1)
          return
        case 'type_alias_declaration':
          pushItem(node.childForFieldName('name'), 'interface', 0)
          return
        case 'class_declaration':
          pushItem(node.childForFieldName('name'), 'class', 0)
          for (const c of node.namedChildren) visitTs(c, 1)
          return
        case 'property_signature':
        case 'public_field_definition':
          pushItem(node.childForFieldName('name'), 'property', Math.max(1, memberDepth))
          return
        case 'method_signature':
        case 'method_definition':
          pushItem(node.childForFieldName('name'), 'method', Math.max(1, memberDepth))
          return
        case 'function_declaration': {
          const isTop =
            node.parent?.type === 'program' || node.parent?.type === 'export_statement'
          pushItem(node.childForFieldName('name'), 'function', isTop ? 0 : memberDepth)
          return
        }
        case 'lexical_declaration':
        case 'variable_declaration': {
          const isTop =
            node.parent?.type === 'program' || node.parent?.type === 'export_statement'
          if (isTop) {
            for (const decl of node.namedChildren) {
              if (decl.type === 'variable_declarator') {
                pushItem(decl.childForFieldName('name'), 'variable', 0)
              }
            }
          }
          return
        }
        default:
          for (const c of node.namedChildren) visitTs(c, memberDepth)
      }
    }
    visitTs(root, 0)
    return items
  }

  if (langId === 'python') {
    const visitPy = (node: Node, insideClass: boolean, insideFunc: boolean) => {
      switch (node.type) {
        case 'class_definition': {
          pushItem(node.childForFieldName('name'), 'class', 0)
          const body = node.childForFieldName('body')
          if (body) {
            for (const c of body.namedChildren) visitPy(c, true, false)
          }
          return
        }
        case 'function_definition': {
          const nameNode = node.childForFieldName('name')
          pushItem(nameNode, insideClass ? 'method' : 'function', insideClass ? 1 : 0)
          const body = node.childForFieldName('body')
          if (body) {
            for (const c of body.namedChildren) visitPy(c, insideClass, true)
          }
          return
        }
        case 'assignment': {
          // 只收录模块顶层变量或类体一级属性，过滤函数体内部局部变量
          if (!insideFunc) {
            const left = node.childForFieldName('left')
            if (left?.type === 'identifier') {
              pushItem(left, insideClass ? 'property' : 'variable', insideClass ? 1 : 0)
            }
          }
          return
        }
        default:
          for (const c of node.namedChildren) visitPy(c, insideClass, insideFunc)
      }
    }
    visitPy(root, false, false)
    return items
  }

  if (langId === 'go') {
    const visitGo = (node: Node) => {
      switch (node.type) {
        case 'type_spec': {
          const nameNode = node.childForFieldName('name')
          const typeNode = node.childForFieldName('type')
          const kind: OutlineItemKind =
            typeNode?.type === 'interface_type' ? 'interface' : 'struct'
          pushItem(nameNode, kind, 0)
          if (typeNode) visitGo(typeNode)
          return
        }
        case 'field_declaration': {
          const inStruct = hasDirectAncestor(
            node,
            new Set(['struct_type']),
            new Set(['function_declaration', 'method_declaration']),
          )
          if (inStruct) {
            for (const c of node.namedChildren) {
              if (c.type === 'field_identifier') {
                pushItem(c, 'property', 1)
              }
            }
          }
          return
        }
        case 'method_declaration':
          pushItem(node.childForFieldName('name'), 'method', 0)
          return
        case 'function_declaration':
          pushItem(node.childForFieldName('name'), 'function', 0)
          return
        case 'var_spec':
        case 'const_spec': {
          const isTop = node.parent?.parent?.type === 'source_file'
          if (isTop) {
            pushItem(node.childForFieldName('name'), 'variable', 0)
          }
          return
        }
        default:
          for (const c of node.namedChildren) visitGo(c)
      }
    }
    visitGo(root)
    return items
  }

  if (langId === 'markdown') {
    const visitMd = (node: Node) => {
      if (node.type === 'atx_heading') {
        const marker = node.namedChildren.find((c) => c.type.startsWith('atx_h'))
        const content = node.namedChildren.find((c) => c.type === 'heading_content')
        const level = marker ? Number(marker.type.replace(/\D/g, '')) || 1 : 1
        pushItem(content ?? node, 'heading', Math.min(2, Math.max(0, level - 1)))
        return
      }
      if (node.type === 'fenced_code_block') {
        return
      }
      for (const c of node.namedChildren) visitMd(c)
    }
    visitMd(root)
    return items
  }

  return items
}

// 通用 Tree-sitter 语言分析器
export class TreeSitterAnalyzer implements LanguageAnalyzer {
  readonly commentPrefix: string
  private readonly langId: TreeSitterTargetLang
  private readonly onAsyncReady?: () => void

  private source = ''
  private tree: Tree | null = null
  private injectedTrees: InjectedSubTree[] = []
  private cachedNonCodeRanges: TextRange[] = []
  private loadTriggered = false
  private disposed = false

  constructor(langId: TreeSitterTargetLang, commentPrefix: string, onAsyncReady?: () => void) {
    this.langId = langId
    this.commentPrefix = commentPrefix
    this.onAsyncReady = onAsyncReady
  }

  // StrictMode 双重卸载再挂载时恢复分析器，若 WASM 已就绪则立即重析并通知 UI 刷新
  revive(): void {
    this.disposed = false
    if (!this.source || this.tree) return
    const loaded = getCachedTreeSitterLanguage(this.langId)
    const parser = getSharedTreeSitterParser()
    if (loaded && parser) {
      this.reparseNow()
      this.onAsyncReady?.()
    } else {
      this.loadTriggered = false
      this.triggerAsyncLoad()
    }
  }

  private clearTrees(): void {
    if (this.tree) {
      this.tree.delete()
      this.tree = null
    }
    for (const sub of this.injectedTrees) {
      sub.tree.delete()
    }
    this.injectedTrees = []
    this.cachedNonCodeRanges = []
  }

  private triggerAsyncLoad(): void {
    if (this.loadTriggered || this.disposed) return
    this.loadTriggered = true

    const tasks: Promise<unknown>[] = [loadTreeSitterLanguage(this.langId)]
    if (this.langId === 'markdown') {
      tasks.push(
        loadTreeSitterLanguage('markdown_inline'),
        loadTreeSitterLanguage('typescript'),
        loadTreeSitterLanguage('bash'),
      )
    }

    void Promise.allSettled(tasks).then(() => {
      if (this.disposed) return
      this.reparseNow()
      this.onAsyncReady?.()
    })
  }

  private reparseNow(): void {
    this.clearTrees()
    const loaded = getCachedTreeSitterLanguage(this.langId)
    const parser = getSharedTreeSitterParser()
    if (!loaded || !parser) {
      this.triggerAsyncLoad()
      return
    }

    parser.setLanguage(loaded.language)
    const parsed = parser.parse(this.source)
    if (!parsed) return
    this.tree = parsed

    if (this.langId === 'markdown') {
      this.parseMarkdownInjections()
    } else {
      collectNonCodeRanges(parsed.rootNode, this.cachedNonCodeRanges)
    }
  }

  // 解析 Markdown 内部的 inline 树以及围栏代码块语言树（利用 Tree-sitter includedRanges）
  private parseMarkdownInjections(): void {
    const parser = getSharedTreeSitterParser()
    if (!parser || !this.tree) return

    const inlineNodes: Node[] = []
    const fenceGroups = new Map<SupportedTreeSitterLangId, Node[]>()

    const walk = (node: Node) => {
      if ((node.type === 'inline' || node.type === 'pipe_table_cell') && node.endIndex > node.startIndex) {
        inlineNodes.push(node)
      } else if (node.type === 'fenced_code_block') {
        const info = node.namedChildren.find((c) => c.type === 'info_string')
        const langNode = info?.namedChildren.find((c) => c.type === 'language')
        const content = node.namedChildren.find((c) => c.type === 'code_fence_content')
        if (langNode && content && content.endIndex > content.startIndex) {
          const targetId = resolveFenceLanguageId(langNode.text)
          if (targetId) {
            const list = fenceGroups.get(targetId) ?? []
            list.push(content)
            fenceGroups.set(targetId, list)
          }
        }
      }
      for (let i = 0; i < node.childCount; i += 1) {
        const c = node.child(i)
        if (c) walk(c)
      }
    }
    walk(this.tree.rootNode)

    // Markdown inline 树使用 includedRanges 解析全部行内语法节点
    if (inlineNodes.length > 0) {
      const inlineLang = getCachedTreeSitterLanguage('markdown_inline')
      if (inlineLang) {
        parser.setLanguage(inlineLang.language)
        const ranges = inlineNodes.map((n) => ({
          startPosition: n.startPosition,
          endPosition: n.endPosition,
          startIndex: n.startIndex,
          endIndex: n.endIndex,
        }))
        const subTree = parser.parse(this.source, null, { includedRanges: ranges })
        if (subTree) {
          this.injectedTrees.push({ langId: 'markdown_inline', tree: subTree })
        }
      } else {
        void loadTreeSitterLanguage('markdown_inline').then(() => {
          if (!this.disposed) {
            this.reparseNow()
            this.onAsyncReady?.()
          }
        })
      }
    }

    // 围栏代码块分别用对应 Tree-sitter 语言（TS / Python / Go / Bash）解析
    for (const [subLangId, nodes] of fenceGroups) {
      const subLang = getCachedTreeSitterLanguage(subLangId)
      if (!subLang) {
        void loadTreeSitterLanguage(subLangId).then(() => {
          if (!this.disposed) {
            this.reparseNow()
            this.onAsyncReady?.()
          }
        })
        continue
      }
      parser.setLanguage(subLang.language)
      for (const contentNode of nodes) {
        const subTree = parser.parse(this.source, null, {
          includedRanges: [
            {
              startPosition: contentNode.startPosition,
              endPosition: contentNode.endPosition,
              startIndex: contentNode.startIndex,
              endIndex: contentNode.endIndex,
            },
          ],
        })
        if (subTree) {
          this.injectedTrees.push({ langId: subLangId, tree: subTree })
          collectNonCodeRanges(subTree.rootNode, this.cachedNonCodeRanges)
        }
      }
    }
  }

  parse(text: string): void {
    if (text === this.source && this.tree) return
    this.source = text
    this.reparseNow()
  }

  currentNodeType(selection: SelectionRange): string {
    if (!this.tree) return 'loading_wasm'
    const ordered = toOrderedRange(selection, this.source.length)

    // 先检查 Markdown 内联或围栏注入树，能给出最贴近光标的节点名
    for (let i = this.injectedTrees.length - 1; i >= 0; i -= 1) {
      const sub = this.injectedTrees[i]
      const leaf = sub.tree.rootNode.descendantForIndex(ordered.start, ordered.end)
      if (leaf && leaf.type !== 'inline' && leaf.type !== 'program' && leaf.type !== 'module' && leaf.type !== 'source_file') {
        return leaf.type
      }
    }

    const node = this.tree.rootNode.descendantForIndex(ordered.start, ordered.end)
    return node ? node.type : this.tree.rootNode.type
  }

  highlightSpans(): HighlightSpan[] {
    if (!this.tree) return []
    const mainLoaded = getCachedTreeSitterLanguage(this.langId)
    if (!mainLoaded) return []

    const raw: WeightedHighlightSpan[] = []
    let orderSeq = 1

    const mainCaps = mainLoaded.highlightQuery.captures(this.tree.rootNode)
    for (const cap of mainCaps) {
      const category = mapCaptureToCategory(cap.name)
      if (!category) continue
      raw.push({
        start: cap.node.startIndex,
        end: cap.node.endIndex,
        category,
        order: orderSeq,
      })
      orderSeq += 1
    }

    // 注入语言（markdown_inline 及 fenced_code_block）叠加以更细粒度/更高序号胜出
    orderSeq += 1000
    for (const sub of this.injectedTrees) {
      const subLoaded = getCachedTreeSitterLanguage(sub.langId)
      if (!subLoaded) continue
      const subCaps = subLoaded.highlightQuery.captures(sub.tree.rootNode)
      for (const cap of subCaps) {
        const category = mapCaptureToCategory(cap.name)
        if (!category) continue
        raw.push({
          start: cap.node.startIndex,
          end: cap.node.endIndex,
          category,
          order: orderSeq,
        })
        orderSeq += 1
      }
    }

    // Markdown 中额外为表格分隔竖线与 HTML 注释块补全语义色（保持零重叠）
    if (this.langId === 'markdown') {
      const visitExtra = (node: Node) => {
        if (node.type === 'html_block' && node.text.trimStart().startsWith('<!--')) {
          raw.push({ start: node.startIndex, end: node.endIndex, category: 'comment', order: orderSeq })
          orderSeq += 1
          return
        }
        if (node.type === 'pipe_table_delimiter_row') {
          raw.push({ start: node.startIndex, end: node.endIndex, category: 'operator', order: orderSeq })
          orderSeq += 1
          return
        }
        if (
          (node.type === 'pipe_table_header' || node.type === 'pipe_table_row') &&
          node.childCount > 0
        ) {
          for (let i = 0; i < node.childCount; i += 1) {
            const c = node.child(i)
            if (c && c.text === '|') {
              raw.push({ start: c.startIndex, end: c.endIndex, category: 'operator', order: orderSeq })
              orderSeq += 1
            }
          }
        }
        for (let i = 0; i < node.childCount; i += 1) {
          const c = node.child(i)
          if (c) visitExtra(c)
        }
      }
      visitExtra(this.tree.rootNode)
    }

    return flattenWeightedSpans(raw)
  }

  expandedRange(selection: SelectionRange): SelectionRange {
    const ordered = toOrderedRange(selection, this.source.length)
    const candidates: TextRange[] = []

    if (ordered.start === ordered.end) {
      const word = wordRangeAt(ordered.start, this.source)
      if (word) candidates.push(word)
    }

    const addNodeChain = (rootNode: Node) => {
      let cur: Node | null = rootNode.descendantForIndex(ordered.start, ordered.end)
      while (cur) {
        if (cur.endIndex > cur.startIndex && !isStandalonePunctuationToken(cur.isNamed, cur.text)) {
          candidates.push({ start: cur.startIndex, end: cur.endIndex })
          const first = cur.firstChild
          const last = cur.lastChild
          if (
            first &&
            last &&
            first !== last &&
            DELIMITER_PAIRS.has(`${first.text}${last.text}`) &&
            last.startIndex > first.endIndex
          ) {
            candidates.push({ start: first.endIndex, end: last.startIndex })
          }
        }
        cur = cur.parent
      }
    }

    for (const sub of this.injectedTrees) {
      addNodeChain(sub.tree.rootNode)
    }
    if (this.tree) {
      addNodeChain(this.tree.rootNode)
    }

    candidates.push(...collectBracketPairRanges(this.source, this.cachedNonCodeRanges))

    const bounds = computeLineBounds(this.source)
    const { line } = lineAndColumn(ordered.start, this.source)
    if (bounds[line] && !doesLineCrossAnyScope(bounds[line], candidates)) {
      candidates.push(bounds[line])
    }
    if (this.source.length > 0) {
      candidates.push({ start: 0, end: this.source.length })
    }

    return pickExpandedCandidate(selection, candidates, this.source.length)
  }

  enclosingOpenBracketLocation(offset: number): number | null {
    return findEnclosingOpenBracket(offset, this.source, this.cachedNonCodeRanges)
  }

  matchingBracket(offset: number): BracketMatchInfo | null {
    return findMatchingBracketInSource(offset, this.source, this.cachedNonCodeRanges)
  }

  outlineItems(): OutlineItem[] {
    if (!this.tree) return []
    return extractOutlineFromTree(this.langId, this.tree.rootNode)
  }

  dispose(): void {
    this.disposed = true
    this.clearTrees()
  }
}
