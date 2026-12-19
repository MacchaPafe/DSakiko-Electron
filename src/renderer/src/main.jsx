import { createHttpTransport } from '@/backend/transport.js'
import { installPlatformHost, platformHost } from './host/platform.js'
import { createElectronPlatform } from './host/electron.js'
import { createBackendClient } from '@/backend/client.js'
import { mountApp } from './mount.jsx'
installPlatformHost(createElectronPlatform(window, createBackendClient, createHttpTransport))
const { preferences } = platformHost()
void preferences.load().then(() => {
  const theme = JSON.parse(preferences.device.getItem('theme'))
  if (theme) document.documentElement.dataset.theme = theme
})
mountApp()
