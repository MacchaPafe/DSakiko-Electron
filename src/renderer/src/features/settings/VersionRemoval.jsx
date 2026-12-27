import { useEffect, useRef, useState } from 'react'
import { Button } from '../../components/ui/button.jsx'
import { formatBytes, removalNotice } from '../setup/presentation.js'

/** 合并同一后果，不为每个备用模型逐条提示。 */
function removalSummary(effects) {
  const messages = []
  for (const [effect, text] of [
    ['unavailable', '将无法用语音回复。'],
    ['fallback', '将改用其他语音模型。'],
    ['preferred', '将失去首选模型。']
  ]) {
    const group = effects.filter((item) => item.effect === effect)
    const names = [...new Set(group.map((item) => item.label))]
    if (!names.length) continue
    const who =
      names.length > 3
        ? names.slice(0, 2).join('、') + '等 ' + names.length + ' 项语音配置'
        : names.join('、')
    messages.push(who + text)
  }
  if (effects.some((item) => item.effect === 'unknown'))
    messages.push('部分自定义语音可能无法继续使用。')
  if (!messages.length && effects.length) messages.push('当前语音回复不受影响。')
  return messages.join('')
}

/** 在资源卡片内核对，不叠加第二层浮窗。
 * @param {object} props 版本信息、卸载接口及设置页导航。
 * @returns {import('react').ReactElement} 卸载确认或回收结果。
 */
export function VersionRemoval({ client, option, refresh, onClose, onManageStorage }) {
  const cancel = useRef(null)
  const [plan, setPlan] = useState(null)
  const [pending, setPending] = useState(false)
  const [problem, setProblem] = useState('')
  const [notice, setNotice] = useState('')
  useEffect(() => {
    if (notice) cancel.current?.focus({ preventScroll: true })
  }, [notice])
  useEffect(() => {
    let active = true
    cancel.current?.focus({ preventScroll: true })
    client.setup
      .previewVersionRemoval(option.id)
      .then((value) => {
        if (active) setPlan(value)
      })
      .catch((error) => {
        if (active) setProblem(error.message)
      })
    return () => {
      active = false
    }
  }, [client, option.id])
  async function remove() {
    setPending(true)
    try {
      const result = await client.setup.uninstallVersion(option.id, plan.token)
      const message = removalNotice(result)
      setNotice(message)
      await refresh()
      if (!message) onClose()
    } catch (error) {
      setProblem(error.message)
    } finally {
      setPending(false)
    }
  }
  if (notice) {
    return (
      <div className="settings-confirm version-removal">
        <div role="status">
          <strong>{option.name} 已卸载</strong>
          <p>{notice}</p>
          <p>
            可在桌面端「设置 →
            存储空间」清理「未使用的语音基础模型」。文件仍被占用时，请重启应用后再试。
          </p>
        </div>
        <div className="settings-row-actions">
          {onManageStorage && (
            <Button size="sm" variant="outline" onClick={onManageStorage}>
              前往存储空间
            </Button>
          )}
          <Button ref={cancel} size="sm" onClick={onClose}>
            知道了
          </Button>
        </div>
      </div>
    )
  }
  const effects = plan?.effects ?? []
  let label = '卸载'
  if (effects.some((i) => i.effect === 'fallback')) label = '切换并卸载'
  if (effects.some((i) => ['unknown', 'unavailable'].includes(i.effect))) label = '仍然卸载'
  return (
    <div
      className="settings-confirm version-removal"
      role="group"
      aria-label={option.name + ' 卸载影响'}
    >
      <strong>{'卸载 ' + option.name + '？'}</strong>
      {!plan && !problem && <p role="status">正在核对角色和可释放空间…</p>}
      {plan && (
        <>
          {effects.length > 0 && <p>{removalSummary(effects)}</p>}
          <p>
            {plan.bytes
              ? '预计释放 ' + formatBytes(plan.bytes) + '。'
              : '此次卸载预计不会释放空间。'}
          </p>
          {plan.busy && <p>请先完成或取消相关下载任务。</p>}
        </>
      )}
      {problem && (
        <p role="alert" className="settings-error">
          {problem}
        </p>
      )}
      <div className="settings-row-actions">
        <Button ref={cancel} variant="outline" size="sm" disabled={pending} onClick={onClose}>
          取消
        </Button>

        <Button
          size="sm"
          variant="destructive"
          onClick={remove}
          disabled={!plan || pending || plan.busy || !!problem}
        >
          {pending ? '正在卸载…' : label}
        </Button>
      </div>
    </div>
  )
}
