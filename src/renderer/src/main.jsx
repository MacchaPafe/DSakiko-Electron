import { Component, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './app/App.jsx'
import { FeedbackNotices } from './app/FeedbackNotices.jsx'
import { reportFrontendError } from './host/report-error.js'
import { installPlatformHost } from './host/platform.js'
import { createElectronPlatform } from './host/electron.js'
import { createBackendClient } from '@/backend/client.js'
import './styles/globals.css'

Error.stackTraceLimit = 50
installPlatformHost(createElectronPlatform(window, createBackendClient))

window.addEventListener('error', (event) => reportFrontendError('renderer.error', event.error))
window.addEventListener('unhandledrejection', (event) =>
  reportFrontendError('renderer.promise', event.reason)
)

// 保留独立于业务页面的反馈入口，即使 React 已卸载故障子树。
class AppBoundary extends Component {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidCatch(error) {
    reportFrontendError('renderer.render', error)
  }
  render() {
    if (this.state.failed)
      return (
        <main>
          <h1>界面加载失败</h1>
          <button onClick={() => window.location.reload()}>重新打开窗口</button>
        </main>
      )
    return this.props.children
  }
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <AppBoundary>
      <App />
    </AppBoundary>
    <FeedbackNotices />
  </StrictMode>
)
