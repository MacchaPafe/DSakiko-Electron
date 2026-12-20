import { useEffect, useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '../components/ui/button.jsx'
import { platformHost } from '../host/platform.js'
import './feedback.css'

const labels = {
  'renderer.error': '界面运行出错',
  'renderer.promise': '界面任务失败',
  'renderer.render': '界面显示失败',
  'renderer.live2d': '角色模型加载失败',
  'renderer.network': '连接本地服务失败',
  'setup.start': '启动资源安装失败',
  'backgrounds.start': '背景下载失败',
  'outfits.start': '服装下载失败',
  'settings.saveConnection': '保存模型连接失败',
  'settings.update': '保存设置失败',
  'settings.set': '保存设置失败',
  'set-ui-preference': '保存界面偏好失败',
  'get-ui-preferences': '读取界面偏好失败',
  'conversation.generate': '生成回复失败',
  'conversation.save': '保存对话失败',
  'conversations.createTurn': '发送消息失败',
  'conversations.createChatWithTurn': '创建对话失败',
  'characters.save': '保存角色失败',
  'setup.execute': '资源安装失败',
  'speech.synthesize': '合成语音失败',
  'updates.check': '检查更新失败',
  'recognition.transcribe': '语音识别失败',
  'model.request': '模型请求失败',
  'model.stream': '模型响应中断'
}

function modalParent() {
  const dialogs = document.querySelectorAll(
    CSS.supports('selector(dialog:modal)') ? 'dialog:modal' : 'dialog[open]'
  )
  return dialogs[dialogs.length - 1] ?? document.body
}

/** 唯一的报错展示入口。原生模态会令外层 DOM 不可交互，卡片跟随活动模态。 */
export function FeedbackNotices() {
  const [items, setItems] = useState([])
  const [parent, setParent] = useState(modalParent)
  const [expanded, setExpanded] = useState(false)
  const [status, setStatus] = useState('')
  useEffect(() => {
    const host = platformHost().feedback
    if (!host) return
    let version = 0
    const refresh = async () => {
      const current = ++version
      const next = await host.list().catch(() => null)
      if (next && current === version) setItems(next)
    }
    const unsubscribe = host.subscribe(refresh)
    void refresh()
    return () => {
      ++version
      unsubscribe()
    }
  }, [])
  useLayoutEffect(() => {
    if (!items.length) return
    const sync = () => setParent(modalParent())
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['open']
    })
    return () => observer.disconnect()
  }, [items.length])
  async function act(action, id) {
    setStatus('')
    try {
      if (action === 'copy') {
        await platformHost().feedback.copyId(id)
        setStatus('已复制错误编号')
      } else if (action === 'export') {
        if (await platformHost().feedback.exportLogs(id)) setStatus('反馈日志已保存')
      } else await platformHost().feedback.dismiss(id)
    } catch {
      setStatus('操作失败，请重试。')
    }
  }
  if (!items.length) return null
  const shown = expanded ? items : items.slice(-1)
  return createPortal(
    <aside className="feedback-notices" aria-label="故障反馈">
      {shown.map((item) => (
        <article key={item.id}>
          <strong role="alert">
            {labels[item.operation] ?? '操作失败'}
            {item.count > 1 && '（' + item.count + ' 次）'}
          </strong>
          {item.summary && <span>{item.summary}</span>}
          <span>
            错误编号 <code>{item.id}</code>
            {!labels[item.operation] && ' · ' + item.operation}
          </span>
          <div className="feedback-actions">
            <Button variant="outline" size="sm" onClick={() => act('export', item.id)}>
              导出日志
            </Button>
            <Button variant="ghost" size="sm" onClick={() => act('copy', item.id)}>
              复制编号
            </Button>
            <Button variant="ghost" size="sm" onClick={() => act('dismiss', item.id)}>
              关闭提示
            </Button>
          </div>
        </article>
      ))}
      {items.length > 1 && (
        <Button variant="outline" size="sm" onClick={() => setExpanded(!expanded)}>
          {expanded ? '收起' : '查看全部 ' + items.length + ' 项故障'}
        </Button>
      )}
      {status && <small role="status">{status}</small>}
    </aside>,
    parent
  )
}
