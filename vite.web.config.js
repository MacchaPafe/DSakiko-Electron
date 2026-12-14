import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const path = (name) => fileURLToPath(new URL(name, import.meta.url))
// 页面骨架和 Live2D 资源共用。HTTP 响应按实际监听地址生成更窄的 CSP，不继承 Electron 的回环白名单。
export default defineConfig({
  root: path('./src/renderer'),
  resolve: { alias: { '@': path('./src/renderer/src') } },
  define: { __ENABLE_FAKE_DIAGNOSTICS__: 'false' },
  plugins: [
    {
      name: 'browser-entry',
      transformIndexHtml: {
        order: 'pre',
        handler(html) {
          return html
            .replace(/<meta\s+http-equiv="Content-Security-Policy"[^>]*>/, '')
            .replace('/src/main.jsx', '/src/web.jsx')
        }
      }
    },
    react(),
    tailwindcss()
  ],
  build: { outDir: path('./out/web'), emptyOutDir: true }
})
