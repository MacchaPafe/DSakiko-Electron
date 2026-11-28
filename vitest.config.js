import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    // Windows CI 并行解包内置资源、启动 Python 和清理临时目录时可能超过默认时限。
    ...(process.platform === 'win32' && process.env.CI
      ? { testTimeout: 30000, hookTimeout: 30000 }
      : {}),
    include: [
      'src/**/*.test.{js,jsx}',
      'tests/integration/**/*.test.js',
      'tests/core/**/*.test.js'
    ],
    passWithNoTests: true
  }
})
