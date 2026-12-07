// src/sample/codeSample.ts
// 提供 TypeScript、Python、Go 与纯文本四套开箱即用示例文本，方便对比各语言与纯文本下的编辑体验

import { LanguageMode } from '../types/editor'

// TypeScript 示例源码
export const INITIAL_CODE_SAMPLE = `// 示例：包含 (注释里的假括号) 与嵌套结构，用于测试 AST 与括号跳转
export interface TaskItem {
  id: number
  title: string
  tags: string[]
}

export class TaskFormatter {
  private readonly prefix: string

  constructor(prefix: string) {
    this.prefix = prefix
  }

  formatItem(item: TaskItem): string {
    const cleanTitle = item.title.trim()
    // 字符串中的 "[测试]" 不应干扰外层括号匹配
    return \`[\${this.prefix}] \${cleanTitle} (\${item.tags.length})\`
  }

  renderAll(items: TaskItem[]): string[] {
    const activeItems = items.filter((item) => {
      return item.title.length > 0 && item.tags.length > 0
    })

    return activeItems.map((item) => this.formatItem(item))
  }
}

const sampleItems: TaskItem[] = [
  { id: 1, title: "实现 AST 扩大选区", tags: ["ast", "select"] },
  { id: 2, title: "支持 IDEA 可逆多光标", tags: ["cursor", "keymap"] },
  { id: 3, title: "高亮全部匹配标识符", tags: ["highlight", "search"] },
]

const formatter = new TaskFormatter("IDEA")
for (const line of formatter.renderAll(sampleItems)) {
  console.log(line)
}
`

// Python 示例源码
export const PYTHON_CODE_SAMPLE = `# 示例：包含 (注释里的假括号) 与缩进块，演示 Python 大纲与编辑操作
from dataclasses import dataclass


@dataclass
class TaskItem:
    id: int
    title: str
    tags: list[str]


class TaskFormatter:
    prefix: str

    def __init__(self, prefix: str) -> None:
        self.prefix = prefix

    def format_item(self, item: TaskItem) -> str:
        clean_title = item.title.strip()
        # 字符串中的 "[测试]" 不应干扰括号匹配
        return f"[{self.prefix}] {clean_title} ({len(item.tags)})"

    def render_all(self, items: list[TaskItem]) -> list[str]:
        active = [item for item in items if item.title and item.tags]
        return [self.format_item(item) for item in active]


sample_items = [
    TaskItem(1, "实现 Python 语法高亮", ["python", "outline"]),
    TaskItem(2, "支持 IDEA 可逆多光标", ["cursor", "keymap"]),
    TaskItem(3, "演示字段上下快速跳转", ["ctrl-up", "ctrl-down"]),
]

formatter = TaskFormatter("IDEA")
for text in formatter.render_all(sample_items):
    print(text)
`

// Go 示例源码
export const GO_CODE_SAMPLE = `// 示例：包含 (注释里的假括号) 与结构体，演示 Go 大纲与字段跳转
package main

import (
	"fmt"
	"strings"
)

type TaskItem struct {
	ID    int
	Title string
	Tags  []string
}

type TaskFormatter struct {
	prefix string
}

func (f *TaskFormatter) FormatItem(item TaskItem) string {
	cleanTitle := strings.TrimSpace(item.Title)
	// 字符串中的 "[测试]" 不应干扰括号匹配
	return fmt.Sprintf("[%s] %s (%d)", f.prefix, cleanTitle, len(item.Tags))
}

func (f *TaskFormatter) RenderAll(items []TaskItem) []string {
	result := make([]string, 0, len(items))
	for _, item := range items {
		if item.Title != "" && len(item.Tags) > 0 {
			result = append(result, f.FormatItem(item))
		}
	}
	return result
}

var sampleItems = []TaskItem{
	{ID: 1, Title: "实现 Go 结构体大纲", Tags: []string{"go", "struct"}},
	{ID: 2, Title: "支持 Ctrl+上下跳字段", Tags: []string{"outline", "jump"}},
}

func main() {
	formatter := &TaskFormatter{prefix: "IDEA"}
	for _, line := range formatter.RenderAll(sampleItems) {
		fmt.Println(line)
	}
}
`

// Markdown 语法展示示例：涵盖各级标题、列表、待办、引用、行内修饰、链接图片、表格、围栏代码块与注释
export const MARKDOWN_SAMPLE = `# IDEA 风格编辑器 Markdown 语法全览

这份文档全面展示常见 **Markdown** 与 **GFM（GitHub Flavored Markdown）** 语法结构，
同时可直接体验 \`⌘F12\` 大纲层级、\`⌃↑/⌃↓\` 标题跳转与 \`⌘E\` 章节级扩选。

## 1. 行内文本样式与链接

- **加粗重点**、*斜体强调*、***粗斜体组合*** 与 ~~已废弃写法~~
- 行内代码片段：\`normalizeSelections(selections, text.length)\`
- 普通链接：[Freewind Demos](https://github.com/freewind-demos) 与自动网址 https://example.com/docs
- 图片引用语法：![编辑器结构预览](./assets/editor-preview.png)

## 2. 列表、缩进与任务清单

1. 光标导航与选区扩展
   1. 按 \`⌘←\` 在缩进处触发 Smart Home
   2. 按 \`⌘[\` / \`⌘]\` 在 \`[链接文本](地址)\` 与代码块括号间跳转
2. 当前迭代任务清单
   - [x] 支持 \`TypeScript\` / \`Python\` / \`Go\` 多语言大纲
   - [x] 支持 \`⌘G\` 跳转到指定行与无搜索框大纲弹窗
   - [ ] 持续补充实用交互与快捷键体验

## 3. 引用块与分隔线

> IDEA 风格的列光标扩展会记录起跳行、活动行与视觉像素 X 坐标，
> 即使中英文宽度不一致，多行增减光标也能保持垂直对齐。
>
> > 嵌套引用：按 \`⌥↑\` / \`⌥↓\` 可直接整行或整段上下搬移。

---

## 4. 围栏代码块（语法高亮不参与标题大纲）

\`\`\`ts
// 代码块内部包含 # 号不应被误识别成 Markdown 大纲标题
interface MarkdownPreviewConfig {
  showLineNumbers: boolean
  tabSize: number
}

const config: MarkdownPreviewConfig = { showLineNumbers: true, tabSize: 2 }
\`\`\`

\`\`\`bash
# 启动本地开发服务
pnpm install && pnpm run dev
\`\`\`

## 5. GFM 对比表格

| 模式 | 大纲提取来源 | 行注释前缀 | AST 扩选最高层 |
| :--- | :---: | :---: | ---: |
| TypeScript | 接口 / 类 / 字段 / 方法 | \`//\` | 函数与类作用域 |
| Markdown | \`#\` 多级章节标题 | \`//\` | 所属章节全文段 |
| 纯文本 | 无程序符号（空大纲） | \`//\` | 自然段落与全文 |

<!-- HTML 注释块：演示多行或单行注释内容高亮 -->

### 6. 脚注与快捷键提示

把光标停在本段任意位置连按 \`⌘E\`，会依次选中「单词 → 行 → 段落 → 所属章节 → 全文」[^1]。

[^1]: 章节边界按同级或更高级别 \`#\` 标题自动划分。
`

// 纯文本示例：真正的纯文本内容（不含任何 Markdown 标记），用于体验行操作、多光标、Smart Home、段落扩选与查找替换
export const PLAIN_TEXT_SAMPLE = `今天下午和产品、客户端同学一起过了一遍编辑器需求（记录时间：2026-12-07）。
先说结论：普通文本场景下虽然没有编程语言的语法树，但行操作、多光标和括号配对依然很好用。

先试一下第一类操作：Smart Home 与选区跳转。
    这一行前面刻意留了四个空格缩进，按 Cmd+Left 会先停在“这一行”的“这”字前，再按一次才回到第 0 列。
    在句子中间按 Opt+Left 或 Opt+Right 可以按中英文词边界跳转，按住 Shift 就会同步拉出选区。

再试一下第二类操作：多光标批量改写与复制删行。
待办事项一：整理快捷键默认键位（优先保证 macOS Tauri 下手感一致）
待办事项二：补充大纲弹窗显示与 Ctrl+Up / Ctrl+Down 字段跳转
待办事项三：核对普通文本与 TypeScript / Python / Go 的切换逻辑

你可以选中上面某个“待办事项”，然后连按“多光标选中下一个”或“选中全部匹配”，
也可以把光标放到“待办事项”前面，按列扩出三行光标同时修改前缀，按错多加一行时随时用向上键收回。

最后还有两组经常顺手用到的普通文本操作（已确认可直接体验）：
1. 把光标停在任意单词里连续按 Cmd+E，会按「词 -> 整行 -> 整段 -> 全文」逐层扩大选区。
2. 按 Cmd+D 复制当前行、Cmd+Y 删除当前行、Opt+Up/Down 上下移动一整行，或者用 Cmd+G 跳转到任意行。
`

// 语言元信息配置表（名称、示例文件名与默认内容）
export const LANGUAGE_SAMPLES: Record<
  LanguageMode,
  { label: string; fileName: string; sample: string }
> = {
  typescript: {
    label: 'TypeScript',
    fileName: 'taskFormatter.ts',
    sample: INITIAL_CODE_SAMPLE,
  },
  python: {
    label: 'Python',
    fileName: 'task_formatter.py',
    sample: PYTHON_CODE_SAMPLE,
  },
  go: {
    label: 'Go',
    fileName: 'task_formatter.go',
    sample: GO_CODE_SAMPLE,
  },
  markdown: {
    label: 'Markdown',
    fileName: 'guide.md',
    sample: MARKDOWN_SAMPLE,
  },
  text: {
    label: '纯文本',
    fileName: 'notes.txt',
    sample: PLAIN_TEXT_SAMPLE,
  },
}
