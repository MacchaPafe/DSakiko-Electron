import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { platformHost } from '../host/platform.js'

/** @param {object} props 本机临时预览只修改舞台展示，不传给输入会话或共享设置。
 * @returns {import('react').ReactElement} 复用主页的工具按钮打开本机资源。 */
export function LocalLooks({ story, actors, target, panel, onClose, preview, change }) {
  const store = platformHost().offline
  const { index } = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const [active, select] = useState(actors[0])
  const dialog = useRef(null)
  useEffect(() => {
    if (panel) dialog.current.showModal()
  }, [panel])
  if (!panel)
    return (
      <button className="local-end" onClick={() => change(null)}>
        结束本机预览
      </button>
    )
  function apply(value) {
    change({ ...preview, ...value, target })
    onClose()
  }
  function role(id) {
    return index.roles.find((r) => r.id === id)
  }
  const showForm = new Set(role(active)?.outfits.map((item) => item.formId)).size > 1
  function outfit(item) {
    const ready = index.models.find((m) => m.key === item.key)
    function tryOn() {
      apply({ models: { ...preview?.models, [active]: ready.presentation } })
    }
    return (
      <button key={item.key} disabled={!ready} onClick={tryOn}>
        {showForm && item.formName + ' · '}
        {item.name}
        {!ready && ' · 未下载'}
      </button>
    )
  }
  function picture(item, i) {
    return (
      <button key={item.id} onClick={() => apply({ background: { id: item.id } })}>
        <img src={store.localUrl(item.file)} alt="" /> 背景 {i + 1}
      </button>
    )
  }
  return (
    <dialog
      className="computer-sheet local-look-panel"
      data-story={story || undefined}
      data-look-left={(panel === 'outfits' && actors[1] === active) || undefined}
      data-back-view="sheet"
      ref={dialog}
      onCancel={onClose}
      aria-label="本机预览"
    >
      <div className="local-look">
        <h3>本机预览</h3>
        <p>仅在当前舞台显示，电脑上的设置保持不变。</p>
        {panel === 'outfits' ? (
          <>
            {actors.length > 1 && (
              <div>
                {actors.map((id) => (
                  <button key={id} aria-pressed={active === id} onClick={() => select(id)}>
                    {role(id)?.name ?? id}
                  </button>
                ))}
              </div>
            )}
            {role(active)?.outfits.map(outfit)}
            {!role(active)?.outfits.length && <p>还没有下载服装。</p>}
          </>
        ) : (
          <>
            <div className="local-look-pictures">
              <button onClick={() => apply({ background: null })}>默认背景</button>
              {index.images.filter((i) => !i.avatar && !i.media).map(picture)}
            </div>
          </>
        )}
        <button onClick={onClose}>返回</button>
      </div>
    </dialog>
  )
}
