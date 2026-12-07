// src/plugins/treeSitter/treeSitterRuntime.ts
// Tree-sitter WASM 运行时与语言/查询缓存管理：负责按需异步加载 .wasm 语法包并编译官方 .scm 查询

import { Language, Parser, Query } from 'web-tree-sitter'
import bashHighlightsScm from './queries/bash-highlights.scm?raw'
import goHighlightsScm from './queries/go-highlights.scm?raw'
import javascriptHighlightsScm from './queries/javascript-highlights.scm?raw'
import markdownHighlightsScm from './queries/markdown-highlights.scm?raw'
import markdownInlineHighlightsScm from './queries/markdown-inline-highlights.scm?raw'
import pythonHighlightsScm from './queries/python-highlights.scm?raw'
import typescriptHighlightsScm from './queries/typescript-highlights.scm?raw'

export type SupportedTreeSitterLangId =
  | 'typescript'
  | 'python'
  | 'go'
  | 'markdown'
  | 'markdown_inline'
  | 'bash'

export interface LoadedTreeSitterLanguage {
  readonly id: SupportedTreeSitterLangId
  readonly language: Language
  readonly highlightQuery: Query
}

interface LangSpec {
  wasmFile: string
  highlightScm: string
}

// 各语言 WASM 文件名（存放于 public/tree-sitter/）与官方高亮查询规则
const LANGUAGE_SPECS: Record<SupportedTreeSitterLangId, LangSpec> = {
  typescript: {
    wasmFile: 'tree-sitter-typescript.wasm',
    highlightScm: `${javascriptHighlightsScm}\n${typescriptHighlightsScm}`,
  },
  python: {
    wasmFile: 'tree-sitter-python.wasm',
    highlightScm: pythonHighlightsScm,
  },
  go: {
    wasmFile: 'tree-sitter-go.wasm',
    highlightScm: goHighlightsScm,
  },
  markdown: {
    wasmFile: 'tree-sitter-markdown.wasm',
    highlightScm: markdownHighlightsScm,
  },
  markdown_inline: {
    wasmFile: 'tree-sitter-markdown_inline.wasm',
    highlightScm: markdownInlineHighlightsScm,
  },
  bash: {
    wasmFile: 'tree-sitter-bash.wasm',
    highlightScm: bashHighlightsScm,
  },
}

let initPromise: Promise<void> | null = null
let sharedParser: Parser | null = null
const loadedLanguages = new Map<SupportedTreeSitterLangId, LoadedTreeSitterLanguage>()
const pendingLoads = new Map<SupportedTreeSitterLangId, Promise<LoadedTreeSitterLanguage>>()

// 确保 web-tree-sitter WASM 运行时只初始化一次
export function ensureTreeSitterInitialized(): Promise<void> {
  if (!initPromise) {
    const baseUrl = import.meta.env.BASE_URL.endsWith('/')
      ? import.meta.env.BASE_URL
      : `${import.meta.env.BASE_URL}/`
    initPromise = Parser.init({
      locateFile: (scriptName: string) => `${baseUrl}tree-sitter/${scriptName}`,
    }).then(() => {
      sharedParser = new Parser()
    })
  }
  return initPromise
}

// 获取共享 Parser 实例（需在 ensureTreeSitterInitialized 完成后使用）
export function getSharedTreeSitterParser(): Parser | null {
  return sharedParser
}

// 同步读取已缓存的语言（未加载完成时返回 null）
export function getCachedTreeSitterLanguage(id: SupportedTreeSitterLangId): LoadedTreeSitterLanguage | null {
  return loadedLanguages.get(id) ?? null
}

// 按需异步加载指定语言的 WASM 语法与 highlights.scm 查询
export function loadTreeSitterLanguage(id: SupportedTreeSitterLangId): Promise<LoadedTreeSitterLanguage> {
  const cached = loadedLanguages.get(id)
  if (cached) return Promise.resolve(cached)

  const pending = pendingLoads.get(id)
  if (pending) return pending

  const task = ensureTreeSitterInitialized().then(async () => {
    const spec = LANGUAGE_SPECS[id]
    const baseUrl = import.meta.env.BASE_URL.endsWith('/')
      ? import.meta.env.BASE_URL
      : `${import.meta.env.BASE_URL}/`
    const language = await Language.load(`${baseUrl}tree-sitter/${spec.wasmFile}`)
    const highlightQuery = new Query(language, spec.highlightScm)
    const entry: LoadedTreeSitterLanguage = { id, language, highlightQuery }
    loadedLanguages.set(id, entry)
    pendingLoads.delete(id)
    return entry
  })

  pendingLoads.set(id, task)
  return task
}

// 将 Markdown 围栏代码块里的语言别名映射为已支持的 Tree-sitter 语言 ID
export function resolveFenceLanguageId(rawLang: string): SupportedTreeSitterLangId | null {
  const normalized = rawLang.trim().toLowerCase()
  if (normalized === 'ts' || normalized === 'typescript') return 'typescript'
  if (normalized === 'py' || normalized === 'python') return 'python'
  if (normalized === 'go' || normalized === 'golang') return 'go'
  if (normalized === 'bash' || normalized === 'sh' || normalized === 'zsh' || normalized === 'shell') {
    return 'bash'
  }
  return null
}
