import { app, clipboard, dialog, ipcMain, shell } from 'electron'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { FeedbackLog, RollingLog } from './feedback-log.js'
import { exportFeedback } from './feedback-export.js'
import { setOperationLog, logEvent, logFault } from '../backend/core/operation-log.js'
import { requireValue } from '../backend/core/support.js'

/** 将日志与可信主窗口绑定。原生导出入口也能在渲染进程不可用时运行。 */
export function installFeedback(directories, getWindow, checkSender) {
  let refreshQueued = false
  const log = new FeedbackLog(
    new RollingLog(join(directories.appDataRoot, 'logs'), 'application.log'),
    new RollingLog(join(directories.cacheRoot, 'logs'), 'speech.log'),
    () => {
      if (refreshQueued) return
      refreshQueued = true
      setTimeout(() => {
        refreshQueued = false
        const contents = getWindow()?.webContents
        if (contents && !contents.isDestroyed() && !contents.isCrashed())
          contents.send('feedback:changed')
      }, 100).unref()
    }
  )
  setOperationLog(log)
  function maintain() {
    for (const store of [log.general, log.speech]) {
      try {
        store.refresh()
      } catch (error) {
        console.warn('日志目录暂时不可用', error.code)
      }
    }
  }
  maintain()
  const cleanup = setInterval(maintain, 3600000)
  const flush = setInterval(() => log.flush(), 10000)
  cleanup.unref()
  flush.unref()
  process.on('uncaughtExceptionMonitor', (error) =>
    logFault(error, { source: 'main', operation: 'main.uncaught' })
  )
  let exporting
  async function chooseExport(errorId) {
    const end = Date.now()
    const parent = getWindow()
    const args = parent && !parent.isDestroyed() && parent.isVisible() ? [parent] : []
    const choice = await dialog.showMessageBox(...args, {
      type: 'question',
      title: '导出反馈日志',
      message: '选择要导出的日志范围',
      detail: errorId ? '错误编号 ' + errorId : '',
      checkboxLabel: '附带原始语音日志（可能包含台词和本机路径）',
      checkboxChecked: true,
      buttons: ['最近 24 小时', '最近 7 天', '全部日志', '取消'],
      defaultId: 0,
      cancelId: 3,
      noLink: true
    })
    if (choice.response === 3) return false
    const result = await dialog.showSaveDialog(...args, {
      title: '保存反馈日志',
      defaultPath: 'D_Sakiko-反馈-' + new Date(end).toISOString().replace(/[:.]/g, '-') + '.zip',
      filters: [{ name: 'ZIP 文件', extensions: ['zip'] }]
    })
    if (result.canceled || !result.filePath) return false
    await exportFeedback(result.filePath, log, {
      end,
      days: [1, 7, 30][choice.response],
      rawSpeech: choice.checkboxChecked,
      version: app.getVersion(),
      errorId
    })
    return true
  }
  function save(errorId) {
    exporting ??= chooseExport(errorId)
      .catch((error) => {
        logFault(error, { source: 'main', operation: 'feedback.export' })
        dialog.showErrorBox('日志导出失败', '请确认保存位置可写且磁盘有足够空间，然后重新导出。')
        return false
      })
      .finally(() => {
        exporting = null
      })
    return exporting
  }
  const actions = {
    list: () => [...log.notices.values()],
    copy: (id) => {
      requireValue(log.notices.has(id), 'unknown_error_id')
      clipboard.writeText(id)
    },
    dismiss: (id) => log.dismiss(id),
    export: (id) => {
      requireValue(id == null || /^[A-F0-9]{4}-[A-F0-9]{4}$/.test(id))
      return save(id)
    },
    open: async () => {
      await mkdir(log.general.directory, { recursive: true })
      requireValue(
        !(await shell.openPath(log.general.directory)),
        'folder_unavailable',
        '无法打开日志文件夹。'
      )
    },
    report: (input) => {
      const operations = [
        'renderer.error',
        'renderer.promise',
        'renderer.render',
        'renderer.network',
        'renderer.live2d',
        'renderer.draftCleanup'
      ]
      requireValue(input && operations.includes(input.operation))
      const error = {
        name: String(input.name ?? '').slice(0, 80),
        stack: String(input.stack ?? '').slice(0, 16000),
        cause: input.cause
      }
      return logFault(error, {
        source: 'renderer',
        operation: input.operation,
        notify: input.operation !== 'renderer.draftCleanup'
      })
    }
  }
  for (const [name, action] of Object.entries(actions)) {
    ipcMain.handle('feedback:' + name, (event, input) => {
      checkSender(event)
      return action(input)
    })
  }
  let recovering = false
  async function recover(operation, fields, reload, error) {
    if (recovering) return
    recovering = true
    logEvent('main', 'unavailable', { operation, ...fields }, 'ERROR')
    const errorId = logFault(error ?? new Error(), { source: 'main', operation })
    try {
      for (;;) {
        const { response } = await dialog.showMessageBox({
          type: 'error',
          title: '数字小祥',
          message: '应用窗口无法显示',
          detail: '错误编号 ' + errorId + '。可以先导出反馈日志，再重新打开窗口。',
          buttons: ['重新打开窗口', '导出日志', '退出'],
          defaultId: 0,
          cancelId: 2,
          noLink: true
        })
        if (response === 1) {
          await save(errorId)
          continue
        }
        if (response === 2) {
          app.quit()
          return
        }
        try {
          await reload()
          getWindow()?.show()
          return
        } catch {
          /* 再次加载失败时保留原生入口。 */
        }
      }
    } finally {
      recovering = false
    }
  }
  return {
    speech: log.speech,
    recover,
    async startupFailure(error) {
      const id = logFault(error, { source: 'main', operation: 'application.start' })
      const choice = await dialog.showMessageBox({
        type: 'error',
        title: '数字小祥',
        message: '应用启动失败',
        detail: '错误编号 ' + id + '。可保存反馈日志以便排查。',
        buttons: ['导出日志', '退出'],
        defaultId: 0,
        cancelId: 1,
        noLink: true
      })
      if (choice.response === 0) await save(id)
    },
    close() {
      clearInterval(cleanup)
      clearInterval(flush)
      log.flush(true)
    }
  }
}
