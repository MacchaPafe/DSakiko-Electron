/** @typedef {'chat-image' | 'avatar' | 'attachment' | 'workspace' | 'model' | 'live2d' | 'audio' | 'archive' | 'temporary'} AssetPurpose 资源的业务用途，不包含磁盘位置。 */

/** 客户端可以申请的导入用途；临时工作材料仅供后端创建。 */
export const IMPORT_PURPOSES = [
  'chat-image',
  'avatar',
  'attachment',
  'model',
  'live2d',
  'audio',
  'archive'
]

/** 单次跨端上传的文件上限。表单自身的命令和边界单独限长。 */
export const MAX_UPLOAD_BYTES = 64 * 1024 * 1024

/** 单次租约请求的上限，更大的前端集合由客户端分批送达。 */
export const LEASE_BATCH_SIZE = 128

/** @typedef {{digest:string, size:number}} ModelFile 由服务端根据原始字节计算的 SHA-256 和字节数。 */
/**
 * @typedef {object} ModelManifest 同一版本的模型可跨短期票据复用。文件名沿用入口内的相对引用。
 * @property {1} version
 * @property {string} revision 整包内容指纹。
 * @property {ModelFile} entry
 * @property {Record<string, ModelFile>} files
 */
