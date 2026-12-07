// src/keymap/keymapStore.ts
// 快捷键配置读写、持久化、冲突检测与事件匹配辅助工具

import { EditorCommandId, KeyBinding } from '../types/editor'
import {
  createDefaultBindings,
  EDITOR_COMMANDS,
  isSameKeyBinding,
  matchesKeyBinding,
} from './keymapModels'

// localStorage 持久化存储键名
const STORAGE_KEY = 'com.freewind.typescriptReactIdeaStyleEditorDemo.keymap.v1'

// 快捷键字典类型（未绑定的命令在字典中为 undefined）
export type KeymapMap = Partial<Record<EditorCommandId, KeyBinding>>

// 从 localStorage 读取已保存快捷键，读取失败则回退到出厂默认键位
export function loadKeymap(): KeymapMap {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return createDefaultBindings()
    }
    const parsed = JSON.parse(raw) as Record<string, KeyBinding>
    const restored: KeymapMap = {}
    for (const cmd of EDITOR_COMMANDS) {
      const candidate = parsed[cmd.id]
      if (candidate && typeof candidate.code === 'string' && Array.isArray(candidate.modifiers)) {
        restored[cmd.id] = candidate
      }
    }
    return restored
  } catch {
    return createDefaultBindings()
  }
}

// 将当前快捷键映射序列化存入 localStorage
export function saveKeymap(bindings: KeymapMap): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(bindings))
  } catch {
    // 隐私模式或存储受限环境下静默忽略写入失败
  }
}

// 查找与当前键盘事件匹配的第一条命令
export function matchCommandInKeymap(bindings: KeymapMap, event: KeyboardEvent): EditorCommandId | null {
  for (const cmd of EDITOR_COMMANDS) {
    const binding = bindings[cmd.id]
    if (binding && matchesKeyBinding(binding, event)) {
      return cmd.id
    }
  }
  return null
}

// 检测某个命令的快捷键是否与其他命令冲突，返回冲突命令 ID 列表
export function findConflictingCommands(bindings: KeymapMap, targetId: EditorCommandId): EditorCommandId[] {
  const targetBinding = bindings[targetId]
  if (!targetBinding) return []

  return EDITOR_COMMANDS.filter(
    (cmd) => cmd.id !== targetId && isSameKeyBinding(bindings[cmd.id], targetBinding),
  ).map((cmd) => cmd.id)
}
