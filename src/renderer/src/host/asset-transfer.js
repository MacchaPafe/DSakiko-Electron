import { MAX_UPLOAD_BYTES } from '../../../shared/contracts/assets.js'
import { platformHost } from './platform.js'

/** @typedef {import('../backend/client.js').BackendClient} BackendClient */
/** @typedef {import('../../../backend/resources/interface.js').AssetInfo} AssetInfo */
/** @typedef {import('../../../shared/contracts/common.js').AssetRef} AssetRef */
/** @typedef {{purpose:import('../../../shared/contracts/assets.js').AssetPurpose,draftId:string,extensions?:string[],single?:boolean}} ImportOptions 文件选择约束，取消返回空数组。 */
/** @typedef {{signal?:AbortSignal,onProgress?:(state:{completed:number,total:number})=>void}} TransferOptions 按完成的文件数通报进度，取消等待不回滚已经登记的资源。 */
/**
 * @typedef {object} PlatformFiles 宿主只传递用户选择的内容或受控引用，路径不进入页面。
 * @property {(options:ImportOptions)=>Promise<AssetInfo[]>} [importLocal] 同机时合并选择和登记。
 * @property {(options:ImportOptions)=>Promise<Iterable<File>>} [pickFiles] 异机时返回可上传的文件。
 * @property {(file:File, draftId:string,signal?:AbortSignal)=>Promise<AssetInfo>|null} [tryLocalAttachment] 返回 null 表示走通用上传，原生失败不重发。
 * @property {(asset:AssetRef)=>Promise<boolean>} [saveChatArchive] 同机直接另存。
 * @property {(url:string)=>Promise<boolean>} [saveArchiveUrl] 仅在持有访问租约期间读取，完成或取消后返回。
 * @property {(input:{filename:string,content:string})=>Promise<boolean>} saveDiagnosticJson 保存本地生成的 JSON。
 * @property {(target:object)=>Promise<object|null>} [importOutfitDirectory] 选择本机模型目录。
 * @property {(request:object)=>Promise<void>} [dialogueFile] 定位工作文件或打开菜单。
 * @property {(id:string)=>Promise<void>} [openStorageFolder] 定位已知的存储目录。
 */

/**
 * @typedef {object} AssetTransfer
 * @property {(options:ImportOptions,transfer?:TransferOptions)=>Promise<AssetInfo[]>} importFiles 选择并导入文件。
 * @property {(file:Blob, source:{purpose:ImportOptions['purpose'],draftId:string,name?:string},options?:{signal?:AbortSignal})=>Promise<AssetInfo>} upload 传输已有文件，匿名 Blob 需给出文件名。
 * @property {(asset:AssetRef)=>Promise<boolean>} saveChatArchive 保存归档，用户取消返回 false。
 * @property {(file:Blob)=>void} checkSize 申请草稿前可先拒绝过大附件。
 */
/**
 * @param {BackendClient} client 与当前草稿同属一个后端的业务连接。
 * @param {PlatformFiles} files 当前设备的文件能力。
 * @returns {AssetTransfer} 跨端资源传输。编辑器和会话继续持有草稿，传输结束不代表提交。
 */
export function assetTransfer(client, files = platformHost().files) {
  function checkSize(file) {
    if (file.size > MAX_UPLOAD_BYTES) throw new Error('单个附件最多 64 MiB。')
  }

  async function upload(file, { purpose, draftId, name = file.name }, { signal } = {}) {
    signal?.throwIfAborted()
    checkSize(file)
    if (purpose === 'attachment') {
      const local = files.tryLocalAttachment?.(
        file,
        client.assets.currentDraftId?.(draftId) ?? draftId,
        signal
      )
      if (local) {
        const info = await local
        client.assets.rememberDraftAssets?.(draftId, [info.asset])
        return info
      }
    }
    const mediaType = file.type || 'application/octet-stream'
    return client.assets.uploadFile(file, { purpose, draftId, name, mediaType }, { signal })
  }

  /** @param {ImportOptions} options 文件选择参数。 @param {TransferOptions} transfer 批次状态。 */
  async function importFiles(options, { signal, onProgress } = {}) {
    signal?.throwIfAborted()
    if (files.importLocal) {
      const draftId = client.assets.currentDraftId?.(options.draftId) ?? options.draftId
      const imported = await files.importLocal({ ...options, draftId })
      client.assets.rememberDraftAssets?.(
        options.draftId,
        imported.map((info) => info.asset)
      )
      signal?.throwIfAborted()
      onProgress?.({ completed: imported.length, total: imported.length })
      return imported
    }
    if (!files.pickFiles) throw new Error('当前设备不支持选择文件。')
    const selected = Array.from(await files.pickFiles(options))
    signal?.throwIfAborted()
    if (options.single && selected.length > 1) throw new Error('请只选择一个文件。')
    for (const file of selected) checkSize(file)
    const imported = []
    for (const file of selected) {
      imported.push(await upload(file, options, { signal }))
      onProgress?.({ completed: imported.length, total: selected.length })
    }
    return imported
  }

  async function saveChatArchive(asset) {
    if (files.saveChatArchive) return files.saveChatArchive(asset)
    if (!files.saveArchiveUrl) throw new Error('当前设备不支持保存对话归档。')
    const access = await client.assets.access(asset)
    try {
      return await files.saveArchiveUrl(access.url)
    } finally {
      // 清理故障不能诱导用户再次导出。
      await client.assets.releaseAccess(access.leaseId).catch(() => {})
    }
  }

  return { importFiles, upload, saveChatArchive, checkSize }
}
