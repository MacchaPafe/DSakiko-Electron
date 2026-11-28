import { readdir, stat } from 'node:fs/promises'
import { join, relative, resolve, extname } from 'node:path'
import { parseArgs } from 'node:util'
import { createRequire } from 'node:module'

const distributionBudget = 200 * 1024
const applicationBudget = 256 * 1024
const artifactTypes = new Set(['.dmg', '.zip', '.exe'])
const forbiddenPath =
  /(?:^|\/)(?:fake-protocol-server|fake-scenarios)(?:-[^/]+)?\.js$|^\/?scripts\/manual(?:\/|$)/u
const forbiddenSource =
  /startFakeServer|setPendingFakeScenario|Fake Protocol Server（测试构建专用）|https:\/\/diagnostics\.example\/guide/u

async function* files(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) yield* files(path)
    if (entry.isFile()) yield path
  }
}

async function artifactSizes(directory) {
  const result = new Map()
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const type = extname(item.name).toLowerCase()
    if (!item.isFile() || !artifactTypes.has(type)) continue
    if (result.has(type)) throw new Error('每个对照目录只允许放同平台和架构的一组安装产物。')
    result.set(type, (await stat(join(directory, item.name))).size)
  }
  return result
}

async function resourceSizes(directory, asar, verify) {
  const result = { 'app.asar': 0, 'app.asar.unpacked': 0, 其他资源: 0 }
  const leaks = []
  for await (const path of files(directory)) {
    const name = relative(directory, path).replaceAll('\\', '/')
    let group = '其他资源'
    if (name === 'app.asar') group = name
    if (name.startsWith('app.asar.unpacked/')) group = 'app.asar.unpacked'
    result[group] += (await stat(path)).size
    if (verify && forbiddenPath.test(name)) leaks.push(name)
  }
  if (!result['app.asar']) throw new Error('资源目录中缺少 app.asar。')
  if (verify) {
    const archive = join(directory, 'app.asar')
    for (const path of asar.listPackage(archive)) {
      const name = path.replace(/^[/\\]+/u, '').replaceAll('\\', '/')
      if (forbiddenPath.test(name)) leaks.push(name)
      if (
        /^out\/(main|renderer)\/.*\.js$/u.test(name) &&
        forbiddenSource.test(asar.extractFile(archive, name).toString('utf8'))
      )
        leaks.push(name + ' 含 Fake 路由、控制台或夹具')
    }
  }
  return { result, leaks }
}

const { values } = parseArgs({
  options: {
    baseline: { type: 'string' },
    candidate: { type: 'string' },
    'baseline-resources': { type: 'string' },
    'candidate-resources': { type: 'string' },
    'unpacked-only': { type: 'boolean' }
  }
})
const required = values['unpacked-only']
  ? ['baseline-resources', 'candidate-resources']
  : ['baseline', 'candidate', 'baseline-resources', 'candidate-resources']
if (!required.every((key) => values[key])) {
  throw new Error('请指定基线与候选的产物目录及资源目录。只比较解包产物时使用 --unpacked-only。')
}
const builderRequire = createRequire(import.meta.resolve('electron-builder'))
const asar = createRequire(builderRequire.resolve('app-builder-lib'))('@electron/asar')
const [baseline, candidate] = await Promise.all([
  resourceSizes(resolve(values['baseline-resources']), asar, false),
  resourceSizes(resolve(values['candidate-resources']), asar, true)
])
const rows = Object.entries(candidate.result).map(([name, bytes]) => ({
  name,
  baseline: baseline.result[name],
  candidate: bytes,
  delta: bytes - baseline.result[name]
}))
const applicationDelta = rows.reduce((sum, item) => sum + item.delta, 0)
let passed = applicationDelta <= applicationBudget && candidate.leaks.length === 0
if (!values['unpacked-only']) {
  const [oldSizes, newSizes] = await Promise.all([
    artifactSizes(values.baseline),
    artifactSizes(values.candidate)
  ])
  const completePair = (sizes) =>
    (sizes.size === 1 && sizes.has('.exe')) ||
    (sizes.size === 2 && sizes.has('.dmg') && sizes.has('.zip'))
  if (
    !completePair(oldSizes) ||
    !completePair(newSizes) ||
    [...oldSizes.keys()].some((type) => !newSizes.has(type))
  ) {
    throw new Error('macOS 对照各需要 DMG 和 ZIP，Windows 对照各需要 NSIS EXE。')
  }
  for (const [name, bytes] of newSizes) {
    const previous = oldSizes.get(name)
    const delta = bytes - previous
    rows.push({ name, baseline: previous, candidate: bytes, delta })
    passed &&= delta <= distributionBudget
  }
}
console.table(rows)
console.log(
  JSON.stringify(
    {
      passed,
      applicationDelta,
      applicationBudget,
      distributionBudget,
      leakedFiles: candidate.leaks
    },
    null,
    2
  )
)
if (!passed) process.exitCode = 1
