import { chromium } from 'playwright-core'
import { createBackendClient } from '../../src/renderer/src/backend/client.js'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, expect } from 'vitest'
import { launchElectron, root } from './electron.js'
import { parseDeviceLink } from '../../src/shared/contracts/device-auth.js'
import { signer, request } from '../device-client.js'
import { createHash, randomBytes } from 'node:crypto'
import {
  requestPairing,
  createDeviceSession
} from '../../src/renderer/src/backend/device-session.js'

test('连接卡片翻面、复制、跨页保留、自动刷新和审批后换码', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sakiko-pairing-ui-'))
  const data = join(directory, 'data')
  const env = {
    ...process.env,
    DSAKIKO_DATA_DIR: data,
    DSAKIKO_RESOURCE_LIBRARY_DIR: join(directory, 'library'),
    DSAKIKO_CACHE_DIR: join(directory, 'cache')
  }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  let desktop
  try {
    desktop = await launchElectron({
      args: [root, '--user-data-dir=' + join(directory, 'electron')],
      env
    })
    const page = await desktop.firstWindow()
    page.setDefaultTimeout(9000)
    const click = (name) => page.getByRole('button', { name, exact: true }).click()
    await click('快速开始')
    await click('跳过，直接开始')
    const initial = await page.evaluate(() =>
      window.dsakikoHost.manageDevices('configure', { address: '127.0.0.1' })
    )
    expect(initial.network.enabled).toBe(false)
    expect(initial.native.network.enabled).toBe(false)
    await page.evaluate(() =>
      window.dsakikoHost.manageDevices('configureNative', { interfaces: [''] })
    )
    await click('设置')
    await click('连接设备')
    await page.getByRole('switch', { name: '浏览器 WebUI' }).waitFor()
    expect(await page.getByText('这台电脑', { exact: true }).count()).toBe(0)
    expect(await page.getByRole('heading', { name: '已允许连接的设备' }).count()).toBe(0)
    const list = () => page.evaluate(() => window.dsakikoHost.manageDevices('list'))
    const field = page.locator('input[aria-label="访问链接"]')
    const advanced = page.getByText('高级设置', { exact: true })
    const single = page.getByRole('switch', { name: '只允许通过所选地址连接' })
    const panel = page.locator('.device-access')
    expect(await single.count()).toBe(0)
    await advanced.click()
    await single.waitFor()
    expect(await field.count()).toBe(0)
    await page.getByText(/127\.0\.0\.1 只能在这台电脑上使用/).waitFor()
    await advanced.click()
    await page.getByRole('switch', { name: '浏览器 WebUI' }).click()
    await click('了解风险并开启')
    await expect
      .poll(async () => {
        const { network } = await list()
        return network.running || network.error
      })
      .toBeTruthy()
    if ((await list()).network.error === 'port_conflict') await click('使用其他端口')
    await panel.waitFor()
    const countdown = page.getByText(/^\d\d:\d\d 后刷新$/)
    await countdown.waitFor()
    const original = await field.inputValue()
    const details = page.getByRole('textbox', { name: '访问链接' })
    const help = page.getByRole('button', { name: '更改连接地址' })
    const flipHeight = await panel.evaluate((node) => node.offsetHeight)
    await page.getByText('此链接仅限这台电脑使用').waitFor()
    expect(await details.count()).toBe(0)
    await help.click()
    await details.waitFor()
    expect(await page.evaluate(() => document.activeElement.textContent)).toContain('返回扫码')
    expect(await panel.evaluate((node) => node.offsetHeight)).toBe(flipHeight)
    await click('返回扫码')
    expect(await help.evaluate((node) => node === document.activeElement)).toBe(true)
    const qr = page.locator('.device-qr > svg')
    const originalImage = await qr.innerHTML()
    const firstTick = await countdown.textContent()
    await expect.poll(() => countdown.textContent(), { timeout: 3000 }).not.toBe(firstTick)
    await click('应用')
    await click('连接设备')
    expect((await field.inputValue()) === original).toBe(true)
    // 模拟服务端清理凭据，桌面应自行换码，不要求用户点击。
    await page.evaluate(async () => {
      const host = window.dsakikoHost
      const { invitation } = await host.manageDevices('list')
      await host.manageDevices('cancel', invitation.id)
    })
    await expect.poll(async () => (await field.inputValue()) !== original).toBe(true)
    expect((await qr.innerHTML()) === originalImage).toBe(false)
    const link = await field.inputValue()
    expect(link === (await list()).invitation.link).toBe(true)
    expect(await field.getAttribute('readonly')).not.toBeNull()
    // 走真实权限检查，但从不提供可写入系统剪贴板的数据。拒绝写权限会先得到 NotAllowedError。
    const writeCheck = await page.evaluate(async () => {
      const stop = new Error('测试中止写入')
      const content = new Promise((_, reject) => setTimeout(() => reject(stop), 100))
      content.catch(() => {})
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': content })])
      } catch (error) {
        return error === stop ? 'allowed' : error.name
      }
    })
    expect(writeCheck).toBe('allowed')
    // 模拟浏览器剪贴板，不让测试邀请覆盖用户真实的剪贴板。
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text) => {
            window.testCopied = text
          }
        }
      })
    })
    await click('复制链接')
    await page.getByRole('button', { name: '已复制' }).waitFor()
    expect(await page.evaluate((expected) => window.testCopied === expected, link)).toBe(true)
    expect(await details.count()).toBe(0)
    await page.evaluate(() => {
      window.writeTest = navigator.clipboard.writeText
      navigator.clipboard.writeText = async () => {
        throw new Error('unavailable')
      }
    })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await click('复制链接')
    await page.getByText(/复制失败，请重试/).waitFor()
    expect(await details.count()).toBe(0)
    await help.click()
    await click('复制链接')
    await page.getByText(/自动复制失败/).waitFor()
    expect(await details.evaluate((node) => document.activeElement === node)).toBe(true)
    expect(
      await page
        .locator('.device-access-details')
        .evaluate((node) => getComputedStyle(node).transitionDuration)
    ).toBe('0s')
    expect(
      await field.evaluate(
        (input) => input.selectionStart === 0 && input.selectionEnd === input.value.length
      )
    ).toBe(true)
    await page.evaluate(() => {
      window.testCopied = null
      navigator.clipboard.writeText = window.writeTest
    })
    await click('复制链接')
    await page.getByRole('button', { name: '已复制' }).waitFor()
    expect(await page.evaluate((expected) => window.testCopied === expected, link)).toBe(true)
    const invite = parseDeviceLink(link)
    expect(invite.kind).toBe('web')
    const exchange = async (action, input) => {
      const result = await fetch(invite.endpoint + '/api/v1/auth/' + action, {
        method: 'POST',
        headers: { Origin: invite.endpoint, 'Content-Type': 'application/json' },
        body: JSON.stringify(input)
      })
      const { problem, value } = await result.json()
      if (problem) throw Object.assign(new Error(problem.message), problem)
      return value
    }
    const key = await signer()
    const { deviceId } = await requestPairing(exchange, key, invite, '配对测试手机')
    await page.getByText('配对测试手机', { exact: true }).waitFor()
    expect(await panel.count()).toBe(0)
    expect(await page.getByRole('button', { name: '复制链接' }).count()).toBe(0)
    await click('允许连接')
    await page.getByText('已允许连接，二维码已刷新').waitFor()
    const nextLink = await field.inputValue()
    expect(parseDeviceLink(nextLink).invitation === invite.invitation).toBe(false)
    expect((await list()).invitation.link === nextLink).toBe(true)
    expect(await page.getByRole('button', { name: '复制链接' }).isEnabled()).toBe(true)
    const device = page.locator('.settings-card').filter({ hasText: '配对测试手机' })
    await device.getByRole('button', { name: '撤销', exact: true }).waitFor()
    await advanced.click()
    const spacing = await page
      .locator('.device-advanced')
      .evaluate(
        (node) =>
          node.nextElementSibling.getBoundingClientRect().top - node.getBoundingClientRect().bottom
      )
    expect(spacing).toBeGreaterThanOrEqual(18)
    await advanced.click()
    const session = () =>
      createDeviceSession({ exchange, signer: key, deviceId, serverId: invite.serverId })
    expect(await session().getToken()).toBeTruthy()
    await device.getByRole('button', { name: '撤销', exact: true }).click()
    await click('确认撤销')
    await device.waitFor({ state: 'detached' })
    await expect(session().getToken()).rejects.toMatchObject({ code: 'unauthorized' })

    expect((await field.inputValue()) === nextLink).toBe(true)
    const native = page.getByRole('region', { name: '手机客户端连接' })
    const toggle = native.getByRole('switch', { name: '手机客户端' })
    await toggle.click()
    await expect
      .poll(async () => {
        const { network, addresses } = (await list()).native
        return network.running || addresses.some((item) => item.error === 'port_conflict')
      })
      .toBe(true)
    if (!(await list()).native.network.running) await native.getByText('使用其他端口').click()
    await expect.poll(async () => (await field.inputValue()).includes('#pair3.')).toBe(true)
    expect(await qr.count()).toBe(1)
    const phoneLink = await field.inputValue()
    expect(parseDeviceLink(phoneLink, 'native').kind).toBe('native')
    expect(parseDeviceLink(phoneLink).kind).toBe('web')
    await verifyNearby(page, click, data, phoneLink)
    expect(await field.inputValue()).toBe(phoneLink)
    const helper = join(root, 'scripts/manual/connect-device.mjs')
    const wrong = spawn(process.execPath, [helper])
    const stopped = once(wrong, 'close')
    const { fingerprint } = parseDeviceLink(phoneLink, 'native')
    wrong.stdin.end(phoneLink.replace(fingerprint, 'A'.repeat(43)) + '\n')
    expect((await stopped)[0]).toBe(1)
    expect((await list()).native.invitation.pending).toBeNull()
    const child = spawn(process.execPath, [helper])
    try {
      const finished = once(child, 'close')
      child.stdin.end(phoneLink + '\n')
      await page.getByText('本机连接测试', { exact: true }).waitFor()
      await click('允许连接')
      expect((await finished)[0]).toBe(0)
      await expect.poll(async () => (await field.inputValue()) !== phoneLink).toBe(true)
      expect((await field.inputValue()).includes('#pair3.')).toBe(true)
      if (process.env.WEBUI_TEST_BROWSER) await verifyBrowser(page, click, field)
      await toggle.click()
      await expect.poll(async () => (await field.inputValue()).includes('#web2.')).toBe(true)
      expect(await qr.count()).toBe(1)
    } finally {
      child.kill()
    }
  } finally {
    await desktop?.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 60000)

// 使用独立浏览器进程，测试数据仅绑定在本机，模拟局域网 HTTP 下缺失的安全上下文 API。
async function verifyBrowser(page, click, field) {
  const browser = await chromium.launch({
    channel: process.env.WEBUI_TEST_BROWSER,
    headless: true,
    args: ['--no-proxy-server']
  })
  const client = createBackendClient(
    await page.evaluate(() => window.dsakikoHost.getBackendConnection())
  )
  const context = await browser.newContext()
  const web = await context.newPage()
  web.setDefaultTimeout(8000)
  web.on('pageerror', (error) => console.error(error.message))
  await context.addInitScript(() => {
    Object.defineProperties(window.crypto, {
      subtle: { value: undefined },
      randomUUID: { value: undefined }
    })
  })
  try {
    const url = await field.inputValue()
    // 故意拖慢首次申请，使两个标签页在第一个响应返回前同时打开同一条链接。
    const other = await context.newPage()
    other.setDefaultTimeout(8000)
    let applications = 0
    await context.route('**/api/v1/auth/pair', async (route) => {
      applications++
      await new Promise((resolve) => setTimeout(resolve, 500))
      await route.continue()
    })
    const waiting = async (surface) => {
      await surface.getByText('请在电脑端确认连接。', { exact: true }).waitFor()
      expect(surface.url()).toBe(new URL(url).origin + '/')
      expect(await surface.getByRole('textbox').count()).toBe(0)
    }
    await Promise.all([web.goto(url), other.goto(url)])
    await Promise.all([waiting(web), waiting(other)])
    await page.getByText(/请求连接/).waitFor()
    const pending = () =>
      page.evaluate(async () => (await window.dsakikoHost.manageDevices('list')).invitation.pending)
    const first = await pending()
    expect(first.name).toMatch(/ · (Chrome|Edge)$/)
    await other.reload()
    await waiting(other)
    await web.goto(url)
    await waiting(web)
    expect(await pending()).toEqual(first)
    expect(applications).toBe(1)
    await click('允许连接')
    const settings = web.getByRole('button', { name: '设置', exact: true })
    await settings.waitFor()
    await other.getByRole('button', { name: '设置', exact: true }).waitFor()
    await other.close()
    const row = page.locator('.settings-card').filter({ hasText: first.name })
    await row.waitFor()
    expect(await row.count()).toBe(1)
    const edit = page.getByRole('textbox', { name: '设备名称' })
    await row.getByRole('button', { name: '修改设备名称' }).click()
    await edit.fill('不保存')
    await edit.press('Escape')
    await row.getByRole('button', { name: '修改设备名称' }).click()
    await edit.fill('临时名字')
    await edit.press('Enter')
    await page.getByText('临时名字', { exact: true }).waitFor()
    await page
      .locator('.settings-card')
      .filter({ hasText: '临时名字' })
      .getByRole('button', { name: '修改设备名称' })
      .click()
    await edit.fill(' 独立浏览器 ')
    await page.getByRole('heading', { name: '已允许连接的设备' }).click()
    await page.getByText('独立浏览器', { exact: true }).waitFor()
    expect(applications).toBe(1)
    expect(await web.evaluate(() => typeof window.dsakikoHost)).toBe('undefined')
    // 已登录的浏览器打开新的访问链接时，既不提交申请，也不消耗本次凭据。
    await expect.poll(async () => (await field.inputValue()) !== url).toBe(true)
    const active = await field.inputValue()
    await web.goto(active)
    await settings.waitFor()
    expect((await field.inputValue()) === active).toBe(true)
    expect(
      await page.evaluate(
        async () => (await window.dsakikoHost.manageDevices('list')).invitation.pending
      )
    ).toBeNull()
    await web.goto(url)
    await settings.waitFor()
    await client.conversations.createChat({
      title: '同步检查',
      characterIds: ['anon'],
      mode: 'single-character'
    })
    const selector = '[aria-label="删除对话：同步检查"]'
    for (const surface of [web, page])
      await surface.locator(selector).waitFor({ state: 'attached' })
    await web.getByRole('button', { name: '知道了', exact: true }).click()
    await settings.click()
    await web.getByRole('navigation', { name: '设置分类' }).waitFor()
    expect(await web.getByRole('button', { name: '实验室', exact: true }).count()).toBe(0)
    await web.keyboard.press('Escape')
    const toggle = page.getByRole('switch', { name: '浏览器 WebUI' })
    await toggle.click()
    await field.waitFor({ state: 'detached' })
    const standalone = page.locator('input[aria-label="配对链接"]')
    expect(parseDeviceLink(await standalone.inputValue()).kind).toBe('native')
    await toggle.click()
    await expect.poll(async () => (await field.inputValue()).includes('#pair3.')).toBe(true)
    await client.conversations.createChat({
      title: '重连检查',
      characterIds: ['anon'],
      mode: 'single-character'
    })
    const reconnected = '[aria-label="删除对话：重连检查"]'
    await web.locator(reconnected).waitFor({ state: 'attached' })
    const role = web.getByRole('button', { name: '爱音', exact: true })
    if ((await role.getAttribute('aria-expanded')) !== 'true') await role.click()
    await web.locator(reconnected).locator('..').hover()
    await web.locator(reconnected).click()
    await web.getByRole('button', { name: '删除', exact: true }).click()
    await page.locator(reconnected).waitFor({ state: 'detached' })
    const device = page.locator('.settings-card').filter({ hasText: '独立浏览器' })
    await device.getByRole('button', { name: '撤销', exact: true }).click()
    await click('确认撤销')
    await web.getByText(/连接已失效/).waitFor()
    // 不覆盖 Web Crypto，验证非导出密钥经过 IndexedDB 往返后仍然有效。
    const secure = await browser.newPage()
    secure.setDefaultTimeout(8000)
    // 首次提交已到达后端，但响应丢失。原页重试仍需复用原始密钥和待批准的设备编号。
    await secure.route(
      '**/api/v1/auth/pair',
      async (route) => {
        await route.fetch()
        await route.abort('failed')
      },
      { times: 1 }
    )
    await secure.goto(await field.inputValue())
    const retry = secure.getByRole('button', { name: '重新连接' })
    await retry.waitFor()
    const interrupted = await pending()
    expect(interrupted.deviceId).toBeTruthy()
    await retry.click()
    await secure.getByText('请在电脑端确认连接。', { exact: true }).waitFor()
    expect(await pending()).toEqual(interrupted)
    await page.getByText(/请求连接/).waitFor()
    await click('允许连接')
    await secure.locator(selector).waitFor({ state: 'attached' })
    await secure.reload()
    await secure.locator(selector).waitFor({ state: 'attached' })
  } catch (error) {
    console.error((await web.locator('body').innerText()).slice(0, 350))
    throw error
  } finally {
    client.close()
    await browser.close()
  }
}

// 从真实桌面视图切走再切回来，检查页面门控，不直接调用管理端的续期操作。
async function verifyNearby(page, click, data, link) {
  const { endpoint, serverId, fingerprint } = parseDeviceLink(link, 'native')
  const { cert } = JSON.parse(await readFile(join(data, 'devices', 'identity.json'), 'utf8'))
  const post = async (step, body = {}) => {
    const response = await request(cert, endpoint + '/api/v1/auth/nearby', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ step, serverId, fingerprint, ...body })
    })
    const { value, problem } = await response.json()
    if (problem) throw new Error(problem.code)
    return value
  }
  const ready = async () => (await post('hello')).ready
  await expect.poll(ready).toBe(true)
  await click('应用')
  await expect.poll(ready).toBe(false)
  await click('连接设备')
  await expect.poll(ready).toBe(true)
  const key = await signer()
  const name = '附近测试手机'
  const nonce = randomBytes(32).toString('base64url')
  const parts = [serverId, fingerprint, key.publicKey, name, nonce]
  const digest = (fields) => createHash('sha256').update(JSON.stringify(fields)).digest()
  const commitment = digest(['dsakiko/nearby/commit/v1', ...parts]).toString('base64url')
  const { id, challenge } = await post('begin', { publicKey: key.publicKey, name, commitment })
  const transcript = [...parts, id, challenge]
  const signature = await key.sign(JSON.stringify(['dsakiko/nearby/proof/v1', ...transcript]))
  await post('confirm', { id, nonce, signature })
  const digits = String(
    digest(['dsakiko/nearby/compare/v1', ...transcript]).readUInt32BE(0) % 1000000
  ).padStart(6, '0')
  await page.getByText(name, { exact: true }).waitFor()
  expect((await page.locator('.device-digits').innerText()).replace(/ /g, '')).toBe(digits)
  await click('拒绝')
  await page.locator('.device-digits').waitFor({ state: 'detached' })
}
