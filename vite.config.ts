// Vite 构建配置：仅启用 React 插件，使用默认端口
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// 导出默认 Vite 配置
export default defineConfig({
  // 启用 React Fast Refresh 与 JSX 编译支持
  plugins: [react()],
})
