import { Checkbox } from '../../components/ui/checkbox.jsx'
import { useEffect, useRef, useState } from 'react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { Check, Download, MoreHorizontal } from 'lucide-react'
import { Button } from '../../components/ui/button.jsx'
import { acceleratorLabel, formatBytes } from '../setup/presentation.js'

import { VersionRemoval } from './VersionRemoval.jsx'
import { useVoiceQuote, initialMaterials, requiredMaterial } from './use-voice-quote.js'

function resourceDetails(option, isVoice) {
  // 版本字段可能同时包含运行环境版本和按日期发布的模型批次。
  const versions = (option.version ?? '')
    .split(' / ')
    .filter((version) => version && !/^\d{4}-\d{2}-\d{2}$/.test(version))
  const details = [
    option.id === 'gsv' && acceleratorLabel(option.accelerator, option.appleSilicon),
    option.using?.length > 0 && '当前配置　' + option.using.join('、'),
    option.backup?.length > 0 && '备用模型　' + option.backup.join('、'),
    option.id.startsWith('gsv.') &&
      option.installed &&
      !option.requiredBy?.length &&
      !option.backup?.length &&
      !option.uncertain?.length &&
      '当前没有角色使用',
    option.id.startsWith('gsv.') &&
      option.installed &&
      option.uncertain?.length > 0 &&
      '部分自定义模型的依赖待确认',
    !option.installed && option.requiredBy?.length > 0 && '适用于' + option.requiredBy.join('、'),
    option.id.startsWith('gsv.') &&
      !option.ready &&
      option.sizeKnown &&
      formatBytes(option.downloadBytes),
    option.id === 'asr' && option.waiting && '已安装，等待生效',
    option.updateAvailable && '有可用更新',
    isVoice && option.installed && '推荐语音包',
    ...versions,
    option.installedBytes > 0 && formatBytes(option.installedBytes)
  ].filter(Boolean)
  if (isVoice && !option.installed && option.forms?.length === 1) {
    const [form] = option.forms
    if (form.materialBytes > 0) details.push('当前语音文件', formatBytes(form.materialBytes))
  }
  return details.join(' · ')
}

function SpeechRuntimeHint({ client, initialWaiting }) {
  // 目录会跨页面缓存，切换引擎时只更新提示，避免重新查询所有下载资源。
  const [waiting, setWaiting] = useState(initialWaiting)
  useEffect(() => {
    return client.observe('speech-runtime', null, (state) => setWaiting(state.waiting))
  }, [client])
  return waiting ? <p role="status">将在下次语音合成时自动生效</p> : null
}

function ResourceCard({
  option,
  gsvReady,
  onDownload,
  onManageStorage,
  onOpenSpeechSettings,
  onManageCharacter,
  client,
  refresh,
  highlighted,
  menuContainer
}) {
  const [versionView, setVersionView] = useState(null)
  const [confirmation, setConfirmation] = useState(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState(null)
  const [estimate, setEstimate] = useState(null)
  const moreButton = useRef(null)
  const cancelButton = useRef(null)
  const isVoice = option.id.startsWith('voice.')
  const confirm = confirmation === option
  const availableBytes = estimate?.option === option ? estimate.bytes : null
  const releaseBytes = estimate?.confirm ? availableBytes : null
  const details = resourceDetails(option, isVoice)

  useEffect(() => {
    if (!isVoice || !option.installed) return
    let current = true
    void client.setup
      .previewVoiceRemoval(option.id)
      .then(({ bytes }) => {
        if (current) setEstimate({ option, confirm, bytes })
      })
      .catch((error) => {
        if (!current) return
        setEstimate(null)
        if (confirm) setError(error.message)
      })
    return () => {
      current = false
    }
  }, [client, confirm, isVoice, option])

  useEffect(() => {
    if (confirm) cancelButton.current?.focus({ preventScroll: true })
  }, [confirm])

  async function clean() {
    setPending(true)
    setError(null)
    try {
      // 等待确认期间可能有角色开始使用这些材料，再核对一次当前引用。
      const { bytes } = await client.setup.previewVoiceRemoval(option.id)
      setEstimate({ option, confirm: true, bytes })
      if (bytes <= 0) return
      await client.setup.cleanVoice(option.id)
      setEstimate(null)
      setConfirmation(null)
      await refresh()
    } catch (error) {
      setError(error.message)
    } finally {
      setPending(false)
    }
  }
  function download() {
    onDownload(option.id, option.updateAvailable ? '更新附加资源' : '安装附加资源')
  }
  function confirmRemoval() {
    setEstimate({ option, confirm: false, bytes: availableBytes })
    setError(null)
    setConfirmation(option)
  }
  function cancelRemoval() {
    setConfirmation(null)
    setError(null)
    requestAnimationFrame(() => moreButton.current?.focus({ preventScroll: true }))
  }
  function handleManageCharacter() {
    if (option.characterId && onManageCharacter) onManageCharacter(option.characterId)
  }
  const canManageCharacterVoice = Boolean(isVoice && option.characterId && onManageCharacter)
  const canOpenSpeechSettings = Boolean(option.id === 'gsv' && gsvReady && onOpenSpeechSettings)
  const canManageRuntimeStorage = Boolean(
    !isVoice && !option.id.startsWith('gsv.') && onManageStorage
  )
  // GSV 就绪后以「语音设置」作为主动作，将「前往卸载」收入更多菜单以与推荐语音包卡片对齐。
  const showRuntimeUninstallMenu = Boolean(
    option.ready && canOpenSpeechSettings && canManageRuntimeStorage && menuContainer
  )
  const showVoiceCleanupMenu = Boolean(
    isVoice && option.installed && availableBytes > 0 && !confirm && menuContainer
  )
  const versionMenu = option.id.startsWith('gsv.') && option.installed && menuContainer
  const showMoreMenu = showRuntimeUninstallMenu || showVoiceCleanupMenu || versionMenu
  return (
    <article
      className="settings-card"
      id={'settings-resource-' + option.id}
      data-highlighted={highlighted || undefined}
      tabIndex={highlighted ? -1 : undefined}
    >
      <div className="settings-card-title">
        <div>
          <h4>{option.name}</h4>
          {details && <p>{details}</p>}
          {option.id === 'gsv' && (
            <SpeechRuntimeHint client={client} initialWaiting={option.waiting} />
          )}
        </div>
        <div className="settings-row-actions">
          {option.ready && (
            <>
              <span className="settings-installed-badge">
                <Check size={12} aria-hidden="true" />
                已安装
              </span>
              {canManageCharacterVoice && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="settings-resource-manage-action"
                  onClick={handleManageCharacter}
                >
                  管理语音
                </Button>
              )}
              {canOpenSpeechSettings && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="settings-resource-manage-action"
                  onClick={onOpenSpeechSettings}
                >
                  语音设置
                </Button>
              )}
              {canManageRuntimeStorage && !showRuntimeUninstallMenu && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="settings-resource-manage-action"
                  onClick={onManageStorage}
                >
                  前往卸载
                </Button>
              )}
            </>
          )}
          {!option.ready && option.available && (
            <Button size="sm" variant="outline" onClick={download} disabled={pending}>
              <Download />
              {option.updateAvailable ? '更新' : '安装'}
              {isVoice && '推荐语音包'}
            </Button>
          )}
          {showMoreMenu && (
            <DropdownMenu.Root modal={false}>
              <DropdownMenu.Trigger asChild>
                <Button
                  ref={moreButton}
                  size="icon-sm"
                  variant="ghost"
                  aria-label={option.name + '的更多操作'}
                  title="更多操作"
                >
                  <MoreHorizontal aria-hidden="true" />
                </Button>
              </DropdownMenu.Trigger>
              {/* 将菜单放在原生浮窗内部，同时避开资源列表的滚动裁剪。 */}
              <DropdownMenu.Portal container={menuContainer}>
                <DropdownMenu.Content
                  className="settings-resource-menu"
                  align="end"
                  sideOffset={4}
                  collisionBoundary={menuContainer}
                  collisionPadding={8}
                  hideWhenDetached
                >
                  {versionMenu && (
                    <>
                      <DropdownMenu.Item onSelect={() => setVersionView('details')}>
                        查看依赖详情
                      </DropdownMenu.Item>
                      <DropdownMenu.Item onSelect={() => setVersionView('remove')}>
                        卸载此版本
                      </DropdownMenu.Item>
                    </>
                  )}
                  {showRuntimeUninstallMenu && (
                    <DropdownMenu.Item onSelect={onManageStorage}>前往卸载</DropdownMenu.Item>
                  )}
                  {showVoiceCleanupMenu && (
                    <DropdownMenu.Item onSelect={confirmRemoval}>
                      清理未使用的语音包文件
                    </DropdownMenu.Item>
                  )}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          )}
        </div>
      </div>
      {option.unavailableReason && !option.ready && <p>{option.unavailableReason}</p>}

      {versionView && (
        <VersionRemoval
          option={option}
          client={client}
          refresh={refresh}
          onManageStorage={onManageStorage}
          detailsOnly={versionView === 'details'}
          onClose={() => {
            setVersionView(null)
            requestAnimationFrame(() => moreButton.current?.focus())
          }}
        />
      )}
      {confirm && (
        <div className="settings-confirm">
          <p role="status">
            {releaseBytes === null && !error && '正在核对可释放空间…'}
            {releaseBytes === 0 && '当前没有可清理的语音包文件。'}
            {releaseBytes > 0 &&
              `预计释放 ${formatBytes(releaseBytes)}。角色配置中使用的文件会保留。`}
          </p>
          <Button
            ref={cancelButton}
            size="sm"
            variant="ghost"
            onClick={cancelRemoval}
            disabled={pending}
          >
            {releaseBytes === 0 ? '关闭' : '取消'}
          </Button>
          {releaseBytes > 0 && (
            <Button size="sm" variant="destructive" onClick={clean} disabled={pending}>
              {pending ? '正在清理…' : '确认清理'}
            </Button>
          )}
        </div>
      )}
      {error && (
        <p className="settings-error" role="alert">
          {error}
        </p>
      )}
    </article>
  )
}

const headings = ['speech', 'voices', 'asr']

/** @param {object} props 设置目录、共享任务和导航。 @returns {import('react').ReactElement} 资源状态与管理动作。 */
export function Resources({
  client,
  target,
  gsvReady = false,
  onDownload,
  onManageStorage,
  onOpenSpeechSettings,
  onManageCharacter,
  setupState,
  setup,
  onShowDownloads,
  menuContainer
}) {
  const catalog = setupState.managedCatalog
  const problem = setupState.managedCatalogProblem
  const hasCatalog = Boolean(catalog)
  const speechOptions = catalog?.groups.find((group) => group.id === 'speech')?.options ?? []
  const missing = speechOptions.filter(
    (item) => item.requiredBy?.length && !item.installed && !item.ready && item.available
  )
  function completeVoices() {
    onDownload(
      missing.map((item) => item.id),
      '补齐已有角色的语音资源'
    )
  }
  const job = setupState.job?.kind === 'download' ? setupState.job : null

  useEffect(() => {
    if (target && hasCatalog)
      document.getElementById('settings-resource-' + target)?.scrollIntoView({ block: 'nearest' })
  }, [hasCatalog, target])

  async function refresh() {
    await Promise.all([
      setup.refreshManagedCatalog({ localChanged: true }),
      setup.refreshFeatures()
    ])
  }

  return (
    <>
      {!catalog && setupState.managedCatalogChecking && (
        <p className="settings-status-delayed" role="status">
          正在读取资源…
        </p>
      )}
      {problem && (
        <p className="settings-error" role="alert">
          {problem}
        </p>
      )}
      {job && ['running', 'paused', 'failed'].includes(job.status) && (
        <Button variant="outline" size="sm" onClick={onShowDownloads}>
          <Download size={16} />
          查看下载任务
        </Button>
      )}
      {headings.map((id) => {
        const group = catalog?.groups.find((item) => item.id === id)
        return (
          group && (
            <section className="settings-stack" key={id}>
              <h3>{group.name}</h3>
              {id === 'speech' && missing.length > 0 && (
                <div className="settings-row-actions">
                  <Button variant="outline" size="sm" onClick={completeVoices}>
                    <Download size={16} />
                    补齐已有角色的语音资源
                  </Button>
                </div>
              )}
              {id === 'voices' && <p>在角色管理中可进一步修改角色的语音。</p>}
              {group.options.map((option) => (
                <ResourceCard
                  key={option.id}
                  option={option}
                  gsvReady={gsvReady}
                  highlighted={target === option.id}
                  client={client}
                  refresh={refresh}
                  onDownload={onDownload}
                  onManageStorage={onManageStorage}
                  onOpenSpeechSettings={onOpenSpeechSettings}
                  onManageCharacter={onManageCharacter}
                  menuContainer={menuContainer}
                />
              ))}
            </section>
          )
        )
      })}
    </>
  )
}

function TurboOptions({ options, voice, changes, onChange, pending }) {
  if (!options.length) return null
  return (
    <fieldset className="turbo-install-options" disabled={pending}>
      <legend>{voice ? '语音模型' : '安装后为以下角色启用 V5 Turbo'}</legend>
      {options.map((option) => (
        <label key={option.characterId}>
          <Checkbox
            checked={
              changes[option.characterId] ?? option.recommended ?? option.before !== 'disabled'
            }
            onCheckedChange={(checked) => onChange(option.characterId, checked === true)}
            disabled={pending || option.only}
          />
          {voice ? '安装后使用 V5 Turbo（推荐）' : option.name}
        </label>
      ))}
      <small>
        {voice
          ? '保留本地已有模型。仅使用 V5 时，可跳过原版 SoVITS 权重。'
          : '保留原有模型，之后可在角色管理中切换。'}
      </small>
    </fieldset>
  )
}

/** @param {object} props 资源目标、应用任务容器与下载受理后的导航。 @returns {import('react').ReactElement} 设置中的下载大小与安装确认。 */
export function ResourceDownloadConfirmation({
  title,
  target,
  formId,
  client,
  setup,
  onClose,
  onStarted
}) {
  const [detail, setDetail] = useState(null)
  const [pending, setPending] = useState(false)
  const [problem, setProblem] = useState(null)
  const [review, setReview] = useState(null)
  const [turboChanges, setTurboChanges] = useState({})
  const turboOptions = review?.model ? [review.model] : (detail?.turboOptions ?? [])
  function toggleTurbo(id, enabled) {
    if (review && enabled)
      setSelection((current) =>
        Object.fromEntries(
          Object.entries(current).map(([key, values]) => [key, { ...values, sovitsWeights: false }])
        )
      )
    setTurboChanges((current) => ({ ...current, [id]: enabled }))
  }
  const [selection, setSelection] = useState({})
  const {
    turbo,
    quote,
    update,
    empty,
    error: quoteError
  } = useVoiceQuote(client, review, selection, turboChanges, detail?.accelerator)
  const bytes = review ? quote?.bytes : detail?.bytes
  useEffect(() => {
    let current = true
    async function read() {
      const ids = Array.isArray(target) ? target : [target]
      const catalog = await client.setup.getCatalog({ selection: ids, managed: true })
      const options = catalog.groups.flatMap((group) => group.options)
      const matched = options.filter((option) => ids.includes(option.id))
      const item = Array.isArray(target)
        ? { name: matched.map((option) => option.name).join('、') }
        : matched[0]
      if (typeof target === 'string' && target.startsWith('voice.')) {
        const value = await client.setup.reviewVoiceUpdate(
          target,
          formId ?? null,
          Boolean(item?.installed && item?.ready)
        )
        if (!current) return
        const selected = initialMaterials(value, value.model?.recommended)
        setReview(value)
        setSelection(selected)
      }
      const turboOptions = matched.find((option) => option.id === 'gsv.v5turbo')?.turboChoices
      if (current)
        setDetail({
          item,
          turboOptions,
          bytes: catalog.selectionDownloadBytes,
          accelerator: catalog.accelerator
        })
    }
    read().catch((error) => {
      if (current) setProblem(error.message)
    })
    return () => {
      current = false
    }
  }, [client, target, formId])
  function toggle(formId, key) {
    setSelection((current) => ({
      ...current,
      [formId]: { ...current[formId], [key]: !current[formId][key] }
    }))
  }
  async function start() {
    setPending(true)
    setProblem(null)
    try {
      const changed = turboOptions
        .filter(
          (item) =>
            Object.hasOwn(turboChanges, item.characterId) &&
            turboChanges[item.characterId] !== (item.before !== 'disabled')
        )
        .map(({ characterId, packageId, contentId, before }) => ({
          characterId,
          packageId,
          contentId,
          before,
          enabled: turboChanges[characterId]
        }))
      const voiceUpdate = review ? { ...update, quote: quote.token } : undefined
      await setup.downloadManaged(
        target,
        voiceUpdate,
        detail.accelerator,
        review ? undefined : changed
      )
      onStarted()
    } catch (error) {
      setProblem(error.message)
    } finally {
      setPending(false)
    }
  }
  function close() {
    if (!pending) onClose()
  }
  const accelerator = acceleratorLabel(detail?.item?.accelerator, detail?.item?.appleSilicon)
  return (
    <div className="settings-resource-download-content" data-dialog-busy={pending || undefined}>
      <header>
        <h2 tabIndex={-1} data-dialog-focus>
          {title}
        </h2>
        {detail?.item && bytes != null && (
          <p role="status">
            {detail.item?.name}
            {detail.item.sourceLabel && ' · ' + detail.item.sourceLabel}
            {accelerator && ' · ' + accelerator}
            {review?.version && ' · v' + review.version} · 预计下载 {formatBytes(bytes)}
          </p>
        )}
      </header>
      {review && !quote && !quoteError && <p role="status">正在计算所选文件大小…</p>}
      {quoteError && (
        <p className="settings-error" role="alert">
          {quoteError}
        </p>
      )}
      {quote?.dependencies.includes('gsv.v5turbo') && <p>包含 V5 Turbo 共享模型。</p>}
      {quote?.dependencies.includes('gsv.v2ProPlus') && <p>包含 V2 Pro / Pro Plus 依赖。</p>}
      <TurboOptions
        options={turboOptions}
        voice={Boolean(review)}
        changes={turboChanges}
        onChange={toggleTurbo}
        pending={pending}
      />
      {review && (
        <div className="voice-update-items">
          {review.forms.map((form) => (
            <fieldset key={form.id} disabled={pending}>
              <legend>
                {form.name}
                {review.forms.length > 1 ? ' · ' + form.id : ''}
              </legend>
              {!form.changes.length && <p>当前材料与语音包一致。</p>}
              {form.changes.map((item) => (
                <label key={item.key}>
                  <Checkbox
                    disabled={pending || requiredMaterial(item, turbo)}
                    checked={requiredMaterial(item, turbo) || !!selection[form.id]?.[item.key]}
                    onCheckedChange={() => toggle(form.id, item.key)}
                  />
                  <span>
                    {item.label}
                    {requiredMaterial(item, turbo) && ' · 必需'}
                    {item.key === 'sovitsWeights' && turbo && ' · 仅作备用'}
                    {item.removed && '（移除）'}
                    {item.modified && ' · 已自行修改'}
                    <small>当前 · {item.currentMaterial}</small>
                    <small>新版 · {item.newMaterial}</small>
                  </span>
                </label>
              ))}
            </fieldset>
          ))}
        </div>
      )}
      {!detail && !problem && (
        <p className="settings-status-delayed" role="status">
          正在检查下载大小…
        </p>
      )}
      {detail && !review && (!detail.item || detail.bytes == null) && (
        <p className="settings-error" role="alert">
          暂时无法确认下载大小。请返回附加资源并重试。
        </p>
      )}
      {problem && (
        <p className="settings-error" role="alert">
          {problem}
        </p>
      )}
      <footer className="settings-row-actions">
        <Button variant="outline" onClick={close} disabled={pending}>
          取消
        </Button>
        <Button onClick={start} disabled={pending || !detail?.item || bytes == null || !!empty}>
          {pending ? '正在准备…' : review ? (!bytes ? '应用到人格' : '下载并应用') : '开始下载'}
        </Button>
      </footer>
    </div>
  )
}
