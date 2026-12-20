import { useEffect, useRef, useState } from 'react'
import { Button } from '../../components/ui/button.jsx'
import { formatBytes, removalNotice } from '../setup/presentation.js'

function effectLabel(item) {
  const status = item.active ? '' : '（当前未启用）'
  const labels = {
    fallback: '将切换至 ' + item.backup,
    unavailable: '将无法继续合成语音',
    backup: '将失去备用模型，当前合成不受影响',
    preferred: '将失去首选模型',
    configured: '原模型已缺少依赖，当前合成方案不受影响',
    unknown: '无法识别自定义权重，请先确认依赖'
  }
  return item.label + status + ' · ' + labels[item.effect]
}

/** 在资源卡片内核对，不叠加第二层浮窗。
 * @param {object} props 版本信息、卸载接口及设置页导航。
 * @returns {import('react').ReactElement} 卸载确认或回收结果。
 */
export function VersionRemoval({ client, option, refresh, onClose, detailsOnly, onManageStorage }) {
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
      <strong>{detailsOnly ? option.name + ' 的依赖详情' : '卸载 ' + option.name + '？'}</strong>
      {!plan && !problem && <p role="status">正在核对角色和可释放空间…</p>}
      {plan && (
        <>
          <p>
            版本文件 {formatBytes(plan.size)} · 预计释放 {formatBytes(plan.bytes)}
          </p>
          {plan.bytes < plan.size && <p>其他位置或任务仍在使用部分文件，实际释放空间可能较少。</p>}
          {!effects.length && <p>没有发现依赖此版本的角色。</p>}
          {effects.map((item) => (
            <p key={item.id + '/' + item.formId}>{effectLabel(item)}</p>
          ))}
          <p>保留公共资源、角色模型、参考音频和历史语音。</p>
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
          {detailsOnly ? '返回' : '取消'}
        </Button>
        {!detailsOnly && (
          <Button
            size="sm"
            variant="destructive"
            onClick={remove}
            disabled={!plan || pending || plan.busy || !!problem}
          >
            {pending ? '正在卸载…' : label}
          </Button>
        )}
      </div>
    </div>
  )
}
