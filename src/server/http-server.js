import { inspectModelFolder } from '../backend/live2d-import/interface.js'
import { openDeviceService } from './device-service.js'
import { EventConnections } from './event-connections.js'
import { CommandSessions } from './command-sessions.js'
import { DRAFT_TTL, ResourceImports } from '../backend/resources/imports.js'
import { readUpload } from './upload.js'
import { Buffer } from 'node:buffer'
import { URL } from 'node:url'
import { setInterval, clearInterval, setTimeout, clearTimeout } from 'node:timers'
import { loggedOperation } from '../backend/core/operation-log.js'
import http from 'node:http'
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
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

/** @typedef {{session: {deviceId:string,expiresAt:number}|null, order?:import('./event-connections.js').EventOrder, expiresAt: number, origin: string | null}} EventTicket 一次性 WebSocket 握手票据，绑定获取时的页面来源。 */
/** @typedef {{deviceId:string|null, serviceUrl:string, owner: string, asset: import('../shared/contracts/common.js').AssetRef, expiresAt: number}} AssetGrant 仅允许读取一个资源的短期凭证。 */
/** @typedef {{dispose?: () => void}} ServerSubscription 先占位，再异步取得后端取消能力，防止订阅中途断线漏释放。 */

/** 长度相同后使用恒定时间比较；任何凭证内容都不进入错误说明。 */
function matches(secret, supplied) {
  const left = Buffer.from(secret)
  const right = Buffer.from(supplied ?? '')
  return left.length === right.length && timingSafeEqual(left, right)
}

/** 先限制请求总大小，再解析 JSON 或附件表单。 */
async function body(request, acceptsFile, limit = 8 * 1024 * 1024) {
  if (acceptsFile && request.headers['content-type']?.startsWith('multipart/form-data;'))
    return readUpload(request)
  const chunks = []
  let size = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    requireValue(size <= limit, 'request_too_large')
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
 * @param {{ port?: number, origins?: string[], token?: string, deviceRoot?:string, webRoot?:string, now?:()=>number, onDeviceError?:(error:Error)=>void }} [options] 明确允许的页面来源；端口缺省由系统分配。
 * @returns {Promise<{ baseUrl: string, token: string, deviceStatus:()=>{phone:string,webUI:string,connected:number}|null, manageDevices?: import('../shared/contracts/api.js').DesktopHost['manageDevices'], healthProbe: import('../shared/contracts/api.js').HostProbe, close: () => Promise<void> }>} 可信宿主 bootstrap、只读探测凭据与关闭能力。
 */
export async function startHttpServer(
  backend,
  {
    port = 0,
    origins = [],
    deviceRoot,
    webRoot,
    onDeviceError,
    now = Date.now,
    token = randomBytes(32).toString('base64url')
  } = {}
) {
  const events = new EventConnections(now)
  const commands = new CommandSessions()
  const imports = backend.imports ?? new ResourceImports(backend.assets)
  /** @type {Map<string, EventTicket>} */
  const tickets = new Map()
  /** @type {Map<string, AssetGrant>} */
  const grants = new Map()
  const previews = new Map()
  const previewManifests = new Map()
  function previewManifest(preview) {
    const key = JSON.stringify([preview.directory, preview.entry, preview.contentVersion])
    if (!previewManifests.has(key)) {
      const pending = inspectModelFolder(preview.directory, undefined, preview.entry)
        .then((info) => info.manifest)
        .catch(() => {
          previewManifests.delete(key)
        })
      previewManifests.set(key, pending)
    }
    return previewManifests.get(key)
  }
  const allowedOrigins = new Set(origins)
  const sockets = new Set()
  const drafts = new Map()
  // 单份附件上限 64 MiB。按设备在读取请求体之前占位，两次并发最多暂存 128 MiB 文件。
  const uploads = new Map()
  let devices
  let baseUrl
  let closing = false
  const backendRunId = randomUUID()
  const healthToken = randomBytes(32).toString('base64url')
  const ws = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 })
  function endpoint(request) {
    return request.gateway?.endpoint ?? baseUrl
  }
  function active(session) {
    return !closing && (!session || devices.authority.valid(session))
  }
  function revoke(deviceId) {
    events.revoke(deviceId)
    commands.revoke(deviceId)
    for (const client of ws.clients) if (client.session?.deviceId === deviceId) client.terminate()
    for (const [key, value] of tickets)
      if (value.session?.deviceId === deviceId) tickets.delete(key)
    for (const [key, value] of previews) if (value.deviceId === deviceId) previews.delete(key)
    for (const [key, value] of grants)
      if (value.deviceId === deviceId) {
        grants.delete(key)
        void backend.assets.releaseWhenPossible(value.owner)
      }
    for (const [key, value] of drafts)
      if (value.deviceId === deviceId) {
        drafts.delete(key)
        void imports.discardDraft(key).catch((error) => problem(error))
      }
    const id = backend.recognition?.getState(deviceId).requestId
    if (id) backend.recognition.cancel(id, deviceId)
  }
  // 网卡离线只清理指向该地址的临时票据。保留其他网卡连接和设备的命令回执。
  function disconnectEndpoints(endpoints) {
    for (const [key, value] of tickets)
      if (endpoints.has(value.session?.endpoint)) tickets.delete(key)
    for (const [key, value] of previews) if (endpoints.has(value.serviceUrl)) previews.delete(key)
    for (const [key, value] of grants)
      if (endpoints.has(value.serviceUrl)) {
        grants.delete(key)
        void backend.assets.releaseWhenPossible(value.owner)
      }
  }
  function originAllowed(request) {
    if (request.gateway)
      return (
        request.gateway.isOpen() &&
        (request.headers.origin === endpoint(request) ||
          (!request.headers.origin &&
            (request.gateway.tls || (request.method === 'GET' && !request.headers.upgrade))))
      )
    return !request.headers.origin || allowedOrigins.has(request.headers.origin)
  }
  function eventOrigin(request) {
    const origin = request.headers.origin ?? null
    if (request.gateway) return origin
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
    requireValue(request.headers.host === new URL(endpoint(request)).host, 'invalid_host')
    if (request.gateway)
      return devices.authority.authorize(request.headers.authorization, endpoint(request))
    requireValue(matches('Bearer ' + token, request.headers.authorization), 'unauthorized')
    return null
  }
  /** 仅分派已由路由白名单核准的方法；资源上传将传输数据转换为后端材料。 */
  function dispatch(session, namespace, method, command, file) {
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
    return loggedOperation(
      'backend',
      operation,
      () => invoke(session, namespace, method, args, file),
      {
        trace,
        origin: {
          client: tag(session?.deviceId ?? clientId),
          session: tag(sessionId),
          request: tag(requestId)
        },
        notify: !backgroundPreview,
        failureLevel: backgroundPreview ? 'WARN' : undefined
      }
    )
  }
  async function invoke(session, namespace, method, args, file) {
    requireValue(active(session), 'unauthorized')
    const deviceId = session?.deviceId ?? null
    const serviceUrl = session?.endpoint ?? baseUrl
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
      const manifest = args[1]?.modelManifest === true ? await previewManifest(preview) : undefined
      const ticket = randomBytes(24).toString('base64url')
      const expiresAt = Date.now() + 5 * 60 * 1000
      requireValue(active(session), 'unauthorized')
      previews.set(ticket, { serviceUrl, deviceId, directory: preview.directory, expiresAt })
      const entry = preview.entry.split('/').map(encodeURIComponent).join('/')
      return {
        characterId: preview.characterId,
        formId: preview.formId,
        contentVersion: preview.contentVersion,
        bounds: preview.bounds,
        manifest,
        url: serviceUrl + '/api/v1/previews/' + ticket + '/' + entry,
        expiresAt: new Date(expiresAt).toISOString()
      }
    }
    if (namespace === 'recognition') {
      requireValue(args.length === (['prepare', 'getState'].includes(method) ? 0 : 1))
      if (method === 'transcribe')
        return backend.recognition.transcribe(args[0], undefined, deviceId)
      if (method === 'prepare') return backend.recognition.prepare(undefined, deviceId)
      if (method === 'cancel') return backend.recognition.cancel(args[0], deviceId)
      return backend.recognition.getState(deviceId)
    }
    if (namespace === 'settings') {
      if (method === 'listConnections')
        return (await backend.settings.listConnections()).filter((item) => item.id !== 'builtin-up')
      if (method === 'saveConnection' || method === 'deleteConnection')
        requireValue((args[0]?.id ?? args[0]) !== 'builtin-up', 'invalid_connection')
    }
    if (namespace === 'assets' && method === 'createDraft') {
      const result = await imports.createDraft(...args)
      if (!active(session)) {
        await imports.discardDraft(result.draftId)
        throw failure('unauthorized', '设备已断开。')
      }
      drafts.set(result.draftId, { deviceId, expiresAt: Date.now() + DRAFT_TTL })
      return result
    }
    if (
      namespace === 'assets' &&
      [
        'renewDraft',
        'discardDraft',
        'removeDraftAssets',
        'addDraftAssets',
        'commitDraft',
        'upload'
      ].includes(method)
    ) {
      const id = method === 'upload' ? args[0]?.draftId : args[0]
      if (id != null) {
        const draft = drafts.get(id)
        requireValue(draft && draft.deviceId === deviceId, 'lease_expired', '资源草稿已失效。')
        draft.expiresAt = Date.now() + DRAFT_TTL
      }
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
        'renewDraft',
        'discardDraft',
        'removeDraftAssets',
        'addDraftAssets',
        'commitDraft',
        'removeLibraryItem',
        'listLibraryItems'
      ].includes(method)
    ) {
      const result = await imports[method](...args)
      if (method === 'discardDraft' || (method === 'commitDraft' && result.released))
        drafts.delete(args[0])
      return result
    }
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
            if (method === 'accessBatch')
              return { value: await invoke(session, 'assets', 'access', [item]) }
            requireValue(
              ['draft', 'access'].includes(item?.kind) && typeof item.id === 'string',
              'invalid_lease'
            )
            const renew = method === 'renewLeases'
            let operation
            if (item.kind === 'draft') operation = renew ? 'renewDraft' : 'discardDraft'
            else operation = renew ? 'renewAccess' : 'releaseAccess'
            return { value: (await invoke(session, 'assets', operation, [item.id])) ?? null }
          } catch (error) {
            return { problem: problem(error) }
          }
        })
      )
    }
    if (namespace === 'assets' && method === 'releaseAccess') {
      const [ticket] = args
      const grant = grants.get(ticket)
      if (grant?.deviceId !== deviceId) return
      grants.delete(ticket)
      if (grant) await backend.assets.releaseWhenPossible(grant.owner)
      return
    }
    if (namespace === 'assets' && method === 'renewAccess') {
      const [ticket] = args
      const grant = grants.get(ticket)
      requireValue(
        grant && grant.deviceId === deviceId && grant.expiresAt > Date.now(),
        'asset_access_expired'
      )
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
      // 列表缩略图、音频等只需要票据。仅允许服务端为实际的模型包提供派生数据。
      let metadata
      if (entry && info.purpose === 'live2d' && args[0]?.modelManifest === true) {
        metadata = await backend.assets.modelMetadata(asset).catch(() => undefined)
      }
      if (
        !entry &&
        args[0]?.offlineFile === true &&
        ['avatar', 'chat-image', 'audio', 'attachment'].includes(info.purpose)
      ) {
        try {
          const bytes = await backend.assets.read(asset)
          metadata = {
            file: {
              digest: createHash('sha256').update(bytes).digest('hex'),
              size: bytes.byteLength,
              type: info.mediaType
            }
          }
        } catch (error) {
          await backend.assets.releaseWhenPossible(owner)
          throw error
        }
      }
      if (!active(session)) {
        await backend.assets.releaseWhenPossible(owner)
        if (closing) throw failure('backend_closed', '后端已关闭。')
        throw failure('unauthorized', '设备已断开。')
      }
      grants.set(ticket, { serviceUrl, deviceId, asset, expiresAt, owner })
      return {
        ...metadata,
        leaseId: ticket,
        // 入口保留包内路径，使 Live2D 的纹理、动作等相对请求仍落在同一短期授权下。
        url:
          serviceUrl +
          '/api/v1/assets/' +
          ticket +
          (entry ? '/' + entry.split('/').map(encodeURIComponent).join('/') : ''),
        expiresAt: new Date(expiresAt).toISOString()
      }
    }
    return backend[namespace][method](...args)
  }
  async function handleRequest(request, response) {
    let releaseUpload
    let disposeUpload
    try {
      const url = new URL(request.url, endpoint(request))
      requireValue(
        request.headers.host === new URL(endpoint(request)).host && originAllowed(request),
        'forbidden_origin'
      )
      // 探测凭据只能访问此接口，不能用于业务调用、资源读取或事件订阅。
      if (request.method === 'GET' && url.pathname === '/api/v1/health') {
        if (request.gateway) authorize(request)
        else if (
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
        requireValue(
          grant && grant.serviceUrl === endpoint(request) && grant.expiresAt > Date.now(),
          'asset_access_expired'
        )
        const member = segments.map(decodeURIComponent).join('/')
        const file = await containedPath(grant.directory, resourcePath(grant.directory, member))
        requireValue((await stat(file)).isFile(), 'asset_not_file')
        const bytes = await readFile(file)
        if (grant.deviceId)
          requireValue(devices.authority.paired(grant.deviceId), 'asset_access_expired')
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
        requireValue(
          grant && grant.serviceUrl === endpoint(request) && grant.expiresAt > Date.now(),
          'asset_access_expired'
        )
        const member =
          url.searchParams.get('file') ??
          (segments.length ? segments.map(decodeURIComponent).join('/') : undefined)
        // 校验票据后立即排队建立读取保护，不能在 inspect 的等待期间被并发释放并清理。
        const { info, bytes } = await backend.assets.readForAccess(grant.asset, member)
        // 已获准的读取有独立保护。切换舞台释放租约只阻止新请求，撤销设备则阻止迟到的响应。
        if (grant.deviceId)
          requireValue(devices.authority.paired(grant.deviceId), 'asset_access_expired')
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
      const exchange =
        request.gateway && url.pathname.match(/^\/api\/v1\/auth\/(pair|challenge|session|nearby)$/)
      if (exchange && request.method === 'POST') {
        requireValue(request.gateway.allow(), 'too_many_requests')
        const { command } = await body(request, false, 4096)
        const value = await devices.authority.exchange(
          exchange[1],
          command,
          endpoint(request),
          request.gateway.isOpen
        )
        send(response, 200, { value }, request)
        return
      }
      const session = authorize(request)
      const deviceId = session?.deviceId ?? null
      const scope = JSON.stringify([deviceId, eventOrigin(request)])
      requireValue(request.method === 'POST', 'method_not_allowed')
      if (url.pathname === '/api/v1/command-session') {
        send(response, 200, { value: { sessionId: commands.open(scope, deviceId) } }, request)
        return
      }
      // 浏览器 WebSocket 也不能设置鉴权头，使用短期单次票据，避免把长期 token 放进 URL。
      if (url.pathname === '/api/v1/events-ticket') {
        // 断线后借订阅握手核对写入窗口，避免页面已恢复却要等下一次用户操作才发现窗口失效。
        let commandSessionExpired = false
        let order
        if (request.headers['content-type']?.startsWith('application/json')) {
          const { command } = await body(request, false, 4096)
          requireValue(active(session), 'unauthorized')
          order = events.order(session, command?.event)
          if (command?.commandSession) commandSessionExpired = !commands.acknowledge(scope, command)
        }
        const ticket = randomBytes(24).toString('base64url')
        tickets.set(ticket, {
          session,
          order,
          expiresAt: Date.now() + 15000,
          origin: eventOrigin(request)
        })
        send(
          response,
          200,
          {
            value: {
              commandSessionExpired,
              url: endpoint(request).replace(/^http/, 'ws') + '/api/v1/events?ticket=' + ticket
            }
          },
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
      const upload = namespace === 'assets' && method === 'upload'
      if (upload && session) {
        const count = uploads.get(deviceId) ?? 0
        requireValue(count < 2, 'upload_capacity', '请等待当前设备的上传完成。')
        uploads.set(deviceId, count + 1)
        releaseUpload = () => {
          const left = uploads.get(deviceId) - 1
          if (left) uploads.set(deviceId, left)
          else uploads.delete(deviceId)
        }
      }
      const payload = await body(request, upload)
      disposeUpload = payload.dispose
      requireValue(active(session), 'unauthorized')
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
        pending = commands.execute(scope, command, material, () =>
          dispatch(session, namespace, method, command, file)
        )
      } else {
        commands.acknowledge(scope, command)
        pending = Promise.resolve()
          .then(() => dispatch(session, namespace, method, command))
          .then((value) => ({ value: value ?? null }))
      }
      const result = await pending
      requireValue(active(session), 'unauthorized')
      send(response, result.problem ? 409 : 200, result, request)
    } catch (error) {
      if (!response.headersSent) send(response, 400, { problem: problem(error) }, request)
      else response.destroy()
    } finally {
      await disposeUpload?.()
      releaseUpload?.()
    }
  }
  const server = http.createServer(handleRequest)
  function trackSocket(socket) {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  }
  function upgrade(request, socket, head) {
    try {
      const url = new URL(request.url, endpoint(request))
      const ticket = url.searchParams.get('ticket')
      const entry = tickets.get(ticket)
      requireValue(
        !closing &&
          url.pathname === '/api/v1/events' &&
          request.headers.host === new URL(endpoint(request)).host &&
          originAllowed(request)
      )
      requireValue(
        entry &&
          (entry.session?.endpoint ?? baseUrl) === endpoint(request) &&
          active(entry.session) &&
          entry.expiresAt > Date.now() &&
          entry.origin === eventOrigin(request),
        'unauthorized'
      )
      tickets.delete(ticket)
      // 签发票据后可能已有更新连接完成握手，拒绝迟到升级，不影响当前连接。
      events.check(entry.order)
      ws.handleUpgrade(request, socket, head, (client) => {
        client.session = entry.session
        ws.emit('connection', client, entry.order)
      })
    } catch (error) {
      if (error.problem?.code === 'connection_replaced')
        return socket.end('HTTP/1.1 409 Conflict\r\nConnection: close\r\n\r\n')
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
      socket.destroy()
    }
  }
  ws.on('connection', (client, order) => {
    /** @type {Map<string, ServerSubscription>} */
    const subscriptions = new Map()
    let retired = false
    let forcedClose
    client.lastReceivedAt = now()
    client.lastSentAt = null
    function retire() {
      if (retired) return
      retired = true
      for (const item of subscriptions.values()) {
        try {
          item.dispose?.()
        } catch (error) {
          // 单个观察者异常不能阻塞其余退订或破坏新连接的安装。
          problem(error)
        }
      }
      subscriptions.clear()
    }
    function replace() {
      // 失联的旧端可能收不到关闭帧。立即退订，只给关闭握手留短暂的发送时间。
      retire()
      client.close(4009, 'connection_replaced')
      forcedClose = setTimeout(() => client.terminate(), 1000)
      forcedClose.unref()
    }
    const release = events.accept(order, replace)
    function deliver(value) {
      if (retired || client.readyState !== 1) return
      if (!active(client.session)) return client.terminate()
      // 慢客户端断开后重取完整快照；不无限积压事件，也不让客户端背压阻塞业务。
      if (client.bufferedAmount > 2 * 1024 * 1024) {
        client.close(1013, 'snapshot required')
        return
      }
      client.send(JSON.stringify(value))
      client.lastSentAt = now()
    }
    client.on('message', async (raw) => {
      if (retired) return
      if (!active(client.session)) return client.terminate()
      let id, registration
      try {
        const command = JSON.parse(raw.toString())
        requireValue(typeof command.id === 'string' && command.id.length <= 100)
        client.lastReceivedAt = now()
        if (command.kind === 'probe') {
          deliver({ kind: 'probe-ack', id: command.id })
          return
        }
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
          dispose = await backend.performance.observe(
            command.key,
            listener,
            client.session?.capabilities?.includes('guide-window')
          )
        else if (command.topic === 'connections')
          dispose = backend.settings.observeConnections(listener)
        else if (command.topic === 'settings') dispose = await backend.settings.observe(listener)
        else if (command.topic === 'setup')
          dispose = await backend.setup.observe(command.key, listener)
        else if (command.topic === 'speech-runtime')
          dispose = backend.speech.observeRuntime(listener)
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
      clearTimeout(forcedClose)
      release?.()
      retire()
    })
  })
  async function listen(listener, listenPort) {
    listener.on('connection', trackSocket)
    listener.on('upgrade', upgrade)
    await new Promise((resolve, reject) => {
      listener.once('error', reject)
      listener.listen(listenPort, '127.0.0.1', resolve)
    })
    return listener.address().port
  }
  baseUrl = 'http://127.0.0.1:' + (await listen(server, port))
  if (deviceRoot) {
    // 身份损坏只关闭设备入口，不覆盖旧设备表。
    try {
      devices = await openDeviceService({
        root: deviceRoot,
        webRoot,
        onRevoke: revoke,
        onDisconnect: disconnectEndpoints,
        now,
        handleRequest,
        upgrade
      })
    } catch {
      await devices?.close()
      devices = undefined
      const error = failure(
        'device_service_unavailable',
        '设备连接服务无法启动，请检查本机身份和设备记录。'
      )
      if (!onDeviceError) {
        server.close()
        throw error
      }
      onDeviceError(error)
    }
  }
  const cleanup = setInterval(() => {
    devices?.authority?.sweep()
    events.sweep()
    for (const client of ws.clients) if (!active(client.session)) client.terminate()
    for (const [key, value] of drafts) if (value.expiresAt <= Date.now()) drafts.delete(key)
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
    manageDevices: devices?.manage.bind(devices),
    deviceStatus() {
      const status = devices?.status()
      if (!status) return null
      const ids = new Set()
      for (const client of ws.clients) {
        if (client.session && client.readyState === client.OPEN && active(client.session))
          ids.add(client.session.deviceId)
      }
      return { ...status, connected: ids.size }
    },
    healthProbe: { url: baseUrl + '/api/v1/health', token: healthToken, backendRunId },
    /** 停止接收命令并释放 HTTP/WS 连接；业务模块由宿主另外关闭。
     * @returns {Promise<void>} 监听已停止，传输资源已释放。
     */
    async close() {
      closing = true
      clearInterval(cleanup)
      await devices?.close()
      commands.sweep(true)
      for (const grant of grants.values()) await backend.assets.releaseWhenPossible(grant.owner)
      grants.clear()
      previews.clear()
      for (const client of ws.clients) client.terminate()
      ws.close()
      for (const socket of sockets) socket.destroy()
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    }
  }
}
