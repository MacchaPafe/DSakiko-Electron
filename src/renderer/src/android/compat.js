import '@oddbird/popover-polyfill'

/** @returns {void} 安装旧内核回退和逐层返回处理。 */
export function installCompatibility() {
  const root = document.documentElement
  root.dataset.android = ''
  try {
    const theme = JSON.parse(localStorage.getItem('dsakiko.ui.theme'))
    if (['light', 'dark'].includes(theme)) root.dataset.theme = theme
  } catch {
    // 旧主题无效时遵循系统。
  }
  if (!CSS.supports('color', 'light-dark(white,black)')) {
    const system = matchMedia('(prefers-color-scheme: dark)')
    function sync() {
      const mode = root.dataset.theme
      const dark = mode === 'dark' || (mode !== 'light' && system.matches)
      root.toggleAttribute('data-legacy-dark', dark)
      root.toggleAttribute('data-legacy-light', !dark)
    }
    new MutationObserver(sync).observe(root, { attributes: true, attributeFilter: ['data-theme'] })
    system.addEventListener('change', sync)
    sync()
  }
  if (!CSS.supports('selector(:has(*))')) {
    function sync() {
      const home = document.querySelector('.home-page')
      root.toggleAttribute('data-old-story', Boolean(home?.hasAttribute('data-story')))
      home?.toggleAttribute('data-old-tools', Boolean(home.querySelector('[data-mobile-tools]')))
      home?.toggleAttribute(
        'data-old-subtitle',
        Boolean(home.querySelector('section.home-subtitle'))
      )
    }
    new MutationObserver(sync).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-story', 'data-mobile-tools']
    })
    sync()
  }
  window.androidBack = () => {
    const dialog = Array.from(document.querySelectorAll('dialog[open]')).at(-1)
    const popup = Array.from(document.querySelectorAll(':popover-open')).at(-1)
    if (popup) {
      popup.hidePopover()
      return true
    }
    if (dialog) {
      if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close()
      return true
    }
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    document.body.dispatchEvent(event)
    return event.defaultPrevented
  }
}
