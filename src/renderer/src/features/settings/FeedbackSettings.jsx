import { useEffect, useRef, useState } from 'react'
import { Download, FolderOpen } from 'lucide-react'
import { Button } from '../../components/ui/button.jsx'
import { platformHost } from '../../host/platform.js'

/**
 * 应用设置中的反馈与运行日志区块，支持导出反馈日志包或直接打开日志目录。
 * @param {{focus?: boolean}} props 是否在进入页面时滚动定位到反馈区块。
 * @returns {import('react').ReactElement} 反馈设置区块。
 */
export function FeedbackSettings({ focus = false }) {
  const [status, setStatus] = useState('')
  const sectionRef = useRef(null)

  useEffect(() => {
    if (focus) sectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [focus])

  async function handleAction(action) {
    setStatus('')
    try {
      if (action === 'open') await platformHost().feedback.openFolder()
      else if (await platformHost().feedback.exportLogs()) setStatus('反馈日志已保存。')
    } catch {
      setStatus('操作失败，请确认日志目录可访问后重试。')
    }
  }

  function handleExport() {
    void handleAction('export')
  }

  function handleOpenFolder() {
    void handleAction('open')
  }

  return (
    <section aria-label="反馈" ref={sectionRef}>
      <h3>反馈</h3>
      <article className="settings-card settings-feedback-card">
        <div className="settings-feedback-meta">
          <h4>运行日志</h4>
          <p>日志保存在本机，最多保留 30 天。如果要反馈问题，请导出并提交日志。</p>
        </div>
        <div className="settings-feedback-actions">
          <Button type="button" size="sm" onClick={handleExport}>
            <Download size={14} aria-hidden="true" />
            导出日志
          </Button>
          {platformHost().feedback.openFolder && (
            <Button type="button" variant="outline" size="sm" onClick={handleOpenFolder}>
              <FolderOpen size={14} aria-hidden="true" />
              打开日志文件夹
            </Button>
          )}
        </div>
        {status && (
          <p className="settings-feedback-status" role="status">
            {status}
          </p>
        )}
      </article>
    </section>
  )
}
