import { createHttpTransport } from '@/backend/transport.js'
import { installPlatformHost } from './host/platform.js'
import { createElectronPlatform } from './host/electron.js'
import { createBackendClient } from '@/backend/client.js'
import { mountApp } from './mount.jsx'
installPlatformHost(createElectronPlatform(window, createBackendClient, createHttpTransport))
mountApp()
