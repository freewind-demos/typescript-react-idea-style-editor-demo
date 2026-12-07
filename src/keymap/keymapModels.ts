// src/keymap/keymapModels.ts
// 定义物理键码 KeyBinding、修饰键格式化、命令清单与跨平台 IDEA 默认快捷键

import {
  EditorCapability,
  EditorCommandId,
  EditorCommandMeta,
  KeyBinding,
  KeyModifier,
} from '../types/editor'

// 判断当前运行环境是否为 macOS（用于修饰键符号展示与默认快捷键选择）
export const IS_MAC =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent)

// 全部编辑器命令的顺序与中文名称定义
export const EDITOR_COMMANDS: EditorCommandMeta[] = [
  // 光标与词导航
  { id: 'moveToLineStart', group: '光标与词导航', title: '跳到行首' },
  { id: 'moveToLineEnd', group: '光标与词导航', title: '跳到行尾' },
  { id: 'moveToFileStart', group: '光标与词导航', title: '跳到文件头' },
  { id: 'moveToFileEnd', group: '光标与词导航', title: '跳到文件尾' },
  { id: 'moveWordLeft', group: '光标与词导航', title: '前跳一个词' },
  { id: 'moveWordRight', group: '光标与词导航', title: '后跳一个词' },
  { id: 'gotoLine', group: '光标与词导航', title: '跳转到指定行' },

  // 行编辑
  { id: 'deleteLine', group: '行编辑', title: '删除当前行' },
  { id: 'duplicateLine', group: '行编辑', title: '复制行到下方' },
  { id: 'splitLine', group: '行编辑', title: '折成两行但光标不变' },
  { id: 'joinLines', group: '行编辑', title: '合并相邻两行' },
  { id: 'insertLineBelow', group: '行编辑', title: '下方插入新行' },
  { id: 'insertLineAbove', group: '行编辑', title: '上方插入新行' },
  { id: 'moveLineUp', group: '行编辑', title: '向上移动行' },
  { id: 'moveLineDown', group: '行编辑', title: '向下移动行' },
  { id: 'toggleLineComment', group: '行编辑', title: '注释/取消注释', requiredCapability: 'comment' },
  { id: 'formatCode', group: '行编辑', title: '格式化代码', requiredCapability: 'format' },

  // 通用按键（渲染在右侧边栏最顶部）
  { id: 'collapseToSingleCursor', group: '通用按键', title: '取消选区/多光标' },

  // 多光标
  { id: 'cloneCaretBelow', group: '多光标', title: '向下增/收列光标' },
  { id: 'cloneCaretAbove', group: '多光标', title: '向上增/收列光标' },
  { id: 'selectNextOccurrence', group: '多光标', title: '选中下一个匹配' },
  { id: 'unselectOccurrence', group: '多光标', title: '回退上一个匹配' },
  { id: 'selectAllOccurrences', group: '多光标', title: '选中全部匹配' },

  // AST 与括号
  { id: 'expandSelection', group: 'AST 与括号', title: 'AST 扩大选区', plainTitle: '扩大选区' },
  { id: 'shrinkSelection', group: 'AST 与括号', title: 'AST 缩小选区', plainTitle: '缩小选区' },
  { id: 'jumpToEnclosingOpenBracket', group: 'AST 与括号', title: '跳到外层左括号' },
  { id: 'jumpToInnerBracket', group: 'AST 与括号', title: '内收左括号' },
  { id: 'jumpToMatchingBracket', group: 'AST 与括号', title: '跳到匹配括号' },
  { id: 'showOutline', group: 'AST 与括号', title: '显示大纲', requiredCapability: 'outline' },
  { id: 'prevOutlineItem', group: 'AST 与括号', title: '上一个大纲字段', requiredCapability: 'outline' },
  { id: 'nextOutlineItem', group: 'AST 与括号', title: '下一个大纲字段', requiredCapability: 'outline' },

  // 查找与替换
  { id: 'openFind', group: '查找与替换', title: '查找' },
  { id: 'openReplace', group: '查找与替换', title: '替换' },
]

// 快速按 ID 查找命令元信息的字典
export const COMMAND_META_MAP: Record<EditorCommandId, EditorCommandMeta> = Object.fromEntries(
  EDITOR_COMMANDS.map((item) => [item.id, item]),
) as Record<EditorCommandId, EditorCommandMeta>

// 判断指定命令在当前语言/插件能力集合下是否启用
export function isCommandSupported(
  commandId: EditorCommandId,
  capabilities: ReadonlySet<EditorCapability>,
): boolean {
  const required = COMMAND_META_MAP[commandId]?.requiredCapability
  return !required || capabilities.has(required)
}

// 支持搭配“跳转选中修饰键”同时选中文本的光标跳转命令集合
export const CURSOR_JUMP_COMMANDS = new Set<EditorCommandId>([
  'moveToLineStart',
  'moveToLineEnd',
  'moveToFileStart',
  'moveToFileEnd',
  'moveWordLeft',
  'moveWordRight',
  'jumpToEnclosingOpenBracket',
  'jumpToMatchingBracket',
])

// 修饰键标准排序权重：⌃⌥⇧⌘
const MODIFIER_ORDER: Record<KeyModifier, number> = {
  ctrl: 0,
  alt: 1,
  shift: 2,
  meta: 3,
}

// macOS 修饰键图标映射
const MAC_MODIFIER_SYMBOL: Record<KeyModifier, string> = {
  ctrl: '⌃',
  alt: '⌥',
  shift: '⇧',
  meta: '⌘',
}

// 非 macOS 平台修饰键文本映射
const WIN_MODIFIER_SYMBOL: Record<KeyModifier, string> = {
  ctrl: 'Ctrl+',
  alt: 'Alt+',
  shift: 'Shift+',
  meta: 'Meta+',
}

// 纯修饰键的物理 code 集合，录制快捷键时需忽略
const PURE_MODIFIER_CODES = new Set([
  'ShiftLeft',
  'ShiftRight',
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
  'CapsLock',
])

// 将单个修饰键格式化为下拉选项展示文本
export function formatSelectionModifier(mod: KeyModifier): string {
  if (IS_MAC) {
    const names: Record<KeyModifier, string> = {
      shift: '⇧ Shift',
      ctrl: '⌃ Control',
      alt: '⌥ Option',
      meta: '⌘ Command',
    }
    return names[mod]
  }
  const names: Record<KeyModifier, string> = {
    shift: 'Shift',
    ctrl: 'Ctrl',
    alt: 'Alt',
    meta: 'Meta',
  }
  return names[mod]
}

// 从浏览器 KeyboardEvent 中提取标准化的修饰键数组
export function extractModifiers(event: KeyboardEvent): KeyModifier[] {
  const mods: KeyModifier[] = []
  if (event.ctrlKey) mods.push('ctrl')
  if (event.altKey) mods.push('alt')
  if (event.shiftKey) mods.push('shift')
  if (event.metaKey) mods.push('meta')
  return mods
}

// 将物理 KeyboardEvent.code 转为易读的按键标签
export function readableKeyLabel(code: string, fallbackKey: string): string {
  const specialLabels: Record<string, string> = {
    Enter: '↩',
    NumpadEnter: '↩',
    Escape: '⎋',
    Tab: '⇥',
    Space: 'Space',
    Backspace: '⌫',
    Delete: '⌦',
    ArrowLeft: '←',
    ArrowRight: '→',
    ArrowUp: '↑',
    ArrowDown: '↓',
    Home: '↖',
    End: '↘',
    PageUp: '⇞',
    PageDown: '⇟',
    BracketLeft: '[',
    BracketRight: ']',
    Comma: ',',
    Period: '.',
    Slash: '/',
    Backslash: '\\',
    Semicolon: ';',
    Quote: "'",
    Minus: '-',
    Equal: '=',
    Backquote: '`',
  }

  if (specialLabels[code]) {
    return specialLabels[code]
  }
  if (code.startsWith('Key') && code.length === 4) {
    return code.slice(3).toUpperCase()
  }
  if (code.startsWith('Digit') && code.length === 6) {
    return code.slice(5)
  }
  if (/^F\d{1,2}$/.test(code)) {
    return code
  }
  return fallbackKey ? fallbackKey.toUpperCase() : code
}

// 从一次真实的 KeyboardEvent 生成物理按键绑定，纯修饰键返回 null
export function keyBindingFromEvent(event: KeyboardEvent): KeyBinding | null {
  if (!event.code || PURE_MODIFIER_CODES.has(event.code)) {
    return null
  }
  return {
    code: event.code,
    keyLabel: readableKeyLabel(event.code, event.key),
    modifiers: extractModifiers(event),
  }
}

// 格式化快捷键展示文本（macOS 使用 ⌃⌥⇧⌘，其他平台使用 Ctrl+Alt+）
export function formatKeyBinding(binding: KeyBinding): string {
  const symbols = IS_MAC ? MAC_MODIFIER_SYMBOL : WIN_MODIFIER_SYMBOL
  const prefix = [...binding.modifiers]
    .sort((a, b) => MODIFIER_ORDER[a] - MODIFIER_ORDER[b])
    .map((m) => symbols[m])
    .join('')
  return prefix + binding.keyLabel
}

// 比较两个 KeyBinding 是否等价（物理键码与修饰键集合完全一致）
export function isSameKeyBinding(a: KeyBinding | undefined, b: KeyBinding | undefined): boolean {
  if (!a || !b) return false
  if (a.code !== b.code) return false
  if (a.modifiers.length !== b.modifiers.length) return false
  const sortedA = [...a.modifiers].sort()
  const sortedB = [...b.modifiers].sort()
  return sortedA.every((item, idx) => item === sortedB[idx])
}

// 判断真实键盘事件是否精确命中绑定
export function matchesKeyBinding(binding: KeyBinding, event: KeyboardEvent): boolean {
  if (event.code !== binding.code) return false
  const eventMods = extractModifiers(event)
  if (eventMods.length !== binding.modifiers.length) return false
  const sortedA = [...eventMods].sort()
  const sortedB = [...binding.modifiers].sort()
  return sortedA.every((item, idx) => item === sortedB[idx])
}

// 剥离“跳转选中修饰键”后判断是否命中光标跳转命令绑定
export function matchesBindingWithExtraModifier(
  binding: KeyBinding,
  event: KeyboardEvent,
  extraModifier: KeyModifier,
): boolean {
  if (event.code !== binding.code) return false
  // 若命令本身已包含该修饰键，则不作为额外扩展触发，避免冲突
  if (binding.modifiers.includes(extraModifier)) return false
  const eventMods = extractModifiers(event)
  if (!eventMods.includes(extraModifier)) return false
  const stripped = eventMods.filter((m) => m !== extraModifier)
  if (stripped.length !== binding.modifiers.length) return false
  const sortedA = [...stripped].sort()
  const sortedB = [...binding.modifiers].sort()
  return sortedA.every((item, idx) => item === sortedB[idx])
}

// 便捷构建单个默认键位对象
function kb(code: string, modifiers: KeyModifier[], keyLabel?: string): KeyBinding {
  return {
    code,
    keyLabel: keyLabel ?? readableKeyLabel(code, code),
    modifiers,
  }
}

// 生成出厂默认快捷键映射（macOS 沿用 IDEA Classic 键位，非 macOS 映射 Ctrl 体系）
export function createDefaultBindings(): Partial<Record<EditorCommandId, KeyBinding>> {
  if (IS_MAC) {
    return {
      moveToLineStart: kb('ArrowLeft', ['meta']),
      moveToLineEnd: kb('ArrowRight', ['meta']),
      moveToFileStart: kb('ArrowUp', ['meta']),
      moveToFileEnd: kb('ArrowDown', ['meta']),
      moveWordLeft: kb('ArrowLeft', ['alt']),
      moveWordRight: kb('ArrowRight', ['alt']),
      gotoLine: kb('KeyG', ['meta']),
      deleteLine: kb('KeyY', ['meta']),
      duplicateLine: kb('KeyD', ['meta']),
      splitLine: kb('Enter', ['meta']),
      joinLines: kb('KeyJ', ['shift', 'meta']),
      insertLineBelow: kb('Enter', ['shift']),
      insertLineAbove: kb('Enter', ['shift', 'meta']),
      moveLineUp: kb('ArrowUp', ['alt']),
      moveLineDown: kb('ArrowDown', ['alt']),
      toggleLineComment: kb('Slash', ['meta']),
      formatCode: kb('KeyL', ['alt', 'meta']),
      cloneCaretBelow: kb('ArrowDown', ['ctrl', 'shift']),
      cloneCaretAbove: kb('ArrowUp', ['ctrl', 'shift']),
      selectNextOccurrence: kb('KeyG', ['ctrl']),
      unselectOccurrence: kb('KeyG', ['ctrl', 'shift']),
      selectAllOccurrences: kb('KeyG', ['ctrl', 'meta']),
      collapseToSingleCursor: kb('Escape', []),
      expandSelection: kb('KeyE', ['meta']),
      shrinkSelection: kb('KeyE', ['shift', 'meta']),
      jumpToEnclosingOpenBracket: kb('BracketLeft', ['meta']),
      jumpToInnerBracket: kb('BracketLeft', ['shift', 'meta']),
      jumpToMatchingBracket: kb('BracketRight', ['meta']),
      showOutline: kb('F12', ['meta']),
      prevOutlineItem: kb('ArrowUp', ['ctrl']),
      nextOutlineItem: kb('ArrowDown', ['ctrl']),
      openFind: kb('KeyF', ['meta']),
      openReplace: kb('KeyR', ['meta']),
    }
  }

  return {
    moveToLineStart: kb('Home', []),
    moveToLineEnd: kb('End', []),
    moveToFileStart: kb('Home', ['ctrl']),
    moveToFileEnd: kb('End', ['ctrl']),
    moveWordLeft: kb('ArrowLeft', ['ctrl']),
    moveWordRight: kb('ArrowRight', ['ctrl']),
    gotoLine: kb('KeyG', ['ctrl']),
    deleteLine: kb('KeyY', ['ctrl']),
    duplicateLine: kb('KeyD', ['ctrl']),
    splitLine: kb('Enter', ['ctrl']),
    joinLines: kb('KeyJ', ['ctrl', 'shift']),
    insertLineBelow: kb('Enter', ['shift']),
    insertLineAbove: kb('Enter', ['ctrl', 'alt']),
    moveLineUp: kb('ArrowUp', ['alt', 'shift']),
    moveLineDown: kb('ArrowDown', ['alt', 'shift']),
    toggleLineComment: kb('Slash', ['ctrl']),
    formatCode: kb('KeyL', ['ctrl', 'alt']),
    cloneCaretBelow: kb('ArrowDown', ['ctrl', 'alt']),
    cloneCaretAbove: kb('ArrowUp', ['ctrl', 'alt']),
    selectNextOccurrence: kb('KeyJ', ['alt']),
    unselectOccurrence: kb('KeyJ', ['alt', 'shift']),
    selectAllOccurrences: kb('KeyJ', ['ctrl', 'alt', 'shift']),
    collapseToSingleCursor: kb('Escape', []),
    expandSelection: kb('KeyW', ['ctrl']),
    shrinkSelection: kb('KeyW', ['ctrl', 'shift']),
    jumpToEnclosingOpenBracket: kb('BracketLeft', ['ctrl']),
    jumpToInnerBracket: kb('BracketLeft', ['ctrl', 'shift']),
    jumpToMatchingBracket: kb('KeyM', ['ctrl']),
    showOutline: kb('F12', ['ctrl']),
    prevOutlineItem: kb('ArrowUp', ['ctrl']),
    nextOutlineItem: kb('ArrowDown', ['ctrl']),
    openFind: kb('KeyF', ['ctrl']),
    openReplace: kb('KeyR', ['ctrl']),
  }
}
