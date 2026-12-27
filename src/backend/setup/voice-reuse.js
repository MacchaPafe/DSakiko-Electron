import { isDelivery, isVoiceStyleKey } from '../../shared/reply-voice.js'
import { readLimitedBytes } from '../core/read-limited.js'
import { readFile, stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { extractAssetReferences } from '../resources/references.js'
import { fingerprint, requireValue } from '../core/support.js'
import { sha256, stamp } from './files.js'
import { resourceFetch } from './download.js'

/** 以实际内容复用导入材料。硬链接外部文件发生变化时，原缓存不再适用。 */
export class VoiceReuse {
  constructor(assets, transport) {
    this.assets = assets
    this.transport = transport
    this.hashes = new Map()
    this.definitions = new Map()
  }

  async matchingFiles(component, voices, previous = {}) {
    const candidates = new Map(
      extractAssetReferences([voices, previous]).map((ref) => [ref.id, ref])
    )
    const files = component.files.filter((file) => !file.path.endsWith('/voice.json'))
    const refs = {}
    for (const ref of candidates.values()) {
      try {
        const local = await this.assets.localPath(ref)
        const before = await stamp(local)
        const eligible = files.filter((file) => file.sizeBytes === before.size)
        if (!eligible.length) continue
        const identity = fingerprint(before)
        let digest = this.hashes.get(identity)
        if (!digest) {
          digest = await sha256(local)
          if (fingerprint(await stamp(local)) !== identity) continue
          this.hashes.set(identity, digest)
        }
        for (const file of eligible) {
          if (file.sha256 === digest) refs[file.path] ??= ref
        }
      } catch {
        // 资源离线或失效时由安装补齐。
      }
    }
    return refs
  }

  /** 清理下载文件之前留下经发布清单校验的小型定义，离线仍然能核对已装材料。 */
  async localDefinition(component, record) {
    const metadata = component.files.find((f) => f.path === component.characterId + '/voice.json')
    const ref = record?.refs?.[metadata?.path]
    if (!ref || !metadata || metadata.sizeBytes > 65536) return null
    const file = await this.assets.localPath(ref)
    if ((await stat(file)).size !== metadata.sizeBytes) return null
    const bytes = await readFile(file)
    if (createHash('sha256').update(bytes).digest('hex') !== metadata.sha256) return null
    const value = JSON.parse(bytes.toString('utf8'))
    this.definitions.set(metadata.sha256, value)
    return value
  }

  async definition(component, record) {
    const metadata = component.files.find(
      (file) => file.path === component.characterId + '/voice.json'
    )
    if (!metadata || metadata.sizeBytes > 65536) return null
    if (this.definitions.has(metadata.sha256)) return this.definitions.get(metadata.sha256)
    const local = await this.localDefinition(component, record).catch(() => null)
    if (local) return local
    const response = await resourceFetch(metadata.source, metadata.path, {
      fetch: this.transport,
      signal: AbortSignal.timeout(10000)
    })
    requireValue(response.ok, 'voice_manifest_invalid', '无法读取角色语音版本资料。')
    const bytes = await readLimitedBytes(response, {
      limit: metadata.sizeBytes,
      code: 'voice_manifest_invalid'
    })
    requireValue(
      bytes.length === metadata.sizeBytes &&
        createHash('sha256').update(bytes).digest('hex') === metadata.sha256,
      'voice_manifest_invalid'
    )
    const definition = JSON.parse(bytes.toString('utf8'))
    this.definitions.set(metadata.sha256, definition)
    return definition
  }
}

/** 转为稳定的业务配置。下载和本地识别都根据同一个发布定义解析。 */
export function voiceDefinition(component, refs, voice) {
  requireValue(
    voice?.schemaVersion === 1 &&
      voice.characterId === component.characterId &&
      ['v4', 'v2ProPlus', 'v5turbo'].includes(voice.architecture) &&
      voice.forms &&
      voice.weights,
    'voice_manifest_invalid'
  )
  const prefix = component.characterId + '/'
  function asset(name) {
    return typeof name === 'string' && Object.hasOwn(refs, prefix + name)
      ? refs[prefix + name]
      : null
  }
  function reference(value) {
    requireValue(
      typeof value?.text === 'string' && typeof value.language === 'string',
      'voice_manifest_invalid'
    )
    return { audio: asset(value.audio), text: value.text, language: value.language }
  }
  function deliveries(values, definitions) {
    requireValue(
      values && typeof values === 'object' && !Array.isArray(values),
      'voice_manifest_invalid'
    )
    return Object.fromEntries(
      Object.entries(values).map(([name, value]) => {
        requireValue(
          isDelivery(name) || (isVoiceStyleKey(name) && Object.hasOwn(definitions ?? {}, name)),
          'voice_manifest_invalid'
        )
        return [name, reference(value)]
      })
    )
  }
  function voiceStyle([key, style], definitions) {
    requireValue(
      isVoiceStyleKey(key) &&
        typeof style?.name === 'string' &&
        style.name.trim() &&
        typeof style.description === 'string' &&
        style.description.trim(),
      'voice_manifest_invalid'
    )
    return [
      key,
      {
        name: style.name.trim(),
        description: style.description.trim(),
        defaultReference: reference(style.defaultReference),
        deliveries: deliveries(style.deliveries ?? {}, definitions)
      }
    ]
  }
  const forms = {}
  for (const [id, definition] of Object.entries(voice.forms)) {
    const entry = {
      gptWeights: asset(voice.weights.gpt),
      sovitsWeights: asset(voice.weights.sovits),
      defaultReference: reference(
        definition.defaultStyleId
          ? definition.voiceStyles?.[definition.defaultStyleId]?.defaultReference
          : definition.defaultReference
      ),
      emotions: Object.fromEntries(
        Object.entries(definition.emotions ?? {}).map(([name, value]) => [name, reference(value)])
      )
    }
    if (definition.deliveryDefinitions) {
      entry.deliveryDefinitions = {}
      for (const [key, item] of Object.entries(definition.deliveryDefinitions)) {
        requireValue(
          isVoiceStyleKey(key) &&
            key !== 'default' &&
            typeof item?.name === 'string' &&
            item.name.trim() &&
            typeof item.description === 'string' &&
            item.description.trim(),
          'voice_manifest_invalid'
        )
        entry.deliveryDefinitions[key] = {
          name: item.name.trim(),
          description: item.description.trim()
        }
      }
    }
    if (definition.deliveries)
      entry.deliveries = deliveries(definition.deliveries, entry.deliveryDefinitions)
    if (definition.voiceStyles !== undefined) {
      const styles = definition.voiceStyles
      requireValue(
        styles && typeof styles === 'object' && !Array.isArray(styles),
        'voice_manifest_invalid'
      )
      entry.voiceStyles = Object.fromEntries(
        Object.entries(styles).map((pair) => voiceStyle(pair, entry.deliveryDefinitions))
      )
    }
    if (definition.defaultStyleId !== undefined) {
      requireValue(
        isVoiceStyleKey(definition.defaultStyleId) &&
          Object.hasOwn(entry.voiceStyles ?? {}, definition.defaultStyleId),
        'voice_manifest_invalid'
      )
      entry.defaultStyleId = definition.defaultStyleId
      const selected = entry.voiceStyles[entry.defaultStyleId]
      entry.defaultReference = selected.defaultReference
      entry.deliveries = selected.deliveries
    }
    if (voice.architecture === 'v5turbo' && voice.weights.sovits === '@shared') {
      entry.sharedSovits = 'v5turbo'
      entry.sovitsWeights = null
    }
    if (component.partial && component.packageMetadata) {
      if (!entry.sovitsWeights && component.turboOnly) entry.sharedSovits = 'v5turbo'
      pruneVoice(entry)
      forms[id] = entry
      continue
    }
    if (component.turboOnly && !entry.sovitsWeights) entry.sharedSovits = 'v5turbo'
    if (
      entry.gptWeights &&
      (entry.sovitsWeights || entry.sharedSovits) &&
      entry.defaultReference.audio &&
      Object.values(entry.emotions).every((reference) => reference.audio) &&
      Object.values(entry.deliveries ?? {}).every((reference) => reference.audio) &&
      Object.values(entry.voiceStyles ?? {}).every(
        (style) =>
          style.defaultReference.audio && Object.values(style.deliveries).every((ref) => ref.audio)
      )
    )
      forms[id] = entry
  }
  const samples = {}
  for (const [id, form] of Object.entries(voice.forms)) {
    if (typeof form.sample === 'string' && form.sample.trim() && form.sample.length <= 120)
      samples[id] = form.sample
  }
  return {
    ...(Object.keys(samples).length && { samples }),
    architecture: voice.architecture,
    ...(voice.recommendedArchitecture === 'v5turbo' && { recommendedArchitecture: 'v5turbo' }),
    forms
  }
}

/** 部分安装不应保留残缺的参考组，清理时也不能让包定义继续持有旧文件。 */
export function pruneVoice(entry, removed = new Set()) {
  const missing = (ref) => !ref || removed.has(ref.id)
  for (const key of ['gptWeights', 'sovitsWeights']) if (missing(entry[key])) entry[key] = null
  if (missing(entry.defaultReference?.audio)) delete entry.defaultReference
  for (const group of [entry.emotions, entry.deliveries]) {
    for (const [key, value] of Object.entries(group ?? {}))
      if (missing(value.audio)) delete group[key]
  }
  for (const style of Object.values(entry.voiceStyles ?? {})) {
    if (missing(style.defaultReference?.audio)) delete style.defaultReference
    for (const [tag, reference] of Object.entries(style.deliveries ?? {}))
      if (missing(reference.audio)) delete style.deliveries[tag]
  }
}
