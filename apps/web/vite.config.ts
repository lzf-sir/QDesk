import { fileURLToPath, URL } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// @qdesk/ui 直接指向源码：M1 不额外引入构建步骤；
// 后续并入根 pnpm workspace 后可改为 workspace:* 依赖。
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@qdesk/ui': fileURLToPath(
        new URL('../../packages/ui/src/index.ts', import.meta.url),
      ),
    },
  },
  server: {
    port: 5173,
    strictPort: false,
  },
})
