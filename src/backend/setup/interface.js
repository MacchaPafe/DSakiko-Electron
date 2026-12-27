import { loggedOperation } from '../core/operation-log.js'
import path from 'node:path'
import { installProgress } from './install-progress.js'
import { mkdir, realpath, link, rm, readdir, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import {
  readJson,
  writeJson,
  uuid,
  safeId,
  requireValue,
  fingerprint,
  problem,
  SnapshotBus,
  SerialQueue,
  copy
} from '../core/support.js'
import { DownloadJobFeed } from '../core/download-job-feed.js'
import { createLegacySource } from './legacy-source.js'
import { extractAssetReferences } from '../resources/references.js'
import { processUsesResources } from '../resources/process.js'
import { diskFiles, reclaimableFileBytes, resourceUsage } from '../storage/disk-usage.js'
import {
  architectureOptions,
  gsvComponentId,
  installationView,
  inspectSovits
} from './gsv-components.js'
import { voiceDependencies, availableWeights } from './voice-models.js'
import { previewVersionRemoval, uninstallVersion } from './version-removal.js'
import { turboAvailable } from '../../shared/turbo-voice.js'
import {
  hasTurboForm,
  matchesTurboPackage,
  recommendsTurbo,
  turboOption,
  matchesChoice
} from './turbo-recommendation.js'
import { selectVoice } from '../speech/voice-selection.js'
import { SetupCatalog, setupGroups } from './catalog.js'
import { scanLegacyDirectory, validateLegacySource } from './legacy.js'
import { checkSpace, copyNew, sourcePath, stamp, walk } from './files.js'
import { downloadFile, voiceDownloadSource } from './download.js'
import { configuredVoice, clearReplyVoice, replyVoicePreference } from '../../shared/reply-voice.js'
import { voiceBaseline, voiceChanges, applyVoiceChanges } from './voice-update.js'
import { VoiceReuse, voiceDefinition } from './voice-reuse.js'
import { collectDownloadCache, unusedDownloadFiles } from './cache.js'
import { extractArchive, prepareRuntime } from './installers.js'
import { matchBangDreamCharacters } from '../characters/bang-dream.js'
import { legacyOutfitsToMerge, mergeLegacyOutfits } from '../characters/legacy-outfits.js'
import {
  bindGsv,
  characterDefinition,
  importConnections,
  legacyConnections,
  selectedLegacyConnection
} from './bindings.js'
import { selectGptSovitsFiles } from '../../shared/contracts/speech-resources.js'
import { pythonChatId } from '../storage/python-import-interface.js'

import { componentContentId, configureVoices, selectedVoiceFiles } from './voice-plan.js'
import { pruneVoice } from './voice-reuse.js'

const legacyGroups = ['characters', 'chats', 'connections', 'gsv']

async function directoryBytes(directory) {
  let bytes = 0
  const entries = await readdir(directory, { withFileTypes: true })
  for (const entry of entries) {
    const location = path.join(directory, entry.name)
    if (entry.isDirectory()) bytes += await directoryBytes(location)
    else if (entry.isFile()) bytes += (await stat(location)).size
  }
  return bytes
}

function downloadFiles(components) {
  return [
    ...new Map(
      components.flatMap((component) => component.files.map((file) => [file.sha256, file]))
    ).values()
  ]
}

function downloadPlanBytes(components) {
  const logical = components
    .flatMap((component) => component.files)
    .reduce((sum, file) => sum + (file.expandedBytes ?? file.sizeBytes), 0)
  const added = components.reduce((sum, component) => sum + (component.installBytes ?? 0), logical)
  const download = downloadFiles(components).reduce((sum, file) => sum + file.sizeBytes, 0)
  return { logical, added, download, cache: download }
}

function canUseCpu(job) {
  return Boolean(
    job.status === 'failed' &&
    job.cpuFallback &&
    job.progress?.component === 'gsv.runtime' &&
    !job.prepared?.['gsv.runtime'] &&
    !job.completed.includes('gsv.runtime')
  )
}

function legacySummary(scan, builtinConnection) {
  const { definitions, pending, useBuiltin } = legacyConnections(scan.config)
  const connectionCount = new Set(definitions.map(({ definition }) => definition.id)).size
  return {
    characters: scan.roles.length + (scan.personas?.length ?? 0),
    chats: scan.chats.length,
    connections: connectionCount + Number(useBuiltin && !!builtinConnection),
    pendingConnections: pending.length + Number(useBuiltin && !builtinConnection),
    gsv: Object.values(scan.gsv).filter(Boolean).length
  }
}

// 待配置连接也能保留原始配置，不能因为当前无法启用而禁用整类导入。
function legacyCategoryAvailable(summary, key) {
  return summary[key] > 0 || (key === 'connections' && summary.pendingConnections > 0)
}

function legacyPersonaId(persona) {
  return 'legacy-persona-' + fingerprint(persona.persona_id ?? persona).slice(0, 24)
}

/**
 * @typedef {object} SetupJob
 * @property {string} id 持久身份，计划与任务共用，重试不生成副本。
 * @property {'planned'|'queued'|'running'|'paused'|'failed'|'cancelled'|'succeeded'} status 任务状态。
 * @property {string} phase 当前阶段。
 * @property {Object<string, import('../../shared/contracts/common.js').AssetRef>} refs 已持久准备的文件。
 */

/** 初始化和附加资源的准备边界；来源路径、密钥、安装记录均不进入公开快照。 */
export class ResourceSetup {
  constructor({
    appDataRoot,
    resourceLibraryRoot,
    cacheRoot,
    assets,
    settings,
    characters,
    store,
    catalogDirectory = fileURLToPath(new URL('../../../resources/setup/', import.meta.url)),
    catalog,
    fetch: transport = fetch,
    localSpeechExecutable,
    builtinConnection,
    importChats,
    ...options
  }) {
    Object.assign(this, {
      assets,
      settings,
      characters,
      store,
      transport,
      localSpeechExecutable,
      catalogDirectory,
      builtinConnection,
      importChats
    })
    this.legacyExcludedRoots = [appDataRoot, resourceLibraryRoot, cacheRoot]
    this.directory = path.join(appDataRoot, 'setup')
    this.library = resourceLibraryRoot
    this.cache = path.join(cacheRoot, 'setup')
    this.catalog =
      catalog ??
      new SetupCatalog({
        directory: catalogDirectory,
        fetch: transport,
        ...options
      })
    this.voiceReuse = new VoiceReuse(assets, transport)
    this.directorySizes = new Map()
    this.bus = new SnapshotBus()
    this.downloadJobs = new DownloadJobFeed()
    this.queue = new SerialQueue()
    this.sources = new Map()
    this.legacyChatConnections = new Map()
    this.running = new Map()
    this.closed = false
    this.readOnboardingContext = async () => ({ initialized: true, candidates: [] })
    assets.registerOwnerReader('setup', async (id) => (await this.readJob(id))?.refs ?? {})
    assets.registerOwnerReader(
      'installation',
      async (id) => (await this.installations())[id] ?? null
    )
  }

  jobFile(id) {
    return path.join(this.directory, 'jobs', safeId(id) + '.json')
  }
  readJob(id) {
    return readJson(this.jobFile(id))
  }
  installations() {
    return readJson(path.join(this.directory, 'installations.json'), {})
  }

  /** 在资源恢复前登记 owner，在资源恢复后将中断任务置为可继续。 */
  async initialize() {
    await mkdir(path.join(this.directory, 'jobs'), { recursive: true })
    for (const name of await readdir(path.join(this.directory, 'jobs'))) {
      if (!/^[a-zA-Z0-9-]+\.json$/.test(name)) continue
      const job = await readJson(path.join(this.directory, 'jobs', name))
      this.rememberLegacyChatConnections(job)
      if (job.status === 'succeeded' && Object.keys(job.refs ?? {}).length)
        await this.releaseCompleted(job).catch((error) => this.assets.reportMaintenance(error))
      if (job.status === 'running') {
        if (job.kind === 'download') job.resumeOnLaunch = true
        job.status = 'paused'
        job.phase = 'interrupted'
        const item = job.items?.[job.currentItem]
        if (item?.status === 'committing') item.status = 'paused'
        await this.save(job)
      }
      if (job.phase === 'planning' || (job.status === 'planned' && job.expiresAt < Date.now()))
        await this.cancel(job)
      // 安装提交成功但任务检查点尚未写入时，依靠安装来源补齐就绪里程碑。
      if (job.kind === 'download' && job.startedAt && job.status !== 'cancelled')
        await this.enablePreparedVoices(job)
      if (job.kind === 'download') this.publishDownloadJob(this.snapshot(job))
    }
    await this.enableImportedVoices()
    await this.maintainRuntimes()
    await this.cleanDownloadCache()
  }

  rememberLegacyChatConnections(job) {
    if (job.kind !== 'legacy' || !job.options?.include?.chats || !job.scan?.identity) return
    const connection = selectedLegacyConnection(job.scan.config)
    for (const result of job.results ?? []) {
      if (result.kind !== 'chat' || result.status !== 'imported') continue
      const key = JSON.stringify([job.scan.identity, result.id])
      if (!this.legacyChatConnections.has(key)) this.legacyChatConnections.set(key, connection)
      else if (this.legacyChatConnections.get(key)?.id !== connection?.id)
        this.legacyChatConnections.set(key, null)
    }
  }

  async matchLegacyChatConnection(expected) {
    if (!expected) return null
    const modelId = expected.models[0].id
    const saved = (await this.settings.listConnections()).find((item) => item.id === expected.id)
    // 厂商、地址和协议也要匹配，同名模型或已被改成其他端点的连接不能用来补填。
    if (
      !saved ||
      saved.provider !== expected.provider ||
      saved.baseUrl !== expected.baseUrl ||
      saved.protocol !== expected.protocol ||
      !saved.models.some((item) => item.id === modelId)
    )
      return null
    return { connectionId: saved.id, modelId }
  }

  /**
   * @param {string} source 存档记录中的旧版来源。
   * @param {string} chatId 该来源导入任务保存过的正式聊天 ID。
   * @returns {Promise<{connectionId: string, modelId: string}|null>} 与导入任务记录和当前目录匹配的模型选择。
   */
  legacyChatModel(source, chatId) {
    return this.matchLegacyChatConnection(
      this.legacyChatConnections.get(JSON.stringify([source, chatId]))
    )
  }

  async legacyExclusions() {
    return Promise.all(
      this.legacyExcludedRoots.map(async (directory) => {
        await mkdir(directory, { recursive: true })
        return realpath(directory)
      })
    )
  }

  async legacySource(scan) {
    return createLegacySource(scan.root, [
      ...(scan.excludedRoots ?? []),
      ...(await this.legacyExclusions())
    ])
  }

  /** 仅可信宿主可调用，HTTP 方法表不暴露该方法。 */
  async grantLegacySource(directory) {
    requireValue(path.isAbsolute(directory))
    const root = await realpath(directory)
    requireValue((await stat(root)).isDirectory(), 'legacy_directory_invalid')
    await createLegacySource(root, await this.legacyExclusions())
    const sourceId = uuid()
    this.sources.set(sourceId, root)
    return { sourceId, name: path.basename(root) }
  }

  /** 只读扫描；完整转换材料写入私有记录，返回可确认摘要。
   * @param {string} sourceId 宿主授权的来源身份。
   * @returns {Promise<object>} 不含密钥和绝对路径的扫描摘要。
   */
  async scanLegacy(sourceId) {
    const root = this.sources.get(sourceId)
    requireValue(root, 'legacy_source_not_authorized', '请通过目录选择器重新选择旧版本文件夹。')
    const scan = await scanLegacyDirectory(
      root,
      await this.legacyExclusions(),
      await readJson(path.join(this.catalogDirectory, 'gsv-files.json'))
    )
    const summary = legacySummary(scan, this.builtinConnection)
    const scanId = uuid()
    await writeJson(path.join(this.directory, 'scans', scanId + '.json'), scan)
    return {
      scanId,
      characters: scan.roles.map((role) => ({
        id: role.id,
        name: role.name,
        models: role.forms.reduce((sum, form) => sum + form.models.length, 0),
        voice: role.forms.some((form) => !!form.voice)
      })),
      chatCount: scan.chats.length,
      hasConnections: summary.connections > 0 || summary.pendingConnections > 0,
      connectionCount: summary.connections,
      pendingConnectionCount: summary.pendingConnections,
      gsvFileCount: summary.gsv,
      personaCount: scan.personas.length,
      availableCategories: Object.fromEntries(
        legacyGroups.map((key) => [key, legacyCategoryAvailable(summary, key)])
      ),
      canImport: legacyGroups.some((key) => legacyCategoryAvailable(summary, key)),
      warnings: scan.warnings,
      logicalBytes: Object.values(scan.files).reduce((sum, file) => sum + file.sizeBytes, 0)
    }
  }

  async componentReady(component, installed) {
    if (component.kind === 'voice') {
      const role = await this.voiceTarget(component.characterId)
      if (role?.forms.length && role.forms.every((form) => form.voice)) {
        const usable = await Promise.all(role.forms.map((form) => this.voiceReady(form.voice)))
        if (usable.every(Boolean)) return true
      }
    }
    return this.installedReady(component, installed)
  }

  /** 校验资源包本身；角色已有有效语音不能替代缓存文件的完整性检查。 */
  async installedReady(component, installed) {
    const item = installed[component.id]
    if (
      !item ||
      item.status !== 'ready' ||
      (component.kind === 'voice' && !item.voiceDefinition) ||
      (component.target && item.target !== component.target)
    )
      return false
    try {
      // 旧版同一记录还持有可选模型。某个声码器离线时，其他架构仍应能使用公共前端。
      const refs =
        component.id === 'gsv.models'
          ? Object.entries(item.refs ?? {})
              .filter(([name]) => gsvComponentId(name) === 'gsv.models')
              .map(([, ref]) => ref)
          : item.refs
      for (const ref of extractAssetReferences(refs ?? {})) await this.assets.localPath(ref)
      for (const file of Object.values(item.runtime ?? {})) await stat(file)
      return true
    } catch {
      return false
    }
  }

  async installedGsvTarget(installed) {
    const runtime = installed['gsv.runtime']
    if (runtime?.runtime && (await this.installedReady({ id: 'gsv.runtime' }, installed)))
      return runtime.target
    return null
  }

  /** 返回三个产品分组及整体可选性，不暴露内部组件开关。
   * @param {{refresh?: boolean, managed?: boolean, accelerator?: 'auto'|'cpu'|'cuda', selection?: import('../../shared/contracts/setup.js').ResourceChoice[]}} options 设置页读取安装版本和使用状态；引导只读可用性与估算。
   * @returns {Promise<object>} 三组资源的可用性、已准备状态和空间提示。
   */
  async getCatalog(options = {}) {
    const context = await this.readOnboardingContext()
    let installed = await this.installations()
    let refreshProblem
    const components = await this.catalog.components({
      ...options,
      installedTarget: await this.installedGsvTarget(installed),
      onRefreshProblem: (problem) => {
        refreshProblem = problem
      }
    })
    if (options.selection !== undefined)
      await this.catalog.select(options.selection, { ...options, refresh: false }, components)
    if (options.managed) {
      await this.reconcileVoicePackages(components, installed)
      installed = await this.installations()
    }
    installed = installationView(installed, components, componentContentId)
    configureVoices(components, installed, options)
    const groups = copy(setupGroups)
    const dependencies = options.managed
      ? await this.describeVoiceDependencies(groups, installed)
      : []
    const gsvRuntime = components.find((item) => item.id === 'gsv.runtime')
    const accelerator = gsvRuntime?.target?.endsWith('-cuda') ? 'cuda' : 'cpu'
    const selectedForEstimate = []
    const reserved = options.managed ? await this.reservedFiles() : new Set()
    let selectionAvailable = true
    for (const group of groups)
      for (const option of group.options) {
        const selected = await this.catalog.select(
          [option.id],
          { ...options, refresh: false },
          components
        )
        const voice = selected.find((component) => component.kind === 'voice')
        const target = voice ? await this.voiceTarget(voice.characterId) : null
        const candidate =
          voice && context.deferred && context.candidates.includes(voice.characterId)
        const missing = []
        for (const component of selected) {
          const ready =
            options.managed && component.kind === 'voice'
              ? (await this.installedReady(component, installed)) &&
                installed[component.id]?.complete !== false
              : await this.componentReady(component, installed)
          if (!ready || (options.managed && this.componentUpdate(component, installed))) {
            if (component.kind === 'gsv' && !this.componentUpdate(component, installed))
              await this.reuseGsv(component, installed[component.id])
            if (options.managed && component.kind === 'voice' && target) {
              const materials = target.forms.map(configuredVoice)
              const reused = await this.voiceReuse.matchingFiles(
                component,
                materials,
                installed[component.id]?.refs
              )
              component.files = component.files.filter((file) => !reused[file.path])
            }
            missing.push(component)
          }
        }
        option.ready = missing.length === 0
        option.available =
          (!voice || !!target || candidate) && missing.every((item) => item.available)
        option.sizeKnown = option.available
        option.unavailableReason =
          missing.find((item) => !item.available)?.unavailableReason ?? null
        if (option.id === 'gsv' || missing.some((item) => item.id === 'gsv.runtime')) {
          option.accelerator = accelerator
          if (this.appleSilicon) option.appleSilicon = true
        }
        // 公共引擎已单列展示，角色行只计自身语音；底部总量仍按完整依赖去重。
        const architecture = architectureOptions.some((item) => item.id === option.id)
        const ownMissing =
          voice || architecture ? missing.filter((item) => item.id === option.id) : missing
        if (architecture) {
          option.requiresSelection = missing.some((item) => item.id !== option.id) ? 'gsv' : null
          if (option.id === 'gsv.v5turbo') {
            const mirror = await this.settings?.get?.('downloads.voice')
            option.sourceLabel = mirror === 'huggingface' ? 'Hugging Face' : 'ModelScope'
          }
        }
        option.downloadBytes = downloadFiles(ownMissing).reduce(
          (sum, file) => sum + file.sizeBytes,
          0
        )
        if (voice) {
          option.characterId = target?.id ?? null
          if (!target && !candidate) option.unavailableReason = '角色不存在，无法安装这份语音。'
          const dependency = missing.find((item) =>
            architectureOptions.some((option) => option.id === item.id)
          )
          option.requiresSelection =
            dependency?.id ?? (missing.some((item) => item.id.startsWith('gsv.')) ? 'gsv' : null)
        }
        if (options.managed) {
          option.additionalBytes = this.additionalBytes(missing, reserved)
          const records = selected.map((item) => installed[item.id]).filter(Boolean)
          const own =
            voice || architecture ? records.filter((item) => item.id === option.id) : records
          option.installedBytes = await this.installedBytes(own)
          option.installed = selected.every((item) => installed[item.id]?.status === 'ready')
          if (voice) option.installed = Boolean(installed[voice.id]?.voiceDefinition)
          if (architecture) option.installed = !!installed[option.id]
          option.version =
            own
              .map((item) => item.version)
              .filter(Boolean)
              .join(' / ') || null
          option.updateAvailable = (voice ? [voice] : selected).some((item) =>
            this.componentUpdate(item, installed)
          )
          if (voice && option.installed && !option.updateAvailable && !ownMissing.length)
            option.ready = true
          if (option.id === 'gsv' || option.id === 'asr')
            option.waiting = Boolean(this.runtimeWaiting?.(option.id))
          if (voice && target) {
            option.forms = await this.voiceOptions(target, installed[voice.id], dependencies)
            option.characterRevision = target.revision
          }
          if (option.id === 'gsv.v5turbo' && options.selection?.includes(option.id))
            option.turboChoices = await this.turboChoices(installed)
          if (
            option.id === 'asr' &&
            this.localRecognition &&
            (await this.getFeatureState()).asrReady
          ) {
            option.installed = true
            option.ready = true
            option.version = '本地开发模型'
            option.updateAvailable = false
            option.downloadBytes = 0
            option.installedBytes = await this.cachedDirectoryBytes(
              'local-asr',
              this.localRecognition
            ).catch(() => 0)
          }
        }
        if (options.selection?.includes(option.id) && !option.ready) {
          selectedForEstimate.push(...missing)
          selectionAvailable &&= option.available
        }
      }
    return {
      groups,
      ...(refreshProblem && { refreshProblem }),
      sharedDownloadBytes: downloadPlanBytes(
        selectedForEstimate.filter((item) => item.id.startsWith('gsv.'))
      ).download,
      selectionDownloadBytes:
        options.selection && selectionAvailable
          ? downloadFiles(selectedForEstimate).reduce((sum, file) => sum + file.sizeBytes, 0)
          : null,
      platform: this.catalog.platform,
      arch: this.catalog.arch,
      accelerator,
      runtimePublished: components
        .filter((item) => item.kind === 'runtime')
        .every((item) => item.available)
    }
  }

  /** 只读取已保存的角色权重头，告诉用户哪一行能补齐其自定义或导入语音。 */
  async describeVoiceDependencies(groups, installed) {
    const options = groups.find((group) => group.id === 'speech').options
    const dependencies = await voiceDependencies(this, installed, await this.settings.get())
    for (const option of options) {
      const version = option.id.slice(4)
      const names = (items) => [...new Set(items.map((item) => item.name))]
      const current = names(
        dependencies.filter((d) => d.active && d.current === version && d.ready)
      )
      const need = names(dependencies.filter((d) => d.desired === version || d.current === version))
      const backup = names(dependencies.filter((d) => d.active && d.backup === version))
      if (need.length) option.requiredBy = need
      option.using = current
      option.uncertain = names(dependencies.filter((d) => d.unknown))
      option.backup = backup
    }
    return dependencies
  }

  /** 即使设置中尚有资源登记，磁盘离线时也不能允许开启模型。 */
  async checkTurboMaterials(gpt, audio, sovits) {
    const resources = await this.settings.get('speechStartup.gptSovits.resources')
    const installed = await availableWeights(
      this.assets,
      resources,
      { architecture: 'v5turbo' },
      true
    )
    const readable = async (ref) =>
      ref?.id ? !!(await this.assets.localPath(ref).catch(() => null)) : false
    let architecture = null
    if (await readable(sovits)) {
      const file = await this.assets.localPath(sovits)
      architecture = (await inspectSovits(file).catch(() => null))?.architecture ?? null
    }
    return {
      installed,
      architecture,
      usable: installed && (await readable(gpt)) && (await readable(audio))
    }
  }

  previewVersionRemoval(id) {
    return previewVersionRemoval(this, id)
  }
  uninstallVersion(id, token) {
    return uninstallVersion(this, id, token)
  }

  componentUpdate(component, installed) {
    const record = installed[component.id]
    if (!record || !component.available || record.status !== 'ready') return false
    if (record.target && record.target !== (component.target ?? null)) return false
    return record.contentId
      ? componentContentId(component) !== record.contentId
      : Boolean(
          component.version && record.version !== component.version && record.version !== 'legacy'
        )
  }

  async assetBytes(values) {
    const unique = new Map(extractAssetReferences(values).map((ref) => [ref.id, ref]))
    const sizes = await Promise.all(
      [...unique.values()].map(async (ref) => {
        try {
          return (await this.assets.inspect(ref)).sizeBytes
        } catch {
          return 0
        }
      })
    )
    return sizes.reduce((total, size) => total + size, 0)
  }

  async installedBytes(records) {
    let bytes = await this.assetBytes(records.map((item) => item.refs))
    for (const record of records) {
      if (!record.runtime || !record.directory) continue
      try {
        bytes += await this.cachedDirectoryBytes(record.id, record.directory)
      } catch {
        // 环境目录缺失时不把发布清单的估计值冒充已用空间。
      }
    }
    return bytes
  }

  /** 运行包使用独立目录；根目录时间变化时重新计量已清理的安装材料。 */
  async cachedDirectoryBytes(id, directory) {
    const { mtimeMs } = await stat(directory)
    const cached = this.directorySizes.get(id)
    if (cached?.directory === directory && cached.mtimeMs === mtimeMs) return cached.bytes
    const bytes = await directoryBytes(directory)
    this.directorySizes.set(id, { directory, mtimeMs, bytes })
    return bytes
  }

  /** 只列实际采用过推荐包的本地角色，不能用同名角色或扫描匹配代替用户安装。 */
  async turboChoices(installed) {
    const settings = await this.settings.get()
    const result = []
    for (const record of Object.values(installed)) {
      if (!record.characterId || !recommendsTurbo(record)) continue
      const role = await this.characters.get(record.characterId)
      if (role && hasTurboForm(record, role)) result.push(turboOption(role, record, settings))
    }
    return result
  }

  async voiceOptions(role, record, dependencies) {
    return Promise.all(
      role.forms.map(async (form) => ({
        id: form.id,
        enabled: Boolean(form.voice) && form.replyVoiceEnabled !== false,
        name: form.displayName || role.name,
        losesVoice:
          form.replyVoiceEnabled !== false &&
          !!form.voice &&
          form.voicePackageId === record?.id &&
          !!record &&
          !keepCustomVoice(form, record),
        missingShared:
          configuredVoice(form)?.sharedSovits === 'v5turbo' &&
          dependencies.some((d) => d.id === role.id && d.formId === form.id && !d.ready),
        turboRecommended: matchesTurboPackage(record, role.id, form),
        architecture: record?.voiceDefinition?.architecture,
        packageWeights:
          record?.voiceDefinition?.forms?.[form.id]?.sovitsWeights?.id ??
          record?.voiceDefinition?.forms?.default?.sovitsWeights?.id,
        sample:
          record?.voiceDefinition?.samples?.[form.id] ?? record?.voiceDefinition?.samples?.default,
        materialBytes: await this.assetBytes(configuredVoice(form))
      }))
    )
  }

  /** 先比较本地权重，再按需读取小型发布定义。完全匹配的形态直接登记原有文件。 */
  async reconcileVoicePackages(components, installed) {
    await this.queue.run('voice-changes', async () => {
      for (const component of components.filter((item) => item.kind === 'voice')) {
        if (installed[component.id] || (await this.installations())[component.id]) continue
        const role = await this.voiceTarget(component.characterId)
        if (!role?.forms.some((form) => form.voice)) continue
        try {
          const forms = {}
          const refs = {}
          let metadata
          let definition
          for (const form of role.forms) {
            if (!form.voice) continue
            const matched = await this.voiceReuse.matchingFiles(component, form.voice)
            if (Object.keys(matched).length < 3) continue
            metadata ??= await this.voiceReuse.definition(component)
            if (!metadata) break
            definition = voiceDefinition(component, matched, metadata)
            const expected = definition.forms[form.id] ?? definition.forms.default
            if (!expected || fingerprint(expected) !== fingerprint(form.voice)) continue
            Object.assign(refs, matched)
            forms[form.id] = expected
            form.voicePackageId = component.id
            form.voiceBaseline = voiceBaseline(expected)
          }
          if (!Object.keys(forms).length) continue
          await this.characters.save(role)
          await this.activate({
            id: component.id,
            status: 'ready',
            version: component.version,
            contentId: componentContentId(component),
            target: null,
            refs,
            characterId: role.id,
            complete: Object.keys(forms).length === role.forms.length,
            voiceDefinition: { ...definition, forms }
          })
        } catch (error) {
          this.assets.reportMaintenance(error)
        }
      }
    })
  }

  async reuseVoicePackage(component, previous, job) {
    const role = await this.characters.get(component.targetCharacterId)
    const voices = (role?.forms ?? []).map(configuredVoice)
    component.reused = await this.voiceReuse.matchingFiles(component, voices, previous?.refs)
    component.files = component.files.filter((file) => !component.reused[file.path])
    const entries = Object.entries(component.reused)
    if (!entries.length) return
    await this.assets.addReferences(
      'setup:' + job.id,
      entries.map(([, ref]) => ref)
    )
    for (const [name, ref] of entries) job.refs[component.id + ':' + name] = ref
  }

  /** 读取本地语音包，或用发布清单预览待下载文件。相同内容优先使用当前资源引用。 */
  async reviewVoiceUpdate(id, formId = null, installedOnly = false) {
    const { role, record } = await this.managedVoice(id)
    const fileNames = new Map()
    let incoming = record?.voiceDefinition
    let version = record?.version
    let contentId = record?.contentId
    let download = false
    if (!installedOnly || record?.partial) {
      const components = await this.catalog.select([id], {})
      const component = components.find((item) => item.id === id)
      requireValue(component, 'resource_not_published', '找不到推荐语音包。')
      contentId = componentContentId(component)
      if (
        !incoming ||
        record?.partial ||
        record.contentId !== contentId ||
        record.complete === false ||
        !(await this.installedReady(component, { [id]: record }))
      ) {
        const matched = await this.voiceReuse.matchingFiles(
          component,
          role.forms.map(configuredVoice),
          record?.refs
        )
        const refs = Object.fromEntries(
          component.files.map((file) => [
            file.path,
            matched[file.path] ?? { id: 'download-' + file.sha256 }
          ])
        )
        for (const [name, asset] of Object.entries(refs))
          fileNames.set(asset.id, path.posix.basename(name))
        incoming = voiceDefinition(
          component,
          refs,
          (record?.contentId === contentId && record.packageMetadata) ||
            (await this.voiceReuse.definition(component, record))
        )
        version = component.version
        download = true
      }
    }
    requireValue(incoming, 'resource_not_installed', '尚未安装推荐语音包。')
    const assets = (await this.assets.state()).assets
    const assetName = (asset) => fileNames.get(asset.id) ?? assets[asset.id]?.name ?? '文件不可用'
    const forms = []
    for (const form of role.forms) {
      if (formId && form.id !== formId) continue
      const next = incoming.forms[form.id] ?? incoming.forms.default
      if (!next) continue
      const previous =
        record?.voiceDefinition?.forms[form.id] ?? record?.voiceDefinition?.forms.default
      const baseline =
        form.voiceBaseline ?? (form.voicePackageId === id ? voiceBaseline(previous) : {})
      forms.push({
        mode: form.voiceMode,
        id: form.id,
        name: form.displayName || role.name,
        changes: voiceChanges(form, next, baseline, assetName)
      })
    }
    requireValue(forms.length, 'form_missing', '语音包中没有这个人格。')
    const preview = { id, contentId, voiceDefinition: incoming }
    const review = {
      id,
      characterId: role.id,
      contentId,
      version,
      download,
      forms,
      architecture: incoming.architecture
    }
    if (recommendsTurbo(preview)) {
      const settings = await this.settings.get()
      const option = turboOption(role, preview, settings)
      const hasOriginal = role.forms.some(
        (f) => (!formId || f.id === formId) && configuredVoice(f)?.sovitsWeights
      )
      const hasTurbo =
        turboAvailable(settings) &&
        (await availableWeights(
          this.assets,
          settings.speechStartup.gptSovits.resources,
          { architecture: 'v5turbo' },
          true
        ))
      review.model = {
        ...option,
        available: hasTurbo,
        only: incoming.architecture === 'v5turbo',
        recommended:
          incoming.architecture === 'v5turbo' ||
          option.before === 'enabled' ||
          (option.before !== 'disabled' && (hasTurbo || !hasOriginal))
      }
      if (hasTurbo) review.turboOption = option
    }
    return review
  }

  /** 报价和提交共用完整依赖解析。前端只给出选项，不能指定下载路径、文件或来源。 */
  async voiceComponents(selection, components, installed, catalogOptions) {
    const component = components.find((item) => item.id === selection.id && item.kind === 'voice')
    requireValue(component?.available, 'resource_not_published')
    const voice = await selectedVoiceFiles(this, component, selection, installed[component.id])
    const ids = voice.requires
    const result = []
    for (const item of ids.length
      ? await this.catalog.select(ids, catalogOptions, components)
      : []) {
      const updating = this.componentUpdate(item, installed)
      if (!updating && (await this.installedReady(item, installed))) continue
      requireValue(
        item.available,
        'resource_not_published',
        item.unavailableReason ?? '所需资源尚未发布。'
      )
      item.contentId = componentContentId(item)
      if (item.kind === 'gsv' && !updating) await this.reuseGsv(item, installed[item.id])
      result.push(item)
    }
    return [...result, voice]
  }

  /** 同一内容只计一次。等待中的计划保留完整清单，以便前项取消后补齐共享依赖。 */
  async reservedFiles() {
    const reserved = new Set()
    for (const item of await this.listJobs()) {
      if (item.kind !== 'download' || !['running', 'queued'].includes(item.status)) continue
      const job = await this.readJob(item.id)
      for (const file of downloadFiles(job.selected)) reserved.add(file.sha256)
    }
    return reserved
  }
  additionalBytes(items, reserved) {
    return downloadFiles(items).reduce(
      (n, file) => (reserved.has(file.sha256) ? n : n + file.sizeBytes),
      0
    )
  }

  async downloadBreakdown(selected) {
    const reserved = await this.reservedFiles()
    const additional = (items) => this.additionalBytes(items, reserved)
    return {
      additionalBytes: additional(selected),
      sharedBytes: additional(selected.filter((c) => c.id.startsWith('gsv.')))
    }
  }

  async quoteVoiceUpdate(selection, accelerator) {
    const records = await this.installations()
    const options = { accelerator, installedTarget: await this.installedGsvTarget(records) }
    const components = await this.catalog.components(options)
    const installed = installationView(records, components, componentContentId)
    const selected = await this.voiceComponents(selection, components, installed, options)
    const files = downloadFiles(selected)
    const token = fingerprint([selection, files.map((f) => f.sha256), selected.map((c) => c.id)])
    return {
      bytes: downloadPlanBytes(selected).download,
      ...(await this.downloadBreakdown(selected)),
      dependencies: selected.slice(0, -1).map((c) => c.id),
      token
    }
  }

  /** 已在本地的包无需启动下载任务。 */
  async applyVoiceUpdate(selection) {
    return this.queue.run('voice-changes', async () => {
      const { role, record } = await this.managedVoice(selection.id)
      requireValue(
        record && record.contentId === selection.contentId,
        'revision_conflict',
        '语音包版本已变化，请重新查看更新。'
      )
      await this.applyReviewedVoice(role, record, selection)
    })
  }

  async applyReviewedVoice(role, record, selection) {
    requireValue(
      role?.id === selection.characterId &&
        record.id === selection.id &&
        record.contentId === selection.contentId,
      'revision_conflict',
      '角色或语音包已变化，请重新查看更新。'
    )
    const turbo = selection.turboChoice
    if (turbo)
      requireValue(
        recommendsTurbo(record) &&
          matchesChoice(turbo, {
            characterId: role.id,
            packageId: record.id,
            contentId: record.contentId
          }),
        'invalid_voice_selection'
      )
    const prior = (await this.installations())[record.id]
    const previous = prior?.voiceDefinition?.forms
    // 在角色管理里可以只更新一个人格。新旧包可能共用权重，不能据此让未应用的另一个人格也切换。
    const applied = new Set()
    if (prior?.contentId === record.contentId) {
      for (const form of role.forms)
        if (matchesTurboPackage(prior, role.id, form)) applied.add(form.id)
    }
    for (const form of role.forms) {
      const old = previous?.[form.id] ?? previous?.default
      if (!form.voiceBaseline && form.voicePackageId === record.id && old)
        form.voiceBaseline = voiceBaseline(old)
      const choice = selection.forms.find((entry) => entry.id === form.id)
      if (!choice) continue
      const next = record.voiceDefinition.forms[form.id] ?? record.voiceDefinition.forms.default
      requireValue(next, 'form_missing')
      applyVoiceChanges(
        form,
        next,
        choice.items,
        record.id,
        (choice.mode ?? selection.mode) === 'v5turbo'
      )
      applied.add(form.id)
    }
    await this.characters.save(role)
    record.reviewed = true
    record.characterId = role.id
    if (recommendsTurbo(record)) {
      record.appliedFormIds = [...applied]
      record.appliedWeights = Object.fromEntries(
        role.forms
          .filter((form) => applied.has(form.id))
          .map((form) => {
            const voice = configuredVoice(form)
            return [
              form.id,
              { gpt: voice?.gptWeights?.id ?? null, sovits: voice?.sovitsWeights?.id ?? null }
            ]
          })
      )
    }
    await this.activate(record)
    if (turbo) await this.settings.applyTurboChoices([turbo])
  }

  /** 只估算本包独占且无其他硬链接的文件大小。 */
  async previewVoiceRemoval(id) {
    const { bytes } = await this.voiceCleanupPlan(id)
    return { bytes }
  }

  async voiceCleanupPlan(id) {
    const record = (await this.installations())[id]
    const refs = new Map(extractAssetReferences(record).map((ref) => [ref.id, ref]))
    const job = record?.jobId ? await this.readJob(record.jobId) : null
    const retained = new Set(
      extractAssetReferences(
        Object.entries(job?.refs ?? {})
          .filter(([key]) => !key.startsWith(id + ':'))
          .map(([, ref]) => ref)
      ).map((ref) => ref.id)
    )
    const { owners } = await this.assets.state()
    const unused = new Set()
    let bytes = 0
    for (const [assetId, ref] of refs) {
      const stillUsed = Object.entries(owners).some(([owner, ids]) => {
        if (owner === 'installation:' + id) return false
        if (job?.status === 'succeeded' && owner === 'setup:' + job.id && !retained.has(assetId))
          return false
        return ids.includes(assetId)
      })
      if (stillUsed) continue
      try {
        const file = await stat(await this.assets.localPath(ref))
        if (file.nlink === 1) {
          bytes += file.size
          unused.add(assetId)
        }
      } catch {
        // 离线资源没有可确认的释放空间。
      }
    }
    return { bytes, unused, record, job }
  }

  /** 清理仅释放包独占的文件。保留应用来源、各人格的更新基线和自动模型选择。 */
  async cleanVoice(id) {
    return this.queue.run('admission', () =>
      this.queue.run('voice-changes', async () => {
        const { unused, record, job } = await this.voiceCleanupPlan(id)
        requireValue(record?.voiceDefinition, 'resource_not_installed')
        if (!unused.size) return
        const resources = extractAssetReferences(record).filter((ref) => unused.has(ref.id))
        if (
          !record.packageMetadata &&
          Object.keys(record.refs).some((name) => name.endsWith('/voice.json'))
        ) {
          const components = await this.catalog.components()
          const component = components.find((c) => c.id === id)
          if (component && componentContentId(component) === record.contentId)
            record.packageMetadata = await this.voiceReuse
              .localDefinition(component, record)
              .catch(() => null)
        }
        for (const [name, ref] of Object.entries(record.refs))
          if (unused.has(ref.id)) delete record.refs[name]
        for (const form of Object.values(record.voiceDefinition.forms)) pruneVoice(form, unused)
        record.partial = true
        record.reviewed = true
        await this.activate(record)
        if (job?.status === 'succeeded') {
          job.refs = Object.fromEntries(
            Object.entries(job.refs).filter(
              ([key, ref]) => !key.startsWith(id + ':') || !unused.has(ref.id)
            )
          )
          await this.assets.commitReferences('setup:' + job.id, job.refs, () => this.save(job))
        }
        return this.assets.collectUnused({ resources })
      })
    )
  }

  /** 仅释放安装包持有的引用，运行轮次和其他语音仍可持有相同素材。 */
  async removeVoice(id, characterRevision) {
    return this.queue.run('voice-changes', async () => {
      const record = (await this.installations())[id]
      requireValue(record?.voiceDefinition, 'resource_not_installed')
      if (characterRevision !== undefined) {
        const { role } = await this.managedVoice(id)
        requireValue(
          role.revision === characterRevision,
          'revision_conflict',
          '角色语音已变化，请刷新后重试。'
        )
        for (const form of role.forms) {
          if (form.voicePackageId !== id) continue
          if (keepCustomVoice(form, record)) {
            delete form.voicePackageId
            delete form.voiceBaseline
          } else {
            const disabled = replyVoicePreference(form) === false
            clearReplyVoice(form)
            if (!disabled) {
              delete form.replyVoiceEnabled
              delete form.voiceExplicit
            }
          }
        }
        await this.characters.save(role)
      }
      await this.queue.run('installations', async () => {
        const installed = await this.installations()
        requireValue(installed[id]?.contentId === record.contentId, 'revision_conflict')
        delete installed[id]
        await this.assets.commitReferences('installation:' + id, null, () =>
          writeJson(path.join(this.directory, 'installations.json'), installed)
        )
      })
      const resources = extractAssetReferences(record)
      if (record.jobId) {
        const job = await this.readJob(record.jobId)
        if (job?.status === 'succeeded') {
          job.refs = Object.fromEntries(
            Object.entries(job.refs).filter(([key]) => !key.startsWith(id + ':'))
          )
          await this.save(job)
          await this.assets.replaceReferences('setup:' + job.id, extractAssetReferences(job.refs))
        }
      }
      if (resources.length) await this.assets.collectUnused({ resources })
    })
  }

  /** 核对语音功能的运行包、基础模型及仍可恢复的安装任务。 */
  async voiceRemovalPlan(kind) {
    requireValue(['gsv', 'asr'].includes(kind))
    const installed = await this.installations()
    const ids = [kind + '.runtime', kind + '.models']
    if (kind === 'gsv') ids.push(...architectureOptions.map((item) => item.id))
    const records = ids.map((id) => installed[id]).filter(Boolean)
    const refs = extractAssetReferences(records.map(({ refs }) => refs))
    const jobs = []
    const releasing = new Set(ids.map((id) => 'installation:' + id))
    if (kind === 'gsv') releasing.add('settings:global')
    let taskId = null
    for (const snapshot of await this.listJobs()) {
      const active = this.running.has(snapshot.id)
      if (
        !active &&
        !['queued', 'paused', 'failed'].includes(snapshot.status) &&
        !records.some((record) => record.jobId === snapshot.id)
      )
        continue
      const job = await this.readJob(snapshot.id)
      if (job?.kind !== 'download') continue
      if (
        (active || ['queued', 'paused', 'failed'].includes(job.status)) &&
        job.selected?.some((item) => ids.includes(item.id))
      )
        taskId ??= job.id
      if (job.status !== 'succeeded' || !records.some((item) => item.jobId === job.id)) continue
      const retained = Object.fromEntries(
        Object.entries(job.refs).filter(([name]) => !ids.some((id) => name.startsWith(id + ':')))
      )
      jobs.push({ job, retained })
      releasing.add('setup:' + job.id)
    }
    const runtime = records.find((item) => item.id.endsWith('.runtime'))
    const retired = await readJson(path.join(this.directory, 'retired-runtimes.json'), [])
    const pending = retired.filter((directory) => this.runtimeRelative(directory, kind))
    const directories = [...new Set([runtime?.directory, ...pending].filter(Boolean))]
    for (const directory of directories)
      requireValue(this.runtimeRelative(directory, kind), 'runtime_directory_mismatch')
    return { ids, records, refs, jobs, releasing, directories, taskId }
  }

  runtimeRelative(directory, kind) {
    const relative = path.relative(this.library, directory).split(path.sep).join('/')
    return /^runtimes\/[a-f0-9-]{36}\/(asr|gsv)\.runtime$/.test(relative) &&
      relative.endsWith('/' + kind + '.runtime')
      ? relative
      : null
  }

  /** @param {'gsv' | 'asr'} kind 语音功能。 @returns {Promise<object>} 卸载预览。 */
  async previewRuntimeRemoval(kind) {
    const plan = await this.voiceRemovalPlan(kind)
    const index = await this.assets.state()
    if (kind === 'gsv') {
      for (const owner of this.speechStopOwners?.(index) ?? []) plan.releasing.add(owner)
    } else {
      const activeLeases = await readJson(path.join(this.directory, 'runtime-leases.json'), {})
      for (const [owner, lease] of Object.entries(activeLeases))
        if (plan.directories.includes(lease.directory)) plan.releasing.add(owner)
    }
    const retained = new Set(
      extractAssetReferences(plan.jobs.map(({ retained }) => retained)).map(({ id }) => id)
    )
    const removableIds = plan.refs.map(({ id }) => id).filter((id) => !retained.has(id))
    const modelBytes = await resourceUsage(this.assets, index).estimate(
      removableIds,
      plan.releasing
    )
    let sharedBytes = 0
    const countedShared = new Set()
    for (const id of new Set(removableIds)) {
      const owners = Object.entries(index.owners)
        .filter(([, ids]) => ids.includes(id))
        .map(([owner]) => owner)
      if (!index.assets[id] || owners.some((owner) => !plan.releasing.has(owner))) continue
      const target = await this.assets.collector.paths(index, id).catch(() => null)
      if (!target) continue
      for await (const { info } of diskFiles(target.source)) {
        if (info.nlink <= 1) continue
        const identity = info.ino && info.dev + ':' + info.ino
        if (identity && countedShared.has(identity)) continue
        if (identity) countedShared.add(identity)
        sharedBytes += info.size
      }
    }
    let runtimeBytes = 0
    for (const directory of plan.directories) {
      const location = await sourcePath(this.library, this.runtimeRelative(directory, kind)).catch(
        () => null
      )
      if (location) runtimeBytes += await reclaimableFileBytes(location)
    }
    return {
      installed: plan.records.length > 0,
      pending: plan.directories.length > 0,
      modelBytes,
      runtimeBytes,
      sharedBytes,
      taskId: plan.taskId
    }
  }

  /** 卸载只撤销对应安装所持有的引用，其余角色、聊天和自有模型仍由原持有者保护。 */
  async uninstallRuntime(kind) {
    return this.queue.run('admission', async () => {
      const plan = await this.voiceRemovalPlan(kind)
      requireValue(!plan.taskId, 'setup_busy', '请先在下载中心取消此组件的安装或更新任务。')
      if (!plan.records.length && !plan.directories.length)
        return { pending: false, collection: null }
      requireValue(this.withIdleRuntime, 'runtime_unavailable', '当前宿主无法停止语音进程。')
      return this.withIdleRuntime(kind, async () => {
        // 进程退出时会释放安装队列中的租约，必须在等待退出后才进入该队列。
        await this.queue.run('installations', async () => {
          const installed = await this.installations()
          for (const record of plan.records)
            requireValue(
              fingerprint(installed[record.id]) === fingerprint(record),
              'revision_conflict'
            )
          if (kind === 'gsv' && plan.refs.length) {
            const settings = await this.settings.get()
            const ids = new Set(plan.refs.map(({ id }) => id))
            const resources = settings.speechStartup.gptSovits.resources
            const remaining = Object.fromEntries(
              Object.entries(resources).map(([section, groups]) => [
                section,
                Object.fromEntries(
                  Object.entries(groups).map(([name, files]) => [
                    name,
                    Object.fromEntries(Object.entries(files).filter(([, ref]) => !ids.has(ref.id)))
                  ])
                )
              ])
            )
            await this.settings.set('speechStartup.gptSovits.resources', remaining, {
              expectedRevision: settings.revision
            })
          }
          for (const { job, retained } of plan.jobs) {
            job.refs = retained
            await this.assets.commitReferences('setup:' + job.id, retained, () => this.save(job))
          }
          const retiredFile = path.join(this.directory, 'retired-runtimes.json')
          const retired = new Set(await readJson(retiredFile, []))
          for (const directory of plan.directories) retired.add(directory)
          await writeJson(retiredFile, [...retired])
          for (const id of plan.ids) delete installed[id]
          let commit = () => writeJson(path.join(this.directory, 'installations.json'), installed)
          for (const record of plan.records) {
            const next = commit
            commit = () => this.assets.commitReferences('installation:' + record.id, null, next)
          }
          await commit()
        })
        await this.maintainRuntimes()
        const retired = await readJson(path.join(this.directory, 'retired-runtimes.json'), [])
        const collection = plan.refs.length
          ? await this.assets.collectUnused({ resources: plan.refs })
          : null
        return {
          pending: plan.directories.some((directory) => retired.includes(directory)),
          collection
        }
      })
    })
  }

  async managedVoice(id) {
    requireValue(
      setupGroups.find((group) => group.id === 'voices').options.some((option) => option.id === id),
      'invalid_resource_selection'
    )
    const record = (await this.installations())[id]
    const role = await this.voiceTarget(id.slice('voice.'.length))
    requireValue(role, 'character_missing')
    return { record, role }
  }

  /** 生成计划时真正保留候选链接，因此确认页空间估计不依赖同盘猜测。
   * @param {import('../../shared/contracts/setup.js').SetupPlanRequest} options 旧版导入范围或产品资源选择。
   * @returns {Promise<import('../../shared/contracts/setup.js').SetupSnapshot>} 可以确认和执行的计划快照。
   */
  async createPlan(options) {
    return this.queue.run('admission', () => this.createPlanUnlocked(options))
  }

  async createPlanUnlocked(options) {
    requireValue(['legacy', 'download'].includes(options?.kind), 'invalid_setup_plan')
    requireValue(!this.closed, 'setup_closed')
    const context = await this.readOnboardingContext()
    if (options.kind === 'download') {
      requireValue(!['returning', 'committing'].includes(context.stage), 'onboarding_busy')
      if (options.preparationId != null)
        requireValue(
          options.preparationId === context.preparationId,
          'setup_preparation_changed',
          '初始化方式已改变，请重新选择资源。'
        )
    }
    if (options.kind === 'download' && options.managed && Array.isArray(options.selection)) {
      for (const item of await this.listJobs()) {
        if (item.kind !== 'download' || !['queued', 'running'].includes(item.status)) continue
        const prior = await this.readJob(item.id)
        if (
          fingerprint(prior.options.selection) === fingerprint(options.selection) &&
          fingerprint(prior.voiceUpdate ?? null) === fingerprint(options.voiceUpdate ?? null) &&
          fingerprint(prior.turboChoices ?? []) === fingerprint(options.turboChoices ?? []) &&
          (!options.accelerator ||
            options.accelerator === item.download.accelerator ||
            !item.download.accelerator)
        )
          return item
      }
    }
    const job = {
      id: uuid(),
      preparationId: options.kind === 'download' && context.deferred ? context.preparationId : null,
      kind: options.kind,
      status: 'planned',
      phase: 'planning',
      createdAt: Date.now(),
      expiresAt: Date.now() + 86400000,
      refs: {},
      completed: [],
      results: [],
      warnings: [],
      progress: null,
      files: {},
      selected: [],
      planBytes: { logical: 0, added: 0, download: 0, cache: 0 },
      options: {}
    }
    await this.save(job)
    try {
      if (options.kind === 'legacy') {
        const scan = await readJson(
          path.join(this.directory, 'scans', safeId(options.scanId) + '.json')
        )
        requireValue(scan, 'legacy_scan_missing')
        await validateLegacySource(scan, await this.legacyExclusions())
        job.scan = scan
        const reused = await readJson(
          path.join(this.directory, 'sources', scan.identity + '.json'),
          {}
        )
        job.warnings = scan.warnings
        const selection = options.include ?? {
          characters: true,
          connections: true,
          chats: true,
          gsv: true
        }
        requireValue(
          Object.keys(selection).every((key) =>
            ['characters', 'connections', 'chats', 'gsv'].includes(key)
          ) && Object.values(selection).every((value) => typeof value === 'boolean')
        )
        const summary = legacySummary(scan, this.builtinConnection)
        requireValue(
          legacyGroups.some((key) => selection[key] && legacyCategoryAvailable(summary, key)),
          'legacy_nothing_to_import',
          '所选类别中没有可导入的资料。'
        )
        job.options.include = selection
        job.items = Object.fromEntries(
          legacyGroups.map((key) => [
            key,
            {
              total: summary[key],
              completed: 0,
              status: selection[key] ? 'waiting' : 'skipped'
            }
          ])
        )
        const keys = new Set()
        if (selection.characters) {
          for (const persona of scan.personas ?? []) if (persona.avatar) keys.add(persona.avatar)
          const existingRoles = await this.characters.list()
          const affiliations = matchBangDreamCharacters(scan.roles, existingRoles)
          const existingIds = new Set(existingRoles.map((role) => role.id))
          for (const role of scan.roles) {
            const existing = existingIds.has(role.id) && (await this.characters.readRaw(role.id))
            if (existing) {
              if ((existing.bangDreamId ?? affiliations.get(role.id)) === role.id) {
                for (const models of legacyOutfitsToMerge(existing, role).values())
                  for (const model of models) keys.add(model.key)
              }
              continue
            }
            for (const form of role.forms) {
              for (const model of form.models) keys.add(model.key)
              // 参考录音也可能在角色目录之外，按形态的引用加入计划。
              if (form.voice) {
                keys.add(form.voice.defaultReference.audio)
                for (const reference of Object.values(form.voice.emotions))
                  keys.add(reference.audio)
              }
            }
            for (const key of Object.values(role.voiceFiles)) if (key) keys.add(key)
            if (role.avatar) keys.add(role.avatar)
          }
        }
        if (selection.gsv) for (const key of Object.values(scan.gsv)) if (key) keys.add(key)
        if (selection.chats) for (const key of Object.values(scan.media)) if (key) keys.add(key)
        for (const key of keys) {
          const file = copy(scan.files[key])
          file.mode = 'copy'
          const previous = reused[key]
          if (previous?.fingerprint === fingerprint(file.stamp ?? file.stamps)) {
            try {
              await this.assets.localPath(previous.ref)
              await this.assets.addReferences('setup:' + job.id, [previous.ref])
              job.refs[key] = previous.ref
              file.mode = 'reuse'
            } catch {
              /* 已删除的资源由本次计划重新准备。 */
            }
          }
          if (file.hardlink && file.mode !== 'reuse') {
            const destination = this.modelDestination(job.id, key, file.name)
            await mkdir(path.dirname(destination), { recursive: true })
            try {
              await link(await (await this.legacySource(scan)).path(file.name), destination)
              file.mode = 'hardlink'
            } catch (error) {
              if (
                !['EXDEV', 'EPERM', 'EACCES', 'ENOTSUP', 'EMLINK', 'ENOSYS', 'EINVAL'].includes(
                  error.code
                )
              )
                throw error
            }
          }
          job.files[key] = file
          job.planBytes.logical += file.sizeBytes
          if (file.mode === 'copy') job.planBytes.added += file.sizeBytes
        }
      } else {
        const records = await this.installations()
        const catalogOptions = {
          accelerator: options.accelerator,
          installedTarget: await this.installedGsvTarget(records)
        }
        const components = await this.catalog.components?.(catalogOptions)
        const installed = installationView(records, components ?? [], componentContentId)
        job.options.selection = copy(options.selection)
        job.options.managed = options.managed === true
        if (options.voiceUpdate) {
          requireValue(job.options.managed && options.selection.includes(options.voiceUpdate.id))
          job.voiceUpdate = copy(options.voiceUpdate)
        }
        if (options.turboChoices?.length) {
          requireValue(
            job.options.managed &&
              options.selection.includes('gsv.v5turbo') &&
              Array.isArray(options.turboChoices),
            'invalid_voice_selection'
          )
          const available = await this.turboChoices(records)
          requireValue(
            options.turboChoices.every((choice) =>
              available.some((item) => matchesChoice(choice, item) && item.before === choice.before)
            ),
            'revision_conflict',
            '角色或语音包已变化，请重新查看更新。'
          )
          job.turboChoices = copy(options.turboChoices)
        }
        job.voicePreferenceRevision = (await this.settings.voicePreference()).revision
        job.voiceTargets = {}
        if (!job.options.managed) configureVoices(components, installed, options)
        const selective = !!job.voiceUpdate?.mode
        if (selective) requireValue(options.selection.length === 1, 'invalid_voice_selection')
        const batch = selective
          ? await this.voiceComponents(job.voiceUpdate, components, installed, catalogOptions)
          : await this.catalog.select(options.selection, catalogOptions, components)
        if (selective && job.voiceUpdate.quote) {
          const { quote, ...selection } = job.voiceUpdate
          requireValue(
            quote ===
              fingerprint([
                selection,
                downloadFiles(batch).map((f) => f.sha256),
                batch.map((c) => c.id)
              ]),
            'revision_conflict',
            '下载内容已变化，请重新核对。'
          )
        }
        for (const component of batch) {
          if (component.kind === 'voice') {
            const target = await this.voiceTarget(component.characterId)
            requireValue(
              target || (context.deferred && context.candidates.includes(component.characterId)),
              'character_missing',
              '请先选择初始化方式，再下载角色语音。'
            )
            component.targetCharacterId = target?.id ?? component.characterId
            job.voiceTargets[component.id] = component.targetCharacterId
          }
          if (selective) {
            const entries = Object.entries(component.reused ?? {})
            if (entries.length)
              await this.assets.addReferences(
                'setup:' + job.id,
                entries.map(([, ref]) => ref)
              )
            for (const [name, ref] of entries) job.refs[component.id + ':' + name] = ref
            job.selected.push(component)
            continue
          }
          const ready =
            job.options.managed && component.kind === 'voice'
              ? (await this.installedReady(component, installed)) &&
                installed[component.id]?.complete !== false
              : await this.componentReady(component, installed)
          const updating = job.options.managed && this.componentUpdate(component, installed)
          if (ready && !updating) continue
          requireValue(
            component.available,
            'runtime_not_published',
            component.unavailableReason ?? '所需资源尚未发布。'
          )
          component.contentId ??= componentContentId(component)
          if (job.voiceUpdate?.id === component.id)
            requireValue(
              job.voiceUpdate.characterId === component.targetCharacterId &&
                job.voiceUpdate.contentId === component.contentId,
              'revision_conflict',
              '角色或语音包已变化，请重新查看更新。'
            )
          if (component.kind === 'voice' && job.options.managed)
            await this.reuseVoicePackage(component, installed[component.id], job)
          if (component.kind === 'gsv' && !updating)
            await this.reuseGsv(component, installed[component.id], job)
          job.selected.push(component)
        }
        if (job.selected.some((item) => item.target === 'win32-x64-cuda')) {
          const components = await this.catalog.select(['gsv'], { accelerator: 'cpu' })
          const cpu = components.find((item) => item.id === 'gsv.runtime')
          // 固定回退时的发布记录，重启或目录离线后也可继续原任务。
          if (cpu?.available) job.cpuFallback = { ...cpu, contentId: componentContentId(cpu) }
        }
        job.planBytes = downloadPlanBytes(job.selected)
      }
      job.volumes = await this.space(job)
      job.phase = 'planned'
      await this.save(job)
      return this.snapshot(job)
    } catch (error) {
      await this.assets.releaseWhenPossible('setup:' + job.id)
      await rm(path.join(this.library, 'models', 'setup', job.id), { recursive: true, force: true })
      await rm(this.jobFile(job.id), { force: true })
      throw error
    }
  }

  modelDestination(id, key, name) {
    return path.join(
      this.library,
      'models',
      'setup',
      safeId(id),
      name ? 'legacy/' + name : safeId(key)
    )
  }
  async space(job) {
    // 应用数据与资源库可能跨卷；应用资料按实际用途归属计入，解包和环境均在资源卷。
    const remaining = Object.entries(job.files)
      .filter(([key, file]) => file.mode === 'copy' && !job.refs[key])
      .map(([, file]) => file)
    const application = remaining
      .filter((file) => ['avatar', 'attachment', 'chat-image'].includes(file.purpose))
      .reduce((sum, file) => sum + file.sizeBytes, 0)
    let library = remaining.reduce((sum, file) => sum + file.sizeBytes, 0) - application
    let cache = 0
    const missingDownloads = new Set()
    for (const component of job.selected.filter(
      (item) => !job.completed.includes(item.id) && !job.prepared?.[item.id]
    )) {
      library += component.installBytes ?? 0
      for (const file of component.files) {
        library += file.expandedBytes ?? file.sizeBytes
        if (component.kind === 'voice' && /\.(wav|mp3)$/i.test(file.path)) library += file.sizeBytes
        if (missingDownloads.has(file.sha256)) continue
        const destination = path.join(this.cache, file.sha256)
        const existing = await stat(destination).catch(() => null)
        if (existing?.size === file.sizeBytes) continue
        missingDownloads.add(file.sha256)
        const partial = await stat(destination + '.part').catch(() => null)
        const reusable = partial && partial.size <= file.sizeBytes ? partial.size : 0
        cache += file.sizeBytes - reusable
      }
    }
    return checkSpace([
      { directory: this.library, bytes: Math.max(0, library) },
      { directory: this.directory, bytes: application },
      { directory: this.cache, bytes: cache }
    ])
  }
  snapshot(job) {
    const downloaded = Object.values(job.downloaded ?? {}).reduce((sum, bytes) => sum + bytes, 0)
    const gsv = job.selected.find((component) => component.id === 'gsv.runtime')
    const rate =
      job.status === 'running' && job.phase === 'downloading' ? (job.downloadRate ?? null) : null
    return {
      id: job.id,
      preparationId: job.preparationId ?? null,
      kind: job.kind,
      status: job.status,
      phase: job.phase,
      expiresAt: job.expiresAt,
      completedAt: job.completedAt ?? null,
      progress: job.progress,
      space: job.planBytes,
      volumes: job.volumes,
      transfer: {
        hardlinkFiles: Object.values(job.files).filter((file) => file.mode === 'hardlink').length,
        copyFiles: Object.values(job.files).filter((file) => file.mode === 'copy').length,
        reusedFiles: Object.values(job.files).filter((file) => file.mode === 'reuse').length
      },
      results: job.results,
      items: job.items ?? null,
      download:
        job.kind === 'download'
          ? {
              bytes: downloaded,
              step: job.step ? { ...job.step } : undefined,
              targets: job.options.selection ?? [],
              queuedAt: job.queuedAt,
              source: job.progress?.source ?? null,
              totalBytes: job.planBytes.download,
              ...(gsv && { accelerator: gsv.target?.endsWith('-cuda') ? 'cuda' : 'cpu' }),
              ...(gsv?.target === 'darwin-arm64-cpu' && { appleSilicon: true }),
              cpuFallbackBytes: canUseCpu(job)
                ? downloadPlanBytes([job.cpuFallback]).download
                : null,
              bytesPerSecond: rate,
              remainingSeconds: rate
                ? Math.ceil(Math.max(0, job.planBytes.download - downloaded) / rate)
                : null,
              components: job.selected.map((item) => ({
                id: item.id,
                status: job.completed.includes(item.id)
                  ? 'ready'
                  : job.progress?.component === item.id
                    ? job.status === 'running'
                      ? job.phase
                      : job.status
                    : 'waiting',
                problem:
                  job.progress?.component === item.id && job.status === 'failed'
                    ? job.problem
                    : null
              }))
            }
          : null,
      warnings: job.warnings,
      problem: job.problem ?? null
    }
  }
  async save(job) {
    await writeJson(this.jobFile(job.id), job)
    this.publishJob(job)
  }

  publishJob(job) {
    const snapshot = this.snapshot(job)
    this.bus.emit(job.id, snapshot)
    if (job.kind === 'download') this.publishDownloadJob(snapshot)
  }

  publishDownloadJob(snapshot) {
    const { id, kind, status, phase, completedAt, expiresAt, download, problem } = snapshot
    this.downloadJobs.publish({
      id,
      kind,
      status,
      phase,
      completedAt,
      expiresAt,
      download,
      problem
    })
  }
  async getJob(id) {
    const job = await this.readJob(id)
    requireValue(job, 'setup_job_missing')
    return this.snapshot(job)
  }
  async listJobs() {
    const result = []
    for (const name of await readdir(path.join(this.directory, 'jobs')))
      if (/^[a-zA-Z0-9-]+\.json$/.test(name))
        result.push(this.snapshot(await readJson(path.join(this.directory, 'jobs', name))))
    return result.sort((a, b) => b.expiresAt - a.expiresAt)
  }

  async observe(id, listener) {
    return this.bus.subscribe(id, listener, await this.getJob(id))
  }

  /** 仅恢复退出时仍在执行或等待的任务，手动暂停的任务不参与。 */
  async restoreDownloads() {
    const context = await this.readOnboardingContext()
    if (!context.initialized) return
    const resume = await this.settings.get('downloads.autoResume')
    for (const item of await this.listJobs()) {
      if (item.kind !== 'download' || !['queued', 'paused'].includes(item.status)) continue
      const job = await this.readJob(item.id)
      if (!job.resumeOnLaunch && item.status !== 'queued') continue
      delete job.resumeOnLaunch
      job.status = resume ? 'queued' : 'paused'
      job.phase = job.status
      job.queuedAt ??= job.startedAt ?? job.createdAt
      await this.save(job)
    }
    await this.drainDownloads()
  }

  async drainDownloads() {
    return this.queue.run('admission', async () => {
      if (this.closed || this.running.size) return
      const waiting = (await this.listJobs())
        .filter((item) => item.status === 'queued')
        .sort((a, b) => a.download.queuedAt - b.download.queuedAt)
      for (const next of waiting) {
        if (this.closed) return
        try {
          await this.startUnlocked(next.id)
          return
        } catch (error) {
          const job = await this.readJob(next.id)
          if (job?.status === 'queued' && !this.closed) {
            job.status = 'failed'
            job.problem = problem(error)
            await this.save(job)
          }
        }
      }
    })
  }

  /** 持久计划身份同时承担重试去重，任务不依附 HTTP 或页面生命周期。
   * @param {string} id 已确认计划的持久身份。
   * @returns {Promise<import('../../shared/contracts/setup.js').SetupSnapshot>} 受理后的快照，任务在后端继续执行。
   */
  async start(id) {
    return this.queue.run('admission', () => this.startUnlocked(id))
  }

  async startUnlocked(id) {
    requireValue(!this.closed, 'setup_closed')
    if (this.running.has(id)) return this.getJob(id)
    const job = await this.readJob(id)
    requireValue(job, 'setup_job_missing')
    if (job.preparationId) {
      const context = await this.readOnboardingContext()
      requireValue(
        context.preparationId === job.preparationId &&
          !['returning', 'committing'].includes(context.stage),
        'setup_preparation_changed',
        '初始化方式已改变，请重新选择资源。'
      )
    }
    if (job.status === 'succeeded') return this.snapshot(job)
    requireValue(
      ['planned', 'queued', 'paused', 'failed'].includes(job.status),
      'setup_job_not_resumable'
    )
    requireValue(job.phase !== 'planning', 'setup_plan_incomplete')
    requireValue(
      job.status !== 'planned' || job.expiresAt > Date.now(),
      'setup_plan_expired',
      '计划已过期，请重新扫描或选择资源。'
    )
    delete job.resumeOnLaunch
    if (this.running.size) {
      requireValue(
        job.kind === 'download' &&
          (await this.readJob([...this.running.keys()][0])).kind === 'download',
        'setup_busy',
        '已有资源准备任务正在执行。'
      )
      job.queuedAt ??= Date.now()
      job.status = 'queued'
      job.phase = 'queued'
      job.problem = null
      await this.save(job)
      return this.snapshot(job)
    }
    try {
      // 保留固定的清单。只有内容完全相同、已就绪的共享资源才能从后续计划中移除。
      if (job.kind === 'download' && job.queuedAt) {
        const installed = await this.installations()
        const keep = []
        for (const part of job.selected) {
          const record = installed[part.id]
          if (
            part.kind !== 'voice' &&
            !job.completed.includes(part.id) &&
            !job.prepared?.[part.id] &&
            record &&
            record.contentId === part.contentId &&
            (await this.installedReady(part, installed))
          )
            continue
          keep.push(part)
        }
        job.selected = keep
        job.planBytes = downloadPlanBytes(keep)
      }
      job.volumes = await this.space(job)
    } catch (error) {
      job.status = 'failed'
      job.problem = problem(error)
      await this.save(job)
      throw error
    }
    if (job.kind === 'download') job.voiceMirror = await this.settings?.get?.('downloads.voice')
    job.status = 'running'
    job.startedAt ??= Date.now()
    job.problem = null
    await this.save(job)
    const controller = new AbortController()
    const active = { controller, action: 'pause', done: null }
    this.running.set(id, active)
    active.done = loggedOperation(
      'backend',
      'setup.execute',
      () => this.execute(job, controller.signal),
      { notify: false }
    )
      .catch(async (error) => {
        job.status = controller.signal.aborted ? 'paused' : 'failed'
        if (this.closed && job.kind === 'download' && !active.manual && controller.signal.aborted)
          job.resumeOnLaunch = true
        job.problem = controller.signal.aborted
          ? null
          : problem(error, { notify: true, operation: 'setup.execute' })
        const item = job.items?.[job.currentItem]
        if (item) {
          item.status = job.status === 'paused' ? 'paused' : item.completed ? 'partial' : 'failed'
          item.problem = job.problem
        }
        await this.save(job)
        if (controller.signal.aborted && active.action === 'cancel') await this.cancel(job)
      })
      .catch((error) => {
        this.bus.emit(job.id, this.snapshot(job))
        this.assets.reportMaintenance(error)
      })
      .finally(() => {
        this.running.delete(id)
        // controlJob 持有 admission 等待 done，不能在此反向等待同一把锁。
        void this.queue.run('admission', () => this.cleanDownloadCache())
        if (!this.closed)
          void this.drainDownloads().catch((error) => this.assets.reportMaintenance(error))
      })
    return this.snapshot(job)
  }

  async controlJob(id, action) {
    requireValue(['pause', 'resume', 'cancel', 'use-cpu'].includes(action))
    if (action === 'resume') return this.start(id)
    if (action === 'use-cpu') {
      await this.queue.run('admission', async () => {
        requireValue(!this.running.size, 'setup_busy', '已有资源准备任务正在执行。')
        const job = await this.readJob(id)
        requireValue(
          job && canUseCpu(job),
          'setup_cpu_fallback_unavailable',
          '这项任务无法改用 CPU。'
        )
        // 失败的 CUDA 目录从未启用，清理后再核对 CPU 安装空间。
        await rm(path.join(this.library, 'runtimes', safeId(id), 'gsv.runtime'), {
          recursive: true,
          force: true
        })
        const gpu = job.selected.find((item) => item.id === 'gsv.runtime')
        for (const file of gpu.files) delete job.downloaded[file.sha256]
        job.selected = job.selected.map((item) => (item === gpu ? job.cpuFallback : item))
        delete job.cpuFallback
        job.planBytes = downloadPlanBytes(job.selected)
        job.status = 'paused'
        job.phase = 'paused'
        job.problem = null
        job.progress = null
        await this.save(job)
      })
      return this.start(id)
    }
    return this.queue.run('admission', async () => {
      const active = this.running.get(id)
      if (active) {
        active.action = action
        active.manual = true
        active.controller.abort()
        await active.done
      } else if (action === 'pause') {
        const job = await this.readJob(id)
        if (job?.status === 'queued') {
          job.status = 'paused'
          job.phase = 'paused'
          await this.save(job)
        }
      } else if (action === 'cancel') {
        const job = await this.readJob(id)
        requireValue(job, 'setup_job_missing')
        await this.cancel(job)
      }
      return this.getJob(id)
    })
  }

  /** 结束引导绑定的导入，先核对真实提交，再释放剩余准备资源。 */
  async skipLegacy(id) {
    return this.queue.run('admission', async () => {
      requireValue(!this.closed, 'setup_closed')
      let job = await this.readJob(id)
      requireValue(job?.kind === 'legacy', 'invalid_onboarding_job')
      requireValue(job.status !== 'running', 'legacy_import_running')
      const active = this.running.get(id)
      if (active) {
        await active.done
        job = await this.readJob(id)
      }
      if (job.keptLegacy !== undefined) return job.keptLegacy
      if (job.status === 'succeeded') return true
      job.keptLegacy = await this.hasLegacyData(job)
      if (job.status === 'cancelled') await this.save(job)
      else await this.cancel(job)
      return job.keptLegacy
    })
  }

  async hasLegacyData(job) {
    const { scan, options, refs } = job
    const selection = options.include
    if (selection.characters) {
      for (const role of scan.roles) {
        const saved = await this.characters.get(role.id)
        if (saved?.extensions?.pythonImport?.source === scan.identity) return true
      }
      for (const persona of scan.personas ?? []) {
        const saved = await this.characters.getPersona(legacyPersonaId(persona))
        if (saved?.extensions?.pythonImport?.source === scan.identity) return true
      }
    }
    if (selection.chats) {
      for (const original of scan.chats) {
        const saved = await this.store.load(pythonChatId(original))
        if (saved.chat?.meta.extensions?.pythonImport?.source === scan.identity) return true
      }
    }
    if (selection.connections) {
      const { definitions, useBuiltin } = legacyConnections(scan.config)
      const ids = new Set(definitions.map(({ definition }) => definition.id))
      if (
        useBuiltin &&
        this.builtinConnection &&
        (job.connectionIds?.includes('builtin-up') || job.hadBuiltinConnection === false)
      )
        ids.add('builtin-up')
      if ((await this.settings.listConnections()).some((item) => ids.has(item.id))) return true
    }
    if (selection.gsv) {
      const record = (await this.installations())['gsv.models']
      if (record?.legacySource === scan.identity && Object.keys(record.refs).length) return true
      const candidates = new Set(Object.values(scan.gsv).map((key) => refs[key]?.id))
      const resources = await this.settings.get('speechStartup.gptSovits.resources')
      if (extractAssetReferences(resources).some((ref) => candidates.has(ref.id))) return true
    }
    // 兼容引入来源标记前，已经写入完成记录的任务。
    for (const item of job.results) {
      if (item.kind === 'character' && (await this.characters.get(item.id))) return true
      if (item.kind === 'chat' && (await this.store.load(item.id)).status === 'loaded') return true
    }
    return false
  }
  async cancel(job) {
    requireValue(job.status !== 'succeeded', 'setup_job_finished')
    if (job.status === 'cancelled') return
    const planning = job.phase === 'planning'
    if (job.kind === 'legacy' && job.status !== 'planned' && job.keptLegacy === undefined)
      job.keptLegacy = await this.hasLegacyData(job)
    job.status = 'cancelled'
    job.phase = 'cancelled'
    for (const item of Object.values(job.items ?? {}))
      if (['waiting', 'committing', 'paused'].includes(item.status))
        item.status = item.completed ? 'partial' : 'skipped'
    for (const [key, file] of Object.entries(job.files))
      if (file.purpose === 'model' && !job.refs[key])
        await rm(this.modelDestination(job.id, key, file.name), { force: true })
    job.refs = {}
    await this.save(job)
    await this.assets.releaseWhenPossible('setup:' + job.id)
    if (planning)
      await rm(path.join(this.library, 'models', 'setup', job.id), { recursive: true, force: true })
    await this.cleanDownloadCache()
  }

  /** @param {SetupJob} job 已确认成功的任务。 @returns {Promise<boolean|undefined>} 回收并写入完成记录时返回 true。 */
  async releaseCompleted(job) {
    if (job.status !== 'succeeded' || !['legacy', 'download'].includes(job.kind)) return
    const refs = extractAssetReferences(job.refs)
    if (!refs.length) return
    const owner = 'setup:' + job.id
    if (job.kind === 'download' && !job.options?.managed) {
      // 早期下载可能没有安装记录。仅在每一项都已由独立安装接管时解绑。
      const state = await this.assets.state()
      const installed = new Set(
        Object.entries(state.owners)
          .filter(([key]) => key.startsWith('installation:'))
          .flatMap(([, ids]) => ids)
      )
      if (!refs.every((ref) => installed.has(ref.id))) return
    }
    // 任务文件和资源索引共用提交日志，中断后从实际落盘的 refs 恢复。
    const completed = { ...job, refs: {} }
    await this.assets.commitReferences(owner, {}, () => writeJson(this.jobFile(job.id), completed))
    job.refs = {}
    // 下载的安装和运行时文件沿用各自的清理策略。旧导入的复制件才在此按引用回收。
    if (job.kind === 'legacy') {
      const result = await this.assets.collectUnused({ resources: refs })
      for (const failure of result.failed)
        this.assets.reportMaintenance({ problem: failure.problem })
    }
    return true
  }

  async execute(job, signal) {
    if (job.kind === 'legacy') {
      await this.importLegacy(job, signal)
      if (job.options.include.characters) await this.enableImportedVoices()
    } else {
      job.downloaded = {}
      for (const file of downloadFiles(job.selected)) {
        const destination = path.join(this.cache, file.sha256)
        const cached = await stat(destination).catch((error) => {
          if (error.code !== 'ENOENT') throw error
          return null
        })
        if (cached?.size === file.sizeBytes) job.downloaded[file.sha256] = file.sizeBytes
        else {
          const partial = await stat(destination + '.part').catch((error) => {
            if (error.code !== 'ENOENT') throw error
            return null
          })
          if (partial?.size <= file.sizeBytes) job.downloaded[file.sha256] = partial.size
        }
      }
      for (const component of job.selected) {
        signal.throwIfAborted()
        if (job.completed.includes(component.id) || job.pendingRuntime?.[component.id]) continue
        if (await this.installComponent(job, component, signal)) {
          job.completed.push(component.id)
          await this.enablePreparedVoices(job)
        }
        await this.save(job)
        await this.cleanRuntimeMaterials(job)
      }
      signal.throwIfAborted()
      job.phase = 'committing'
      job.step = { label: '正在应用设置', start: 99, end: 99, total: 1, completed: 0 }
      await this.save(job)
      if (job.pendingRuntime) await this.commitRuntimeUpdate(job)
      if (await this.canBind(job)) await this.bindInstalledResources()
      await this.enablePreparedVoices(job)
    }
    signal.throwIfAborted()
    job.status = 'succeeded'
    job.completedAt = Date.now()
    delete job.step
    job.phase = 'complete'
    job.progress = null
    // 使用资源交接事务写入的完成记录，避免外部先读到仍持有临时引用的成功任务。
    const committed = await this.releaseCompleted(job).catch((error) => {
      this.assets.reportMaintenance(error)
      return false
    })
    if (committed) this.publishJob(job)
    else await this.save(job)
    if (job.selected?.some((item) => item.id.startsWith('gsv.') || item.kind === 'voice'))
      void this.onSpeechInstalled?.().catch((error) => this.assets.reportMaintenance(error))
  }

  async importFile(job, key, signal) {
    if (job.refs[key]) return job.refs[key]
    const file = job.files[key]
    const source = await (await this.legacySource(job.scan)).path(file.name, Boolean(file.entry))
    let asset
    if (file.purpose === 'model' && !file.entry) {
      const destination = this.modelDestination(job.id, key, file.name)
      if (file.mode === 'hardlink') {
        const held = await stamp(destination)
        requireValue(
          held.ino === file.stamp.ino &&
            held.dev === file.stamp.dev &&
            held.size === file.stamp.size &&
            held.mtime === file.stamp.mtime,
          'legacy_source_changed'
        )
      } else {
        await rm(destination, { force: true })
        await copyNew(source, destination, signal)
      }
      signal.throwIfAborted()
      const name = path
        .relative(path.join(this.library, 'models'), destination)
        .split(path.sep)
        .join('/')
      asset = (await this.assets.registerModelFiles([name], 'setup:' + job.id))[name]
    } else {
      const imported = await this.assets.importAsset(
        file.entry
          ? { kind: 'local-directory', path: source, entry: file.entry }
          : { kind: 'local-file', path: source },
        'setup:' + job.id,
        file.purpose,
        signal
      )
      asset = imported.asset
    }
    if (!file.entry)
      requireValue(
        fingerprint(await stamp(source)) === fingerprint(file.stamp),
        'legacy_source_changed'
      )
    job.refs[key] = asset
    await this.save(job)
    const sourceFile = path.join(this.directory, 'sources', job.scan.identity + '.json')
    const sources = await readJson(sourceFile, {})
    sources[key] = { fingerprint: fingerprint(file.stamp ?? file.stamps), ref: asset }
    await writeJson(sourceFile, sources)
    return asset
  }

  async importLegacy(job, signal) {
    job.phase = 'validating'
    await this.save(job)
    await validateLegacySource(job.scan, await this.legacyExclusions())
    let completed = 0
    for (const key of Object.keys(job.files)) {
      signal.throwIfAborted()
      job.phase = 'importing'
      job.progress = { completed, total: Object.keys(job.files).length }
      await this.importFile(job, key, signal)
      completed += 1
    }
    await validateLegacySource(job.scan, await this.legacyExclusions())
    job.phase = 'committing'
    await this.save(job)
    job.items ??= Object.fromEntries(
      legacyGroups.map((key) => [
        key,
        {
          total: legacySummary(job.scan, this.builtinConnection)[key],
          completed: 0,
          status: job.options.include[key] ? 'waiting' : 'skipped'
        }
      ])
    )
    const mapping = Object.create(null)
    const existingRoles = await this.characters.list()
    const namesInUse = new Set(existingRoles.map((item) => item.name.trim()))
    const affiliations = matchBangDreamCharacters(job.scan.roles, existingRoles)
    if (job.options.include.characters) {
      await this.updateLegacyItem(job, 'characters', 'committing', 0)
      for (const role of job.scan.roles) {
        signal.throwIfAborted()
        const existing = await this.characters.get(role.id)
        if (existing) {
          const affiliation = existing.bangDreamId ?? affiliations.get(role.id)
          if (affiliation === role.id) {
            const changed = existing.bangDreamId === undefined
            existing.bangDreamId ??= affiliation
            const outfitsChanged = await mergeLegacyOutfits(
              existing,
              role,
              job.refs,
              this.assets,
              signal
            )
            if (changed || outfitsChanged) await this.characters.save(existing)
          }
          await this.updateLegacyItem(
            job,
            'characters',
            'committing',
            job.items.characters.completed + 1
          )
          continue
        }
        const original = role.name.trim()
        let name = original
        for (let number = 1; namesInUse.has(name); number += 1) name = `${original}_${number}`
        const definition = characterDefinition(role, job.refs, name, job.scan.identity)
        const affiliation = affiliations.get(role.id)
        if (affiliation) definition.bangDreamId = affiliation
        await this.characters.save(definition)
        namesInUse.add(name)
        job.results.push({ kind: 'character', id: role.id, status: 'imported' })
        await this.updateLegacyItem(
          job,
          'characters',
          'committing',
          job.items.characters.completed + 1
        )
      }
    }
    for (const role of job.scan.roles) mapping[role.name] = role.id
    for (const [name, id] of Object.entries({ 爱音: 'anon', 素世: 'soyo', 祥子: 'sakiko' }))
      mapping[name] ??= (await this.characters.list()).find((role) => role.name === name)?.id ?? id
    if (job.options.include.gsv) {
      await this.updateLegacyItem(job, 'gsv', 'committing', 0)
      const refs = Object.fromEntries(
        Object.entries(job.scan.gsv)
          .filter(([, key]) => job.refs[key])
          .map(([name, key]) => [name, job.refs[key]])
      )
      if (Object.keys(refs).length) {
        await bindGsv(this.settings, refs)
        const resources = await this.settings.get('speechStartup.gptSovits.resources')
        const complete =
          selectGptSovitsFiles(resources, 'v2').missing.length === 0 &&
          Object.keys(refs).some((name) => name.includes('nltk_data/')) &&
          Object.keys(refs).some((name) => name.endsWith('open_jtalk_dic_utf_8-1.11/sys.dic'))
        const record = {
          id: 'gsv.models',
          status: complete ? 'ready' : 'partial',
          legacySource: job.scan.identity,
          version: 'legacy',
          refs,
          directory: path.join(this.library, 'models', 'setup', job.id, 'legacy', 'GPT_SoVITS')
        }
        await this.activate(record)
      }
      const record = (await this.installations())['gsv.models']
      await this.updateLegacyItem(
        job,
        'gsv',
        record?.status === 'partial' && Object.keys(refs).length ? 'partial' : 'ready',
        Object.keys(refs).length
      )
    }
    if (job.options.include.connections && !job.completed.includes('connections')) {
      // 旧版账号注册表是可选来源，损坏时仍可完成迁移并在设置里重试。
      await this.settings.accounts.discover().catch(() => {})
      job.hadBuiltinConnection ??= (await this.settings.listConnections()).some(
        (item) => item.id === 'builtin-up'
      )
      await this.updateLegacyItem(job, 'connections', 'committing', job.connectionIds?.length ?? 0)
      const imported = await importConnections(
        this.settings,
        job.scan.config,
        this.builtinConnection,
        async (id) => {
          job.connectionIds ??= []
          if (!job.connectionIds.includes(id)) {
            job.connectionIds.push(id)
            await this.updateLegacyItem(job, 'connections', 'committing', job.connectionIds.length)
          }
        }
      )
      job.pendingConnections = imported.pending
      if (imported.pending.length)
        job.warnings.push({ code: 'legacy_connections_pending', count: imported.pending.length })
      job.completed.push('connections')
      await this.updateLegacyItem(
        job,
        'connections',
        imported.pending.length ? 'partial' : 'ready',
        job.connectionIds?.length ?? 0
      )
    }
    if (job.options.include.characters) {
      await this.updateLegacyItem(job, 'characters', 'committing', job.items.characters.completed)
      const names = job.scan.config?.character_setting?.character_order?.character_names ?? []
      const availableRoleIds = new Set((await this.characters.list()).map((item) => item.id))
      const order = [
        ...new Set([...names.map((name) => mapping[name]).filter(Boolean), ...availableRoleIds])
      ]
      if (order.length) await this.characters.setOrder(order)
      for (const persona of job.scan.personas ?? []) {
        signal.throwIfAborted()
        const id = legacyPersonaId(persona)
        if (await this.characters.getPersona(id)) {
          await this.updateLegacyItem(
            job,
            'characters',
            'committing',
            job.items.characters.completed + 1
          )
          continue
        }
        const folderId = persona.user_as_character_folder_name
        const roleId = availableRoleIds.has(folderId)
          ? folderId
          : mapping[persona.user_as_character_name]
        const role = roleId ? await this.characters.get(roleId) : null
        const source = role
          ? { kind: 'character', characterId: role.id, formId: role.defaultFormId }
          : {
              kind: 'custom',
              displayName: persona.name ?? 'User',
              description: persona.description ?? '',
              avatar: job.refs[persona.avatar] ?? null
            }
        await this.characters.savePersona({
          id,
          revision: 0,
          source,
          extensions: { pythonImport: { source: job.scan.identity } }
        })
        await this.updateLegacyItem(
          job,
          'characters',
          'committing',
          job.items.characters.completed + 1
        )
      }
      await this.updateLegacyItem(job, 'characters', 'ready', job.items.characters.completed)
    }
    if (job.options.include.chats) {
      await this.updateLegacyItem(job, 'chats', 'committing', 0)
      const model = await this.matchLegacyChatConnection(selectedLegacyConnection(job.scan.config))
      const imported = await this.importChats(
        job.scan,
        job.refs,
        mapping,
        signal,
        async (chat) => {
          job.results.push({ kind: 'chat', id: chat.id, status: 'imported' })
          await this.updateLegacyItem(job, 'chats', 'committing', job.items.chats.completed + 1)
        },
        model
      )
      this.rememberLegacyChatConnections(job)
      job.warnings.push(...imported.warnings)
      await this.updateLegacyItem(
        job,
        'chats',
        imported.warnings.length ? 'partial' : 'ready',
        job.items.chats.total
      )
    }
  }

  async updateLegacyItem(job, key, status, completed) {
    job.currentItem = key
    job.items[key] = { ...job.items[key], status, completed, problem: null }
    await this.save(job)
  }

  /** 读取持久初始化身份，不依赖前端是否仍停留在下载页。 */
  async canBind(job) {
    if (!job.preparationId) return true
    const context = await this.readOnboardingContext()
    return context.initialized && context.preparationId === job.preparationId
  }

  /** 调用方持有 admission；先等待执行函数退出，才能切换引导身份或提交绑定。 */
  async stopPreparation(preparationId, action) {
    if (!preparationId) return
    for (const snapshot of await this.listJobs()) {
      if (snapshot.preparationId !== preparationId || snapshot.kind !== 'download') continue
      const active = this.running.get(snapshot.id)
      if (active) {
        active.action = action
        active.controller.abort()
        await active.done
      }
      const job = await this.readJob(snapshot.id)
      if (action === 'cancel' && !['succeeded', 'cancelled'].includes(job.status))
        await this.cancel(job)
    }
  }

  /** @param {string} preparationId 被撤回的准备身份。 @returns {Promise<void>} 完整安装资源由独立 owner 保留，剩余计划取消。 */
  async withdrawPreparation(preparationId) {
    await this.queue.run('admission', () => this.stopPreparation(preparationId, 'cancel'))
  }

  /** @param {string|null} preparationId 本次初始化身份。 @param {() => Promise<void>} prepare 正式角色和连接的幂等提交。 @returns {Promise<void>} 与下载受理互斥地绑定资源，未完成下载留待手动继续。 */
  async commitPreparation(preparationId, prepare) {
    await this.queue.run('admission', async () => {
      await this.stopPreparation(preparationId, 'pause')
      await prepare()
      await this.bindInstalledResources()
      for (const snapshot of await this.listJobs()) {
        if (
          snapshot.kind !== 'download' ||
          snapshot.preparationId !== preparationId ||
          snapshot.status === 'cancelled'
        )
          continue
        await this.enablePreparedVoices(await this.readJob(snapshot.id), true)
      }
    })
  }

  /** 复用已登记资源时仍需绑定；旧版有效语音由 bindVoice 保留。 */
  async bindInstalledResources() {
    const installed = await this.installations()
    for (const record of Object.values(installed)) {
      if (record.status !== 'ready') continue
      const component = {
        id: record.id,
        characterId: record.id.startsWith('voice.') ? record.id.slice(6) : null,
        kind: record.id.startsWith('voice.') ? 'voice' : 'gsv'
      }
      if (!(await this.installedReady(component, installed))) continue
      if (record.id.startsWith('gsv.') && record.id !== 'gsv.runtime')
        await bindGsv(this.settings, record.refs)
      if (record.voiceDefinition)
        await this.queue.run('voice-changes', async () => {
          const current = (await this.installations())[record.id]
          if (!current?.voiceDefinition || current.reviewed) return
          const characterId = current.id.slice('voice.'.length)
          const role = await this.voiceTarget(characterId)
          if (!role) return
          const bound = await this.bindVoice(
            { id: current.id, characterId, targetCharacterId: role.id },
            current.voiceDefinition
          )
          if (current.characterId !== bound.characterId)
            await this.activate({ ...current, ...bound })
        })
    }
  }

  /** 已导入的声音随角色启用，语音运行环境另行检查。 */
  async enableImportedVoices() {
    const preference = await this.settings.voicePreference()
    // 初次导入与旧用户升级走同一条路径。用户主动改过开关后，以其选择为准。
    if (preference.revision !== 0) return
    for (const { id } of await this.characters.list()) {
      if (preference.enabled[id] !== undefined) continue
      const role = await this.characters.readRaw(id)
      if (!role?.extensions?.pythonImport) continue
      for (const form of role.forms) {
        if (replyVoicePreference(form) !== false && (await this.voiceReady(form.voice))) {
          await this.settings.enablePreparedVoice(id, preference.revision)
          break
        }
      }
    }
  }

  /** 当前安装记录与角色形态同时可用时才接受自动启用意图。 */
  async enablePreparedVoices(job, committing = false) {
    if (!committing && !(await this.canBind(job))) return
    // 只有公共引擎需要下载时，包已在本地，仍需兑现本次确认的形态选择。
    if (
      job.voiceUpdate &&
      !job.voiceApplied &&
      !job.selected.some((item) => item.id === job.voiceUpdate.id)
    ) {
      await this.applyVoiceUpdate(job.voiceUpdate)
      job.voiceApplied = true
      await this.save(job)
    }
    if (job.voicePreferenceRevision === undefined) return
    const installed = await this.installations()
    let changed = false
    for (const id of job.options.selection.filter((choice) => choice.startsWith('voice.'))) {
      const component = job.selected.find((item) => item.id === id)
      if (component && !job.completed.includes(id) && installed[id]?.jobId !== job.id) continue
      const targetId = job.voiceTargets?.[id] ?? component?.targetCharacterId
      const role = targetId
        ? await this.characters.get(targetId)
        : await this.voiceTarget(id.slice('voice.'.length))
      if (!role) continue
      const characterId = role.id
      const settings = await this.settings.get()
      const ready = await Promise.all(
        role.forms.map(async (form) => {
          if (replyVoicePreference(form) === false) return false
          const effective = await selectVoice(
            { ...form, formId: form.id, id: characterId },
            settings,
            this.assets,
            () => installed
          )
          return this.speechReady(characterId, effective.voice, installed)
        })
      )
      if (ready.some(Boolean)) {
        await this.settings.enablePreparedVoice(characterId, job.voicePreferenceRevision)
        job.voiceNotices ??= []
        const formIds = role.forms.filter((_form, index) => ready[index]).map((form) => form.id)
        const previous = job.voiceNotices.find((item) => item.characterId === characterId)
        if (!previous) {
          job.voiceNotices.push({ characterId, formIds, createdAt: Date.now() })
          changed = true
        } else {
          const merged = [...new Set([...previous.formIds, ...formIds])]
          if (merged.length !== previous.formIds.length) {
            previous.formIds = merged
            changed = true
          }
        }
      }
    }
    if (changed) {
      // 先保存任务来源，再通知展示模块；通知存储故障不能使已成功的安装失败。
      await this.save(job)
      await this.onNoticeChange?.()
    }
  }

  /**
   * 读取已持久提交的通知来源，不把未执行计划或当前进度误当作就绪事件。
   * @returns {Promise<Array<{jobId: string, characterId: string, formIds: string[], createdAt: number}>>} 后端内部里程碑，不暴露任务私有材料。
   */
  async listVoiceNoticeMilestones() {
    const result = []
    for (const name of await readdir(path.join(this.directory, 'jobs'))) {
      if (!/^[a-zA-Z0-9-]+\.json$/.test(name)) continue
      const job = await readJson(path.join(this.directory, 'jobs', name))
      for (const milestone of job.voiceNotices ?? [])
        result.push({ ...copy(milestone), jobId: job.id })
    }
    return result
  }

  /** 检查合成引擎与基础模型，角色声音包另行判定。 */
  async gsvReady(installed) {
    installed ??= await this.installations()
    const executable =
      this.localSpeechExecutable ?? installed['gsv.runtime']?.runtime?.pythonExecutable
    if (!executable || !(await stat(executable).catch(() => null))?.isFile()) return false
    if (
      !this.localSpeechExecutable &&
      !(await this.installedReady({ id: 'gsv.runtime' }, installed))
    )
      return false
    const ready = await this.installedReady({ id: 'gsv.models' }, installed)
    if (ready) {
      await this.settings
        .recommendSpeechWarmup?.()
        .catch((error) => this.assets.reportMaintenance(error))
      await this.settings
        .recommendResidentLimit?.()
        .catch((error) => this.assets.reportMaintenance(error))
    }
    return ready
  }

  /** 判定已安装的语音材料能否供指定形态使用。 */
  async speechReady(characterId, voice, installed = null) {
    installed ??= await this.installations()
    if (!(await this.gsvReady(installed))) return false
    return this.speechMaterialsReady(characterId, voice, installed)
  }

  /** 公共引擎校验通过后，再按角色权重对应的架构检查材料。 */
  async speechMaterialsReady(characterId, voice, installed) {
    const records = Object.values(installed)
    const voicePackage = records.find((item) => item.characterId === characterId)
    const resources = await this.settings.get('speechStartup.gptSovits.resources')
    const matchesWeights = Object.values(voicePackage?.voiceDefinition?.forms ?? {}).some(
      (entry) =>
        voice &&
        entry.gptWeights?.id === voice.gptWeights?.id &&
        entry.sovitsWeights?.id === voice.sovitsWeights?.id
    )
    if (!voice?.sovitsWeights) return false
    let detected
    if (matchesWeights && voicePackage.architecture && !voice.sharedSovits)
      detected = { architecture: voicePackage.architecture }
    else {
      try {
        detected = await inspectSovits(await this.assets.localPath(voice.sovitsWeights))
      } catch {
        return false
      }
    }
    if (detected && !(await availableWeights(this.assets, resources, detected))) return false
    const versions = detected ? [detected.architecture] : ['v4', 'v2ProPlus', 'v5turbo']
    if (!versions.some((version) => selectGptSovitsFiles(resources, version).missing.length === 0))
      return false
    return this.voiceReady(voice)
  }

  /** @returns {Promise<import('../../shared/contracts/setup.js').SetupFeatures>} 主页所需的识别、合成引擎及角色语音状态。 */
  async getFeatureState() {
    const installed = await this.installations()
    const gsvReady = await this.gsvReady(installed)
    let asrReady =
      (await this.componentReady({ id: 'asr.runtime' }, installed)) &&
      (await this.componentReady({ id: 'asr.models' }, installed))
    if (this.localRecognition) {
      const files = ['encoder_model_quantized.onnx', 'decoder_model_merged_quantized.onnx']
      const checks = await Promise.allSettled(
        files.map((file) => stat(path.join(this.localRecognition, 'onnx', file)))
      )
      asrReady = checks.every((check) => check.status === 'fulfilled' && check.value.isFile())
    }
    const preference = await this.settings.voicePreference()
    const global = await this.settings.get()
    const characters = []
    for (const summary of await this.characters.list()) {
      const role = await this.characters.get(summary.id)
      if (!role) continue
      for (const form of role.forms) {
        const selected = await selectVoice(
          {
            id: role.id,
            formId: form.id,
            voiceMode: form.voiceMode,
            voicePackageId: form.voicePackageId,
            voice: configuredVoice(form)
          },
          global,
          this.assets,
          () => installed
        )
        const ready =
          gsvReady && (await this.speechMaterialsReady(role.id, selected.voice, installed))
        characters.push({
          characterId: role.id,
          formId: form.id,
          ready,
          autoEnabled: ready && (replyVoicePreference(form) ?? preference.enabled[role.id]) === true
        })
      }
    }
    return { asrReady, gsvReady, characters, appleSilicon: this.appleSilicon }
  }

  // 远程客户端也必须以运行语音服务的主机为准。
  get appleSilicon() {
    return this.catalog.platform === 'darwin' && this.catalog.arch === 'arm64'
  }

  async installComponent(job, component, signal) {
    job.phase = 'installing'
    job.progress = { component: component.id, completed: 0, total: 0 }
    await this.save(job)
    const base = path.join(
      this.library,
      'models',
      'setup',
      job.id,
      component.id.replaceAll('.', '-')
    )
    let lastReport = 0
    const progress = installProgress(job, component, () => {
      const now = Date.now()
      if (now - lastReport < 180 && job.step.completed) return
      lastReport = now
      this.downloadJobs.progress(job.id, () => ({
        phase: job.phase,
        download: this.snapshot(job).download
      }))
    })
    const runtime = component.kind === 'runtime'
    const destination = runtime ? path.join(this.library, 'runtimes', job.id, component.id) : base
    let prepared = job.prepared?.[component.id]?.refs ?? copy(component.reused ?? {})
    // 候选目录尚未启用，可以整体重建；已完成组件由 completed 日志跳过。
    if (!job.prepared?.[component.id]) {
      await rm(destination, { recursive: true, force: true })
      await mkdir(destination, { recursive: true })
      for (const file of component.files) {
        signal.throwIfAborted()
        job.phase = 'downloading'
        progress.file(file)
        const source = voiceDownloadSource(file.source, job.voiceMirror)
        job.progress = {
          component: component.id,
          completed: job.downloaded[file.sha256] ?? 0,
          total: file.sizeBytes,
          source
        }
        job.downloadRate = null
        await this.save(job)
        let last = Date.now()
        let sampledBytes = null
        const cached = await downloadFile({ ...file, source }, this.cache, {
          fetch: this.transport,
          signal,
          verify: progress.verify,
          progress: (bytes) => {
            progress.update(bytes)
            const now = Date.now()
            job.downloaded[file.sha256] = bytes
            job.progress.completed = bytes
            if (sampledBytes === null) sampledBytes = bytes
            if (now - last < 250) return
            job.downloadRate =
              Math.max(0, Math.round(((bytes - sampledBytes) * 1000) / (now - last))) || null
            last = now
            sampledBytes = bytes
            const snapshot = this.snapshot(job)
            this.bus.emit(job.id, snapshot)
            this.downloadJobs.progress(job.id, () => ({ download: snapshot.download }))
          }
        }).catch(async (error) => {
          const partial = await stat(path.join(this.cache, file.sha256 + '.part')).catch(() => null)
          job.downloaded[file.sha256] = Math.min(file.sizeBytes, partial?.size ?? 0)
          job.progress.completed = job.downloaded[file.sha256]
          throw error
        })
        job.downloaded[file.sha256] = file.sizeBytes
        job.progress.completed = file.sizeBytes
        job.phase = 'installing'
        progress.write(file)
        await this.save(job)
        if (file.archive)
          await extractArchive(
            cached,
            destination,
            file.archive,
            file.expandedBytes,
            signal,
            undefined,
            progress.update
          )
        else {
          await mkdir(path.dirname(path.join(destination, file.path)), { recursive: true })
          await copyNew(cached, path.join(destination, file.path), signal, progress.update)
        }
      }
      let runtimeInfo = null
      if (runtime)
        runtimeInfo = await prepareRuntime(component, destination, signal, undefined, {
          stage: progress.runtime
        })
      else {
        const names = await walk(destination)
        if (component.kind === 'asr')
          for (const required of [
            'config.json',
            'tokenizer.json',
            'tokenizer_config.json',
            'preprocessor_config.json',
            'generation_config.json',
            'onnx/encoder_model_quantized.onnx',
            'onnx/decoder_model_merged_quantized.onnx'
          ])
            requireValue(
              names.includes(required),
              'asr_package_incomplete',
              '语音识别模型包缺少必要文件。'
            )
        const modelNames = []
        progress.register(names.length + 1)
        let registeredCount = 0
        for (const name of names) {
          progress.update(registeredCount++)
          const file = path.join(destination, name)
          if (component.kind === 'voice' && /\.(wav|mp3)$/i.test(name)) {
            prepared[name] = (
              await this.assets.importAsset(
                { kind: 'local-file', path: file },
                'setup:' + job.id,
                'audio',
                signal
              )
            ).asset
          } else
            modelNames.push(
              path.relative(path.join(this.library, 'models'), file).split(path.sep).join('/')
            )
        }
        const registered = await this.assets.registerModelFiles(modelNames, 'setup:' + job.id)
        for (const [name, ref] of Object.entries(registered))
          prepared[
            path
              .relative(destination, path.join(this.library, 'models', name))
              .split(path.sep)
              .join('/')
          ] = ref
        Object.assign(
          job.refs,
          Object.fromEntries(
            Object.entries(prepared).map(([key, value]) => [component.id + ':' + key, value])
          )
        )
        await this.save(job)
      }
      job.prepared ??= {}
      job.prepared[component.id] = { refs: prepared, runtime: runtimeInfo }
      await this.save(job)
    }
    prepared = job.prepared[component.id].refs
    if (component.kind === 'voice') {
      // 音频已经交给资源库并持久登记，候选目录里的副本不再需要。
      for (const name of Object.keys(prepared))
        if (/\.(wav|mp3)$/i.test(name)) await rm(path.join(destination, name), { force: true })
    }
    const bind = await this.canBind(job)
    let voice = null
    if (component.kind === 'voice') {
      const definition = await this.readVoiceDefinition(component, prepared, destination)
      voice = {
        characterId: component.characterId,
        architecture: definition.architecture,
        ...(component.partial && {
          partial: true,
          turboOnly: component.turboOnly,
          packageMetadata: component.packageMetadata
        }),
        voiceDefinition: definition
      }
    }
    const record = {
      id: component.id,
      jobId: job.id,
      status: 'ready',
      version: component.version ?? '1',
      contentId: component.contentId ?? componentContentId(component),
      target: component.target ?? null,
      refs: prepared,
      directory: destination,
      runtime: job.prepared[component.id].runtime,
      ...voice
    }
    if (job.options.managed && !voice) {
      job.pendingRuntime ??= {}
      job.pendingRuntime[record.id] = record
      return false
    }
    if (bind && component.kind === 'gsv') await bindGsv(this.settings, prepared)
    if (voice) {
      await this.queue.run('voice-changes', async () => {
        if (bind && job.voiceUpdate?.id === record.id) {
          record.characterId = component.targetCharacterId
          return this.applyReviewedVoice(
            await this.characters.get(record.characterId),
            record,
            job.voiceUpdate
          )
        }
        if (bind) Object.assign(record, await this.bindVoice(component, voice.voiceDefinition))
        await this.activate(record)
      })
    } else await this.activate(record)
    if (component.id === 'gsv.runtime') await this.syncSpeechDevice(component.target)
    if (['asr', 'gsv', 'runtime'].includes(component.kind))
      await this.onRuntimeChanged?.(component.id.split('.')[0])
    job.results.push({ kind: 'component', id: component.id, status: 'installed' })
    return true
  }

  /** @param {string} target 运行包标识。Apple Silicon 单个运行包兼容三种选择，升级时保留用户偏好。 */
  async syncSpeechDevice(target) {
    if (target === 'darwin-arm64-cpu') {
      if ((await this.settings.get('speechStartup.gptSovits.device')) !== 'cuda') return
      await this.settings.set('speechStartup.gptSovits.device', 'auto')
      return
    }
    await this.settings.set(
      'speechStartup.gptSovits.device',
      target.endsWith('-cuda') ? 'cuda' : 'cpu'
    )
  }

  /** 基础模型与运行环境均准备完成后才切换安装记录。 */
  async commitRuntimeUpdate(job) {
    const records = Object.values(job.pendingRuntime)
    const models = records.filter((item) => item.id.startsWith('gsv.') && item.id !== 'gsv.runtime')
    const runtime = job.pendingRuntime['gsv.runtime']
    if (models.length)
      await bindGsv(this.settings, Object.assign({}, ...models.map((item) => item.refs)))
    if (runtime) await this.syncSpeechDevice(runtime.target)
    await this.activateRecords(records)
    if (job.turboChoices?.length && records.some((record) => record.id === 'gsv.v5turbo')) {
      const available = await this.turboChoices(await this.installations())
      const applicable = job.turboChoices.filter((choice) =>
        available.some((item) => matchesChoice(choice, item))
      )
      await this.settings.applyTurboChoices(applicable)
    }
    for (const record of records) {
      job.completed.push(record.id)
      job.results.push({ kind: 'component', id: record.id, status: 'installed' })
    }
    delete job.pendingRuntime
    await this.save(job)
    for (const kind of new Set(records.map((record) => record.id.split('.')[0])))
      await this.onRuntimeChanged?.(kind)
    await this.cleanRuntimeMaterials(job)
  }

  activate(record) {
    return this.activateRecords([record])
  }

  async activateRecords(records) {
    await this.queue.run('installations', async () => {
      const installed = await this.installations()
      const file = path.join(this.directory, 'retired-runtimes.json')
      const retired = new Set(await readJson(file, []))
      for (const record of records) {
        const previous = installed[record.id]
        // 更换旧整包的公共部分时，继续持有仍在使用的历史架构文件。
        if (record.id === 'gsv.models' && previous?.refs) {
          const retained = Object.entries(previous.refs).filter(
            ([name]) => gsvComponentId(name) !== 'gsv.models' && !installed[gsvComponentId(name)]
          )
          record.refs = { ...Object.fromEntries(retained), ...record.refs }
        }
        if (record.runtime && previous?.directory && previous.directory !== record.directory)
          retired.add(previous.directory)
        installed[record.id] = record
      }
      await writeJson(file, [...retired])
      let commit = () => writeJson(path.join(this.directory, 'installations.json'), installed)
      // 每条安装记录先进入引用提交日志，所有版本由同一次写盘启用。
      for (const record of records) {
        const next = commit
        commit = () => this.assets.commitReferences('installation:' + record.id, record, next)
      }
      await commit()
    })
  }

  /** 已导入的 GSV 文件按相对用途复用；只有缺失的原始文件或压缩包进入下载计划。 */
  async reuseGsv(component, installed, job) {
    const existing = {}
    for (const [name, ref] of Object.entries(installed?.refs ?? {})) {
      const normalized = name
        .replace(/^GPT_SoVITS\//, '')
        .replace(/^text\/G2PWModel\//, 'G2PWModel/')
        .replace(/^pretrained_models\/gsv-v5-pretrained\//, 'gsv-v5-pretrained/')
      try {
        await this.assets.localPath(ref)
        existing[normalized] = { ref, info: await this.assets.inspect(ref) }
      } catch {
        /* 文件离线时重新准备。 */
      }
    }
    component.reused = {}
    const missing = []
    for (const file of component.files) {
      if (component.id === 'gsv.v5turbo') {
        const matched = await this.voiceReuse.matchingFiles(
          { files: [file] },
          installed?.refs ?? {}
        )
        if (matched[file.path]) component.reused[file.path] = matched[file.path]
        else missing.push(file)
        continue
      }
      const members = file.archive ? file.members : [{ path: file.path, sizeBytes: file.sizeBytes }]
      if (
        !members?.length ||
        !members.every((item) => existing[item.path]?.info.sizeBytes === item.sizeBytes)
      ) {
        missing.push(file)
        continue
      }
      for (const item of members) component.reused[item.path] = existing[item.path].ref
    }
    component.files = missing
    const references = Object.values(component.reused)
    if (references.length && job) {
      await this.assets.addReferences('setup:' + job.id, references)
      Object.assign(
        job.refs,
        Object.fromEntries(
          Object.entries(component.reused).map(([name, ref]) => [component.id + ':' + name, ref])
        )
      )
    }
  }

  /** 先校验语音包中的引用，资源准备完成不要求正式角色存在。 */
  async readVoiceDefinition(component, refs, directory) {
    const voice =
      component.packageMetadata ??
      (await readJson(path.join(directory, component.characterId, 'voice.json')))
    const result = voiceDefinition(component, refs, voice)
    requireValue(
      Object.keys(result.forms).length === Object.keys(voice.forms).length &&
        Object.keys(result.forms).length,
      'voice_manifest_invalid'
    )
    return result
  }

  /** 绑定只补缺失或失效形态，不能覆盖旧版导入后仍有效的角色语音。 */
  async bindVoice(component, voice) {
    const role = component.targetCharacterId
      ? await this.characters.get(component.targetCharacterId)
      : await this.voiceTarget(component.characterId)
    requireValue(role, 'character_missing', '请先完成角色初始化，再绑定角色语音。')
    let changed = false
    for (const form of role.forms) {
      const definition = voice.forms[form.id] ?? voice.forms.default
      if (
        !definition ||
        replyVoicePreference(form) !== undefined ||
        (form.voiceExplicit && !form.voicePackageId)
      )
        continue
      const oldVoice = (await this.installations())[component.id]?.voiceDefinition?.forms
      const prior = oldVoice?.[form.id] ?? oldVoice?.default
      const tracked =
        form.voicePackageId === component.id ||
        (prior && fingerprint(prior) === fingerprint(form.voice))
      if (!tracked && (await this.voiceReady(form.voice))) continue
      if (
        form.voicePackageId === component.id &&
        fingerprint(form.voice) === fingerprint(definition)
      )
        continue
      form.voice = copy(definition)
      form.voiceBaseline = voiceBaseline(definition)
      form.voicePackageId = component.id ?? 'voice.' + component.characterId
      changed = true
    }
    if (changed) await this.characters.save(role)
    return { characterId: role.id, architecture: voice.architecture }
  }

  async voiceTarget(characterId) {
    const canonical = await this.characters.get(characterId)
    if (canonical) return canonical
    const displayName = setupGroups
      .find((group) => group.id === 'voices')
      .options.find((option) => option.id === 'voice.' + characterId)?.name
    const roles = await this.characters.list()
    const boundId = (await this.installations())['voice.' + characterId]?.characterId
    const summary =
      roles.find((role) => role.bangDreamId === characterId) ??
      roles.find((role) => role.id === boundId) ??
      roles.find((role) => role.name === displayName)
    return summary ? this.characters.get(summary.id) : null
  }

  async voiceReady(voice) {
    if (!voice?.gptWeights || !voice.sovitsWeights || !voice.defaultReference?.audio) return false
    try {
      for (const ref of [voice.gptWeights, voice.sovitsWeights, voice.defaultReference.audio])
        await this.assets.localPath(ref)
      return true
    } catch {
      return false
    }
  }

  /** 运行进程持有环境租约；更新只切换记录，不删除仍被进程使用的旧路径。 */
  async acquireRuntime(kind) {
    return this.queue.run('installations', () => this.acquireRuntimeUnlocked(kind))
  }

  async acquireRuntimeUnlocked(kind) {
    const installed = await this.installations()
    const runtime = installed[kind + '.runtime']
    const model = installed[kind + '.models']
    requireValue(
      runtime?.status === 'ready' && model?.status === 'ready',
      'runtime_not_installed',
      '请先下载并安装语音资源。'
    )
    const owner = await this.assets.createTemporaryOwner(
      'setup-runtime',
      extractAssetReferences(model.refs)
    )
    try {
      const environment = {}
      if (kind === 'gsv') {
        if (runtime.runtime.ffmpegExecutable)
          environment.PATH =
            path.dirname(runtime.runtime.ffmpegExecutable) +
            path.delimiter +
            (process.env.PATH ?? '')
        const dict = Object.entries(model.refs).find(([name]) =>
          name.endsWith('open_jtalk_dic_utf_8-1.11/sys.dic')
        )
        if (dict)
          environment.OPEN_JTALK_DICT_DIR = path.dirname(await this.assets.localPath(dict[1]))
        const nltk = Object.entries(model.refs).find(([name]) => name.includes('nltk_data/'))
        if (nltk) {
          const file = await this.assets.localPath(nltk[1])
          const parts = nltk[0].split('/')
          environment.NLTK_DATA = path.resolve(
            file,
            ...Array(parts.length - parts.indexOf('nltk_data') - 1).fill('..')
          )
        }
      }
      const leaseFile = path.join(this.directory, 'runtime-leases.json')
      const leases = await readJson(leaseFile, {})
      leases[owner] = { directory: runtime.directory, processId: null }
      await writeJson(leaseFile, leases)
      return {
        ...runtime.runtime,
        environment,
        modelDirectory: model.directory,
        bindResources: (pid, group) =>
          this.queue.run('installations', async () => {
            await this.assets.bindOwnerProcess(owner, pid, group)
            const leases = await readJson(leaseFile, {})
            leases[owner] = {
              directory: runtime.directory,
              processId: pid,
              processGroupId: group ?? null
            }
            await writeJson(leaseFile, leases)
          }),
        releaseResources: async (pid = null) => {
          await this.queue.run('installations', async () => {
            if (!(await this.assets.releaseProcessOwner(owner, pid))) return
            const leases = await readJson(leaseFile, {})
            delete leases[owner]
            await writeJson(leaseFile, leases)
          })
          await this.maintainRuntimes()
        }
      }
    } catch (error) {
      await this.assets.releaseProcessOwner(owner)
      throw error
    }
  }

  /** 只回收已替换且确认没有进程持有的环境；不确定的进程记录继续保留。 */
  async maintainRuntimes() {
    return this.queue.run('installations', async () => {
      const leaseFile = path.join(this.directory, 'runtime-leases.json')
      const leases = await readJson(leaseFile, {})
      for (const [owner, lease] of Object.entries(leases))
        if (lease.processId && !processUsesResources(lease)) delete leases[owner]
      await writeJson(leaseFile, leases)
      const installed = await this.installations()
      const protectedDirectories = new Set([
        ...Object.values(installed).map((item) => item.directory),
        ...Object.values(leases).map((item) => item.directory)
      ])
      const retiredFile = path.join(this.directory, 'retired-runtimes.json')
      const pending = []
      for (const directory of await readJson(retiredFile, [])) {
        if (protectedDirectories.has(directory)) {
          pending.push(directory)
          continue
        }
        const relative = path.relative(this.library, directory).split(path.sep).join('/')
        if (!/^runtimes\/[a-f0-9-]{36}\/(asr|gsv)\.runtime$/.test(relative)) {
          pending.push(directory)
          continue
        }
        try {
          await rm(await sourcePath(this.library, relative), { recursive: true, force: true })
        } catch (error) {
          if (error.code !== 'ENOENT') {
            pending.push(directory)
            this.assets.reportMaintenance(error)
          }
        }
      }
      await writeJson(retiredFile, pending)
    })
  }

  /** @returns {Promise<void>} 调用方持有 admission 或处于启动恢复；清理失败留待维护重试，不改写任务结果。 */
  async cleanRuntimeMaterials(job) {
    if (job.kind !== 'download') return
    try {
      const installed = (await this.installations())['gsv.runtime']
      const committed =
        installed?.jobId === job.id &&
        installed.status === 'ready' &&
        job.completed?.includes('gsv.runtime')
      const cancelled = job.status === 'cancelled' && !this.running.has(job.id)
      if (!committed && !cancelled) return
      const relative = `runtimes/${safeId(job.id)}/gsv.runtime`
      const directory = await sourcePath(this.library, relative)
      if (committed)
        requireValue(
          (await realpath(installed.directory)) === directory,
          'runtime_directory_mismatch'
        )
      for (const name of ['wheelhouse', '.uv-cache'])
        await rm(path.join(directory, name), { recursive: true, force: true })
    } catch (error) {
      // 安装结果已提交；清理失败不应让语音不可用，后续维护根据持久任务补做。
      if (error.code !== 'ENOENT') this.assets.reportMaintenance(error)
    }
  }

  /** @returns {Promise<void>} 回收终态下载与安装材料；活跃安装的材料留给执行函数处理。 */
  async cleanDownloadCache() {
    try {
      const jobs = []
      for (const name of await readdir(path.join(this.directory, 'jobs'))) {
        if (!/^[a-zA-Z0-9-]+\.json$/.test(name)) continue
        const job = await this.readJob(name.slice(0, -5))
        requireValue(job, 'setup_job_missing')
        jobs.push(job)
        if (!this.running.has(job.id)) await this.cleanRuntimeMaterials(job)
      }
      await collectDownloadCache(this.cache, jobs, new Set(this.running.keys()))
    } catch (error) {
      this.assets.reportMaintenance(error)
    }
  }

  /** 用户清理与下载计划、恢复和接入串行，任务记录缺失时保守退出。 */
  withUnusedDownloads(operation) {
    return this.queue.run('admission', async () => {
      const jobs = []
      for (const snapshot of await this.listJobs()) {
        const job = await this.readJob(snapshot.id)
        requireValue(job, 'setup_job_missing')
        jobs.push(job)
      }
      const candidates = await unusedDownloadFiles(this.cache, jobs, new Set(this.running.keys()))
      return operation(candidates)
    })
  }

  async maintain() {
    await this.queue.run('admission', async () => {
      for (const snapshot of await this.listJobs())
        if (snapshot.status === 'planned' && snapshot.expiresAt < Date.now())
          await this.cancel(await this.readJob(snapshot.id))
      await this.cleanDownloadCache()
    })
    await this.maintainRuntimes()
  }

  async close() {
    this.closed = true
    await this.queue.run('admission', async () => {})
    for (const active of this.running.values()) active.controller.abort()
    await Promise.all([...this.running.values()].map((active) => active.done))
    await this.queue.run('admission', async () => {})
    this.bus.clear()
    this.downloadJobs.close()
  }
}

/** 提示与实际卸载使用相同判断，保留用户改过的整份配置。 */
function keepCustomVoice(form, record) {
  const previous = record.voiceDefinition?.forms[form.id] ?? record.voiceDefinition?.forms.default
  const baseline = form.voiceBaseline ?? voiceBaseline(previous)
  const current = voiceBaseline(configuredVoice(form))
  return (
    !previous ||
    [...new Set([...Object.keys(current), ...Object.keys(baseline)])].some(
      (key) =>
        !/^(info|base|tone):/.test(key) &&
        !(key === 'sovitsWeights' && !current[key]) &&
        current[key] !== baseline[key]
    )
  )
}
