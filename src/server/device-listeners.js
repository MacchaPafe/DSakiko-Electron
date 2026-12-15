import http from 'node:http'
import https from 'node:https'
import { webContent } from './web-content.js'
import { join, extname } from 'node:path'

/** @param {string} address 网卡 IP。 @returns {string} 用于 URL 的主机名。 */
export function hostLiteral(address) {
  return address.includes(':') ? '[' + address + ']' : address
}

const types = {
  '.js': 'text/javascript',
  '.wasm': 'application/wasm',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.html': 'text/html; charset=utf-8'
}

// 只允许独立 web 构建的入口和固定资源。不要把主进程、桌面入口、调试文件映射到静态目录。
async function serve(root, path, request, response, origin) {
  const index = path === '/' || path === '/connect'
  const name = index ? 'index.html' : path.slice(1)
  const type = types[extname(name)]
  if (
    !root ||
    !type ||
    (!index &&
      name !== 'live2d.min.js' &&
      name !== 'cubism/core5/live2dcubismcore.min.js' &&
      !/^assets\/(?:[a-zA-Z0-9_-]+|cubism[24]\.es-[\w-]+)\.(?:css|js|png|svg|webp|woff2|wasm)$/.test(
        name
      ))
  ) {
    response.writeHead(404).end()
    return
  }
  try {
    const { bytes, status, headers } = await webContent(join(root, name), request, index)
    response.writeHead(status, {
      'Content-Type': type,
      ...headers,
      'Content-Security-Policy':
        "default-src 'self'; script-src 'self' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' data:; media-src 'self' blob:; connect-src 'self' " +
        origin.replace(/^http:/, 'ws:') +
        "; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
    })
    response.end(bytes)
  } catch {
    response.writeHead(404).end()
  }
}

// 按来源地址限制未认证的握手，限制计数表本身的大小。允许等待电脑确认时轮询。
function limiter() {
  const buckets = new Map()
  return (ip) => {
    const now = Date.now()
    let item = buckets.get(ip)
    if (!item || item.until <= now) {
      if (buckets.size >= 1024)
        for (const [key, value] of buckets) if (value.until <= now) buckets.delete(key)
      if (buckets.size >= 1024) return false
      item = { until: now + 60000, count: 0 }
      buckets.set(ip, item)
    }
    return ++item.count <= 180
  }
}

/**
 * 成组启动。任何一个地址绑定失败都撤销这一组，避免桌面显示未开启时别的网卡仍可连接。
 * @param {object} options 监听设置、私有 TLS 身份及共用请求入口。
 * @returns {Promise<object>} 只有持久化成功后才能启用整组监听。
 */
export async function bindDevices({ config, identity, handleRequest, upgrade, webRoot }) {
  const servers = []
  const sockets = new Set()
  const allow = limiter()
  let active = false
  const isOpen = () => active
  async function close() {
    active = false
    for (const socket of sockets) socket.destroy()
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))))
  }
  async function bind(address, port, tls) {
    const listener = tls
      ? https.createServer({ key: identity.key, cert: identity.cert, minVersion: 'TLSv1.3' })
      : http.createServer()
    servers.push(listener)
    listener.maxConnections = 256
    listener.on('connection', (socket) => {
      sockets.add(socket)
      socket.on('close', () => sockets.delete(socket))
    })
    function prepare(request) {
      const { localAddress, localPort, remoteAddress } = request.socket
      if (!active || !localAddress) return false
      const host = hostLiteral(localAddress) + ':' + localPort
      if (request.headers.host !== host) return false
      const endpoint = (tls ? 'https://' : 'http://') + host
      // 此标记只由监听器写入，绝不信任客户端声明的协议或转发地址。
      request.gateway = { endpoint, isOpen, tls, allow: () => allow(remoteAddress) }
      return true
    }
    listener.on('request', (req, res) => {
      if (!prepare(req)) return res.writeHead(403).end()
      res.setHeader('Referrer-Policy', 'no-referrer')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
      const path = req.url.split('?')[0]
      if (!tls && req.method === 'GET' && !path.startsWith('/api/'))
        return void serve(webRoot, path, req, res, req.gateway.endpoint)
      // 即使用户上传了主动内容，导航到资源 URL 也不能取得同源脚本权限。
      res.setHeader(
        'Content-Security-Policy',
        "sandbox; default-src 'none'; frame-ancestors 'none'"
      )
      void handleRequest(req, res)
    })
    listener.on('upgrade', (req, socket, head) => {
      if (!prepare(req)) return socket.destroy()
      upgrade(req, socket, head)
    })
    await new Promise((resolve, reject) => {
      listener.once('error', reject)
      listener.listen(port, address, resolve)
    })
    return listener.address().port
  }
  try {
    const hosts = config.single ? [...new Set(['127.0.0.1', config.address])] : ['0.0.0.0']
    let { webPort, tlsPort } = config
    for (const address of hosts) {
      webPort = await bind(address, webPort, false)
      tlsPort = await bind(address, tlsPort, true)
    }
    return {
      webPort,
      tlsPort,
      close,
      activate() {
        active = true
      }
    }
  } catch (error) {
    await close()
    throw error
  }
}
