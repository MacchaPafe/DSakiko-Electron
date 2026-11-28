import { defineConfig } from 'vitest/config'

export default defineConfig({
  define: {
    __ENABLE_FAKE_DIAGNOSTICS__: JSON.stringify(process.env.DSAKIKO_ENABLE_FAKE_DIAGNOSTICS !== '0')
  },
  test: {
    environment: 'node',
    // Windows 并行解包、启动 Python 和清理临时目录时可能超过默认时限。
    ...(process.platform === 'win32' ? { testTimeout: 30000, hookTimeout: 30000 } : {}),
    include: [
      'src/**/*.test.{js,jsx}',
      'tests/integration/**/*.test.js',
      'tests/core/**/*.test.js'
    ],
    passWithNoTests: true
  }
})
