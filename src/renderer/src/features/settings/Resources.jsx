import { InstallResource } from './InstallResource.jsx'
import { previewCharacters } from '../onboarding/characters.js'
import { useEffect, useRef, useState } from 'react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { Check, ChevronDown, MoreHorizontal } from 'lucide-react'
import { Button } from '../../components/ui/button.jsx'
import { useMobileLayout } from '../../mobile/layout.js'
import { formatBytes } from '../setup/presentation.js'

import { VersionRemoval } from './VersionRemoval.jsx'

function voiceImpact(option) {
  const affected = option.forms?.filter((f) => f.losesVoice) ?? []
  if (!affected.length) return '当前语音回复不受影响。'
  const who = option.forms.length === 1 ? option.name : affected.map((f) => f.name).join('、')
  return who + '将无法用语音回复。'
}

function resourceDetails(option, isVoice) {
  if (option.updateAvailable) return '有可用更新'
  if (isVoice) return ''
  if (option.id === 'asr' && option.waiting) return '等待生效'
  if (option.using?.length) return option.using.length + ' 个角色正在使用'
  if (option.uncertain?.length) return '自定义语音可能需要此模型'
  if (option.backup?.length) return '仅作备用'
  if (!option.installed && option.requiredBy?.length)
    return option.requiredBy.length + ' 个角色需要此模型'
  return ''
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
  install,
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
  const avatar = previewCharacters.find((role) => 'voice.' + role.id === option.id)?.avatar
  const [removalTarget, askUninstall] = useState(null)
  const uninstall = removalTarget === option
  async function uninstallVoice() {
    setPending(true)
    setError(null)
    try {
      await client.setup.removeVoice(option.id, option.characterRevision)
      askUninstall(null)
      await refresh()
    } catch (problem) {
      setError(problem.message)
    } finally {
      setPending(false)
    }
  }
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
    if (option.characterId && onManageCharacter) onManageCharacter(option.characterId, true)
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
    isVoice && option.installed && availableBytes > 0 && !confirm && !uninstall && menuContainer
  )
  const versionMenu = option.id.startsWith('gsv.') && option.installed && menuContainer
  const voiceMenu = isVoice && option.installed && menuContainer && !confirm && !uninstall
  const showMoreMenu = voiceMenu || showRuntimeUninstallMenu || showVoiceCleanupMenu || versionMenu
  const mobile = useMobileLayout()
  const installed = option.ready && (
    <span className="settings-installed-badge">
      <Check size={12} aria-hidden="true" />
      已安装
    </span>
  )
  return (
    <article
      className="settings-card"
      id={'settings-resource-' + option.id}
      data-highlighted={highlighted || undefined}
      tabIndex={highlighted ? -1 : undefined}
    >
      <div className="settings-card-title">
        <div className="resource-identity">
          {avatar && <img src={avatar} alt="" width="38" height="38" />}
          <div>
            <h4>{option.id === 'asr' ? '语音转文字' : option.name}</h4>
            {mobile && installed}
            {details && <p>{details}</p>}
            {option.id === 'gsv' && (
              <SpeechRuntimeHint client={client} initialWaiting={option.waiting} />
            )}
          </div>
        </div>
        <div className="settings-row-actions">
          {!option.ready && !option.available && !option.unavailableReason && (
            <span className="role-section-desc">暂不可用</span>
          )}
          {option.ready && (
            <>
              {!mobile && installed}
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
            <InstallResource
              {...install}
              client={client}
              target={option.id}
              revision={option.characterRevision}
              estimate={isVoice ? undefined : option.additionalBytes}
              catalogOption={option}
              label={option.updateAvailable ? '更新' : '安装'}
              disabled={pending}
            />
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
                      <DropdownMenu.Item onSelect={() => setVersionView('remove')}>
                        卸载此版本
                      </DropdownMenu.Item>
                    </>
                  )}
                  {showRuntimeUninstallMenu && (
                    <DropdownMenu.Item onSelect={onManageStorage}>前往卸载</DropdownMenu.Item>
                  )}
                  {voiceMenu && (
                    <DropdownMenu.Item onSelect={() => askUninstall(option)}>
                      卸载语音包
                    </DropdownMenu.Item>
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

      {uninstall && (
        <div className="settings-confirm">
          <p>
            卸载{option.name}的语音包？{voiceImpact(option)}
          </p>
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => askUninstall(null)}>
            取消
          </Button>
          <Button size="sm" variant="destructive" disabled={pending} onClick={uninstallVoice}>
            确认卸载
          </Button>
        </div>
      )}
      {versionView && (
        <VersionRemoval
          option={option}
          client={client}
          refresh={refresh}
          onManageStorage={onManageStorage}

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

const headings = ['voices', 'asr', 'speech']

/** @param {object} props 设置目录、共享任务和导航。 @returns {import('react').ReactElement} 资源状态与管理动作。 */
export function Resources({
  client,
  target,
  gsvReady = false,
  downloads,
  onManageStorage,
  onOpenSpeechSettings,
  onManageCharacter,
  setupState,
  setup,

  menuContainer
}) {
  const catalog = setupState.managedCatalog
  const problem = setupState.managedCatalogProblem
  const hasCatalog = Boolean(catalog)
  const speechOptions = catalog?.groups.find((group) => group.id === 'speech')?.options ?? []
  const missing = speechOptions.filter(
    (item) => item.requiredBy?.length && !item.installed && !item.ready && item.available
  )
  const install = { setup, downloads, accelerator: catalog?.accelerator }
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

      {headings.map((id) => {
        const group = catalog?.groups.find((item) => item.id === id)
        if (!group) return null
        const contents = (
          <section className="settings-stack resource-group-list" key={id}>
            {id !== 'speech' && <h3>{id === 'voices' ? '角色语音' : '语音输入'}</h3>}

            {id === 'speech' && missing.length > 0 && (
              <div className="settings-row-actions">
                <InstallResource
                  {...install}
                  client={client}
                  target={missing.map((item) => item.id)}
                  label="补齐已有角色的语音资源"
                />
              </div>
            )}

            {group.options.map((option) => (
              <ResourceCard
                key={option.id}
                option={option}
                gsvReady={gsvReady}
                highlighted={target === option.id}
                client={client}
                refresh={refresh}
                install={install}
                onManageStorage={onManageStorage}
                onOpenSpeechSettings={onOpenSpeechSettings}
                onManageCharacter={onManageCharacter}
                menuContainer={menuContainer}
              />
            ))}
          </section>
        )
        if (id !== 'speech') return contents
        return (
          <details
            key={id}
            className="resource-models"
            open={target?.startsWith('gsv') || undefined}
          >
            <summary>
              <span>
                语音引擎与模型管理
                <small>
                  {gsvReady ? '语音引擎已就绪' : '配置语音合成引擎'} ·{' '}
                  {group.options.filter((item) => item.ready).length} / {group.options.length}{' '}
                  项可用
                </small>
              </span>
              <ChevronDown size={18} aria-hidden="true" />
            </summary>
            {contents}
          </details>
        )
      })}
    </>
  )
}
