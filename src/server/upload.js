import busboy from 'busboy'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { failure, problem, requireValue } from '../backend/core/support.js'
import { MAX_UPLOAD_BYTES } from '../shared/contracts/assets.js'

const commandLimit = 64 * 1024
const envelopeLimit = MAX_UPLOAD_BYTES + commandLimit + 16 * 1024

async function* boundedBody(request) {
  let size = 0
  // 表单超限时让 HTTP 层仍能返回问题码。
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    requireValue(size <= envelopeLimit, 'request_too_large')
    yield chunk
  }
}

/**
 * 只接收一个命令和一个文件。路径由服务端生成，客户端文件名只作为展示元数据。
 * @param {import('node:http').IncomingMessage} request 已鉴权的上传请求。
 * @param {string} [root] 接收临时目录的父目录。
 * @returns {Promise<{command:object,file:{path:string,hash:string},dispose:()=>Promise<void>}>} 临时文件保留到命令执行结束，重试也各自清理。
 */
export async function readUpload(request, root = tmpdir()) {
  const length = request.headers['content-length']
  if (length !== undefined) requireValue(Number(length) <= envelopeLimit, 'request_too_large')
  const directory = await mkdtemp(join(root, 'dsakiko-upload-'))
  const path = join(directory, 'content')
  const hash = createHash('sha256')
  const dispose = () =>
    rm(directory, { recursive: true, force: true, maxRetries: 3 }).catch((error) => {
      problem(error, { operation: 'assets.uploadCleanup', notify: false })
    })
  let writing
  let writeError
  try {
    const parser = busboy({
      headers: request.headers,
      limits: {
        fields: 1,
        files: 1,
        parts: 3,
        fieldSize: commandLimit,
        fileSize: MAX_UPLOAD_BYTES + 1
      }
    })
    let json
    let invalid = false
    let oversized = false
    const rejectExtra = () => {
      invalid = true
    }
    parser
      .on('partsLimit', rejectExtra)
      .on('fieldsLimit', rejectExtra)
      .on('filesLimit', rejectExtra)
    parser.on('field', (name, value, info) => {
      if (name !== 'command' || info.valueTruncated) invalid = true
      json = value
    })
    parser.on('file', (name, stream) => {
      if (name !== 'file') invalid = true
      stream.on('limit', () => {
        oversized = true
      })
      stream.on('data', (chunk) => hash.update(chunk))
      writing = pipeline(stream, createWriteStream(path, { flags: 'wx', mode: 0o600 })).catch(
        (error) => {
          writeError = error
          parser.destroy(error)
        }
      )
    })
    await pipeline(boundedBody(request), parser)
    await writing
    if (writeError) throw writeError
    requireValue(!oversized, 'asset_too_large', '单个上传文件最多 64 MiB。')
    requireValue(!invalid && json && writing)
    return { command: JSON.parse(json), file: { path, hash: hash.digest('hex') }, dispose }
  } catch (error) {
    await writing
    await dispose()
    if (error.problem || error.code === 'ENOSPC') throw error
    throw failure('invalid_input', '附件表单无效。')
  }
}
