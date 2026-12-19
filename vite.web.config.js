import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { brotliCompress, gzip, constants } from 'node:zlib'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const path = (name) => fileURLToPath(new URL(name, import.meta.url))
// 只在独立 Web 构建时压缩，包括直接复制的 Cubism 脚本，避免首个请求承担压缩开销。
async function compressWebAssets({ dir }) {
  for (const name of await readdir(dir, { recursive: true })) {
    if (!/\.(js|css|html|svg|wasm)$/.test(name)) continue
    const file = join(dir, name)
    const bytes = await readFile(file)
    if (bytes.length < 512) continue
    const [gz, br] = await Promise.all([
      promisify(gzip)(bytes, { level: 9 }),
      promisify(brotliCompress)(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } })
    ])
    if (gz.length < bytes.length) await writeFile(file + '.gz', gz)
    if (br.length < bytes.length) await writeFile(file + '.br', br)
  }
}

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
            .replace('initial-scale=1.0', 'initial-scale=1.0, viewport-fit=cover')
            .replace('/src/main.jsx', '/src/web.jsx')
        }
      }
    },
    { name: 'web-precompression', apply: 'build', writeBundle: compressWebAssets },
    react(),
    tailwindcss()
  ],
  build: { outDir: path('./out/web'), emptyOutDir: true }
})
