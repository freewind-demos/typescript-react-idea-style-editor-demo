// src/types/editor.ts
// 定义编辑器选区、可逆列光标、语法高亮、括号匹配、命令清单与快捷键核心数据结构

// 闭开区间文本范围（使用 JS 字符串 UTF-16 下标：start <= end）
export interface TextRange {
  // 起始字符偏移（含）
  start: number
  // 结束字符偏移（不含）
  end: number
}

// 带方向的选区（anchor 为锚点，active 为活动光标端，支持 Shift 反向选区）
export interface SelectionRange {
  // 选区起始固定端偏移
  anchor: number
  // 当前光标活动端偏移
  active: number
}

// 垂直扩展或移动方向
export type CaretDirection = 'up' | 'down'

// 水平移动方向
export type HorizontalDirection = 'left' | 'right'

// IDEA 风格可逆列光标状态：记录锚点行、当前头行与视觉水平像素坐标
export interface ColumnCaretAnchor {
  // 最初发起列扩展的行号（0-based）
  anchorLine: number
  // 当前扩展或回缩到的活动行号（0-based）
  headLine: number
  // 发起扩展时锁定的视觉水平像素偏移（保证中英文混排时多列光标垂直对齐）
  targetX: number
}

// 单次文本编辑操作的返回结果
export interface TextEditResult {
  // 编辑后的完整源码文本
  text: string
  // 编辑后所有光标的新选区列表
  selections: SelectionRange[]
}

// 语法高亮着色类别
export type SyntaxTokenCategory =
  | 'comment'
  | 'string'
  | 'keyword'
  | 'type'
  | 'function'
  | 'number'
  | 'property'
  | 'operator'

// 单条语法高亮片段
export interface HighlightSpan {
  // 起始偏移（含）
  start: number
  // 结束偏移（不含）
  end: number
  // 着色类别
  category: SyntaxTokenCategory
}

// 括号配对信息：包含左括号位置、右括号位置以及本次跳转目标位置
export interface BracketMatchInfo {
  // 左括号在全文中的偏移
  openLocation: number
  // 右括号在全文中的偏移
  closeLocation: number
  // 执行“跳到匹配括号”时光标应落到的偏移
  targetLocation: number
}

// 命令分组名称（用于右侧边栏分类展示）
export type EditorCommandGroup =
  | '通用按键'
  | '光标与词导航'
  | '行编辑'
  | '多光标'
  | 'AST 与括号'
  | '查找与替换'

// 固定顺序的命令分组列表（通用按键单独渲染在顶部设置区）
export const COMMAND_GROUPS: EditorCommandGroup[] = [
  '光标与词导航',
  '行编辑',
  '多光标',
  'AST 与括号',
  '查找与替换',
]

// 编辑器语言/文本模式标识（支持通过插件动态扩展，内置始终包含 'text'）
export type LanguageMode = string

// 代码大纲符号类别
export type OutlineItemKind =
  | 'interface'
  | 'class'
  | 'struct'
  | 'function'
  | 'method'
  | 'property'
  | 'variable'
  | 'heading'

// 单条文件大纲符号条目
export interface OutlineItem {
  id: string
  name: string
  kind: OutlineItemKind
  // 层级深度（0 为顶层符号，1 为类/接口/结构体内部字段或方法）
  depth: number
  // 符号名称在全文中的起始偏移
  offset: number
  // 1-based 行号
  line: number
}

// 全部支持绑定与触发的编辑器命令枚举
export type EditorCommandId =
  | 'moveToLineStart'
  | 'moveToLineEnd'
  | 'moveToFileStart'
  | 'moveToFileEnd'
  | 'moveWordLeft'
  | 'moveWordRight'
  | 'gotoLine'
  | 'deleteLine'
  | 'duplicateLine'
  | 'splitLine'
  | 'joinLines'
  | 'insertLineBelow'
  | 'insertLineAbove'
  | 'moveLineUp'
  | 'moveLineDown'
  | 'toggleLineComment'
  | 'formatCode'
  | 'cloneCaretBelow'
  | 'cloneCaretAbove'
  | 'selectNextOccurrence'
  | 'unselectOccurrence'
  | 'selectAllOccurrences'
  | 'collapseToSingleCursor'
  | 'expandSelection'
  | 'shrinkSelection'
  | 'jumpToEnclosingOpenBracket'
  | 'jumpToInnerBracket'
  | 'jumpToMatchingBracket'
  | 'showOutline'
  | 'prevOutlineItem'
  | 'nextOutlineItem'
  | 'openFind'
  | 'openReplace'

// 编辑器可选能力标记（纯文本模式下自动屏蔽未启用能力对应的命令与按键拦截）
export type EditorCapability = 'ast' | 'comment' | 'outline' | 'format'

// 命令元信息：包含分组与界面展示名称
export interface EditorCommandMeta {
  // 唯一命令标识
  id: EditorCommandId
  // 所属分组
  group: EditorCommandGroup
  // 中文展示标题
  title: string
  // 当未启用 ast 能力时在纯文本下展示的简化标题（可选）
  plainTitle?: string
  // 该命令生效所需的可选能力；未填写表示所有模式（含纯文本）通用
  requiredCapability?: EditorCapability
}

// 标准修饰键标识（对应浏览器 KeyboardEvent 的四个修饰键位）
export type KeyModifier = 'ctrl' | 'alt' | 'shift' | 'meta'

// 单个物理按键绑定：使用 KeyboardEvent.code 避免 macOS Option 字符变形问题
export interface KeyBinding {
  // 物理按键编码（如 KeyD、ArrowUp、BracketLeft）
  code: string
  // 展示给用户的简短键名（如 D、↑、[、↩）
  keyLabel: string
  // 必须同时按下的修饰键集合
  modifiers: KeyModifier[]
}

// 全局撤销/重做历史快照
export interface EditorSnapshot {
  // 快照时刻的源码文本
  text: string
  // 快照时刻的光标选区列表
  selections: SelectionRange[]
}
