import { fileURLToPath } from 'node:url'
import { cpSync, mkdirSync } from 'node:fs'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// 公开发行包与候选发布包默认关闭 Fake 诊断模块；仅本地开发或显式测试构建开启。
const enableFakeDiagnostics =
  process.env.DSAKIKO_ENABLE_FAKE_DIAGNOSTICS === '1' ||
  (process.env.DSAKIKO_ENABLE_FAKE_DIAGNOSTICS !== '0' && process.env.NODE_ENV === 'development')

export default defineConfig({
  main: {
    // 发布包只携带公开客户端可用的读取凭据，构建不依赖旧版仓库的本地文件。
    define: {
      __ENABLE_FAKE_DIAGNOSTICS__: JSON.stringify(enableFakeDiagnostics),
      'import.meta.env.DSAKIKO_ENABLE_FAKE_DIAGNOSTICS': JSON.stringify(enableFakeDiagnostics),
      'import.meta.env.DSAKIKO_BUNDLED_DOWNLOAD_TOKEN': JSON.stringify(
        process.env.DSAKIKO_DOWNLOAD_TOKEN ?? ''
      ),
      'import.meta.env.DSAKIKO_UPDATE_CONFIG': JSON.stringify({
        cdn: process.env.DSAKIKO_UPDATE_CDN_URL || 'https://updates.dsakiko.com/',
        github:
          process.env.DSAKIKO_UPDATE_GITHUB_URL ||
          'https://raw.githubusercontent.com/MacchaPafe/D_sakiko-electron/refs/heads/update-index/',
        sparklePublicKey: process.env.DSAKIKO_SPARKLE_PUBLIC_KEY || '',
        windowsPublicKey: process.env.DSAKIKO_WINDOWS_UPDATE_PUBLIC_KEY || ''
      })
    },
    build: {
      // 域名后缀表的入口是 JSON，打入主进程可避免外部 ESM 导入丢失 JSON 类型。
      externalizeDeps: { exclude: ['tlds'] },
      rollupOptions: {
        input: {
          index: fileURLToPath(new URL('./src/main/index.js', import.meta.url)),
          'recognition-worker': fileURLToPath(
            new URL('./src/backend/recognition/worker.js', import.meta.url)
          )
        },
        output: { entryFileNames: '[name].js' }
      }
    },
    plugins: [
      {
        name: 'fixed-prompts',
        closeBundle() {
          const destination = fileURLToPath(new URL('./out/main/prompts', import.meta.url))
          mkdirSync(destination, { recursive: true })
          cpSync(
            fileURLToPath(new URL('./src/backend/llm/prompts/templates', import.meta.url)),
            destination,
            { recursive: true }
          )
        }
      }
    ]
  },
  preload: {
    build: {
      // 沙箱 preload 使用单个 CommonJS 文件，不依赖页面中的 Node 环境。
      rollupOptions: {
        output: { format: 'cjs', entryFileNames: 'index.cjs' }
      }
    }
  },
  renderer: {
    // 桌面 file 页面无法直接 fetch 旁边的 wasm 文件，内嵌到按需加载的 V3 模块。
    build: {
      assetsInlineLimit(file) {
        return file.endsWith('/cubism/core.wasm') ? true : undefined
      }
    },
    define: {
      __ENABLE_FAKE_DIAGNOSTICS__: JSON.stringify(enableFakeDiagnostics)
    },
    resolve: {
      alias: { '@': fileURLToPath(new URL('./src/renderer/src', import.meta.url)) }
    },
    plugins: [react(), tailwindcss()]
  }
})
