// src/plugins/treeSitter/index.ts
// Tree-sitter 可拔插语言插件包导出：只需从注册列表移除即可退回纯文本编辑器模式

import { LanguagePlugin } from '../../engine/editorPlugins'
import {
  GO_CODE_SAMPLE,
  INITIAL_CODE_SAMPLE,
  MARKDOWN_SAMPLE,
  PYTHON_CODE_SAMPLE,
} from '../../sample/codeSample'
import { TreeSitterAnalyzer } from './treeSitterAnalyzer'

// 一次性注册 Tree-sitter 支持的全部语言插件（TypeScript / Python / Go / Markdown）
export function createTreeSitterLanguagePlugins(): LanguagePlugin[] {
  return [
    {
      id: 'typescript',
      label: 'TypeScript',
      fileName: 'taskFormatter.ts',
      sample: INITIAL_CODE_SAMPLE,
      capabilities: ['ast', 'comment', 'outline'],
      createAnalyzer: (onAsyncReady) => new TreeSitterAnalyzer('typescript', '//', onAsyncReady),
    },
    {
      id: 'python',
      label: 'Python',
      fileName: 'task_formatter.py',
      sample: PYTHON_CODE_SAMPLE,
      capabilities: ['ast', 'comment', 'outline'],
      createAnalyzer: (onAsyncReady) => new TreeSitterAnalyzer('python', '#', onAsyncReady),
    },
    {
      id: 'go',
      label: 'Go',
      fileName: 'task_formatter.go',
      sample: GO_CODE_SAMPLE,
      capabilities: ['ast', 'comment', 'outline'],
      createAnalyzer: (onAsyncReady) => new TreeSitterAnalyzer('go', '//', onAsyncReady),
    },
    {
      id: 'markdown',
      label: 'Markdown',
      fileName: 'guide.md',
      sample: MARKDOWN_SAMPLE,
      capabilities: ['ast', 'comment', 'outline'],
      createAnalyzer: (onAsyncReady) => new TreeSitterAnalyzer('markdown', '//', onAsyncReady),
    },
  ]
}
