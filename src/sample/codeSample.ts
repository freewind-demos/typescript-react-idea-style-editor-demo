// src/sample/codeSample.ts
// 提供包含接口、类、泛型调用、嵌套括号、注释假括号与中文字符串的 TypeScript 示例代码

// 初始示例代码：开箱即可体验语法着色、AST 扩缩选区、可逆多光标与括号匹配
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
