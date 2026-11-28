import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'

const require = createRequire(import.meta.url)
const bridge = resolve(dirname(require.resolve('electron-sparkle-updater')), '..')
const executable = 'bin/electron-sparkle-updater.js'
const version = require('electron/package.json').version
const args = ['rebuild', '--arch', 'arm64', '--electron-version', version]

// 上游 gyp 的编译参数没有保护路径中的空格。临时目录只暂存桥接依赖，不复制应用资源。
if (bridge.includes(' ')) {
  const stage = mkdtempSync('/private/tmp/dsakiko-sparkle-build-')
  try {
    const modules = join(stage, 'node_modules')
    const stageBridge = join(modules, 'electron-sparkle-updater')
    mkdirSync(modules)
    execFileSync('cp', ['-cR', bridge, stageBridge])
    const addonApi = dirname(require.resolve('node-addon-api/package.json', { paths: [bridge] }))
    execFileSync('cp', ['-cR', addonApi, join(modules, 'node-addon-api')])
    execFileSync(process.execPath, [join(stageBridge, executable), ...args], {
      cwd: stage,
      env: { ...process.env, NODE_PATH: resolve('node_modules') },
      stdio: 'inherit'
    })
    execFileSync('bash', [join(bridge, 'native/scripts/fetch-sparkle.sh')], { stdio: 'inherit' })
    const output = 'native/build/Release'
    mkdirSync(join(bridge, output), { recursive: true })
    copyFileSync(
      join(stageBridge, output, 'sparkle_bridge.node'),
      join(bridge, output, 'sparkle_bridge.node')
    )
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
} else {
  execFileSync(process.execPath, [join(bridge, executable), ...args], { stdio: 'inherit' })
}
