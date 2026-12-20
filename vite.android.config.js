import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url))

// 仅在 APK 构建中为旧内核补上颜色与选择器的降级声明。原始声明仍由支持的内核优先采用。
function androidCss() {
  return {
    postcssPlugin: 'dsakiko-android',
    OnceExit(root) {
      root.walkRules((rule) => {
        if (rule.selector.includes(':popover-open'))
          rule.selector = rule.selector.replaceAll(
            ':popover-open',
            ':is(:popover-open,.\\:popover-open)'
          )
        if (rule.selector !== ':root') return
        const declarations = [],
          light = []
        rule.walkDecls((decl) => {
          const colors = /^light-dark\(([^,]+),\s*([^)]+)\)$/.exec(decl.value)
          if (!colors) return
          declarations.push(decl.clone({ value: colors[2] }))
          light.push(decl.clone({ value: colors[1] }))
        })
        if (light.length) rule.cloneAfter({ selector: ':root[data-legacy-light]', nodes: light })
        if (declarations.length)
          rule.cloneAfter({ selector: ':root[data-legacy-dark]', nodes: declarations })
      })
      root.walkDecls((decl) => {
        const css = decl.value
          .replaceAll('dvh', 'vh')
          .replace(
            /color-mix\(\s*in srgb,\s*(var\(--[\w-]+\)|#[\da-fA-F]+|[\w]+)\s*(?:\d+%)?\s*,\s*(var\(--[\w-]+\)|#[\da-fA-F]+|[\w]+)\s*(?:\d+%)?\s*\)/g,
            (_, a, b) => (a === 'transparent' ? b : a)
          )
        if (css !== decl.value) decl.cloneBefore({ value: css })
      })
    }
  }
}

export default defineConfig({
  root: path('./src/renderer'),
  resolve: { alias: { '@': path('./src/renderer/src') } },
  define: { __ENABLE_FAKE_DIAGNOSTICS__: 'false' },
  css: { postcss: { plugins: [androidCss()] } },
  plugins: [
    {
      name: 'android-entry',
      transformIndexHtml: {
        order: 'pre',
        handler(html) {
          // CSP 由原生资源处理器统一设置。
          return html
            .replace(/<meta\s+http-equiv="Content-Security-Policy"[^>]*>/, '')
            .replace('/src/main.jsx', '/src/android/entry.jsx')
        }
      }
    },
    react(),
    tailwindcss()
  ],
  build: {
    target: 'chrome104',
    cssTarget: 'chrome104',
    outDir: path('./out/android'),
    emptyOutDir: true
  }
})
