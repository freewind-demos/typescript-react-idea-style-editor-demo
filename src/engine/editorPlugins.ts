// src/engine/editorPlugins.ts
// 可拔插编辑器能力注册架构：将核心纯文本编辑与外部解析（Tree-sitter）/ 格式化（Prettier）解耦

import {
  BracketMatchInfo,
  EditorCapability,
  HighlightSpan,
  OutlineItem,
  SelectionRange,
  TextEditResult,
} from '../types/editor'
import { createPlainTextPlugin, PlainTextAnalyzer } from '../plugins/plainTextPlugin'
import { trimTrailingWhitespaceAndBlanks } from './astUtils'

// 语言分析器统一契约：核心编辑层仅依赖该接口，不关心背后是否启用 Tree-sitter
export interface LanguageAnalyzer {
  // 行注释前缀（如 '//' 或 '#'）
  readonly commentPrefix: string
  // 解析最新文本
  parse(text: string): void
  // 当前主光标所在语法节点名称（用于状态栏展示）
  currentNodeType(selection: SelectionRange): string
  // 语法高亮片段（已按偏移升序且互不重叠）
  highlightSpans(): HighlightSpan[]
  // AST / 结构化逐层扩选区间
  expandedRange(selection: SelectionRange): SelectionRange
  // 跳过注释和字符串后寻找外层左括号位置
  enclosingOpenBracketLocation(offset: number): number | null
  // 判断当前光标处的括号配对并给出跳转位置
  matchingBracket(offset: number): BracketMatchInfo | null
  // 提取当前文件完整结构大纲符号列表
  outlineItems(): OutlineItem[]
  // 可选生命周期钩子：StrictMode 复挂载时恢复并检查重析 / 卸载时释放 WASM 内存
  revive?(): void
  dispose?(): void
}

// 文档格式化扩展结果（附带本次执行器说明，方便界面展示）
export interface FormatExecutionResult extends TextEditResult {
  formatterTitle: string
}

// 可拔插代码格式化器插件接口
export interface DocumentFormatterPlugin {
  readonly id: string
  readonly title: string
  supports(mode: string): boolean
  format(text: string, selections: SelectionRange[], mode: string): Promise<FormatExecutionResult>
}

// 可拔插语言插件接口（封装示例文案、文件名、可选能力与分析器构造逻辑）
export interface LanguagePlugin {
  readonly id: string
  readonly label: string
  readonly fileName: string
  readonly sample: string
  readonly capabilities: readonly EditorCapability[]
  // onAsyncReady 在按需加载 WASM 完成重析后触发 UI 刷新
  createAnalyzer(onAsyncReady?: () => void): LanguageAnalyzer
}

// 插件配置选项（所有外部插件均为可选；空配置即退化为纯净的纯文本 IDEA 编辑器）
export interface EditorPluginOptions {
  languages?: LanguagePlugin[]
  formatters?: DocumentFormatterPlugin[]
}

// 运行时插件注册表
export interface EditorPluginRegistry {
  readonly languages: LanguagePlugin[]
  readonly defaultMode: string
  getLanguage(mode: string): LanguagePlugin
  getCapabilities(mode: string): ReadonlySet<EditorCapability>
  createAnalyzer(mode: string, onAsyncReady?: () => void): LanguageAnalyzer
  formatDocument(mode: string, text: string, selections: SelectionRange[]): Promise<FormatExecutionResult>
}

// 创建可拔插能力注册表（始终内置纯文本模式兜底，避免拔除外部插件后编辑器不可用）
export function createEditorPluginRegistry(options: EditorPluginOptions = {}): EditorPluginRegistry {
  const plainTextPlugin = createPlainTextPlugin()
  const externalLanguages = (options.languages ?? []).filter((lang) => lang.id !== plainTextPlugin.id)
  const languages: LanguagePlugin[] = [...externalLanguages, plainTextPlugin]
  const languageMap = new Map<string, LanguagePlugin>(languages.map((l) => [l.id, l]))
  const formatters = options.formatters ?? []

  const getLanguage = (mode: string): LanguagePlugin => {
    return languageMap.get(mode) ?? plainTextPlugin
  }

  const getCapabilities = (mode: string): ReadonlySet<EditorCapability> => {
    const caps = new Set<EditorCapability>(getLanguage(mode).capabilities)
    if (formatters.some((fmt) => fmt.supports(mode))) {
      caps.add('format')
    }
    return caps
  }

  const createAnalyzer = (mode: string, onAsyncReady?: () => void): LanguageAnalyzer => {
    const plugin = languageMap.get(mode)
    return plugin ? plugin.createAnalyzer(onAsyncReady) : new PlainTextAnalyzer()
  }

  const formatDocument = async (
    mode: string,
    text: string,
    selections: SelectionRange[],
  ): Promise<FormatExecutionResult> => {
    const matched = formatters.find((fmt) => fmt.supports(mode))
    if (matched) {
      return matched.format(text, selections, mode)
    }
    const fallback = trimTrailingWhitespaceAndBlanks(text, selections, mode === 'python' ? 2 : 1)
    return {
      ...fallback,
      formatterTitle: formatters.length > 0 ? '清理行尾空白（该语言无 Prettier 插件）' : '清理行尾空白',
    }
  }

  return {
    languages,
    defaultMode: languages[0]?.id ?? plainTextPlugin.id,
    getLanguage,
    getCapabilities,
    createAnalyzer,
    formatDocument,
  }
}
