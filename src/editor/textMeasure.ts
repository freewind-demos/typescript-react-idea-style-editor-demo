// src/editor/textMeasure.ts
// 基于 Canvas 2D 度量等宽字体与中文宽字符的精确像素坐标，用于光标定位、选区绘制与鼠标点击命中

import { TextRange } from '../types/editor'

// 编辑器统一字体配置，确保渲染层与像素测量层保持一致
export const EDITOR_FONT_SIZE = 14
export const EDITOR_LINE_HEIGHT = 22
export const EDITOR_FONT_FAMILY =
  'ui-monospace, "SF Mono", Menlo, Monaco, "Cascadia Mono", Consolas, monospace'
// 默认 Canvas 字体描述符（统一使用 400 字重正体，与 DOM 渲染保持完全一致）
export const DEFAULT_EDITOR_FONT_SPEC = `400 ${EDITOR_FONT_SIZE}px ${EDITOR_FONT_FAMILY}`
export const EDITOR_PADDING_X = 12
export const EDITOR_PADDING_Y = 10

// 懒加载单例离屏 Canvas 2D 上下文用于测量文本宽度
let measureCtx: CanvasRenderingContext2D | null = null

function getMeasureContext(fontSpec: string): CanvasRenderingContext2D | null {
  if (!measureCtx && typeof document !== 'undefined') {
    const canvas = document.createElement('canvas')
    measureCtx = canvas.getContext('2d')
  }
  if (measureCtx) {
    measureCtx.font = fontSpec
  }
  return measureCtx
}

// 测量单行文本前 col 个字符的像素宽度（支持 ASCII 与中文混合）
export function measurePrefixWidth(lineText: string, col: number, fontSpec: string): number {
  if (col <= 0 || lineText.length === 0) return 0
  const slice = lineText.slice(0, Math.min(col, lineText.length))
  const ctx = getMeasureContext(fontSpec)
  if (!ctx) {
    // 非浏览器环境回退估算
    return slice.length * 8.4
  }
  return ctx.measureText(slice).width
}

// 根据相对行首的像素 X 坐标二分查找最接近的列号
export function findColumnAtX(lineText: string, pixelX: number, fontSpec: string): number {
  if (pixelX <= 0 || lineText.length === 0) return 0

  const totalWidth = measurePrefixWidth(lineText, lineText.length, fontSpec)
  if (pixelX >= totalWidth) return lineText.length

  let low = 0
  let high = lineText.length

  while (low < high) {
    const mid = (low + high) >> 1
    const midWidth = measurePrefixWidth(lineText, mid, fontSpec)
    if (midWidth < pixelX) {
      low = mid + 1
    } else {
      high = mid
    }
  }

  // 比较左邻与右邻字符边界，吸附到距离鼠标更近的一侧
  if (low > 0) {
    const prevWidth = measurePrefixWidth(lineText, low - 1, fontSpec)
    const currWidth = measurePrefixWidth(lineText, low, fontSpec)
    if (Math.abs(pixelX - prevWidth) <= Math.abs(currWidth - pixelX)) {
      return low - 1
    }
  }

  return low
}

// 单行内需要绘制的背景矩形区间（偏移均为相对行首的列号）
export interface LineHighlightRect {
  left: number
  width: number
}

// 计算某一行内任意全文区间 [range.start, range.end] 对应的水平像素矩形
export function computeLineRect(
  lineIndex: number,
  lineText: string,
  lineBound: TextRange,
  range: TextRange,
  fontSpec: string,
): LineHighlightRect | null {
  // 若区间与当前行无交集则返回 null
  if (range.end <= lineBound.start || range.start > lineBound.end) {
    return null
  }
  // 空白选区（长度为 0）不生成背景条
  if (range.start === range.end) {
    return null
  }

  const startCol = Math.max(0, range.start - lineBound.start)
  const endCol = Math.min(lineText.length, range.end - lineBound.start)
  const crossesNextLine = range.end > lineBound.end

  // 若选区跨越换行符且当前行为空行或选到行尾，额外补一个小宽度显示换行符已被选中
  const left = measurePrefixWidth(lineText, startCol, fontSpec)
  const endX = measurePrefixWidth(lineText, endCol, fontSpec)
  const newlinePadding = crossesNextLine ? 7 : 0
  const width = Math.max(crossesNextLine ? 7 : 2, endX - left + newlinePadding)

  // 避免 lint 提示未使用 lineIndex（保持签名清晰供调用方传行号）
  void lineIndex
  return { left, width }
}
