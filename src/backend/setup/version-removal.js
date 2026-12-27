import path from 'node:path'
import { fingerprint, problem, requireValue, writeJson } from '../core/support.js'
import { extractAssetReferences } from '../resources/references.js'
import { resourceUsage } from '../storage/disk-usage.js'
import { architectureOptions, gsvComponentId } from './gsv-components.js'
import { removalEffects, voiceDependencies } from './voice-models.js'
import { turboPatch } from '../../shared/turbo-voice.js'

/** 旧整包只拆目标路径；当前版与旧版可能同时持有同一份权重。 */
async function planRemoval(setup, id) {
  requireValue(
    architectureOptions.some((item) => item.id === id),
    'invalid_resource_selection'
  )
  const installed = await setup.installations()
  const original = installed['gsv.models']
  const split = Object.entries(original?.refs ?? {}).filter(([name]) => gsvComponentId(name) === id)
  const records = []
  if (installed[id]) records.push(installed[id])
  if (split.length) records.push(original)
  requireValue(records.length, 'resource_not_installed', '该版本已经卸载。')
  const refs = extractAssetReferences([installed[id]?.refs, split.map(([, ref]) => ref)])
  const removed = new Set(refs.map((ref) => ref.id))
  const updates = new Map()
  if (installed[id]) updates.set(id, null)
  if (split.length) {
    const legacy = structuredClone(original)
    for (const [name] of split) delete legacy.refs[name]
    updates.set(legacy.id, legacy)
  }
  const settings = await setup.settings.get()
  const version = id.slice(4)
  const effects = removalEffects(await voiceDependencies(setup, installed, settings), version)
  const resources = structuredClone(settings.speechStartup.gptSovits.resources)
  for (const key of version === 'v2ProPlus' ? ['v2Pro', 'v2ProPlus'] : [version]) {
    const group = resources.versions[key]
    if (!group) continue
    for (const [usage, ref] of Object.entries(group)) if (removed.has(ref.id)) delete group[usage]
    if (!Object.keys(group).length) delete resources.versions[key]
  }
  const releasing = new Set(['settings:global', ...records.map((r) => 'installation:' + r.id)])
  const jobs = []
  let busy = false
  for (const snapshot of await setup.listJobs()) {
    const pending =
      setup.running.has(snapshot.id) ||
      ['running', 'queued', 'paused', 'failed'].includes(snapshot.status) ||
      (snapshot.status === 'planned' && snapshot.expiresAt > Date.now())
    if (!pending && !records.some((r) => r.jobId === snapshot.id)) continue
    const job = await setup.readJob(snapshot.id)
    if (!job) continue
    if (
      pending &&
      (job.kind === 'legacy' ||
        job.selected?.some(
          (c) => c.id === id || c.requires?.includes(id) || c.id === 'gsv.models'
        ) ||
        job.options?.selection?.includes(id))
    )
      busy = true
    if (job.status !== 'succeeded' || !records.some((r) => r.jobId === job.id)) continue
    const retained = Object.fromEntries(
      Object.entries(job.refs ?? {}).filter(([key, ref]) => {
        if (!removed.has(ref.id)) return true
        return job.kind !== 'legacy' && !key.startsWith(id + ':') && !key.startsWith('gsv.models:')
      })
    )
    jobs.push({ job, retained })
    releasing.add('setup:' + job.id)
  }
  const remaining = new Set(
    extractAssetReferences([resources, ...updates.values(), ...jobs.map((j) => j.retained)]).map(
      (r) => r.id
    )
  )
  const index = await setup.assets.state()
  for (const owner of setup.speechStopOwners?.(index) ?? []) releasing.add(owner)
  const bytes = await resourceUsage(setup.assets, index).estimate(
    [...removed].filter((key) => !remaining.has(key)),
    releasing
  )
  const size = refs.reduce((sum, r) => sum + (index.assets[r.id]?.sizeBytes ?? 0), 0)
  const token = fingerprint([id, records, settings.revision, effects])
  return {
    view: { id, bytes, size, effects, busy, token },
    records,
    updates,
    jobs,
    refs,
    resources,
    settings
  }
}

/** 只返回影响列表和实际可回收空间，内部路径与设置不会进入客户端。 */
export async function previewVersionRemoval(setup, id) {
  return (await planRemoval(setup, id)).view
}

export function uninstallVersion(setup, id, token) {
  return setup.queue.run('admission', async () => {
    requireValue(setup.withIdleRuntime, 'runtime_unavailable')
    const initial = await planRemoval(setup, id)
    requireValue(!initial.view.busy, 'setup_busy', '请先完成或取消相关下载任务。')
    requireValue(
      initial.view.token === token,
      'revision_conflict',
      '角色或资源已变化，请重新查看卸载影响。'
    )
    return setup.withIdleRuntime('gsv', () =>
      setup.queue.run('voice-changes', async () => {
        const plan = await planRemoval(setup, id)
        const { view, settings, resources } = plan
        requireValue(!view.busy, 'setup_busy', '请先完成或取消相关下载任务。')
        requireValue(
          view.token === token,
          'revision_conflict',
          '角色或资源已变化，请重新查看卸载影响。'
        )
        await setup.queue.run('installations', async () => {
          const installed = await setup.installations()
          for (const record of plan.records)
            requireValue(
              installed[record.id] && fingerprint(installed[record.id]) === fingerprint(record),
              'revision_conflict'
            )
          const changes = view.effects
            .filter(
              (e) => id === 'gsv.v5turbo' && e.preference === 'enabled' && e.effect === 'fallback'
            )
            .map((e) => ({ characterId: e.id, enabled: false }))
          await setup.settings.update(
            { speechStartup: { gptSovits: { resources } }, ...turboPatch(settings, changes) },
            { expectedRevision: settings.revision }
          )
          for (const { job, retained } of plan.jobs) {
            job.refs = retained
            await setup.assets.commitReferences('setup:' + job.id, retained, () => setup.save(job))
          }
          let commit = () => writeJson(path.join(setup.directory, 'installations.json'), installed)
          for (const [key, record] of plan.updates) {
            if (record) installed[key] = record
            else delete installed[key]
            const next = commit
            commit = () => setup.assets.commitReferences('installation:' + key, record, next)
          }
          await commit()
        })
        // 此时安装记录已经提交，回收中断也不能再让用户重复卸载。
        try {
          return await setup.assets.collectUnused({ resources: plan.refs })
        } catch (error) {
          return { aborted: true, failed: [{ asset: null, problem: problem(error) }], skipped: [] }
        }
      })
    )
  })
}
