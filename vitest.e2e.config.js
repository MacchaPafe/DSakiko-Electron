import { defineConfig } from 'vitest/config'

export default defineConfig({
  define: {
    __ENABLE_FAKE_DIAGNOSTICS__: 'false'
  },
  test: {
    environment: 'node',
    include: ['tests/e2e/**/*.test.js'],
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 30000
  }
})
