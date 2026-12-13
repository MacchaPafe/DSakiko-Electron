import { CommandSessions } from './command-sessions.js'
import { ResourceImports } from '../backend/resources/imports.js'
import { readUpload } from './upload.js'
import { Buffer } from 'node:buffer'
import { URL } from 'node:url'
import { setInterval, clearInterval } from 'node:timers'
import { loggedOperation } from '../backend/core/operation-log.js'
import http from 'node:http'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { WebSocketServer } from 'ws'
import { IMPORT_PURPOSES, LEASE_BATCH_SIZE } from '../shared/contracts/assets.js'
import { API_METHODS } from '../shared/contracts/api.js'
import { fingerprint, requireValue, failure, problem } from '../backend/core/support.js'
import { containedPath, resourcePath } from '../backend/resources/files.js'
import { readFile, stat } from 'node:fs/promises'
import { extname } from 'node:path'

const previewContentTypes = {
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp'
}

/** @typedef {{expiresAt: number, origin: string | null}} EventTicket 一次性 WebSocket 握手票据，绑定获取时的页面来源。 */
/** @typedef {{owner: string, asset: import('../shared/contracts/common.js').AssetRef, expiresAt: number}} AssetGrant 仅允许读取一个资源的短期凭证。 */
/** @typedef {{dispose?: () => void}} ServerSubscription 先占位，再异步取得后端取消能力，防止订阅中途断线漏释放。 */

/** 长度相同后使用恒定时间比较；任何凭证内容都不进入错误说明。 */
function matches(secret, supplied) {
  const left = Buffer.from(secret)
  const right = Buffer.from(supplied ?? '')
  return left.length === right.length && timingSafeEqual(left, right)
}

/** 先限制请求总大小，再解析 JSON 或附件表单。 */
async function body(request, acceptsFile) {
  if (acceptsFile && request.headers['content-type']?.startsWith('multipart/form-data;'))
    return readUpload(request)
  const chunks = []
  let size = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    requireValue(size <= 8 * 1024 * 1024, 'request_too_large')
    chunks.push(chunk)
  }
  const bytes = Buffer.concat(chunks)
  try {
    return { command: JSON.parse(bytes.toString('utf8')) }
  } catch {
    throw failure('invalid_json', '请求体不是合法 JSON。')
  }
}

/**
 * 启动仅监听本机的业务 HTTP/WS 服务；不导出任何任意方法调用或磁盘路径入口。
 * @param {import('../backend/create-core-backend.js').CoreBackend} backend 已装配的业务模块，内部能力不会自动暴露。
 * @param {{ port?: number, origins?: string[], token?: string }} [options] 明确允许的页面来源；端口缺省由系统分配。
 * @returns {Promise<{ baseUrl: string, token: string, healthProbe: import('../shared/contracts/api.js').HostProbe, close: () => Promise<void> }>} 可信宿主 bootstrap、只读探测凭据与关闭能力。
 */
export async function startHttpServer(
  backend,
  { port = 0, origins = [], token = randomBytes(32).toString('base64url') } = {}
) {
  const commands = new CommandSessions()
  const imports = backend.imports ?? new ResourceImports(backend.assets)
  /** @type {Map<string, EventTicket>} */
  const tickets = new Map()
  /** @type {Map<string, AssetGrant>} */
  const grants = new Map()
  const previews = new Map()
  const allowedOrigins = new Set(origins)
  const sockets = new Set()
  let baseUrl
  let closing = false
  const backendRunId = randomUUID()
  const healthToken = randomBytes(32).toString('base64url')
  const ws = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 })
  function originAllowed(request) {
    return !request.headers.origin || allowedOrigins.has(request.headers.origin)
  }
  function eventOrigin(request) {
    const origin = request.headers.origin ?? null
    // Electron 的 file 页面 fetch 可能不带 Origin 或发送 null，WS 则发送 file://。
    // 仅在宿主明确允许两种文件来源时归一化；票据仍须 Bearer 凭据，普通网页来源仍精确匹配。
    if (
      (origin === null || origin === 'null') &&
      allowedOrigins.has('null') &&
      allowedOrigins.has('file://')
    )
      return 'file://'
    return origin
  }
  function send(response, status, value, request) {
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    }
    if (request.headers.origin && originAllowed(request)) {
      headers['Access-Control-Allow-Origin'] = request.headers.origin
      headers.Vary = 'Origin'
    }
    response.writeHead(status, headers)
    response.end(JSON.stringify(value))
  }
  /** 同时核对来源、Host 和凭证；监听回环地址本身不等于允许任意网页访问。 */
  function authorize(request) {
    requireValue(originAllowed(request), 'forbidden_origin')
    requireValue(request.headers.host === new URL(baseUrl).host, 'invalid_host')
    requireValue(matches('Bearer ' + token, request.headers.authorization), 'unauthorized')
  }
  /** 仅分派已由路由白名单核准的方法；资源上传将传输数据转换为后端材料。 */
  function dispatch(namespace, method, command, file) {
    const { args, clientId, sessionId, requestId } = command
    // 日志只关联短摘要，不能把外部请求提供的任意文字写入反馈文件。
    const tag = (value) =>
      typeof value === 'string' && value.length <= 200 ? fingerprint(value).slice(0, 16) : undefined
    const operation = namespace + '.' + method
    const trace =
      (API_METHODS[namespace][method] && !['assets', 'performance'].includes(namespace)) ||
      ['checkConnection', 'checkConnectionDraft', 'transcribe'].includes(method)
    // 在线背景缩略图已有占位图，后台加载失败无需打断用户。
    const backgroundPreview = operation === 'backgrounds.preview'
    return loggedOperation('backend', operation, () => invoke(namespace, method, args, file), {
      trace,
      origin: { client: tag(clientId), session: tag(sessionId), request: tag(requestId) },
      notify: !backgroundPreview,
      failureLevel: backgroundPreview ? 'WARN' : undefined
    })
  }
  async function invoke(namespace, method, args, file) {
    // 公开写接口不能绕过确认。进程内导入和初始化可直接构造新存档。
    if (namespace === 'conversations') {
      const [, , range] = args
      const guards = {
        createTurn: typeof args[3] === 'string',
        recreateTurn: typeof args[3] === 'string',
        editAndRecreateTurn: typeof args[4] === 'string',
        generateScenario: (range === null || typeof range === 'string') && Array.isArray(args[3]),
        deleteChat: Number.isSafeInteger(args[1]),
        rollback: Array.isArray(range),
        truncateFromTurn: Array.isArray(range),
        editHistory: Boolean(args[1]?.previousContent),
        renameChat: typeof args[2] === 'string',
        patchSettings:
          !(Object.hasOwn(args[1] ?? {}, 'tools') || Object.hasOwn(args[1] ?? {}, 'scenario')) ||
          Boolean(args[2]?.base)
      }
      if (Object.hasOwn(guards, method))
        requireValue(guards[method], 'precondition_required', '请刷新后再提交这次修改。')
    }
    if (namespace === 'notices') {
      requireValue(args.length === (method === 'list' ? 0 : 1))
      return backend.notices[method](...args)
    }
    if (namespace === 'onboarding' && method === 'getBuiltinPreview') {
      const [characterId] = args
      const preview = await backend.onboarding.prepareBuiltinPreview(characterId)
      const ticket = randomBytes(24).toString('base64url')
      const expiresAt = Date.now() + 5 * 60 * 1000
      previews.set(ticket, { directory: preview.directory, expiresAt })
      const entry = preview.entry.split('/').map(encodeURIComponent).join('/')
      return {
        characterId: preview.characterId,
        formId: preview.formId,
        contentVersion: preview.contentVersion,
        bounds: preview.bounds,
        url: baseUrl + '/api/v1/previews/' + ticket + '/' + entry,
        expiresAt: new Date(expiresAt).toISOString()
      }
    }
    if (namespace === 'recognition') {
      requireValue(args.length === (['prepare', 'getState'].includes(method) ? 0 : 1))
      return backend.recognition[method](...args)
    }
    if (namespace === 'settings') {
      if (method === 'listConnections')
        return (await backend.settings.listConnections()).filter((item) => item.id !== 'builtin-up')
      if (method === 'saveConnection' || method === 'deleteConnection')
        requireValue((args[0]?.id ?? args[0]) !== 'builtin-up', 'invalid_connection')
    }
    if (namespace === 'assets' && method === 'upload') {
      const [source] = args
      requireValue(
        source &&
          (file !== undefined || typeof source.base64 === 'string') &&
          typeof source.name === 'string' &&
          typeof source.mediaType === 'string' &&
          IMPORT_PURPOSES.includes(source.purpose)
      )
      const metadata = { name: source.name, mediaType: source.mediaType }
      const input = file
        ? { kind: 'uploaded-file', path: file.path, ...metadata }
        : { kind: 'bytes', bytes: Buffer.from(source.base64, 'base64'), ...metadata }
      return imports.importAsset(input, source.purpose, source.draftId ?? null)
    }
    if (
      namespace === 'assets' &&
      [
        'createDraft',
        'renewDraft',
        'discardDraft',
        'removeDraftAssets',
        'addDraftAssets',
        'commitDraft',
        'removeLibraryItem',
        'listLibraryItems'
      ].includes(method)
    )
      return imports[method](...args)
    // 只允许固定的资源操作。各项独立受理，单张图片缺失不能阻断其它资源的续期。
    if (
      namespace === 'assets' &&
      ['accessBatch', 'renewLeases', 'releaseLeases'].includes(method)
    ) {
      const [items] = args
      requireValue(
        Array.isArray(items) && items.length > 0 && items.length <= LEASE_BATCH_SIZE,
        'invalid_lease_batch'
      )
      return Promise.all(
        items.map(async (item) => {
          try {
            if (method === 'accessBatch') return { value: await invoke('assets', 'access', [item]) }
            requireValue(
              ['draft', 'access'].includes(item?.kind) && typeof item.id === 'string',
              'invalid_lease'
            )
            const renew = method === 'renewLeases'
            let operation
            if (item.kind === 'draft') operation = renew ? 'renewDraft' : 'discardDraft'
            else operation = renew ? 'renewAccess' : 'releaseAccess'
            return { value: (await invoke('assets', operation, [item.id])) ?? null }
          } catch (error) {
            return { problem: problem(error) }
          }
        })
      )
    }
    if (namespace === 'assets' && method === 'releaseAccess') {
      const [ticket] = args
      const grant = grants.get(ticket)
      grants.delete(ticket)
      if (grant) await backend.assets.releaseWhenPossible(grant.owner)
      return
    }
    if (namespace === 'assets' && method === 'renewAccess') {
      const [ticket] = args
      const grant = grants.get(ticket)
      requireValue(grant && grant.expiresAt > Date.now(), 'asset_access_expired')
      const expiresAt = await backend.assets.renewOwner(grant.owner, 5 * 60 * 1000)
      requireValue(grants.get(ticket) === grant, 'asset_access_expired')
      grant.expiresAt = expiresAt
      return { expiresAt: new Date(grant.expiresAt).toISOString() }
    }
    if (namespace === 'assets' && method === 'access') {
      const asset = { id: args[0]?.id }
      const info = await backend.assets.inspect(asset)
      const entry = info.kind === 'directory' ? await backend.assets.packageEntry(asset) : null
      const ticket = randomBytes(24).toString('base64url')
      const expiresAt = Date.now() + 5 * 60 * 1000
      const owner = await backend.assets.createTemporaryOwner('access', [asset], 5 * 60 * 1000)
      if (closing) {
        await backend.assets.releaseWhenPossible(owner)
        throw failure('backend_closed', '后端已关闭。')
      }
      grants.set(ticket, { asset, expiresAt, owner })
      return {
        leaseId: ticket,
        // 入口保留包内路径，使 Live2D 的纹理、动作等相对请求仍落在同一短期授权下。
        url:
          baseUrl +
          '/api/v1/assets/' +
          ticket +
          (entry ? '/' + entry.split('/').map(encodeURIComponent).join('/') : ''),
        expiresAt: new Date(expiresAt).toISOString()
      }
    }
    return backend[namespace][method](...args)
  }
  const server = http.createServer(async (request, response) => {
    let disposeUpload
    try {
      const url = new URL(request.url, baseUrl)
      requireValue(
        request.headers.host === new URL(baseUrl).host && originAllowed(request),
        'forbidden_origin'
      )
      // 探测凭据只能访问此接口，不能用于业务调用、资源读取或事件订阅。
      if (request.method === 'GET' && url.pathname === '/api/v1/health') {
        if (
          !matches('Bearer ' + token, request.headers.authorization) &&
          !matches('Bearer ' + healthToken, request.headers.authorization)
        ) {
          send(
            response,
            401,
            { problem: { code: 'unauthorized', message: '探测凭据无效。', retryable: false } },
            request
          )
          return
        }
        send(response, 200, { backendRunId, status: closing ? 'stopping' : 'running' }, request)
        return
      }
      requireValue(!closing, 'backend_closed')
      if (request.method === 'OPTIONS') {
        response.writeHead(204, {
          'Access-Control-Allow-Origin': request.headers.origin ?? '',
          'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type',
          Vary: 'Origin'
        })
        response.end()
        return
      }
      if (request.method === 'GET' && url.pathname.startsWith('/api/v1/previews/')) {
        const [ticket, ...segments] = url.pathname.slice('/api/v1/previews/'.length).split('/')
        const grant = previews.get(ticket)
        requireValue(grant && grant.expiresAt > Date.now(), 'asset_access_expired')
        const member = segments.map(decodeURIComponent).join('/')
        const file = await containedPath(grant.directory, resourcePath(grant.directory, member))
        requireValue((await stat(file)).isFile(), 'asset_not_file')
        const bytes = await readFile(file)
        const headers = {
          'Content-Type':
            previewContentTypes[extname(member).toLowerCase()] ?? 'application/octet-stream',
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff'
        }
        if (request.headers.origin) headers['Access-Control-Allow-Origin'] = request.headers.origin
        response.writeHead(200, headers)
        response.end(bytes)
        return
      }
      // 浏览器 Audio 无法附加 Bearer 请求头；资源 URL 只授予一个资源的短期读取权。
      if (request.method === 'GET' && url.pathname.startsWith('/api/v1/assets/')) {
        const [ticket, ...segments] = url.pathname.slice('/api/v1/assets/'.length).split('/')
        const grant = grants.get(ticket)
        requireValue(grant && grant.expiresAt > Date.now(), 'asset_access_expired')
        const member =
          url.searchParams.get('file') ??
          (segments.length ? segments.map(decodeURIComponent).join('/') : undefined)
        // 校验票据后立即排队建立读取保护，不能在 inspect 的等待期间被并发释放并清理。
        const { info, bytes } = await backend.assets.readForAccess(grant.asset, member)
        const headers = {
          'Content-Type': member
            ? (previewContentTypes[extname(member).toLowerCase()] ?? 'application/octet-stream')
            : info.mediaType,
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
          'Accept-Ranges': 'bytes'
        }
        if (request.headers.origin) headers['Access-Control-Allow-Origin'] = request.headers.origin
        const range = request.headers.range?.match(/^bytes=(\d+)-(\d*)$/)
        if (range) {
          const start = Number(range[1])
          const end = range[2] ? Number(range[2]) : bytes.length - 1
          requireValue(start <= end && end < bytes.length, 'invalid_range')
          response.writeHead(206, {
            ...headers,
            'Content-Length': end - start + 1,
            'Content-Range': `bytes ${start}-${end}/${bytes.length}`
          })
          response.end(bytes.subarray(start, end + 1))
        } else {
          response.writeHead(200, { ...headers, 'Content-Length': bytes.length })
          response.end(bytes)
        }
        return
      }
      authorize(request)
      requireValue(request.method === 'POST', 'method_not_allowed')
      if (url.pathname === '/api/v1/command-session') {
        send(response, 200, { value: { sessionId: commands.open(eventOrigin(request)) } }, request)
        return
      }
      // 浏览器 WebSocket 也不能设置鉴权头，使用短期单次票据，避免把长期 token 放进 URL。
      if (url.pathname === '/api/v1/events-ticket') {
        const ticket = randomBytes(24).toString('base64url')
        tickets.set(ticket, {
          expiresAt: Date.now() + 15000,
          origin: eventOrigin(request)
        })
        send(
          response,
          200,
          { value: { url: baseUrl.replace(/^http/, 'ws') + '/api/v1/events?ticket=' + ticket } },
          request
        )
        return
      }
      const route = url.pathname.match(/^\/api\/v1\/call\/([a-z]+)\/([A-Za-z]+)$/)
      requireValue(
        route &&
          Object.hasOwn(API_METHODS, route[1]) &&
          Object.hasOwn(API_METHODS[route[1]], route[2]),
        'method_not_found'
      )
      const [, namespace, method] = route
      const payload = await body(request, namespace === 'assets' && method === 'upload')
      disposeUpload = payload.dispose
      const { command, file } = payload
      requireValue(Array.isArray(command?.args) && command.args.length <= 8)
      // 所有接口参数只能是 JSON。AbortSignal、宿主权限、回调和本机路径不从网络注入。
      requireValue(!JSON.stringify(command.args).includes('"__proto__"'), 'invalid_input')
      let pending
      if (API_METHODS[namespace][method]) {
        requireValue(
          typeof command.requestId === 'string' &&
            command.requestId.length > 0 &&
            command.requestId.length <= 200
        )
        const fileHash = file?.hash
        const material = fingerprint({
          namespace,
          method,
          args: command.args,
          fileHash,
          requestId: command.requestId
        })
        pending = commands.execute(eventOrigin(request), command, material, () =>
          dispatch(namespace, method, command, file)
        )
      } else {
        commands.acknowledge(eventOrigin(request), command)
        pending = Promise.resolve()
          .then(() => dispatch(namespace, method, command))
          .then((value) => ({ value: value ?? null }))
      }
      const result = await pending
      send(response, result.problem ? 409 : 200, result, request)
    } catch (error) {
      if (!response.headersSent) send(response, 400, { problem: problem(error) }, request)
      else response.destroy()
    } finally {
      await disposeUpload?.()
    }
  })
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  server.on('upgrade', (request, socket, head) => {
    try {
      const url = new URL(request.url, baseUrl)
      const ticket = url.searchParams.get('ticket')
      const entry = tickets.get(ticket)
      requireValue(
        !closing &&
          url.pathname === '/api/v1/events' &&
          request.headers.host === new URL(baseUrl).host &&
          originAllowed(request)
      )
      requireValue(
        entry && entry.expiresAt > Date.now() && entry.origin === eventOrigin(request),
        'unauthorized'
      )
      tickets.delete(ticket)
      ws.handleUpgrade(request, socket, head, (client) => ws.emit('connection', client))
    } catch {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
      socket.destroy()
    }
  })
  ws.on('connection', (client) => {
    /** @type {Map<string, ServerSubscription>} */
    const subscriptions = new Map()
    function deliver(value) {
      if (client.readyState !== 1) return
      // 慢客户端断开后重取完整快照；不无限积压事件，也不让客户端背压阻塞业务。
      if (client.bufferedAmount > 2 * 1024 * 1024) {
        client.close(1013, 'snapshot required')
        return
      }
      client.send(JSON.stringify(value))
    }
    client.on('message', async (raw) => {
      let id, registration
      try {
        const command = JSON.parse(raw.toString())
        requireValue(typeof command.id === 'string' && command.id.length <= 100)
        if (command.kind === 'unsubscribe') {
          const previous = subscriptions.get(command.id)
          subscriptions.delete(command.id)
          previous?.dispose?.()
          return
        }
        requireValue(command.kind === 'subscribe' && !subscriptions.has(command.id))
        id = command.id
        requireValue(
          subscriptions.size < 64,
          'subscription_capacity',
          '订阅数量已达上限，请关闭部分页面后重试。'
        )
        // observe 可能需要读盘；先登记占位，退订或断线才能让迟到的订阅立即释放。
        registration = {}
        subscriptions.set(id, registration)
        // 退订后同一个 ID 可以再次使用，旧订阅的快照或失败不能落到新订阅上。
        const publish = (event) => {
          if (subscriptions.get(id) === registration) deliver({ id, ...event })
        }
        const listener = (snapshot) => publish({ kind: 'snapshot', snapshot })
        let dispose
        if (command.topic === 'conversation' && command.updates === 'turns-v1')
          dispose = await backend.conversations.observeUpdates(command.key, (update) =>
            publish(update)
          )
        else if (command.topic === 'conversation')
          dispose = await backend.conversations.observe(command.key, listener)
        else if (command.topic === 'conversation-activity') {
          requireValue(command.key == null, 'invalid_activity_subscription')
          dispose = backend.conversations.observeActivity(listener)
        } else if (command.topic === 'chat-previews')
          dispose = backend.store.observePreviews(listener)
        else if (command.topic === 'characters')
          dispose = backend.characters.observeChanges(listener)
        else if (command.topic === 'performance')
          dispose = await backend.performance.observe(command.key, listener)
        else if (command.topic === 'connections')
          dispose = backend.settings.observeConnections(listener)
        else if (command.topic === 'settings') dispose = await backend.settings.observe(listener)
        else if (command.topic === 'setup')
          dispose = await backend.setup.observe(command.key, listener)
        else if (command.topic === 'backgrounds') dispose = backend.backgrounds.observe(listener)
        else if (['outfit-jobs', 'setup-jobs', 'background-jobs'].includes(command.topic)) {
          requireValue(
            ['summary', 'details'].includes(command.key),
            'invalid_download_subscription'
          )
          const service = {
            'outfit-jobs': backend.outfits,
            'setup-jobs': backend.setup,
            'background-jobs': backend.backgrounds
          }[command.topic]
          dispose = service.downloadJobs.observe(command.key, listener)
        } else if (command.topic === 'onboarding')
          dispose = await backend.onboarding.observe(listener)
        else if (command.topic === 'notices') {
          requireValue(command.key == null, 'invalid_notice_subscription')
          dispose = await backend.notices.observe(listener)
        } else if (command.topic === 'interactions')
          dispose = await backend.interactions.observe(listener)
        else throw failure('topic_unavailable', '订阅主题不存在。')
        if (client.readyState !== 1 || subscriptions.get(command.id) !== registration) dispose()
        else registration.dispose = dispose
      } catch (error) {
        if (id === undefined) {
          deliver({ kind: 'problem', problem: problem(error) })
          return
        }
        if (registration && subscriptions.get(id) !== registration) return
        subscriptions.delete(id)
        deliver({ kind: 'subscription-error', id, problem: problem(error) })
      }
    })
    client.on('error', () => {})
    client.on('close', () => {
      for (const item of subscriptions.values()) item.dispose?.()
      subscriptions.clear()
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })
  baseUrl = 'http://127.0.0.1:' + server.address().port
  const cleanup = setInterval(() => {
    commands.sweep()
    for (const [key, entry] of tickets) if (entry.expiresAt <= Date.now()) tickets.delete(key)
    for (const [key, entry] of previews) if (entry.expiresAt <= Date.now()) previews.delete(key)
    for (const [key, entry] of grants) {
      if (entry.expiresAt > Date.now()) continue
      grants.delete(key)
      void backend.assets.releaseWhenPossible(entry.owner)
    }
  }, 30000)
  cleanup.unref()
  return {
    baseUrl,
    token,
    healthProbe: { url: baseUrl + '/api/v1/health', token: healthToken, backendRunId },
    /** 停止接收命令并释放 HTTP/WS 连接；业务模块由宿主另外关闭。
     * @returns {Promise<void>} 监听已停止，传输资源已释放。
     */
    async close() {
      closing = true
      clearInterval(cleanup)
      commands.sweep(true)
      for (const grant of grants.values()) await backend.assets.releaseWhenPossible(grant.owner)
      grants.clear()
      previews.clear()
      for (const client of ws.clients) client.terminate()
      ws.close()
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
      for (const socket of sockets) socket.destroy()
    }
  }
}
