// src/App.tsx
// 应用主协调器：串联纯 React 编辑器、AST 引擎、可逆多光标、Undo/Redo、查找替换条与全局物理键码拦截

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { GotoLineBar } from './components/GotoLineBar'
import { IdeaEditor } from './components/IdeaEditor'
import { OutlinePopover } from './components/OutlinePopover'
import { SearchBar } from './components/SearchBar'
import { DEFAULT_EDITOR_FONT_SPEC } from './editor/textMeasure'
import {
  createEditorPluginRegistry,
  EditorPluginOptions,
} from './engine/editorPlugins'
import {
  collapsed,
  computeLineBounds,
  deleteBackward,
  deleteForward,
  deleteLines,
  duplicateLines,
  indentSelections,
  insertLineAbove,
  insertLineBelow,
  insertNewline,
  joinLines,
  lineAndColumn,
  moveHorizontally,
  moveLines,
  moveToFileEnd,
  moveToFileStart,
  moveToLineEnd,
  moveToLineStart,
  moveVertically,
  moveWordLeft,
  moveWordRight,
  normalizeSelections,
  occurrenceRanges,
  offsetAt,
  replaceSelections,
  searchRanges,
  selectAllOccurrences,
  selectNextOccurrence,
  splitLines,
  toggleLineComments,
  toOrderedRange,
  updateColumnCarets,
} from './engine/textEditingEngine'
import { createPrettierFormatterPlugin } from './plugins/prettierFormatterPlugin'
import { createTreeSitterLanguagePlugins } from './plugins/treeSitter'
import {
  COMMAND_META_MAP,
  EDITOR_COMMANDS,
  formatKeyBinding,
  formatSelectionModifier,
  isCommandSupported,
  isSameKeyBinding,
  keyBindingFromEvent,
} from './keymap/keymapModels'
import {
  createDefaultKeymapConfig,
  findConflictingCommands,
  KeymapConfig,
  loadKeymapConfig,
  matchCommandWithSelection,
  saveKeymapConfig,
} from './keymap/keymapStore'
import {
  COMMAND_GROUPS,
  ColumnCaretAnchor,
  EditorCommandId,
  EditorSnapshot,
  KeyBinding,
  KeyModifier,
  LanguageMode,
  OutlineItem,
  SelectionRange,
  TextRange,
} from './types/editor'

// 最大撤销历史步数
const MAX_HISTORY_SIZE = 200
// 下拉可选的“跳转时同时选中”控制符列表（默认第一项为 Shift）
const SELECTION_MODIFIER_OPTIONS: KeyModifier[] = ['shift', 'ctrl', 'alt', 'meta']
// 下拉可选的“取消选区/多光标”全局取消键预设（默认 Esc）
const CANCEL_KEY_PRESETS: { id: string; binding: KeyBinding }[] = [
  { id: 'escape', binding: { code: 'Escape', keyLabel: '⎋', modifiers: [] } },
  { id: 'ctrl_escape', binding: { code: 'Escape', keyLabel: '⎋', modifiers: ['ctrl'] } },
  { id: 'alt_escape', binding: { code: 'Escape', keyLabel: '⎋', modifiers: ['alt'] } },
  { id: 'shift_escape', binding: { code: 'Escape', keyLabel: '⎋', modifiers: ['shift'] } },
]

// 默认可拔插扩展清单（按需拔掉任意插件即只保留纯文本核心能力）
const createDefaultEditorPlugins = (): EditorPluginOptions => ({
  languages: createTreeSitterLanguagePlugins(),
  formatters: [createPrettierFormatterPlugin()],
})

export interface AppProps {
  plugins?: EditorPluginOptions
}

export const App: React.FC<AppProps> = ({ plugins }) => {
  // 注册可拔插语言与格式化能力（始终内置纯文本兜底）
  const pluginRegistry = useMemo(
    () => createEditorPluginRegistry(plugins ?? createDefaultEditorPlugins()),
    [plugins],
  )

  // 当前展示语言（默认取注册表首项，若未配置任何外部插件则自动进入纯文本模式）与文档内容
  const [languageMode, setLanguageMode] = useState<LanguageMode>(() => pluginRegistry.defaultMode)
  const [text, setText] = useState<string>(
    () => pluginRegistry.getLanguage(pluginRegistry.defaultMode).sample,
  )
  const [selections, setSelections] = useState<SelectionRange[]>([collapsed(0)])
  const [lastActionTitle, setLastActionTitle] = useState<string>('就绪')
  const [parserRevision, setParserRevision] = useState<number>(0)

  const latestTextRef = useRef<string>(text)
  latestTextRef.current = text
  const latestModeRef = useRef<LanguageMode>(languageMode)
  latestModeRef.current = languageMode

  // 撤销与重做栈
  const undoStackRef = useRef<EditorSnapshot[]>([])
  const redoStackRef = useRef<EditorSnapshot[]>([])
  const lastTypingTimeRef = useRef<number>(0)

  // IDEA 特色状态：可逆列扩展锚点、AST 缩小选区历史栈、内收括号历史栈、多光标匹配历史栈与运行时字体描述符
  const columnCaretAnchorRef = useRef<ColumnCaretAnchor | null>(null)
  const selectionHistoryRef = useRef<SelectionRange[]>([])
  const bracketHistoryRef = useRef<SelectionRange[]>([])
  const occurrenceHistoryRef = useRef<SelectionRange[][]>([])
  const fontSpecRef = useRef<string>(DEFAULT_EDITOR_FONT_SPEC)

  // 清理临时可逆导航状态（按需保留指定栈）
  const resetTransientStacks = useCallback(
    (keep: 'column' | 'selection' | 'bracket' | 'occurrence' | 'none' = 'none') => {
      if (keep !== 'column') columnCaretAnchorRef.current = null
      if (keep !== 'selection') selectionHistoryRef.current = []
      if (keep !== 'bracket') bracketHistoryRef.current = []
      if (keep !== 'occurrence') occurrenceHistoryRef.current = []
    },
    [],
  )

  // 焦点追踪与主动聚焦脉冲
  const [isEditorFocused, setIsEditorFocused] = useState<boolean>(true)
  const [focusRequestTick, setFocusRequestTick] = useState<number>(1)

  // 查找与替换状态
  const [isSearchBarVisible, setIsSearchBarVisible] = useState<boolean>(false)
  const [isReplaceMode, setIsReplaceMode] = useState<boolean>(false)
  const [searchQuery, setSearchQuery] = useState<string>('')
  const [replaceQuery, setReplaceQuery] = useState<string>('')
  const [activeSearchIndex, setActiveSearchIndex] = useState<number | null>(null)
  const [searchFocusTick, setSearchFocusTick] = useState<number>(0)

  // 跳转到指定行输入条与大纲弹窗状态
  const [isGotoLineVisible, setIsGotoLineVisible] = useState<boolean>(false)
  const [gotoLineFocusTick, setGotoLineFocusTick] = useState<number>(0)
  const [isOutlineVisible, setIsOutlineVisible] = useState<boolean>(false)

  // 快捷键与跳转选中修饰键配置状态（直接在右侧边栏内就地录制与修改）
  const [keymapConfig, setKeymapConfig] = useState<KeymapConfig>(() => loadKeymapConfig())
  const { bindings, selectionModifier } = keymapConfig
  const [recordingCommand, setRecordingCommand] = useState<EditorCommandId | null>(null)

  // 当前活跃语言元数据及生效能力集合（用于纯文本下自动隐藏并放行不支持的命令快捷键）
  const activeLanguageMeta = useMemo(
    () => pluginRegistry.getLanguage(languageMode),
    [pluginRegistry, languageMode],
  )
  const activeCapabilities = useMemo(
    () => pluginRegistry.getCapabilities(languageMode),
    [pluginRegistry, languageMode],
  )
  const activeCommandIds = useMemo(
    () =>
      new Set<EditorCommandId>(
        EDITOR_COMMANDS.filter((cmd) => isCommandSupported(cmd.id, activeCapabilities)).map((cmd) => cmd.id),
      ),
    [activeCapabilities],
  )

  // 语言分析引擎实例：随 languageMode 重建，WASM 加载完成后通过 parserRevision 触发重算
  const astEngine = useMemo(
    () =>
      pluginRegistry.createAnalyzer(languageMode, () => {
        setParserRevision((rev) => rev + 1)
      }),
    [languageMode, pluginRegistry],
  )

  useEffect(() => {
    astEngine.revive?.()
    return () => astEngine.dispose?.()
  }, [astEngine])

  const syntaxSpans = useMemo(() => {
    void parserRevision
    astEngine.parse(text)
    return astEngine.highlightSpans()
  }, [astEngine, parserRevision, text])

  const outlineItems = useMemo(() => {
    void syntaxSpans
    return astEngine.outlineItems()
  }, [astEngine, syntaxSpans])

  const normSelections = useMemo(() => normalizeSelections(selections, text.length), [selections, text.length])
  const primarySelection = normSelections[0] ?? collapsed(0)

  // 实时计算状态栏行列号、AST 节点名、配对括号与全篇同词高亮
  const primaryLC = useMemo(
    () => lineAndColumn(primarySelection.active, text),
    [primarySelection.active, text],
  )

  const astNodeType = useMemo(() => {
    void syntaxSpans
    return astEngine.currentNodeType(primarySelection)
  }, [astEngine, primarySelection, syntaxSpans])

  const bracketRanges = useMemo<TextRange[]>(() => {
    void syntaxSpans
    const info = astEngine.matchingBracket(primarySelection.active)
    if (!info) return []
    return [
      { start: info.openLocation, end: info.openLocation + 1 },
      { start: info.closeLocation, end: info.closeLocation + 1 },
    ]
  }, [astEngine, primarySelection.active, syntaxSpans])

  const currentOccurrenceRanges = useMemo(
    () => occurrenceRanges(primarySelection, text),
    [primarySelection, text],
  )

  // 查找匹配列表
  const searchMatches = useMemo(() => {
    if (!isSearchBarVisible || !searchQuery) return []
    return searchRanges(searchQuery, text)
  }, [isSearchBarVisible, searchQuery, text])

  // 压入撤销快照（支持对短时间连续单字符输入做合并分组）
  const commitEdit = useCallback(
    (nextText: string, nextSelections: SelectionRange[], groupTyping = false) => {
      const now = Date.now()
      const shouldMerge =
        groupTyping &&
        undoStackRef.current.length > 0 &&
        now - lastTypingTimeRef.current < 350

      if (!shouldMerge) {
        undoStackRef.current.push({ text, selections })
        if (undoStackRef.current.length > MAX_HISTORY_SIZE) {
          undoStackRef.current.shift()
        }
      }

      lastTypingTimeRef.current = groupTyping ? now : 0
      redoStackRef.current = []
      resetTransientStacks()

      setText(nextText)
      setSelections(nextSelections)
    },
    [resetTransientStacks, selections, text],
  )

  // 撤销上一步编辑
  const handleUndo = useCallback(() => {
    const prev = undoStackRef.current.pop()
    if (!prev) return
    redoStackRef.current.push({ text, selections })
    resetTransientStacks()
    setText(prev.text)
    setSelections(prev.selections)
    setLastActionTitle('撤销')
  }, [resetTransientStacks, selections, text])

  // 重做下一步编辑
  const handleRedo = useCallback(() => {
    const next = redoStackRef.current.pop()
    if (!next) return
    undoStackRef.current.push({ text, selections })
    resetTransientStacks()
    setText(next.text)
    setSelections(next.selections)
    setLastActionTitle('重做')
  }, [resetTransientStacks, selections, text])

  // 聚焦编辑器隐藏输入域
  const focusEditor = useCallback(() => {
    setFocusRequestTick((t) => t + 1)
  }, [])

  // 打开查找或替换栏，若当前选中了单行文本则自动带入搜索框
  const openSearchBar = useCallback(
    (replaceMode: boolean) => {
      setIsSearchBarVisible(true)
      setIsReplaceMode(replaceMode)
      setSearchFocusTick((t) => t + 1)

      const ordered = toOrderedRange(primarySelection, text.length)
      let nextQuery = searchQuery
      if (ordered.end > ordered.start) {
        const selected = text.slice(ordered.start, ordered.end)
        if (!selected.includes('\n')) {
          nextQuery = selected
          setSearchQuery(selected)
        }
      }

      const matches = nextQuery ? searchRanges(nextQuery, text) : []
      setActiveSearchIndex(matches.length > 0 ? 0 : null)
    },
    [primarySelection, searchQuery, text],
  )

  // 更新查询词并跳转到首个匹配项
  const handleSearchQueryChange = useCallback(
    (nextQuery: string) => {
      setSearchQuery(nextQuery)
      const matches = nextQuery ? searchRanges(nextQuery, text) : []
      if (matches.length > 0) {
        setActiveSearchIndex(0)
        const first = matches[0]
        setSelections([{ anchor: first.start, active: first.end }])
      } else {
        setActiveSearchIndex(null)
      }
    },
    [text],
  )

  // 跳到下一条或上一条匹配项
  const jumpToSearchIndex = useCallback(
    (index: number, matches: TextRange[]) => {
      const target = matches[index]
      if (!target) return
      resetTransientStacks()
      setActiveSearchIndex(index)
      setSelections([{ anchor: target.start, active: target.end }])
    },
    [resetTransientStacks],
  )

  const handleFindNext = useCallback(() => {
    if (searchMatches.length === 0) return
    const next = ((activeSearchIndex ?? -1) + 1) % searchMatches.length
    jumpToSearchIndex(next, searchMatches)
  }, [activeSearchIndex, jumpToSearchIndex, searchMatches])

  const handleFindPrev = useCallback(() => {
    if (searchMatches.length === 0) return
    const prev = ((activeSearchIndex ?? 0) - 1 + searchMatches.length) % searchMatches.length
    jumpToSearchIndex(prev, searchMatches)
  }, [activeSearchIndex, jumpToSearchIndex, searchMatches])

  // 替换当前高亮匹配项并继续选中下一条
  const handleReplaceCurrent = useCallback(() => {
    if (activeSearchIndex === null || !searchMatches[activeSearchIndex]) return
    const target = searchMatches[activeSearchIndex]
    const updated = text.slice(0, target.start) + replaceQuery + text.slice(target.end)
    const afterCaret = collapsed(target.start + replaceQuery.length)
    commitEdit(updated, [afterCaret])

    const remaining = searchQuery ? searchRanges(searchQuery, updated) : []
    if (remaining.length > 0) {
      const nextIdx = Math.min(activeSearchIndex, remaining.length - 1)
      setActiveSearchIndex(nextIdx)
      setSelections([{ anchor: remaining[nextIdx].start, active: remaining[nextIdx].end }])
    } else {
      setActiveSearchIndex(null)
    }
    setLastActionTitle('替换当前项')
  }, [activeSearchIndex, commitEdit, replaceQuery, searchMatches, searchQuery, text])

  // 全部替换
  const handleReplaceAll = useCallback(() => {
    if (!searchQuery || searchMatches.length === 0) return
    const updated = text.split(searchQuery).join(replaceQuery)
    commitEdit(updated, [collapsed(0)])
    setActiveSearchIndex(null)
    setLastActionTitle('全部替换')
  }, [commitEdit, replaceQuery, searchMatches.length, searchQuery, text])

  // 关闭查找条并将焦点交还编辑器
  const handleCloseSearchBar = useCallback(() => {
    setIsSearchBarVisible(false)
    setActiveSearchIndex(null)
    focusEditor()
  }, [focusEditor])

  // 总行数（用于跳转行输入条上限提示）
  const totalLines = useMemo(() => computeLineBounds(text).length, [text])

  // 打开跳转到指定行输入条
  const openGotoLineBar = useCallback(() => {
    setIsSearchBarVisible(false)
    setActiveSearchIndex(null)
    setIsGotoLineVisible(true)
    setGotoLineFocusTick((t) => t + 1)
  }, [])

  // 执行跳转到指定 1-based 行:列
  const handleJumpToLine = useCallback(
    (line: number, column: number) => {
      resetTransientStacks()
      const targetOffset = offsetAt(line - 1, column - 1, text)
      setSelections([collapsed(targetOffset)])
      setIsGotoLineVisible(false)
      setLastActionTitle(`跳转到第 ${Math.min(line, totalLines)} 行`)
      focusEditor()
    },
    [focusEditor, resetTransientStacks, text, totalLines],
  )

  const handleCloseGotoLine = useCallback(() => {
    setIsGotoLineVisible(false)
    focusEditor()
  }, [focusEditor])

  // 关闭大纲弹窗并将焦点交还编辑器
  const handleCloseOutline = useCallback(() => {
    setIsOutlineVisible(false)
    focusEditor()
  }, [focusEditor])

  // 从大纲弹窗选中符号后跳转光标并关闭弹窗
  const handleSelectOutlineItem = useCallback(
    (item: OutlineItem) => {
      resetTransientStacks()
      setSelections([collapsed(item.offset)])
      setIsOutlineVisible(false)
      setLastActionTitle(`跳转到 ${item.name} (L${item.line})`)
      focusEditor()
    },
    [focusEditor, resetTransientStacks],
  )

  // 切换展示语言/纯文本并载入对应示例（同时清空撤销栈与浮层）
  const handleChangeLanguage = useCallback(
    (nextMode: LanguageMode) => {
      const sampleMeta = pluginRegistry.getLanguage(nextMode)
      setLanguageMode(sampleMeta.id)
      setText(sampleMeta.sample)
      setSelections([collapsed(0)])
      undoStackRef.current = []
      redoStackRef.current = []
      resetTransientStacks()
      setIsSearchBarVisible(false)
      setActiveSearchIndex(null)
      setIsGotoLineVisible(false)
      setIsOutlineVisible(false)
      setLastActionTitle(`切换语言: ${sampleMeta.label}`)
      focusEditor()
    },
    [focusEditor, pluginRegistry, resetTransientStacks],
  )

  // 统一执行全部 IDEA 风格编辑器命令（支持光标跳转命令同时延伸选区）
  const executeCommand = useCallback(
    (commandId: EditorCommandId, fromSidebar = false, extendSelection = false) => {
      if (!activeCommandIds.has(commandId)) {
        return
      }
      const meta = COMMAND_META_MAP[commandId]
      const baseTitle = !activeCapabilities.has('ast') && meta.plainTitle ? meta.plainTitle : meta.title
      setLastActionTitle(extendSelection ? `${baseTitle}（选中）` : baseTitle)

      switch (commandId) {
        case 'openFind':
          setIsGotoLineVisible(false)
          setIsOutlineVisible(false)
          openSearchBar(false)
          return
        case 'openReplace':
          setIsGotoLineVisible(false)
          setIsOutlineVisible(false)
          openSearchBar(true)
          return
        case 'gotoLine':
          setIsOutlineVisible(false)
          openGotoLineBar()
          return
        case 'showOutline':
          setIsSearchBarVisible(false)
          setActiveSearchIndex(null)
          setIsGotoLineVisible(false)
          setIsOutlineVisible((prev) => {
            const next = !prev
            if (!next) focusEditor()
            return next
          })
          return
        case 'prevOutlineItem': {
          resetTransientStacks()
          const target = [...outlineItems]
            .reverse()
            .find((item) => item.offset < primarySelection.active)
          if (target) {
            setSelections([
              extendSelection
                ? { anchor: primarySelection.anchor, active: target.offset }
                : collapsed(target.offset),
            ])
          }
          if (fromSidebar) focusEditor()
          return
        }
        case 'nextOutlineItem': {
          resetTransientStacks()
          const target = outlineItems.find((item) => item.offset > primarySelection.active)
          if (target) {
            setSelections([
              extendSelection
                ? { anchor: primarySelection.anchor, active: target.offset }
                : collapsed(target.offset),
            ])
          }
          if (fromSidebar) focusEditor()
          return
        }
        case 'cloneCaretBelow': {
          resetTransientStacks('column')
          const res = updateColumnCarets(
            'down',
            text,
            normSelections,
            columnCaretAnchorRef.current,
            fontSpecRef.current,
          )
          columnCaretAnchorRef.current = res.nextAnchor
          setSelections(res.selections)
          if (fromSidebar) focusEditor()
          return
        }
        case 'cloneCaretAbove': {
          resetTransientStacks('column')
          const res = updateColumnCarets(
            'up',
            text,
            normSelections,
            columnCaretAnchorRef.current,
            fontSpecRef.current,
          )
          columnCaretAnchorRef.current = res.nextAnchor
          setSelections(res.selections)
          if (fromSidebar) focusEditor()
          return
        }
        case 'selectNextOccurrence': {
          resetTransientStacks('occurrence')
          const next = selectNextOccurrence(text, normSelections)
          const changed =
            next.length !== normSelections.length ||
            next.some(
              (s, i) => s.anchor !== normSelections[i]?.anchor || s.active !== normSelections[i]?.active,
            )
          if (changed) {
            occurrenceHistoryRef.current.push(normSelections)
            setSelections(next)
          }
          if (fromSidebar) focusEditor()
          return
        }
        case 'unselectOccurrence': {
          resetTransientStacks('occurrence')
          const prev = occurrenceHistoryRef.current.pop()
          if (prev) {
            setSelections(prev)
          } else if (normSelections.length > 1) {
            setSelections(normSelections.slice(0, -1))
          } else if (primarySelection.anchor !== primarySelection.active) {
            setSelections([collapsed(primarySelection.active)])
          }
          if (fromSidebar) focusEditor()
          return
        }
        case 'selectAllOccurrences':
          resetTransientStacks()
          setSelections(selectAllOccurrences(text, normSelections))
          if (fromSidebar) focusEditor()
          return
        case 'collapseToSingleCursor':
          resetTransientStacks()
          setSelections([collapsed(primarySelection.active)])
          if (isSearchBarVisible) {
            setIsSearchBarVisible(false)
            setActiveSearchIndex(null)
          }
          if (isGotoLineVisible) {
            setIsGotoLineVisible(false)
          }
          if (isOutlineVisible) {
            setIsOutlineVisible(false)
          }
          if (fromSidebar) focusEditor()
          return
        case 'expandSelection': {
          resetTransientStacks('selection')
          const next = astEngine.expandedRange(primarySelection)
          if (next.anchor !== primarySelection.anchor || next.active !== primarySelection.active) {
            selectionHistoryRef.current.push(primarySelection)
            setSelections([next])
          }
          if (fromSidebar) focusEditor()
          return
        }
        case 'shrinkSelection': {
          resetTransientStacks('selection')
          const prev = selectionHistoryRef.current.pop()
          if (prev) {
            setSelections([prev])
          }
          if (fromSidebar) focusEditor()
          return
        }
        case 'jumpToEnclosingOpenBracket': {
          resetTransientStacks('bracket')
          const openLoc = astEngine.enclosingOpenBracketLocation(primarySelection.active)
          if (openLoc !== null && openLoc !== primarySelection.active) {
            bracketHistoryRef.current.push(primarySelection)
            setSelections([
              extendSelection
                ? { anchor: primarySelection.anchor, active: openLoc }
                : collapsed(openLoc),
            ])
          }
          if (fromSidebar) focusEditor()
          return
        }
        case 'jumpToInnerBracket': {
          resetTransientStacks('bracket')
          const prev = bracketHistoryRef.current.pop()
          if (prev) {
            setSelections([prev])
          }
          if (fromSidebar) focusEditor()
          return
        }
        case 'jumpToMatchingBracket': {
          resetTransientStacks()
          const info = astEngine.matchingBracket(primarySelection.active)
          if (info) {
            setSelections([
              extendSelection
                ? { anchor: primarySelection.anchor, active: info.targetLocation }
                : collapsed(info.targetLocation),
            ])
          }
          if (fromSidebar) focusEditor()
          return
        }
        case 'moveToLineStart':
          resetTransientStacks()
          setSelections(moveToLineStart(text, normSelections, extendSelection))
          if (fromSidebar) focusEditor()
          return
        case 'moveToLineEnd':
          resetTransientStacks()
          setSelections(moveToLineEnd(text, normSelections, extendSelection))
          if (fromSidebar) focusEditor()
          return
        case 'moveToFileStart':
          resetTransientStacks()
          setSelections(moveToFileStart(text, normSelections, extendSelection))
          if (fromSidebar) focusEditor()
          return
        case 'moveToFileEnd':
          resetTransientStacks()
          setSelections(moveToFileEnd(text, normSelections, extendSelection))
          if (fromSidebar) focusEditor()
          return
        case 'moveWordLeft':
          resetTransientStacks()
          setSelections(moveWordLeft(text, normSelections, extendSelection))
          if (fromSidebar) focusEditor()
          return
        case 'moveWordRight':
          resetTransientStacks()
          setSelections(moveWordRight(text, normSelections, extendSelection))
          if (fromSidebar) focusEditor()
          return
        case 'deleteLine': {
          const res = deleteLines(text, normSelections)
          commitEdit(res.text, res.selections)
          if (fromSidebar) focusEditor()
          return
        }
        case 'duplicateLine': {
          const res = duplicateLines(text, normSelections)
          commitEdit(res.text, res.selections)
          if (fromSidebar) focusEditor()
          return
        }
        case 'splitLine': {
          const res = splitLines(text, normSelections)
          commitEdit(res.text, res.selections)
          if (fromSidebar) focusEditor()
          return
        }
        case 'joinLines': {
          const res = joinLines(text, normSelections)
          commitEdit(res.text, res.selections)
          if (fromSidebar) focusEditor()
          return
        }
        case 'insertLineBelow': {
          const res = insertLineBelow(text, normSelections)
          commitEdit(res.text, res.selections)
          if (fromSidebar) focusEditor()
          return
        }
        case 'insertLineAbove': {
          const res = insertLineAbove(text, normSelections)
          commitEdit(res.text, res.selections)
          if (fromSidebar) focusEditor()
          return
        }
        case 'moveLineUp': {
          const res = moveLines('up', text, normSelections)
          commitEdit(res.text, res.selections)
          if (fromSidebar) focusEditor()
          return
        }
        case 'moveLineDown': {
          const res = moveLines('down', text, normSelections)
          commitEdit(res.text, res.selections)
          if (fromSidebar) focusEditor()
          return
        }
        case 'toggleLineComment': {
          const res = toggleLineComments(text, normSelections, astEngine.commentPrefix)
          commitEdit(res.text, res.selections)
          if (fromSidebar) focusEditor()
          return
        }
        case 'formatCode': {
          const snapshotText = text
          const snapshotMode = languageMode
          const snapshotSelections = normSelections
          void pluginRegistry
            .formatDocument(snapshotMode, snapshotText, snapshotSelections)
            .then((res) => {
              if (latestTextRef.current !== snapshotText || latestModeRef.current !== snapshotMode) {
                return
              }
              commitEdit(res.text, res.selections)
              setLastActionTitle(res.formatterTitle)
              if (fromSidebar) focusEditor()
            })
            .catch(() => {
              if (latestTextRef.current === snapshotText && latestModeRef.current === snapshotMode) {
                setLastActionTitle('格式化失败：当前内容存在语法错误')
              }
            })
          return
        }
      }
    },
    [
      activeCapabilities,
      activeCommandIds,
      astEngine,
      commitEdit,
      focusEditor,
      isGotoLineVisible,
      isOutlineVisible,
      isSearchBarVisible,
      languageMode,
      normSelections,
      openGotoLineBar,
      openSearchBar,
      outlineItems,
      pluginRegistry,
      primarySelection,
      resetTransientStacks,
      text,
    ],
  )

  // 重置当前语言示例代码与全部编辑器状态
  const handleResetSample = useCallback(() => {
    commitEdit(activeLanguageMeta.sample, [collapsed(0)])
    setIsOutlineVisible(false)
    setLastActionTitle('已重置示例')
    focusEditor()
  }, [activeLanguageMeta.sample, commitEdit, focusEditor])

  // 全局物理按键拦截器：同时承担快捷键录制与 IDEA 快捷命令分发
  useEffect(() => {
    const handleGlobalKeyDown = (event: KeyboardEvent) => {
      // 中文输入法组合态直接放行
      if (event.isComposing || event.keyCode === 229) {
        return
      }

      // 1. 正在录制普通命令快捷键
      if (recordingCommand) {
        event.preventDefault()
        event.stopPropagation()

        if (event.code === 'Escape' && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey) {
          setRecordingCommand(null)
          return
        }

        const newBinding = keyBindingFromEvent(event)
        if (newBinding) {
          setKeymapConfig((prev) => {
            const next: KeymapConfig = {
              ...prev,
              bindings: { ...prev.bindings, [recordingCommand]: newBinding },
            }
            saveKeymapConfig(next)
            return next
          })
          setRecordingCommand(null)
        }
        return
      }

      // 2. 搜索栏、跳转行输入条或大纲弹窗打开时按 Escape 直接关闭
      if (
        (isSearchBarVisible || isGotoLineVisible || isOutlineVisible) &&
        event.code === 'Escape' &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey &&
        !event.metaKey
      ) {
        event.preventDefault()
        if (isSearchBarVisible) handleCloseSearchBar()
        if (isGotoLineVisible) handleCloseGotoLine()
        if (isOutlineVisible) handleCloseOutline()
        return
      }

      const matched = matchCommandWithSelection(
        bindings,
        selectionModifier,
        event,
        activeCommandIds,
      )

      // 3. 大纲弹窗开启时允许 showOutline 切换关闭，其余按键留给弹窗内部列表导航
      if (isOutlineVisible) {
        if (matched?.commandId === 'showOutline') {
          event.preventDefault()
          event.stopPropagation()
          executeCommand('showOutline')
        }
        return
      }

      if (!matched) {
        return
      }

      // 4. 面板级命令（查找、替换、跳转到行、显示大纲）在任意焦点下均可触发
      if (
        matched.commandId === 'openFind' ||
        matched.commandId === 'openReplace' ||
        matched.commandId === 'gotoLine' ||
        matched.commandId === 'showOutline'
      ) {
        event.preventDefault()
        event.stopPropagation()
        executeCommand(matched.commandId)
        return
      }

      // 5. 总取消键在搜索栏/跳转条打开、存在选区或存在多光标时均触发，并清理回单个折叠光标
      if (matched.commandId === 'collapseToSingleCursor') {
        const hasSelection = normSelections.some((sel) => sel.anchor !== sel.active)
        if (
          !isSearchBarVisible &&
          !isGotoLineVisible &&
          !isOutlineVisible &&
          !hasSelection &&
          normSelections.length <= 1
        ) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        executeCommand(matched.commandId)
        return
      }

      // 6. 其余编辑与导航命令仅在编辑器聚焦时触发
      if (!isEditorFocused) {
        return
      }

      event.preventDefault()
      event.stopPropagation()
      executeCommand(matched.commandId, false, matched.extendSelection)
    }

    window.addEventListener('keydown', handleGlobalKeyDown, { capture: true })
    return () => window.removeEventListener('keydown', handleGlobalKeyDown, { capture: true })
  }, [
    activeCommandIds,
    bindings,
    executeCommand,
    handleCloseGotoLine,
    handleCloseOutline,
    handleCloseSearchBar,
    isEditorFocused,
    isGotoLineVisible,
    isOutlineVisible,
    isSearchBarVisible,
    normSelections,
    recordingCommand,
    selectionModifier,
  ])

  // 编辑器内部直传回调（鼠标、打字、退格、换行、箭头、剪贴板）
  const handleSelectionsChange = useCallback(
    (next: SelectionRange[]) => {
      resetTransientStacks()
      setSelections(next)
    },
    [resetTransientStacks],
  )

  const handleTextInput = useCallback(
    (inserted: string) => {
      const res = replaceSelections(text, normSelections, inserted)
      commitEdit(res.text, res.selections, inserted.length === 1)
    },
    [commitEdit, normSelections, text],
  )

  const handleBackspace = useCallback(
    (byWord: boolean) => {
      const res = deleteBackward(text, normSelections, byWord)
      commitEdit(res.text, res.selections)
    },
    [commitEdit, normSelections, text],
  )

  const handleForwardDelete = useCallback(
    (byWord: boolean) => {
      const res = deleteForward(text, normSelections, byWord)
      commitEdit(res.text, res.selections)
    },
    [commitEdit, normSelections, text],
  )

  const handleNewline = useCallback(() => {
    const res = insertNewline(text, normSelections)
    commitEdit(res.text, res.selections)
  }, [commitEdit, normSelections, text])

  const handleIndent = useCallback(
    (unindent: boolean) => {
      const res = indentSelections(text, normSelections, unindent)
      commitEdit(res.text, res.selections)
    },
    [commitEdit, normSelections, text],
  )

  const handleHorizontalArrow = useCallback(
    (direction: 'left' | 'right', extend: boolean) => {
      resetTransientStacks()
      setSelections(moveHorizontally(direction, text, normSelections, extend))
    },
    [normSelections, resetTransientStacks, text],
  )

  const handleVerticalArrow = useCallback(
    (direction: 'up' | 'down', extend: boolean) => {
      resetTransientStacks()
      setSelections(moveVertically(direction, text, normSelections, extend, fontSpecRef.current))
    },
    [normSelections, resetTransientStacks, text],
  )

  const handleSelectAll = useCallback(() => {
    resetTransientStacks()
    setSelections([{ anchor: 0, active: text.length }])
  }, [resetTransientStacks, text.length])

  const handleCutSelection = useCallback(() => {
    const hasSelection = normSelections.some((sel) => sel.anchor !== sel.active)
    const res = hasSelection
      ? deleteBackward(text, normSelections, false)
      : deleteLines(text, normSelections)
    commitEdit(res.text, res.selections)
  }, [commitEdit, normSelections, text])

  const handlePaste = useCallback(
    (pasted: string) => {
      const res = replaceSelections(text, normSelections, pasted)
      commitEdit(res.text, res.selections)
    },
    [commitEdit, normSelections, text],
  )

  // 渲染右侧边栏单条命令及其就地可录制快捷键徽章
  const renderSidebarCommandRow = (cmd: (typeof EDITOR_COMMANDS)[number]) => {
    const binding = bindings[cmd.id]
    const isRecording = recordingCommand === cmd.id
    const conflicts = findConflictingCommands(bindings, cmd.id, activeCommandIds)
    const getCommandTitle = (id: EditorCommandId) => {
      const meta = COMMAND_META_MAP[id]
      return !activeCapabilities.has('ast') && meta.plainTitle ? meta.plainTitle : meta.title
    }
    const conflictNames = conflicts.map((id) => getCommandTitle(id)).join('、')

    return (
      <div key={cmd.id} className={`idea-sidebar-row ${isRecording ? 'is-recording' : ''}`}>
        <button
          type="button"
          className="idea-sidebar-action"
          onClick={() => executeCommand(cmd.id, true)}
        >
          <span className="idea-sidebar-item-title">{getCommandTitle(cmd.id)}</span>
        </button>

        {conflicts.length > 0 && (
          <span className="idea-conflict-icon" title={`与 ${conflictNames} 冲突`}>
            ⚠
          </span>
        )}

        {isRecording ? (
          <div className="idea-sidebar-record-group">
            <button
              type="button"
              className="idea-sidebar-shortcut is-recording"
              title="按新组合键，或点击取消"
              onClick={() => setRecordingCommand(null)}
            >
              请按键...
            </button>
            <button
              type="button"
              className="idea-sidebar-clear"
              title="清除快捷键"
              onClick={() => {
                setRecordingCommand(null)
                setKeymapConfig((prev) => {
                  const nextBindings = { ...prev.bindings }
                  delete nextBindings[cmd.id]
                  const next: KeymapConfig = { ...prev, bindings: nextBindings }
                  saveKeymapConfig(next)
                  return next
                })
              }}
            >
              ✕
            </button>
          </div>
        ) : (
          <button
            type="button"
            className={`idea-sidebar-shortcut ${!binding ? 'is-empty' : ''}`}
            title={binding ? '点击修改快捷键' : '点击录制快捷键'}
            onClick={() => setRecordingCommand(cmd.id)}
          >
            {binding ? formatKeyBinding(binding) : '-'}
          </button>
        )}
      </div>
    )
  }

  return (
    <div className="idea-app-shell">
      {/* 顶部极简状态与操作栏 */}
      <header className="idea-top-bar">
        <span className="idea-metric">
          Ln {primaryLC.line + 1}, Col {primaryLC.column + 1}
        </span>

        <span className={`idea-cursor-badge ${normSelections.length > 1 ? 'is-multi' : ''}`}>
          光标 {normSelections.length}
        </span>

        <span className="idea-ast-badge">
          {activeCapabilities.has('ast') ? `AST: ${astNodeType}` : `区间: ${astNodeType}`}
        </span>

        <span className="idea-last-action">{lastActionTitle}</span>

        <div className="idea-spacer" />

        {pluginRegistry.languages.length > 1 && (
          <select
            className="idea-select"
            aria-label="示例语言"
            value={languageMode}
            onChange={(e) => handleChangeLanguage(e.target.value as LanguageMode)}
          >
            {pluginRegistry.languages.map((lang) => (
              <option key={lang.id} value={lang.id}>
                {lang.label}
              </option>
            ))}
          </select>
        )}

        {activeCapabilities.has('outline') && (
          <button type="button" className="idea-btn" onClick={() => executeCommand('showOutline', true)}>
            大纲
          </button>
        )}

        <button type="button" className="idea-btn" onClick={() => executeCommand('openFind', true)}>
          查找
        </button>

        <button type="button" className="idea-btn" onClick={() => executeCommand('openReplace', true)}>
          替换
        </button>

        <button type="button" className="idea-btn" onClick={handleResetSample}>
          重置
        </button>
      </header>

      {/* 文件大纲浮层弹窗（无搜索框，直接列出全部符号/字段） */}
      {isOutlineVisible && (
        <OutlinePopover
          fileName={activeLanguageMeta.fileName}
          shortcutLabel={bindings.showOutline ? formatKeyBinding(bindings.showOutline) : ''}
          items={outlineItems}
          currentOffset={primarySelection.active}
          onSelect={handleSelectOutlineItem}
          onClose={handleCloseOutline}
        />
      )}

      {/* 内嵌跳转到指定行输入条 */}
      {isGotoLineVisible && (
        <GotoLineBar
          currentLine={primaryLC.line + 1}
          currentColumn={primaryLC.column + 1}
          totalLines={totalLines}
          focusTick={gotoLineFocusTick}
          onJump={handleJumpToLine}
          onClose={handleCloseGotoLine}
        />
      )}

      {/* 内嵌查找与替换条 */}
      {isSearchBarVisible && (
        <SearchBar
          query={searchQuery}
          replaceQuery={replaceQuery}
          isReplaceMode={isReplaceMode}
          matchCount={searchMatches.length}
          activeMatchIndex={activeSearchIndex}
          focusTick={searchFocusTick}
          onQueryChange={handleSearchQueryChange}
          onReplaceQueryChange={setReplaceQuery}
          onToggleReplaceMode={() => setIsReplaceMode((v) => !v)}
          onFindPrev={handleFindPrev}
          onFindNext={handleFindNext}
          onReplaceCurrent={handleReplaceCurrent}
          onReplaceAll={handleReplaceAll}
          onClose={handleCloseSearchBar}
        />
      )}

      {/* 主工作区：左侧纯 React 编辑器 + 右侧快捷键速览面板 */}
      <main className="idea-workspace">
        <section className="idea-editor-frame">
          <IdeaEditor
            text={text}
            selections={normSelections}
            syntaxSpans={syntaxSpans}
            occurrenceRanges={currentOccurrenceRanges}
            searchRanges={searchMatches}
            activeSearchIndex={activeSearchIndex}
            bracketRanges={bracketRanges}
            selectionModifier={selectionModifier}
            isFocused={isEditorFocused}
            focusRequestTick={focusRequestTick}
            onSelectionsChange={handleSelectionsChange}
            onTextInput={handleTextInput}
            onBackspace={handleBackspace}
            onForwardDelete={handleForwardDelete}
            onNewline={handleNewline}
            onIndent={handleIndent}
            onHorizontalArrow={handleHorizontalArrow}
            onVerticalArrow={handleVerticalArrow}
            onSelectAll={handleSelectAll}
            onCutSelection={handleCutSelection}
            onPaste={handlePaste}
            onUndo={handleUndo}
            onRedo={handleRedo}
            onFocusChange={setIsEditorFocused}
            onFontSpecResolved={(spec) => {
              fontSpecRef.current = spec
            }}
          />
        </section>

        {/* 右侧紧凑命令与快捷键设置面板：左点执行命令，右点按键徽章就地录制 */}
        <aside className="idea-quick-sidebar">
          <div className="idea-sidebar-header">
            <span className="idea-sidebar-group-title">通用控制</span>
            <div className="idea-sidebar-header-actions">
              <button
                type="button"
                className="idea-btn idea-btn-xs"
                onClick={() => {
                  setRecordingCommand(null)
                  const empty: KeymapConfig = { bindings: {}, selectionModifier: null }
                  saveKeymapConfig(empty)
                  setKeymapConfig(empty)
                  focusEditor()
                }}
              >
                清空全部
              </button>
              <button
                type="button"
                className="idea-btn idea-btn-xs"
                onClick={() => {
                  setRecordingCommand(null)
                  const defaults = createDefaultKeymapConfig()
                  saveKeymapConfig(defaults)
                  setKeymapConfig(defaults)
                  focusEditor()
                }}
              >
                恢复默认
              </button>
            </div>
          </div>

          <div className="idea-sidebar-select-row">
            <span className="idea-sidebar-item-title">跳转时同时选中</span>
            <select
              className="idea-select idea-select-sm"
              aria-label="跳转时同时选中"
              value={selectionModifier ?? ''}
              onChange={(e) => {
                const val = e.target.value
                setKeymapConfig((prev) => {
                  const next: KeymapConfig = {
                    ...prev,
                    selectionModifier: val ? (val as KeyModifier) : null,
                  }
                  saveKeymapConfig(next)
                  return next
                })
                focusEditor()
              }}
            >
              {SELECTION_MODIFIER_OPTIONS.map((mod) => (
                <option key={mod} value={mod}>
                  {formatSelectionModifier(mod)}
                </option>
              ))}
              <option value="">无（关闭）</option>
            </select>
          </div>

          <div className="idea-sidebar-select-row">
            <button
              type="button"
              className="idea-sidebar-action"
              onClick={() => executeCommand('collapseToSingleCursor', true)}
            >
              <span className="idea-sidebar-item-title">取消选区/多光标</span>
            </button>
            <select
              className="idea-select idea-select-sm"
              aria-label="取消选区/多光标"
              value={
                CANCEL_KEY_PRESETS.find((p) =>
                  isSameKeyBinding(bindings.collapseToSingleCursor, p.binding),
                )?.id ?? ''
              }
              onChange={(e) => {
                const preset = CANCEL_KEY_PRESETS.find((p) => p.id === e.target.value)
                setKeymapConfig((prev) => {
                  const nextBindings = { ...prev.bindings }
                  if (preset) {
                    nextBindings.collapseToSingleCursor = preset.binding
                  } else {
                    delete nextBindings.collapseToSingleCursor
                  }
                  const next: KeymapConfig = { ...prev, bindings: nextBindings }
                  saveKeymapConfig(next)
                  return next
                })
                focusEditor()
              }}
            >
              {CANCEL_KEY_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.id === 'escape' ? '⎋ Esc' : formatKeyBinding(preset.binding)}
                </option>
              ))}
              <option value="">无（关闭）</option>
            </select>
          </div>

          {COMMAND_GROUPS.map((group) => {
            const cmds = EDITOR_COMMANDS.filter(
              (c) => c.group === group && activeCommandIds.has(c.id),
            )
            if (cmds.length === 0) return null
            return (
              <div key={group} className="idea-sidebar-group">
                <div className="idea-sidebar-group-title">
                  {!activeCapabilities.has('ast') && group === 'AST 与括号' ? '选区与括号' : group}
                </div>
                {cmds.map((cmd) => renderSidebarCommandRow(cmd))}
              </div>
            )
          })}
        </aside>
      </main>
    </div>
  )
}
