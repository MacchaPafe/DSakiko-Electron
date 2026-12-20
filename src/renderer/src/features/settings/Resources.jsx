import { Checkbox } from '../../components/ui/checkbox.jsx'
import { useEffect, useRef, useState } from 'react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { Check, Download, MoreHorizontal } from 'lucide-react'
import { Button } from '../../components/ui/button.jsx'
import { acceleratorLabel, formatBytes } from '../setup/presentation.js'

function resourceDetails(option, isVoice) {
  // 版本字段可能同时包含运行环境版本和按日期发布的模型批次。
  const versions = (option.version ?? '')
    .split(' / ')
    .filter((version) => version && !/^\d{4}-\d{2}-\d{2}$/.test(version))
  const details = [
    option.id === 'gsv' && acceleratorLabel(option.accelerator, option.appleSilicon),
    option.requiredBy?.length && '适用于' + option.requiredBy.join('、'),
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
      await client.setup.removeVoice(option.id)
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
  const showMoreMenu = showRuntimeUninstallMenu || showVoiceCleanupMenu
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
            checked={changes[option.characterId] ?? option.before !== 'disabled'}
            onCheckedChange={(checked) => onChange(option.characterId, checked === true)}
            disabled={pending}
          />
          {voice ? '安装后使用 V5 Turbo（推荐）' : option.name}
        </label>
      ))}
      <small>保留原有模型，之后可在角色管理中切换。</small>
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
  const turboOptions = review?.turboOption ? [review.turboOption] : (detail?.turboOptions ?? [])
  function toggleTurbo(id, enabled) {
    setTurboChanges((current) => ({ ...current, [id]: enabled }))
  }
  const [selection, setSelection] = useState({})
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
        const selected = {}
        for (const form of value.forms)
          selected[form.id] = Object.fromEntries(
            form.changes.map((change) => [change.key, !change.modified])
          )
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
      let voiceUpdate
      if (review) {
        voiceUpdate = {
          ...(changed.length && { turboChoice: changed[0] }),
          id: review.id,
          characterId: review.characterId,
          contentId: review.contentId,
          forms: review.forms.map((form) => ({
            id: form.id,
            items: form.changes
              .filter((change) => selection[form.id][change.key])
              .map(({ key, before }) => ({ key, before }))
          }))
        }
        if (detail.item.ready) {
          await client.setup.applyVoiceUpdate(voiceUpdate)
          await setup.refreshFeatures()
          void setup.refreshManagedCatalog({ localChanged: true })
          onClose()
          return
        }
      }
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
        {detail?.item && detail.bytes != null && (
          <p role="status">
            {detail.item?.name}
            {detail.item.sourceLabel && ' · ' + detail.item.sourceLabel}
            {accelerator && ' · ' + accelerator}
            {review?.version && ' · v' + review.version} · 预计下载 {formatBytes(detail.bytes)}
          </p>
        )}
      </header>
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
                    disabled={pending}
                    checked={!!selection[form.id]?.[item.key]}
                    onCheckedChange={() => toggle(form.id, item.key)}
                  />
                  <span>
                    {item.label}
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
      {detail && (!detail.item || detail.bytes == null) && (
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
        <Button onClick={start} disabled={pending || !detail?.item || detail.bytes == null}>
          {pending
            ? '正在准备…'
            : review
              ? detail?.item.ready
                ? '应用到人格'
                : '下载并应用'
              : '开始下载'}
        </Button>
      </footer>
    </div>
  )
}
