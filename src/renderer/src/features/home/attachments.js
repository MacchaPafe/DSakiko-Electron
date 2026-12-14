import { randomUuid } from '../../host/random.js'
import { assetTransfer } from '../../host/asset-transfer.js'
/** @typedef {{id:string,name:string,file?:File,preview?:string,state:string,attachment?:object,error?:string,draftId?:string|null,abort?:AbortController|null,notify?:()=>void}} DraftFile 会话草稿的一项附件。 */
/** 草稿按会话持有；每个文件有独立导入身份，迟到的结果无法恢复已删除项。 */
export class AttachmentDraft {
  constructor(client, initial = []) {
    this.client = client
    this.items = initial.map((attachment) => ({
      id: randomUuid(),
      state: 'ready',
      name: attachment.name,
      attachment
    }))
    this.listeners = new Set()
  }
  subscribe = (listener) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  getSnapshot = () => this.items
  publish() {
    this.items = [...this.items]
    for (const notify of this.listeners) notify()
  }
  /** 复用本会话工作目录内已有的文件；持久资源不需要新的草稿租约。 */
  attachExisting(attachment) {
    if (this.items.some((item) => item.attachment?.asset.id === attachment.asset.id)) return
    this.items.push({ id: randomUuid(), name: attachment.name, attachment, state: 'ready' })
    this.publish()
  }
  add(files) {
    for (const file of files) {
      const item = {
        id: randomUuid(),
        file,
        name: file.name,
        state: 'importing',
        preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : null
      }
      this.items.push(item)
      void this.import(item)
    }
    this.publish()
  }
  async import(item) {
    item.state = 'importing'
    item.error = null
    item.notify = () => this.publish()
    this.publish()
    try {
      const transfers = assetTransfer(this.client)
      transfers.checkSize(item.file)
      item.abort = new AbortController()
      const { draftId } = await this.client.assets.createDraft([], () => {
        // 恢复草稿可能已被用户转到另一个输入框。保留原 File，只允许用户点击重试后上传。
        if (!item.notify || item.draftId !== draftId) return
        item.state = 'failed'
        item.error = '附件已失效，请点击重试重新上传'
        item.attachment = null
        item.draftId = null
        item.notify()
      })
      item.draftId = draftId
      if (!this.items.includes(item)) return
      const info = await transfers.upload(
        item.file,
        { purpose: 'attachment', draftId },
        { signal: item.abort.signal }
      )
      if (item.draftId !== draftId) return
      item.attachment = { asset: info.asset, name: info.name, mediaType: info.mediaType }
      item.state = 'ready'
    } catch (error) {
      item.state = 'failed'
      item.error = error.message
    } finally {
      item.abort = null
      if (item.draftId && (!this.items.includes(item) || item.state === 'failed')) {
        await this.client.assets.discardDraft(item.draftId).catch(() => {})
        item.draftId = null
      }
      this.publish()
    }
  }
  /** 已上传的草稿转移到当前会话，后续租约失效通知也随之转移。 */
  transferTo(target) {
    for (const item of this.items.splice(0)) {
      item.notify = () => target.publish()
      target.items.push(item)
    }
    target.publish()
  }
  remove(item) {
    this.items = this.items.filter((other) => other !== item)
    item.notify = null
    item.abort?.abort()
    if (item.preview) URL.revokeObjectURL(item.preview)
    if (item.draftId && item.state !== 'importing')
      void this.client.assets.discardDraft(item.draftId).catch(() => {})
    this.publish()
  }
  clear() {
    for (const item of [...this.items]) this.remove(item)
  }
}
