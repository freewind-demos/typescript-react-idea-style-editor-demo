// src/plugins/prettierFormatterPlugin.ts
// 可拔插 Prettier 格式化插件：直接在浏览器中运行 prettier/standalone 对 TypeScript 与 Markdown 进行格式化，并精确回算光标偏移

import * as estreePlugin from 'prettier/plugins/estree'
import * as markdownPlugin from 'prettier/plugins/markdown'
import * as typescriptPlugin from 'prettier/plugins/typescript'
import prettier from 'prettier/standalone'
import { DocumentFormatterPlugin } from '../engine/editorPlugins'
import { collapsed, normalizeSelections } from '../engine/textEditingEngine'
import { SelectionRange } from '../types/editor'

type PrettierTarget = 'typescript' | 'markdown'

function resolvePrettierParser(mode: string): PrettierTarget | null {
  if (mode === 'typescript') return 'typescript'
  if (mode === 'markdown') return 'markdown'
  return null
}

// 创建浏览器端 Prettier 格式化扩展插件（支持独立安装与拔插）
export function createPrettierFormatterPlugin(): DocumentFormatterPlugin {
  return {
    id: 'prettier-standalone',
    title: 'Prettier',
    supports(mode: string): boolean {
      return resolvePrettierParser(mode) !== null
    },
    async format(text: string, selections: SelectionRange[], mode: string) {
      const parser = resolvePrettierParser(mode)
      if (!parser) {
        throw new Error(`Unsupported Prettier mode: ${mode}`)
      }

      const norm = normalizeSelections(selections, text.length)
      const primary = norm[0] ?? collapsed(0)

      const plugins =
        parser === 'typescript' ? [typescriptPlugin, estreePlugin] : [markdownPlugin]

      const result = await prettier.formatWithCursor(text, {
        cursorOffset: primary.active,
        parser,
        plugins,
        semi: false,
        singleQuote: true,
        printWidth: 100,
      })

      const formatted = result.formatted
      const clampedCursor = Math.max(0, Math.min(result.cursorOffset, formatted.length))
      return {
        text: formatted,
        selections: [collapsed(clampedCursor)],
        formatterTitle: `Prettier (${parser})`,
      }
    },
  }
}
