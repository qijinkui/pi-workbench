import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// 浏览器与 API 共用回环服务；生产包不发布源码映射或运行时配置。
export default defineConfig({ plugins: [react()], build: { sourcemap: false } })
