// src/keymap/keymapStore.ts
// 快捷键配置读写、持久化、冲突检测、跳转选中修饰键与事件匹配辅助工具

import { EditorCommandId, KeyBinding, KeyModifier } from '../types/editor'
import {
  createDefaultBindings,
  CURSOR_JUMP_COMMANDS,
  EDITOR_COMMANDS,
  isSameKeyBinding,
  matchesBindingWithExtraModifier,
  matchesKeyBinding,
} from './keymapModels'

// localStorage 持久化存储键名（随默认键位表升级版本号）
const STORAGE_KEY = 'com.freewind.typescriptReactIdeaStyleEditorDemo.keymap.v5'

// 快捷键字典类型（未绑定的命令在字典中为 undefined）
export type KeymapMap = Partial<Record<EditorCommandId, KeyBinding>>

// 完整键位配置：包含命令快捷键字典与“跳转时同时选中”的控制符
export interface KeymapConfig {
  bindings: KeymapMap
  selectionModifier: KeyModifier | null
}

// 键盘匹配结果：命令 ID 与是否同时延伸选区
export interface MatchedCommand {
  commandId: EditorCommandId
  extendSelection: boolean
}

// 合法修饰键集合
const VALID_MODIFIERS = new Set<KeyModifier>(['ctrl', 'alt', 'shift', 'meta'])

// 生成出厂默认键位配置（默认选中 Shift）
export function createDefaultKeymapConfig(): KeymapConfig {
  return {
    bindings: createDefaultBindings(),
    selectionModifier: 'shift',
  }
}

// 解析单条原始字典中的有效快捷键绑定
function sanitizeBindings(rawObj: Record<string, unknown>): KeymapMap {
  const restored: KeymapMap = {}
  for (const cmd of EDITOR_COMMANDS) {
    const candidate = rawObj[cmd.id] as KeyBinding | undefined
    if (candidate && typeof candidate.code === 'string' && Array.isArray(candidate.modifiers)) {
      restored[cmd.id] = candidate
    }
  }
  return restored
}

// 从 localStorage 读取已保存键位配置（兼容旧版纯 bindings 结构）
export function loadKeymapConfig(): KeymapConfig {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return createDefaultKeymapConfig()
    }
    const parsed = JSON.parse(raw) as Record<string, unknown>

    if (parsed && typeof parsed.bindings === 'object' && parsed.bindings !== null) {
      const modRaw = parsed.selectionModifier
      const selectionModifier =
        modRaw === null
          ? null
          : typeof modRaw === 'string' && VALID_MODIFIERS.has(modRaw as KeyModifier)
            ? (modRaw as KeyModifier)
            : 'shift'

      return {
        bindings: sanitizeBindings(parsed.bindings as Record<string, unknown>),
        selectionModifier,
      }
    }

    return {
      bindings: sanitizeBindings(parsed),
      selectionModifier: 'shift',
    }
  } catch {
    return createDefaultKeymapConfig()
  }
}

// 将完整键位配置序列化存入 localStorage
export function saveKeymapConfig(config: KeymapConfig): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(config))
  } catch {
    // 隐私模式或存储受限环境下静默忽略写入失败
  }
}

// 查找与当前键盘事件匹配的命令：优先精确匹配，其次剥离所选控制符匹配光标跳转命令（仅检查当前活跃命令集合）
export function matchCommandWithSelection(
  bindings: KeymapMap,
  selectionModifier: KeyModifier | null,
  event: KeyboardEvent,
  activeCommandIds?: ReadonlySet<EditorCommandId>,
): MatchedCommand | null {
  // 1. 优先全量精确匹配（例如 ⌥⇧↑ 向上移动行会优先命中，不会被误拆成 ⌥↑ + Shift）
  for (const cmd of EDITOR_COMMANDS) {
    if (activeCommandIds && !activeCommandIds.has(cmd.id)) continue
    const binding = bindings[cmd.id]
    if (binding && matchesKeyBinding(binding, event)) {
      return { commandId: cmd.id, extendSelection: false }
    }
  }

  // 2. 若启用了跳转选中控制符，剥离该控制符后匹配光标跳转类命令
  if (selectionModifier) {
    for (const cmd of EDITOR_COMMANDS) {
      if (activeCommandIds && !activeCommandIds.has(cmd.id)) continue
      if (!CURSOR_JUMP_COMMANDS.has(cmd.id)) continue
      const binding = bindings[cmd.id]
      if (binding && matchesBindingWithExtraModifier(binding, event, selectionModifier)) {
        return { commandId: cmd.id, extendSelection: true }
      }
    }
  }

  return null
}

// 检测某个命令的快捷键是否与其他活跃命令冲突，返回冲突命令 ID 列表
export function findConflictingCommands(
  bindings: KeymapMap,
  targetId: EditorCommandId,
  activeCommandIds?: ReadonlySet<EditorCommandId>,
): EditorCommandId[] {
  const targetBinding = bindings[targetId]
  if (!targetBinding) return []

  return EDITOR_COMMANDS.filter(
    (cmd) =>
      cmd.id !== targetId &&
      (!activeCommandIds || activeCommandIds.has(cmd.id)) &&
      isSameKeyBinding(bindings[cmd.id], targetBinding),
  ).map((cmd) => cmd.id)
}
