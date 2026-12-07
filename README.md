# TypeScript React IDEA Style Editor Demo

## 简介

这个 Demo 以自研纯 **`React + TypeScript`** 编辑器内核为核心，将语言解析与格式化抽象为**可拔插扩展**：默认不接外部扩展时也可作为纯文本 IDEA 风格编辑器独立运行；挂载 Tree-sitter（`web-tree-sitter`）与 Prettier 插件后即获得多语言语法树与格式化能力。

包含行级编辑、注释切换、Prettier 代码格式化、跳转到指定行、文件结构大纲（`⌘F12` 无搜索框直显全部字段）与大纲字段上下跳转（`⌃↑`/`⌃↓`）、`TypeScript / Python / Go / Markdown / 纯文本` 多示例切换、可逆多光标列扩展、多光标匹配选择（下一个/回退/全部）、Tree-sitter 查询高亮与 AST 逐层扩缩选区、感知注释与字符串的括号跳转、选中文本全篇高亮、内嵌查找替换以及右侧就地快捷键设置。

## 快速开始

### 环境要求

- Node.js 18+
- pnpm

### 运行

```bash
cd typescript-react-idea-style-editor-demo
pnpm install
pnpm run dev
```

执行后会自动在默认端口（`5173`）启动 Vite 开发服务器并打开浏览器页面。

## 注意事项

- 快捷键拦截直接匹配浏览器的物理键码 `KeyboardEvent.code` 与修饰键集合，避免 macOS 按住 `Option` 键导致字符变形（如 `⌥Y` 变成 `¥`）时的漏匹配问题。
- 中文等输入法处于组合态（`event.isComposing` 或 `keyCode === 229`）时会自动放行，并在光标处实时显示组合预编辑文本，确保候选框与候选键不被劫持。
- 浏览器与操作系统级保留快捷键（如 macOS 浏览器切标签页的 `⌘⇧[` / `⌘⇧]`、新建/关闭标签的 `⌘T` / `⌘W`、部分浏览器下的 `⌘R`）会在事件到达网页 `keydown` 之前被系统截获；在 Tauri 等桌面 WebView 容器中可直接使用，在普通浏览器中可点击右侧边栏按键徽章改用 `⌥` / `⌃` 组合或直接点击命令触发。

## 教程

1. **关键概念与架构分工**
   - **纯 React 自研编辑器表面（`IdeaEditor`）**：不使用 Monaco 或 CodeMirror，而是用等宽字体画布结合离屏 Canvas 2D `measureText` 精确测量中英文混排的像素坐标，叠加当前行、全篇同词匹配、查找命中、配对括号、选区与多光标闪烁层，并让隐藏 `<textarea>` 实时跟随主光标以准确承载中文输入法候选窗。
   - **可拔插语言与格式化架构（`editorPlugins` & `plainTextPlugin`）**：核心编辑层仅依赖 `LanguageAnalyzer` 与 `DocumentFormatterPlugin` 接口；内置的纯文本插件零第三方依赖，在拔掉所有扩展时自动作为纯净的纯文本 IDEA 编辑器运行。
   - **Tree-sitter 多语言解析插件（`src/plugins/treeSitter`）**：基于 `web-tree-sitter` 在浏览器内按需加载 TypeScript、Python、Go、Markdown（含 `markdown_inline` 与围栏代码块注入）`.wasm` 语法包，直接运行官方 `highlights.scm` 产出高亮，并基于具体语法树统一驱动 `⌘E` AST 扩选、注释/字符串括号隔离以及 `⌘F12` / `⌃↑↓` 大纲导航。
   - **Prettier 浏览器端格式化插件（`prettierFormatterPlugin`）**：使用 `prettier/standalone` 及其 TypeScript / ESTree / Markdown 插件与 `formatWithCursor` 直接在前端格式化并精确回算光标位置（无 Prettier 官方插件的语言与纯文本自动退化为清理行尾空白）。
   - **纯函数式文本变换引擎（`textEditingEngine`）**：无副作用计算多光标下的 Smart Home、词边界跳转、删行/复制行/拆行/合并行/上下移行、多光标输入退格换行以及 IDEA 可逆列扩展区间。

2. **核心原理**
   - **IDEA 风格可逆多光标**：在 `ColumnCaretAnchor` 中记录 `(anchorLine, headLine, targetX)`。通过视觉水平像素坐标 `targetX` 结合 `findColumnAtX` 在各行寻找最近字符边界，确保中英文混排时多列光标也能垂直对齐；从第 2 行往下增列光标到第 4 行后，再按“向上增/收列光标”时，不是在第 1 行新增光标，而是把 `headLine` 从 4 收回 3；直到发生普通点击、打字或常规移动时才清空锚点。
   - **可配置“跳转时同时选中”修饰键**：在键位配置中独立维护 `selectionModifier`（默认为 `Shift`）。匹配键盘事件时先做全量精确匹配，未命中且当前按住了该修饰键时，剥离该修饰键再匹配全部光标跳转类命令（行首/行尾/文件头尾/词跳转/括号跳转），统一以保留 `anchor` 的方式延展选区。
   - **AST 扩大与缩小选区**：执行扩选时，先收集单词边界，再沿最深 AST 节点通过 `parent` 指针一路向上收集全部父节点范围（并对 `{...}`、`(...)`、`[...]`、引号串额外补充去掉定界符后的内部范围），挑选严格包含并大于当前选区的最小区间，同时把旧选区压栈；缩选时直接出栈回退。
   - **可逆外层左括号与内收左括号**：按 `跳到外层左括号` 逐层跳到外层 `(`/`[`/`{` 时，把跃迁前的光标状态压入 `bracketHistoryRef`；按 `内收左括号`（macOS 默认 `⇧⌘[`）时按栈逐层向内回退，最终精确收回到起跳前的原光标位置。
   - **右侧就地快捷键设置**：无需独立弹窗，直接在右侧边栏顶部提供“跳转时同时选中”控制符下拉选择（默认 `Shift`）与“取消选区/多光标”全局取消键下拉选择（默认 `⎋ Esc`），点击命令名可立即触发命令，点击各命令右侧按键徽章可就地录制或清除 `KeyboardEvent.code` 组合键，并支持冲突提示、清空全部与恢复默认。

3. **关键代码解读**
   - `src/engine/textEditingEngine.ts`：Smart Home、词边界导航、行编辑、注释切换、多光标匹配选择（下一个/全部）与可逆列光标核心算法。
   - `src/engine/editorPlugins.ts` 与 `src/engine/astUtils.ts`：可拔插能力注册表与通用括号匹配、选区挑选及空白清理工具。
   - `src/plugins/plainTextPlugin.ts`：内置纯文本分析器与插件（无任何第三方依赖）。
   - `src/plugins/treeSitter/`：Tree-sitter WASM 运行时、官方 `highlights.scm` 查询以及多语言/Markdown 双树注入分析器。
   - `src/plugins/prettierFormatterPlugin.ts`：基于 `prettier/standalone` 的可拔插格式化器。
   - `src/components/OutlinePopover.tsx` 与 `src/components/GotoLineBar.tsx`：无搜索框直接列出全部符号/字段的大纲弹窗与 `⌘G` 跳转行输入条。
   - `src/editor/textMeasure.ts`：基于 Canvas 2D 的中英文混排像素测量与行内高亮矩形计算。
   - `src/components/IdeaEditor.tsx`：纯 React 多图层渲染、鼠标点选/拖选/Alt+点击增删光标与输入法组合态处理。
   - `src/keymap/keymapModels.ts` 与 `src/keymap/keymapStore.ts`：基于 `KeyboardEvent.code` 的跨平台键位映射、冲突检测与 `localStorage` 持久化。
   - `src/App.tsx`：协调编辑器状态、撤销/重做栈、内嵌查找替换栏、右侧就地快捷键面板与全局按键分发。

4. **性能特点与大文件优化方向**
   - 当前设计以几百行以内代码即时响应与结构简洁为主：`Canvas 2D measureText` 不触发 DOM 回流，单行光标定位二分查找仅需数次测量；语言 `.wasm` 首次切换时按需异步加载，加载后同页缓存；但 DOM 未启用虚拟滚动，且每次文本变化暂以整串重析为主。
   - 若需扩展至数千行以上大文件，可按以下方向优化：
     - **纯 ASCII 快路径与字符宽度缓存**：由于样式已禁用连字（`font-variant-ligatures: none`），等宽字体下所有 ASCII 字符宽度相同，纯 ASCII 行可用 `col * asciiWidth` 在 O(1) 内算出偏移；含中文等非 ASCII 字符时可缓存单字符宽度避免重复整形。
     - **行级增量测量与虚拟滚动**：仅对内容变更的行重算宽度更新滚动区域，并只渲染可视窗口及其上下缓冲区内的代码行。
     - **Tree-sitter 增量解析与可视区 Query 裁剪**：配合 `tree.edit(...)` 与 `query.captures(root, { startPosition, endPosition })` 仅重析、重绘可视窗口范围。
