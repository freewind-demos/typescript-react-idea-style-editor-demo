// src/main.tsx
// 应用启动入口：挂载 React 根节点并引入全局样式

import React from 'react'
import ReactDOM from 'react-dom/client'
import './App.css'
import { App } from './App'

// 渲染根组件到 #root 容器
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
