/** @param {object} index 本机舞台。 @param {object[]} chats 本机记录。 @param {object} pins 保留范围。 @returns {Map} 主动下载必须保护的资源。 */
export function historyAssets(index, chats, pins) {
  const required = new Set()
  const assets = new Map()
  for (const chat of chats) {
    if (!pins[chat.id]) continue
    for (const scene of [chat.stage, ...(chat.replays ?? []).map((r) => r.scene)]) {
      if (scene?.background) assets.set('file:' + scene.background.id, { id: scene.background.id })
      for (const slot of scene?.slots ?? []) {
        const id = slot.presentation?.model?.id
        if (!id) continue
        const known = index.roles
          .find((r) => r.id === slot.id)
          ?.outfits.find((o) => o.presentation.model.id === id)
        if (index.directory && !known) {
          const actor = index.directory.scenes
            .find((scene) => scene.chatId === chat.id)
            ?.actors.find((a) => a.id === slot.id)
          const role = index.roles.find((r) => r.id === slot.id)
          const current = role?.outfits.find(
            (o) =>
              o.formId === (actor?.formId ?? role.defaultFormId) &&
              (actor?.modelId ? o.id === actor.modelId : o.primary)
          )
          if (current) assets.set('model:' + current.presentation.model.id, current)
          continue
        }
        assets.set(
          'model:' + id,
          known ?? {
            roleId: slot.id,
            key: 'saved:' + id,
            name: slot.displayName,
            presentation: slot.presentation
          }
        )
      }
    }
    for (const row of chat.rows ?? []) {
      if (row.audio && pins[chat.id] === 'voice') required.add(row.audio)
      for (const file of row.files ?? [])
        if (file.type?.startsWith('image/') || /\.(png|webp|jpe?g|gif)$/i.test(file.name))
          required.add(file.id)
    }
  }
  for (const id of required) assets.set('file:' + id, { id, media: true })

  return assets
}
function missingAssets(index, chat, mode) {
  const wanted = historyAssets(index, [chat], { [chat.id]: mode })
  for (const model of index.models) wanted.delete('model:' + model.presentation.model.id)
  for (const image of index.images) wanted.delete('file:' + image.id)
  return [...wanted.values()]
}

/** @param {object} index 本机资源。 @param {object} chat 会话副本。 @param {string} mode 固定范围。 @returns {boolean} 同时核对历史与媒体。 */
export function chatComplete(index, chat, mode) {
  return (
    !!chat.rows && !!chat.replays && !chat.truncated && !missingAssets(index, chat, mode).length
  )
}

/** @typedef {{id:string,mode:string,phase:string,done:number,total:number,size?:number,paused?:boolean,error?:string}} ChatDownload 仅在本次页面持有，未完成不改保存范围。 */

/** @param {object} deps 复用舞台资源队列和会话写入队列。 @returns {object} 切换设置页不销毁下载任务。 */
export function createChatDownloads({
  library,
  run,
  update,
  prepare,
  collect,
  inventory,
  release,
  available,
  verify,
  free,
  install
}) {
  let active
  function publish(task, changes) {
    if (task !== active || task.interrupted) return
    task.view = { ...task.view, ...changes }
    update({ download: task.view })
  }
  function clear() {
    const prior = active
    active = null
    prior?.wake?.()
    update({ download: null })
  }
  function interrupt() {
    if (!active || ['saving', 'error'].includes(active.view.phase)) return
    const task = active
    task.wake?.()
    publish(task, {
      phase: 'error',
      paused: false,
      error: '连接已变化，已保留原副本。请重连后再试。'
    })
    task.interrupted = true
  }
  async function checkpoint(task) {
    while (task === active && task.view.paused && !task.interrupted)
      await new Promise((resolve) => {
        task.wake = resolve
      })
    if (task !== active || task.interrupted) throw Error('已停止下载。')
  }
  function execute(task, work) {
    return run(async () => {
      try {
        await checkpoint(task)
        if (library.getSnapshot().legacy) throw Error('请更新电脑端。')
        await work()
      } catch (error) {
        if (active === task && !task.interrupted)
          publish(task, {
            phase: 'error',
            paused: false,
            error: error.message || '下载失败，请重试。'
          })
        await library.open().catch(() => {})
      }
    }, true)
  }
  function estimate(id, mode, both = false) {
    if (active && active.view.phase !== 'error') return
    const task = { view: { id, mode, both, phase: 'history', done: 0, total: 0 } }
    active = task
    publish(task, {})
    return execute(task, async () => {
      const index = await library.open()
      await checkpoint(task)
      const chat = await library.history.preview(id, async (pages) => {
        publish(task, { done: pages })
        await checkpoint(task)
      })
      await checkpoint(task)
      const { downloadInfo } = chat
      delete chat.downloadInfo
      const base = historyAssets(index, [chat], { [id]: 'text' })
      const all = both || mode === 'voice' ? historyAssets(index, [chat], { [id]: 'voice' }) : base
      const items = await library.missing([...all.values()])
      if (downloadInfo?.sizes) await verify(downloadInfo.sizes)
      publish(task, { phase: 'estimate', done: 0, total: items.length })
      // 逐项释放短租约。长会话不能在等待确认时持有数百个媒体票据。
      const required = new Map()
      const text = new Map()
      for (const item of items) {
        await checkpoint(task)
        const leases = []
        try {
          const name = item.presentation ? 'model:' + item.presentation.model.id : 'file:' + item.id
          const digests = downloadInfo?.objects?.[name]
          let files
          if (
            digests?.length &&
            digests.every(
              (key) =>
                /^[a-f0-9]{64}$/.test(key) &&
                Number.isSafeInteger(downloadInfo.sizes[key]) &&
                downloadInfo.sizes[key] > 0
            )
          ) {
            files = digests.map((key) => [key, downloadInfo.sizes[key]])
          } else {
            const { record } = await prepare(item, leases)
            files = Object.entries(inventory([record]))
          }
          for (const [key, size] of files) {
            if (available()[key] === size) continue
            required.set(key, size)
            if (base.has(name)) text.set(key, size)
          }
        } finally {
          await Promise.all(leases.map((key) => release(key).catch(() => {})))
        }
        publish(task, { done: task.view.done + 1 })
      }
      await checkpoint(task)
      const size = [...required.values()].reduce((a, b) => a + b, 0)
      const old = library.history.current().chats.find((row) => row.id === id)
      const historyBytes = Math.max(
        0,
        new Blob([JSON.stringify(chat)]).size - new Blob([JSON.stringify(old)]).size
      )
      task.chat = chat
      task.scopes = { voice: required, text }
      task.required = task.scopes[mode]
      const textSize = [...text.values()].reduce((sum, n) => sum + n, 0)
      publish(task, {
        phase: 'confirm',
        size: (mode === 'voice' ? size : textSize) + historyBytes,
        historyBytes,
        textSize,
        voiceSize: size
      })
    })
  }
  function start() {
    const task = active
    if (!task || task.view.phase !== 'confirm') return
    const { id, mode, size } = task.view
    publish(task, { phase: 'download', done: 0, total: 0 })
    return execute(task, async () => {
      const index = await library.open()
      await checkpoint(task)
      if (size + 8388608 > free()) throw Error('空间不足，请清理后重试。')
      const items = await library.missing([
        ...historyAssets(index, [task.chat], { [id]: mode }).values()
      ])
      publish(task, { total: items.length })
      const records = []
      for (const item of items) {
        await checkpoint(task)
        const group = await collect(
          [item],
          false,
          () => false,
          async (file) => {
            await checkpoint(task)
            if (task.required.get(file.digest) !== file.size)
              throw Error('资源有变化，请重新核对下载大小。')
          }
        )
        records.push(...group)
        publish(task, { done: records.length })
      }
      await checkpoint(task)
      await library.history.commitDownload(task.chat, mode, async (next) => {
        await checkpoint(task)
        publish(task, { phase: 'saving' })
        await install(next, records)
      })
      if (active === task) clear()
    })
  }
  return {
    estimate,
    select(mode) {
      if (!active?.view.both || active.view.phase !== 'confirm') return
      active.required = active.scopes[mode]
      const { voiceSize, textSize, historyBytes } = active.view
      publish(active, { mode, size: (mode === 'voice' ? voiceSize : textSize) + historyBytes })
    },
    dismissEstimate(id) {
      if (active?.view.id === id && ['history', 'estimate', 'confirm'].includes(active.view.phase))
        clear()
    },
    start,
    interrupt,
    pause() {
      if (!active || active.view.phase !== 'download') return
      publish(active, { paused: !active.view.paused })
      if (!active.view.paused) active.wake?.()
    },
    cancel() {
      if (active?.view.phase !== 'saving') clear()
    }
  }
}
