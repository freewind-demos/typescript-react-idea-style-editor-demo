// src/engine/tsAstEngine.ts
// 纯 TypeScript 词法与递归下降 AST 解析器：提供语法着色、AST 节点路径、逐层扩选与感知注释/字符串的括号匹配

import {
  BracketMatchInfo,
  HighlightSpan,
  OutlineItem,
  SelectionRange,
  SyntaxTokenCategory,
  TextRange,
} from '../types/editor'
import { clampOffset, lineAndColumn, toOrderedRange, wordRangeAt } from './textEditingEngine'

// 词法单元类型
export type TokenKind =
  | 'comment'
  | 'string'
  | 'template_full'
  | 'template_head'
  | 'template_middle'
  | 'template_tail'
  | 'number'
  | 'keyword'
  | 'type_keyword'
  | 'boolean'
  | 'identifier'
  | 'punctuation'
  | 'operator'

// 单个词法单元
export interface Token {
  kind: TokenKind
  start: number
  end: number
  value: string
}

// AST 语法树节点
export interface AstNode {
  type: string
  start: number
  end: number
  children: AstNode[]
  parent: AstNode | null
}

// 语言关键字集合
const KEYWORDS = new Set([
  'import',
  'from',
  'export',
  'default',
  'interface',
  'type',
  'class',
  'extends',
  'implements',
  'enum',
  'function',
  'const',
  'let',
  'var',
  'if',
  'else',
  'for',
  'of',
  'in',
  'while',
  'do',
  'switch',
  'case',
  'break',
  'continue',
  'return',
  'throw',
  'try',
  'catch',
  'finally',
  'new',
  'private',
  'public',
  'protected',
  'readonly',
  'static',
  'abstract',
  'async',
  'await',
  'as',
  'this',
  'super',
  'constructor',
])

// TypeScript 内置原始类型关键字
const TYPE_KEYWORDS = new Set([
  'string',
  'number',
  'boolean',
  'void',
  'any',
  'unknown',
  'never',
  'object',
  'symbol',
  'bigint',
])

// 布尔与空值字面量
const BOOLEAN_LITERALS = new Set(['true', 'false', 'null', 'undefined'])

// 多字符操作符列表（按长度降序，优先匹配长操作符）
const MULTI_CHAR_OPERATORS = [
  '===',
  '!==',
  '...',
  '=>',
  '??',
  '&&',
  '||',
  '==',
  '!=',
  '<=',
  '>=',
  '++',
  '--',
  '+=',
  '-=',
  '*=',
  '/=',
  '?.',
]

// 词法分析结果：包含完整 token 流与非代码区间（注释、字符串文本）
interface LexResult {
  tokens: Token[]
  nonCodeRanges: TextRange[]
}

// 判断字符是否可作为标识符首字符
function isIdentStart(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 36
  )
}

// 判断字符是否可作为标识符后续字符
function isIdentPart(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return isIdentStart(ch) || (code >= 48 && code <= 57)
}

// 判断字符是否为十进制数字
function isDigit(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return code >= 48 && code <= 57
}

// 执行 TypeScript 词法分析（支持模板字符串 `${...}` 嵌套插值）
export function tokenize(text: string): LexResult {
  const tokens: Token[] = []
  const nonCodeRanges: TextRange[] = []
  // 栈记录模板插值花括号深度，> 0 表示当前处于 `${ ... }` 内部
  const templateBraceStack: number[] = []
  let i = 0

  // 扫描从当前位置开始的模板文本段（直到 `${` 或结束反引号）
  const scanTemplateChunk = (isStart: boolean) => {
    const chunkStart = i
    // 跳过起始反引号 ` 或结束插值的右花括号 }，避免将插值闭合 } 计入非代码区间
    i += 1
    const textStart = chunkStart + 1

    while (i < text.length) {
      const ch = text[i]
      if (ch === '\\') {
        i += Math.min(2, text.length - i)
        continue
      }
      if (ch === '$' && text[i + 1] === '{') {
        // 模板纯文本部分（不含 `${`）记入非代码区间
        if (i > textStart) {
          nonCodeRanges.push({ start: textStart, end: i })
        }
        i += 2
        tokens.push({
          kind: isStart ? 'template_head' : 'template_middle',
          start: chunkStart,
          end: i,
          value: text.slice(chunkStart, i),
        })
        templateBraceStack.push(1)
        return
      }
      if (ch === '`') {
        if (i > textStart) {
          nonCodeRanges.push({ start: textStart, end: i })
        }
        i += 1
        tokens.push({
          kind: isStart ? 'template_full' : 'template_tail',
          start: chunkStart,
          end: i,
          value: text.slice(chunkStart, i),
        })
        return
      }
      i += 1
    }

    // 未闭合的模板字符串兜底处理
    if (i > textStart) {
      nonCodeRanges.push({ start: textStart, end: i })
    }
    tokens.push({
      kind: isStart ? 'template_full' : 'template_tail',
      start: chunkStart,
      end: i,
      value: text.slice(chunkStart, i),
    })
  }

  while (i < text.length) {
    const ch = text[i]

    // 跳过空白字符
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1
      continue
    }

    // 单行注释 `// ...`
    if (ch === '/' && text[i + 1] === '/') {
      const start = i
      i += 2
      while (i < text.length && text[i] !== '\n') {
        i += 1
      }
      tokens.push({ kind: 'comment', start, end: i, value: text.slice(start, i) })
      nonCodeRanges.push({ start, end: i })
      continue
    }

    // 多行注释 `/* ... */`
    if (ch === '/' && text[i + 1] === '*') {
      const start = i
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
        i += 1
      }
      if (i < text.length) {
        i += 2
      }
      tokens.push({ kind: 'comment', start, end: i, value: text.slice(start, i) })
      nonCodeRanges.push({ start, end: i })
      continue
    }

    // 普通单双引号字符串
    if (ch === '"' || ch === "'") {
      const quote = ch
      const start = i
      i += 1
      while (i < text.length) {
        if (text[i] === '\\') {
          i += Math.min(2, text.length - i)
          continue
        }
        if (text[i] === quote || text[i] === '\n') {
          if (text[i] === quote) {
            i += 1
          }
          break
        }
        i += 1
      }
      tokens.push({ kind: 'string', start, end: i, value: text.slice(start, i) })
      nonCodeRanges.push({ start, end: i })
      continue
    }

    // 模板字符串起始反引号
    if (ch === '`') {
      scanTemplateChunk(true)
      continue
    }

    // 处理模板插值 `${ ... }` 的右花括号闭合，回到模板后续文本扫描
    if (ch === '}' && templateBraceStack.length > 0) {
      const depth = templateBraceStack[templateBraceStack.length - 1]
      if (depth === 1) {
        templateBraceStack.pop()
        scanTemplateChunk(false)
        continue
      }
      templateBraceStack[templateBraceStack.length - 1] = depth - 1
    } else if (ch === '{' && templateBraceStack.length > 0) {
      templateBraceStack[templateBraceStack.length - 1] += 1
    }

    // 数字字面量（支持十六进制与小数）
    if (isDigit(ch)) {
      const start = i
      if (ch === '0' && (text[i + 1] === 'x' || text[i + 1] === 'X')) {
        i += 2
        while (i < text.length && /[0-9a-fA-F_]/.test(text[i])) {
          i += 1
        }
      } else {
        while (i < text.length && (isDigit(text[i]) || text[i] === '_')) {
          i += 1
        }
        if (text[i] === '.' && isDigit(text[i + 1] ?? '')) {
          i += 1
          while (i < text.length && (isDigit(text[i]) || text[i] === '_')) {
            i += 1
          }
        }
      }
      tokens.push({ kind: 'number', start, end: i, value: text.slice(start, i) })
      continue
    }

    // 标识符 / 关键字 / 类型关键字
    if (isIdentStart(ch)) {
      const start = i
      i += 1
      while (i < text.length && isIdentPart(text[i])) {
        i += 1
      }
      const value = text.slice(start, i)
      let kind: TokenKind = 'identifier'
      if (BOOLEAN_LITERALS.has(value)) {
        kind = 'boolean'
      } else if (KEYWORDS.has(value)) {
        kind = 'keyword'
      } else if (TYPE_KEYWORDS.has(value)) {
        kind = 'type_keyword'
      }
      tokens.push({ kind, start, end: i, value })
      continue
    }

    // 多字符操作符
    const multiOp = MULTI_CHAR_OPERATORS.find((op) => text.startsWith(op, i))
    if (multiOp) {
      const start = i
      i += multiOp.length
      tokens.push({
        kind: multiOp === '...' || multiOp === '=>' ? 'punctuation' : 'operator',
        start,
        end: i,
        value: multiOp,
      })
      continue
    }

    // 单字符标点与操作符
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

// 递归下降解析器：将非注释 token 组装为带 parent 指针的轻量 TypeScript AST
class TsAstParser {
  private readonly tokens: Token[]
  private readonly textLength: number
  private pos = 0

  constructor(allTokens: Token[], textLength: number) {
    // 语法树结构仅解析有效代码 token，注释另外通过词法结果保留
    this.tokens = allTokens.filter((t) => t.kind !== 'comment')
    this.textLength = textLength
  }

  // 解析完整文件根节点
  parse(): AstNode {
    const root = this.makeNode('source_file', 0, this.textLength)
    while (!this.isAtEnd()) {
      const before = this.pos
      const stmt = this.parseStatement()
      this.appendChild(root, stmt)
      // 容错保护：确保任何语法错误下指针都向前推进，绝不死循环
      if (this.pos === before) {
        this.pos += 1
      }
    }
    return root
  }

  private isAtEnd(): boolean {
    return this.pos >= this.tokens.length
  }

  private peek(offset = 0): Token | undefined {
    return this.tokens[this.pos + offset]
  }

  private matchValue(value: string): boolean {
    const tok = this.peek()
    if (tok && tok.value === value) {
      this.pos += 1
      return true
    }
    return false
  }

  private makeNode(type: string, start: number, end: number, children: AstNode[] = []): AstNode {
    const node: AstNode = { type, start, end, children, parent: null }
    for (const child of children) {
      child.parent = node
    }
    return node
  }

  private appendChild(parent: AstNode, child: AstNode | null) {
    if (!child) return
    child.parent = parent
    parent.children.push(child)
  }

  // 解析顶层或块内语句
  private parseStatement(): AstNode {
    const tok = this.peek()!
    if (tok.value === 'export') {
      const start = tok.start
      this.pos += 1
      const inner = this.isAtEnd() ? null : this.parseStatement()
      const end = inner ? inner.end : tok.end
      return this.makeNode('export_statement', start, end, inner ? [inner] : [])
    }

    if (tok.value === 'import') return this.parseImportStatement()
    if (tok.value === 'interface') return this.parseInterfaceDeclaration()
    if (tok.value === 'type') return this.parseTypeAliasDeclaration()
    if (tok.value === 'class') return this.parseClassDeclaration()
    if (tok.value === 'function') return this.parseFunctionDeclaration()
    if (tok.value === 'const' || tok.value === 'let' || tok.value === 'var') {
      return this.parseLexicalDeclaration()
    }
    if (tok.value === 'if') return this.parseIfStatement()
    if (tok.value === 'for') return this.parseForStatement()
    if (tok.value === 'while') return this.parseWhileStatement()
    if (tok.value === 'return') return this.parseReturnStatement()
    if (tok.value === '{') return this.parseBlock()

    const expr = this.parseExpression()
    this.matchValue(';')
    const lastTok = this.tokens[this.pos - 1]
    const end = lastTok && lastTok.value === ';' ? lastTok.end : expr.end
    return this.makeNode('expression_statement', expr.start, end, [expr])
  }

  private parseImportStatement(): AstNode {
    const start = this.peek()!.start
    const children: AstNode[] = []
    while (!this.isAtEnd() && this.peek()!.value !== ';') {
      const t = this.tokens[this.pos]
      const prevLineEnd = t.kind === 'string'
      if (t.kind === 'identifier') {
        children.push(this.makeNode('identifier', t.start, t.end))
      } else if (t.kind === 'string') {
        children.push(this.makeNode('string_literal', t.start, t.end))
      }
      this.pos += 1
      if (prevLineEnd) break
    }
    this.matchValue(';')
    const end = this.tokens[this.pos - 1]?.end ?? start
    return this.makeNode('import_statement', start, end, children)
  }

  private parseInterfaceDeclaration(): AstNode {
    const start = this.peek()!.start
    this.pos += 1
    const children: AstNode[] = []
    if (this.peek()?.kind === 'identifier') {
      const nameTok = this.tokens[this.pos++]
      children.push(this.makeNode('type_identifier', nameTok.start, nameTok.end))
    }
    if (this.peek()?.value === '{') {
      children.push(this.parseObjectOrInterfaceBody('interface_body', 'property_signature'))
    }
    const end = children[children.length - 1]?.end ?? this.tokens[this.pos - 1]?.end ?? start
    return this.makeNode('interface_declaration', start, end, children)
  }

  private parseTypeAliasDeclaration(): AstNode {
    const start = this.peek()!.start
    this.pos += 1
    const children: AstNode[] = []
    if (this.peek()?.kind === 'identifier') {
      const nameTok = this.tokens[this.pos++]
      children.push(this.makeNode('type_identifier', nameTok.start, nameTok.end))
    }
    if (this.matchValue('=')) {
      children.push(this.parseTypeNode())
    }
    this.matchValue(';')
    const end = this.tokens[this.pos - 1]?.end ?? start
    return this.makeNode('type_alias_declaration', start, end, children)
  }

  private parseClassDeclaration(): AstNode {
    const start = this.peek()!.start
    this.pos += 1
    const children: AstNode[] = []
    if (this.peek()?.kind === 'identifier') {
      const nameTok = this.tokens[this.pos++]
      children.push(this.makeNode('type_identifier', nameTok.start, nameTok.end))
    }
    // 跳过可选 extends / implements 子句直到 `{`
    while (!this.isAtEnd() && this.peek()!.value !== '{') {
      const t = this.tokens[this.pos++]
      if (t.kind === 'identifier') {
        children.push(this.makeNode('type_identifier', t.start, t.end))
      }
    }
    if (this.peek()?.value === '{') {
      children.push(this.parseClassBody())
    }
    const end = children[children.length - 1]?.end ?? start
    return this.makeNode('class_declaration', start, end, children)
  }

  private parseClassBody(): AstNode {
    const openTok = this.tokens[this.pos++]
    const body = this.makeNode('class_body', openTok.start, openTok.end)

    while (!this.isAtEnd() && this.peek()!.value !== '}') {
      const before = this.pos
      const memberStart = this.peek()!.start
      const memberChildren: AstNode[] = []

      // 消费修饰符（private / public / protected / readonly / static / async）
      while (
        !this.isAtEnd() &&
        ['private', 'public', 'protected', 'readonly', 'static', 'async'].includes(this.peek()!.value)
      ) {
        this.pos += 1
      }

      if (this.isAtEnd() || this.peek()!.value === '}') break

      const nameTok = this.peek()!
      if (nameTok.kind === 'identifier' || nameTok.value === 'constructor') {
        this.pos += 1
        memberChildren.push(this.makeNode('property_identifier', nameTok.start, nameTok.end))
      }

      // 判断是方法还是属性定义
      if (this.peek()?.value === '(') {
        memberChildren.push(this.parseParameterList())
        if (this.matchValue(':')) {
          memberChildren.push(this.parseTypeAnnotation())
        }
        if (this.peek()?.value === '{') {
          memberChildren.push(this.parseBlock())
        }
        const end = memberChildren[memberChildren.length - 1]?.end ?? this.tokens[this.pos - 1].end
        const nodeType = nameTok.value === 'constructor' ? 'constructor_declaration' : 'method_definition'
        this.appendChild(body, this.makeNode(nodeType, memberStart, end, memberChildren))
      } else {
        if (this.matchValue(':')) {
          memberChildren.push(this.parseTypeAnnotation())
        }
        if (this.matchValue('=')) {
          memberChildren.push(this.parseExpression())
        }
        this.matchValue(';')
        const end = this.tokens[this.pos - 1]?.end ?? memberStart
        this.appendChild(body, this.makeNode('property_definition', memberStart, end, memberChildren))
      }

      if (this.pos === before) {
        this.pos += 1
      }
    }

    if (this.peek()?.value === '}') {
      body.end = this.tokens[this.pos++].end
    }
    return body
  }

  private parseObjectOrInterfaceBody(bodyType: string, itemType: string): AstNode {
    const openTok = this.tokens[this.pos++]
    const body = this.makeNode(bodyType, openTok.start, openTok.end)

    while (!this.isAtEnd() && this.peek()!.value !== '}') {
      const before = this.pos
      const itemStart = this.peek()!.start
      const children: AstNode[] = []

      if (this.peek()!.kind === 'identifier' || this.peek()!.kind === 'string') {
        const keyTok = this.tokens[this.pos++]
        children.push(this.makeNode('property_identifier', keyTok.start, keyTok.end))
      }
      this.matchValue('?')
      if (this.matchValue(':')) {
        if (bodyType === 'interface_body') {
          children.push(this.parseTypeAnnotation())
        } else {
          children.push(this.parseExpression())
        }
      }
      this.matchValue(',') || this.matchValue(';')
      const end = children[children.length - 1]?.end ?? this.tokens[this.pos - 1]?.end ?? itemStart
      this.appendChild(body, this.makeNode(itemType, itemStart, end, children))

      if (this.pos === before) {
        this.pos += 1
      }
    }

    if (this.peek()?.value === '}') {
      body.end = this.tokens[this.pos++].end
    }
    return body
  }

  private parseFunctionDeclaration(): AstNode {
    const start = this.peek()!.start
    this.pos += 1
    const children: AstNode[] = []
    if (this.peek()?.kind === 'identifier') {
      const nameTok = this.tokens[this.pos++]
      children.push(this.makeNode('identifier', nameTok.start, nameTok.end))
    }
    if (this.peek()?.value === '(') {
      children.push(this.parseParameterList())
    }
    if (this.matchValue(':')) {
      children.push(this.parseTypeAnnotation())
    }
    if (this.peek()?.value === '{') {
      children.push(this.parseBlock())
    }
    const end = children[children.length - 1]?.end ?? start
    return this.makeNode('function_declaration', start, end, children)
  }

  private parseLexicalDeclaration(): AstNode {
    const start = this.peek()!.start
    this.pos += 1
    const children: AstNode[] = []

    const varStart = this.peek()?.start ?? start
    const varChildren: AstNode[] = []
    if (this.peek()?.kind === 'identifier') {
      const idTok = this.tokens[this.pos++]
      varChildren.push(this.makeNode('identifier', idTok.start, idTok.end))
    }
    if (this.matchValue(':')) {
      varChildren.push(this.parseTypeAnnotation())
    }
    if (this.matchValue('=')) {
      varChildren.push(this.parseExpression())
    }
    const varEnd = varChildren[varChildren.length - 1]?.end ?? varStart
    children.push(this.makeNode('variable_declarator', varStart, varEnd, varChildren))

    this.matchValue(';')
    const end = this.tokens[this.pos - 1]?.end ?? varEnd
    return this.makeNode('lexical_declaration', start, end, children)
  }

  private parseIfStatement(): AstNode {
    const start = this.peek()!.start
    this.pos += 1
    const children: AstNode[] = []
    if (this.peek()?.value === '(') {
      children.push(this.parseParenthesizedExpression())
    }
    if (!this.isAtEnd()) {
      children.push(this.parseStatement())
    }
    if (this.matchValue('else') && !this.isAtEnd()) {
      children.push(this.parseStatement())
    }
    const end = children[children.length - 1]?.end ?? start
    return this.makeNode('if_statement', start, end, children)
  }

  private parseForStatement(): AstNode {
    const start = this.peek()!.start
    this.pos += 1
    const children: AstNode[] = []
    if (this.matchValue('(')) {
      const headStart = this.tokens[this.pos - 1].start
      const headChildren: AstNode[] = []
      while (!this.isAtEnd() && this.peek()!.value !== ')') {
        const before = this.pos
        const t = this.peek()!
        if (t.value === 'const' || t.value === 'let' || t.value === 'var') {
          this.pos += 1
          if (this.peek()?.kind === 'identifier') {
            const idTok = this.tokens[this.pos++]
            headChildren.push(this.makeNode('identifier', idTok.start, idTok.end))
          }
        } else if (t.value === 'of' || t.value === 'in' || t.value === ';') {
          this.pos += 1
        } else {
          headChildren.push(this.parseExpression())
        }
        if (this.pos === before) this.pos += 1
      }
      const headEnd = this.peek()?.value === ')' ? this.tokens[this.pos++].end : this.tokens[this.pos - 1].end
      children.push(this.makeNode('for_header', headStart, headEnd, headChildren))
    }
    if (!this.isAtEnd()) {
      children.push(this.parseStatement())
    }
    const end = children[children.length - 1]?.end ?? start
    return this.makeNode('for_statement', start, end, children)
  }

  private parseWhileStatement(): AstNode {
    const start = this.peek()!.start
    this.pos += 1
    const children: AstNode[] = []
    if (this.peek()?.value === '(') {
      children.push(this.parseParenthesizedExpression())
    }
    if (!this.isAtEnd()) {
      children.push(this.parseStatement())
    }
    const end = children[children.length - 1]?.end ?? start
    return this.makeNode('while_statement', start, end, children)
  }

  private parseReturnStatement(): AstNode {
    const start = this.peek()!.start
    this.pos += 1
    const children: AstNode[] = []
    const next = this.peek()
    if (next && next.value !== ';' && next.value !== '}') {
      children.push(this.parseExpression())
    }
    this.matchValue(';')
    const end = children[children.length - 1]?.end ?? this.tokens[this.pos - 1]?.end ?? start
    return this.makeNode('return_statement', start, end, children)
  }

  private parseBlock(): AstNode {
    const openTok = this.tokens[this.pos++]
    const block = this.makeNode('block', openTok.start, openTok.end)
    while (!this.isAtEnd() && this.peek()!.value !== '}') {
      const before = this.pos
      this.appendChild(block, this.parseStatement())
      if (this.pos === before) {
        this.pos += 1
      }
    }
    if (this.peek()?.value === '}') {
      block.end = this.tokens[this.pos++].end
    }
    return block
  }

  private parseParameterList(): AstNode {
    const openTok = this.tokens[this.pos++]
    const list = this.makeNode('parameter_list', openTok.start, openTok.end)
    while (!this.isAtEnd() && this.peek()!.value !== ')') {
      const before = this.pos
      const paramStart = this.peek()!.start
      const children: AstNode[] = []
      if (this.peek()?.kind === 'identifier') {
        const idTok = this.tokens[this.pos++]
        children.push(this.makeNode('identifier', idTok.start, idTok.end))
      }
      if (this.matchValue(':')) {
        children.push(this.parseTypeAnnotation())
      }
      if (this.matchValue('=')) {
        children.push(this.parseExpression())
      }
      const paramEnd = children[children.length - 1]?.end ?? this.tokens[this.pos - 1]?.end ?? paramStart
      if (children.length > 0) {
        this.appendChild(list, this.makeNode('parameter', paramStart, paramEnd, children))
      }
      this.matchValue(',')
      if (this.pos === before) {
        this.pos += 1
      }
    }
    if (this.peek()?.value === ')') {
      list.end = this.tokens[this.pos++].end
    }
    return list
  }

  private parseTypeAnnotation(): AstNode {
    const colonStart = this.tokens[this.pos - 1]?.start ?? this.peek()?.start ?? 0
    const typeNode = this.parseTypeNode()
    return this.makeNode('type_annotation', colonStart, typeNode.end, [typeNode])
  }

  private parseTypeNode(): AstNode {
    const tok = this.peek()
    if (!tok) return this.makeNode('type_identifier', 0, 0)
    this.pos += 1
    let node = this.makeNode('type_identifier', tok.start, tok.end)
    // 支持 `string[]`、`TaskItem[]` 等数组类型后缀
    while (this.peek()?.value === '[' && this.peek(1)?.value === ']') {
      this.pos += 1
      const closeTok = this.tokens[this.pos++]
      node = this.makeNode('array_type', node.start, closeTok.end, [node])
    }
    return node
  }

  private parseExpression(): AstNode {
    return this.parseAssignmentOrArrow()
  }

  // 解析赋值或箭头函数 `(a, b) => ...`
  private parseAssignmentOrArrow(): AstNode {
    const left = this.parseBinary()
    const next = this.peek()
    if (!next) return left

    if (next.value === '=>') {
      this.pos += 1
      const body = this.peek()?.value === '{' ? this.parseBlock() : this.parseExpression()
      return this.makeNode('arrow_function', left.start, body.end, [left, body])
    }

    if (['=', '+=', '-=', '*=', '/='].includes(next.value)) {
      this.pos += 1
      const right = this.parseExpression()
      return this.makeNode('assignment_expression', left.start, right.end, [left, right])
    }

    return left
  }

  // 解析二元运算表达式（简化优先级统一处理，已足够保证 AST 层级扩选）
  private parseBinary(): AstNode {
    let left = this.parseUnary()
    const binaryOps = new Set(['||', '&&', '??', '===', '!==', '==', '!=', '<', '>', '<=', '>=', '+', '-', '*', '/', '%'])
    while (!this.isAtEnd() && binaryOps.has(this.peek()!.value)) {
      this.pos += 1
      const right = this.parseUnary()
      left = this.makeNode('binary_expression', left.start, right.end, [left, right])
    }
    return left
  }

  private parseUnary(): AstNode {
    const tok = this.peek()
    if (tok && (tok.value === '!' || tok.value === '-' || tok.value === 'await' || tok.value === '...')) {
      this.pos += 1
      const operand = this.parseUnary()
      return this.makeNode('unary_expression', tok.start, operand.end, [operand])
    }
    return this.parsePostfix()
  }

  // 解析成员访问 `a.b`、函数调用 `fn(...)`、下标 `arr[0]` 与 `new Foo(...)`
  private parsePostfix(): AstNode {
    let expr = this.parsePrimary()

    while (!this.isAtEnd()) {
      const next = this.peek()!
      if (next.value === '.' || next.value === '?.') {
        this.pos += 1
        if (this.peek()?.kind === 'identifier') {
          const propTok = this.tokens[this.pos++]
          const prop = this.makeNode('property_identifier', propTok.start, propTok.end)
          expr = this.makeNode('member_expression', expr.start, prop.end, [expr, prop])
        } else {
          break
        }
      } else if (next.value === '(') {
        const args = this.parseArguments()
        expr = this.makeNode('call_expression', expr.start, args.end, [expr, args])
      } else if (next.value === '[') {
        this.pos += 1
        const indexExpr = this.peek()?.value === ']' ? null : this.parseExpression()
        const closeEnd = this.peek()?.value === ']' ? this.tokens[this.pos++].end : indexExpr?.end ?? next.end
        expr = this.makeNode('subscript_expression', expr.start, closeEnd, indexExpr ? [expr, indexExpr] : [expr])
      } else {
        break
      }
    }

    return expr
  }

  private parseArguments(): AstNode {
    const openTok = this.tokens[this.pos++]
    const args = this.makeNode('arguments', openTok.start, openTok.end)
    while (!this.isAtEnd() && this.peek()!.value !== ')') {
      const before = this.pos
      this.appendChild(args, this.parseExpression())
      this.matchValue(',')
      if (this.pos === before) {
        this.pos += 1
      }
    }
    if (this.peek()?.value === ')') {
      args.end = this.tokens[this.pos++].end
    }
    return args
  }

  private parsePrimary(): AstNode {
    const tok = this.peek()
    if (!tok) return this.makeNode('identifier', 0, 0)

    if (tok.value === 'new') {
      this.pos += 1
      const callee = this.parsePostfix()
      return this.makeNode('new_expression', tok.start, callee.end, [callee])
    }

    if (tok.value === '(') {
      return this.parseParenthesizedExpression()
    }

    if (tok.value === '{') {
      return this.parseObjectOrInterfaceBody('object_literal', 'pair')
    }

    if (tok.value === '[') {
      return this.parseArrayLiteral()
    }

    if (tok.kind === 'template_head') {
      return this.parseTemplateLiteral()
    }

    if (tok.kind === 'template_full') {
      this.pos += 1
      return this.makeNode('template_literal', tok.start, tok.end)
    }

    this.pos += 1
    if (tok.kind === 'string') return this.makeNode('string_literal', tok.start, tok.end)
    if (tok.kind === 'number') return this.makeNode('numeric_literal', tok.start, tok.end)
    if (tok.kind === 'boolean') return this.makeNode('boolean_literal', tok.start, tok.end)
    return this.makeNode('identifier', tok.start, tok.end)
  }

  private parseParenthesizedExpression(): AstNode {
    const openTok = this.tokens[this.pos++]
    // 判断是否为多参数箭头函数形参 `(a, b) =>`
    const children: AstNode[] = []
    while (!this.isAtEnd() && this.peek()!.value !== ')') {
      const before = this.pos
      children.push(this.parseExpression())
      this.matchValue(',')
      if (this.pos === before) this.pos += 1
    }
    const closeEnd = this.peek()?.value === ')' ? this.tokens[this.pos++].end : children[children.length - 1]?.end ?? openTok.end
    const nodeType = this.peek()?.value === '=>' ? 'parameter_list' : 'parenthesized_expression'
    return this.makeNode(nodeType, openTok.start, closeEnd, children)
  }

  private parseArrayLiteral(): AstNode {
    const openTok = this.tokens[this.pos++]
    const arr = this.makeNode('array_literal', openTok.start, openTok.end)
    while (!this.isAtEnd() && this.peek()!.value !== ']') {
      const before = this.pos
      this.appendChild(arr, this.parseExpression())
      this.matchValue(',')
      if (this.pos === before) this.pos += 1
    }
    if (this.peek()?.value === ']') {
      arr.end = this.tokens[this.pos++].end
    }
    return arr
  }

  private parseTemplateLiteral(): AstNode {
    const head = this.tokens[this.pos++]
    const tpl = this.makeNode('template_literal', head.start, head.end)

    while (!this.isAtEnd()) {
      const interpStart = this.tokens[this.pos - 1].end - 2
      const expr = this.parseExpression()
      const next = this.peek()
      if (next && (next.kind === 'template_middle' || next.kind === 'template_tail')) {
        this.pos += 1
        this.appendChild(tpl, this.makeNode('template_interpolation', interpStart, next.start + 1, [expr]))
        tpl.end = next.end
        if (next.kind === 'template_tail') {
          break
        }
      } else {
        this.appendChild(tpl, expr)
        tpl.end = expr.end
        break
      }
    }

    return tpl
  }
}

// 封装好的 AST 与语言服务引擎
export class TsAstEngine {
  private source = ''
  private tokens: Token[] = []
  private nonCodeRanges: TextRange[] = []
  private rootNode: AstNode = { type: 'source_file', start: 0, end: 0, children: [], parent: null }

  // 重新解析源码并缓存词法结果与 AST
  parse(text: string): void {
    this.source = text
    const lexed = tokenize(text)
    this.tokens = lexed.tokens
    this.nonCodeRanges = lexed.nonCodeRanges
    this.rootNode = new TsAstParser(lexed.tokens, text.length).parse()
  }

  // 返回当前光标所在最小 AST 节点类型名称，供顶部状态栏展示
  currentNodeType(selection: SelectionRange): string {
    const ordered = toOrderedRange(selection, this.source.length)
    // 优先检查是否落在注释 token 内
    const commentTok = this.tokens.find(
      (t) => t.kind === 'comment' && ordered.start >= t.start && ordered.end <= t.end,
    )
    if (commentTok) {
      return 'comment'
    }

    const node = this.findDescendant(this.rootNode, ordered.start, ordered.end)
    return node.type
  }

  // 生成全篇语法高亮区间列表
  highlightSpans(): HighlightSpan[] {
    const spans: HighlightSpan[] = []

    for (let i = 0; i < this.tokens.length; i += 1) {
      const tok = this.tokens[i]
      const prev = this.tokens[i - 1]
      const next = this.tokens[i + 1]
      let category: SyntaxTokenCategory | null = null

      if (tok.kind === 'comment') {
        category = 'comment'
      } else if (
        tok.kind === 'string' ||
        tok.kind === 'template_full' ||
        tok.kind === 'template_head' ||
        tok.kind === 'template_middle' ||
        tok.kind === 'template_tail'
      ) {
        category = 'string'
      } else if (tok.kind === 'number') {
        category = 'number'
      } else if (tok.kind === 'keyword' || tok.kind === 'boolean') {
        category = 'keyword'
      } else if (tok.kind === 'type_keyword') {
        category = 'type'
      } else if (tok.kind === 'operator') {
        category = 'operator'
      } else if (tok.kind === 'identifier') {
        // 根据上下文精确区分类型名、函数名、属性名与普通标识符
        if (prev?.value === 'interface' || prev?.value === 'class' || prev?.value === 'type') {
          category = 'type'
        } else if (next?.value === '(' || prev?.value === 'function') {
          category = 'function'
        } else if (prev?.value === '.' || prev?.value === '?.' || next?.value === ':') {
          category = 'property'
        } else if (/^[A-Z]/.test(tok.value)) {
          category = 'type'
        }
      }

      if (category && tok.end > tok.start) {
        spans.push({ start: tok.start, end: tok.end, category })
      }
    }

    return spans
  }

  // 按 AST 逐层扩大选区：词边界 -> 括号/引号内部内容 -> AST 父节点链 -> 全文
  expandedRange(selection: SelectionRange): SelectionRange {
    const ordered = toOrderedRange(selection, this.source.length)
    const candidates: TextRange[] = []

    // 1. 折叠光标时先收集所在单词
    if (ordered.start === ordered.end) {
      const word = wordRangeAt(ordered.start, this.source)
      if (word) {
        candidates.push(word)
      }
    }

    // 2. 若光标位于注释内，加入整条注释
    const commentTok = this.tokens.find(
      (t) => t.kind === 'comment' && ordered.start >= t.start && ordered.end <= t.end,
    )
    if (commentTok) {
      candidates.push({ start: commentTok.start, end: commentTok.end })
    }

    // 3. 沿 AST 从最深覆盖节点一路向上回溯到根节点
    let cursor: AstNode | null = this.findDescendant(this.rootNode, ordered.start, ordered.end)
    while (cursor) {
      if (cursor.end > cursor.start) {
        candidates.push({ start: cursor.start, end: cursor.end })

        // 若节点被成对括号或引号包裹，则把去掉首尾定界符后的内部内容也作为一层候选
        if (cursor.end - cursor.start >= 2) {
          const first = this.source[cursor.start]
          const last = this.source[cursor.end - 1]
          const isPair =
            (first === '{' && last === '}') ||
            (first === '(' && last === ')') ||
            (first === '[' && last === ']') ||
            (first === '"' && last === '"') ||
            (first === "'" && last === "'") ||
            (first === '`' && last === '`')
          if (isPair && cursor.end - 1 > cursor.start + 1) {
            candidates.push({ start: cursor.start + 1, end: cursor.end - 1 })
          }
        }
      }
      cursor = cursor.parent
    }

    // 4. 兜底整篇文档
    if (this.source.length > 0) {
      candidates.push({ start: 0, end: this.source.length })
    }

    // 挑选严格包含当前选区且长度大于当前选区的最小区间
    const currentLen = ordered.end - ordered.start
    const strictlyLarger = candidates
      .filter(
        (c) =>
          c.start <= ordered.start &&
          c.end >= ordered.end &&
          c.end - c.start > currentLen,
      )
      .sort((a, b) => {
        const lenA = a.end - a.start
        const lenB = b.end - b.start
        return lenA !== lenB ? lenA - lenB : b.start - a.start
      })

    const picked = strictlyLarger[0]
    if (!picked) return selection
    return { anchor: picked.start, active: picked.end }
  }

  // 提取当前 TypeScript 文件大纲（含接口、类、字段、方法、函数与顶层变量）
  outlineItems(): OutlineItem[] {
    const items: OutlineItem[] = []
    let seq = 0

    const pushItem = (nameNode: AstNode | undefined, kind: OutlineItem['kind'], depth: number) => {
      if (!nameNode || nameNode.end <= nameNode.start) return
      const name = this.source.slice(nameNode.start, nameNode.end)
      const line = lineAndColumn(nameNode.start, this.source).line + 1
      seq += 1
      items.push({ id: `ts-${seq}`, name, kind, depth, offset: nameNode.start, line })
    }

    const visitTopLevel = (stmt: AstNode) => {
      const target = stmt.type === 'export_statement' ? stmt.children[0] : stmt
      if (!target) return

      if (target.type === 'interface_declaration') {
        pushItem(target.children.find((c) => c.type === 'type_identifier'), 'interface', 0)
        const body = target.children.find((c) => c.type === 'interface_body')
        for (const member of body?.children ?? []) {
          pushItem(member.children.find((c) => c.type === 'property_identifier'), 'property', 1)
        }
      } else if (target.type === 'class_declaration') {
        pushItem(target.children.find((c) => c.type === 'type_identifier'), 'class', 0)
        const body = target.children.find((c) => c.type === 'class_body')
        for (const member of body?.children ?? []) {
          const nameNode = member.children.find((c) => c.type === 'property_identifier')
          if (member.type === 'property_definition') {
            pushItem(nameNode, 'property', 1)
          } else if (member.type === 'method_definition' || member.type === 'constructor_declaration') {
            pushItem(nameNode, 'method', 1)
          }
        }
      } else if (target.type === 'type_alias_declaration') {
        pushItem(target.children.find((c) => c.type === 'type_identifier'), 'interface', 0)
      } else if (target.type === 'function_declaration') {
        pushItem(target.children.find((c) => c.type === 'identifier'), 'function', 0)
      } else if (target.type === 'lexical_declaration') {
        const decl = target.children.find((c) => c.type === 'variable_declarator')
        pushItem(decl?.children.find((c) => c.type === 'identifier'), 'variable', 0)
      }
    }

    for (const stmt of this.rootNode.children) {
      visitTopLevel(stmt)
    }

    return items
  }

  // 跳到当前光标前最近一个未被闭合的外层左括号（跳过注释与字符串文本）
  enclosingOpenBracketLocation(offset: number): number | null {
    return findEnclosingOpenBracket(offset, this.source, this.nonCodeRanges)
  }

  // 检测光标处或左侧一格的括号，并计算配对括号位置与跳转目标（跳过注释与字符串）
  matchingBracket(offset: number): BracketMatchInfo | null {
    return findMatchingBracketInSource(offset, this.source, this.nonCodeRanges)
  }

  // 查找完全覆盖 [start, end] 的最深 AST 子节点
  private findDescendant(node: AstNode, start: number, end: number): AstNode {
    for (const child of node.children) {
      // 跳过无范围的空占位节点
      if (child.end <= child.start) continue
      const covers =
        start === end
          ? start >= child.start && start <= child.end
          : start >= child.start && end <= child.end
      if (covers) {
        return this.findDescendant(child, start, end)
      }
    }
    return node
  }
}

// 公共辅助：判断偏移量是否落入非代码区间（注释或字符串正文）
function isOffsetInsideRanges(offset: number, ranges: readonly TextRange[]): boolean {
  return ranges.some((r) => offset >= r.start && offset < r.end)
}

// 公共括号跳转：跳到当前光标前最近一个未被闭合的外层左括号
export function findEnclosingOpenBracket(
  offset: number,
  source: string,
  nonCodeRanges: readonly TextRange[],
): number | null {
  const limit = clampOffset(offset, source.length)
  let depthRound = 0
  let depthSquare = 0
  let depthCurly = 0

  for (let idx = limit - 1; idx >= 0; idx -= 1) {
    if (isOffsetInsideRanges(idx, nonCodeRanges)) continue
    const ch = source[idx]
    if (ch === ')') depthRound += 1
    else if (ch === '(') {
      if (depthRound === 0) return idx
      depthRound -= 1
    } else if (ch === ']') depthSquare += 1
    else if (ch === '[') {
      if (depthSquare === 0) return idx
      depthSquare -= 1
    } else if (ch === '}') depthCurly += 1
    else if (ch === '{') {
      if (depthCurly === 0) return idx
      depthCurly -= 1
    }
  }

  return null
}

// 公共括号匹配：检测光标处或左侧一格括号的配对位置与跳转目标
export function findMatchingBracketInSource(
  offset: number,
  source: string,
  nonCodeRanges: readonly TextRange[],
): BracketMatchInfo | null {
  if (source.length === 0) return null
  const safe = clampOffset(offset, source.length)
  const candidates = [safe, safe - 1].filter((p) => p >= 0 && p < source.length)

  for (const pos of candidates) {
    if (isOffsetInsideRanges(pos, nonCodeRanges)) continue
    const ch = source[pos]
    const openPair =
      ch === '(' ? ['(', ')'] : ch === '[' ? ['[', ']'] : ch === '{' ? ['{', '}'] : null
    if (openPair) {
      let depth = 0
      for (let idx = pos; idx < source.length; idx += 1) {
        if (isOffsetInsideRanges(idx, nonCodeRanges)) continue
        if (source[idx] === openPair[0]) depth += 1
        else if (source[idx] === openPair[1]) {
          depth -= 1
          if (depth === 0) {
            return { openLocation: pos, closeLocation: idx, targetLocation: idx }
          }
        }
      }
    }

    const closePair =
      ch === ')' ? ['(', ')'] : ch === ']' ? ['[', ']'] : ch === '}' ? ['{', '}'] : null
    if (closePair) {
      let depth = 0
      for (let idx = pos; idx >= 0; idx -= 1) {
        if (isOffsetInsideRanges(idx, nonCodeRanges)) continue
        if (source[idx] === closePair[1]) depth += 1
        else if (source[idx] === closePair[0]) {
          depth -= 1
          if (depth === 0) {
            return { openLocation: idx, closeLocation: pos, targetLocation: idx }
          }
        }
      }
    }
  }

  return null
}

// 公共扩选挑选器：从候选范围集合中选出严格大于当前选区的最小覆盖区间
export function pickExpandedCandidate(
  selection: SelectionRange,
  candidates: readonly TextRange[],
  sourceLength: number,
): SelectionRange {
  const ordered = toOrderedRange(selection, sourceLength)
  const currentLen = ordered.end - ordered.start
  const strictlyLarger = candidates
    .filter(
      (c) =>
        c.start <= ordered.start &&
        c.end >= ordered.end &&
        c.end - c.start > currentLen,
    )
    .sort((a, b) => {
      const lenA = a.end - a.start
      const lenB = b.end - b.start
      return lenA !== lenB ? lenA - lenB : b.start - a.start
    })

  const picked = strictlyLarger[0]
  return picked ? { anchor: picked.start, active: picked.end } : selection
}
