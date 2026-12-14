import { defineConfig } from 'vitest/config'
import suite from './vitest.e2e.config.js'

// 只有显式选择这两组原生验收时才把测试窗口放到桌面上。
export default defineConfig({
  ...suite,
  test: {
    ...suite.test,
    include: ['tests/e2e/host.test.js', 'tests/e2e/welcome.test.js'],
    env: { DSAKIKO_E2E_VISIBLE: '1' }
  }
})
