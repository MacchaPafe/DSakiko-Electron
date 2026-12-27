import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { createCoreBackend } from '../../src/backend/create-core-backend.js'
import { findDiagnosticScenario } from '../../src/shared/diagnostic-scenarios.js'
import { launchElectron, root } from './electron.js'

test.skipIf(process.env.DSAKIKO_ENABLE_FAKE_DIAGNOSTICS !== '1')(
  '设置页可选新旧诊断会话，Fake 剧本可执行，长快照和导出预览可滚动',
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'sakiko-diagnostics-ui-'))
    const roots = {
      appDataRoot: join(directory, 'app'),
      resourceLibraryRoot: join(directory, 'library'),
      cacheRoot: join(directory, 'cache')
    }
    let backend, application
    try {
      backend = await createCoreBackend({
        ...roots,
        builtinDirectory: join(root, 'resources/builtin-characters'),
        scanReminders: false
      })
      await backend.onboarding.begin({ path: 'quick' })
      await backend.onboarding.finish()
      await backend.settings.update({ diagnostics: { enabled: true } })
      const oldChatId = await backend.conversations.createChat({
        title: '曾改名的诊断会话',
        characterIds: ['sakiko'],
        mode: 'single-character',
        diagnostic: true
      })
      const normalChatId = await backend.conversations.createChat({
        title: '普通会话',
        characterIds: ['sakiko'],
        mode: 'single-character'
      })
      await backend.close()
      backend = null

      // 模拟旧版已创建会话，但索引尚未包含诊断标记。
      const manifest = join(roots.appDataRoot, 'chats/index.json')
      const index = JSON.parse(await readFile(manifest, 'utf8'))
      for (const entry of index.entries) delete entry.diagnostic
      await writeFile(manifest, JSON.stringify(index))

      const env = {
        ...process.env,
        DSAKIKO_DATA_DIR: roots.appDataRoot,
        DSAKIKO_RESOURCE_LIBRARY_DIR: roots.resourceLibraryRoot,
        DSAKIKO_CACHE_DIR: roots.cacheRoot
      }
      delete env.ELECTRON_RUN_AS_NODE
      delete env.ELECTRON_RENDERER_URL
      application = await launchElectron({
        args: [root, '--user-data-dir=' + join(directory, 'desktop')],
        env
      })
      const page = await application.firstWindow()
      page.setDefaultTimeout(8000)
      await page.getByRole('main', { name: '数字小祥主页' }).waitFor()
      const { baseUrl, token } = await page.evaluate(() =>
        window.dsakikoHost.getBackendConnection()
      )
      async function call(namespace, method, ...args) {
        const response = await fetch(`${baseUrl}/api/v1/call/${namespace}/${method}`, {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body: JSON.stringify({ args })
        })
        expect(response.ok).toBe(true)
        return (await response.json()).value
      }
      const settings = page.getByRole('dialog', { name: '设置' })
      const sidebar = page.locator('.home-sidebar-footer')
      async function publishUpdate(phase, version = '9.8.7', percent = null, releaseNotes = null) {
        await application.evaluate(
          ({ BrowserWindow }, snapshot) => {
            BrowserWindow.getAllWindows()[0].webContents.send('host:update-state', snapshot)
          },
          {
            phase,
            version,
            percent,
            releaseNotes,
            installedVersion: '0.1.0',
            source: 'cdn',
            error: null
          }
        )
      }
      const notes = '## 新增\n\n- 侧栏更新圆环'
      await publishUpdate('downloading', '9.8.7', 42, notes)
      expect(
        await sidebar.locator('.home-update-ring circle').last().getAttribute('stroke-dasharray')
      ).toBe('42 100')
      await sidebar.getByRole('button', { name: /正在下载更新.*9\.8\.7/ }).click()
      const programUpdate = settings.getByRole('region', { name: '程序更新' })
      await programUpdate.getByText(/正在下载更新.*42%/).waitFor()
      const disclosure = programUpdate.getByRole('button', { name: '更新日志' })
      await disclosure.click()
      await programUpdate.getByRole('heading', { name: '新增' }).waitFor()
      expect(await page.getByRole('dialog').count()).toBe(1)
      await publishUpdate('preparing', '9.8.7', null, notes)
      await sidebar
        .locator('.home-update-ring[data-spinning="true"]')
        .waitFor({ state: 'attached' })
      await publishUpdate('ready', '9.8.7', 100, notes)
      await programUpdate.getByRole('listitem').filter({ hasText: '侧栏更新圆环' }).waitFor()
      expect(await disclosure.getAttribute('aria-expanded')).toBe('true')
      await disclosure.click()
      await programUpdate.getByText('侧栏更新圆环').waitFor({ state: 'hidden' })
      await publishUpdate('ready', '9.8.7', 100)
      await disclosure.waitFor({ state: 'hidden' })
      await programUpdate.getByRole('button', { name: '重启并安装' }).waitFor()
      await settings.getByRole('button', { name: '关闭设置' }).click()
      await sidebar.getByRole('button', { name: /更新已就绪.*9\.8\.7/ }).click()
      await programUpdate.getByRole('button', { name: '重启并安装' }).waitFor()
      await settings.getByRole('button', { name: '关闭设置' }).click()
      await publishUpdate('current', null)
      await sidebar.getByRole('button', { name: /更新已就绪/ }).waitFor({ state: 'hidden' })

      async function openDiagnostics() {
        await page.getByRole('button', { name: '设置', exact: true }).click()
        await settings.getByRole('button', { name: '开发者诊断', exact: true }).click()
      }
      const target = settings.getByRole('combobox', { name: '目标诊断会话' })
      const scenarioPicker = settings.getByRole('combobox', { name: '剧本', exact: true })
      await openDiagnostics()
      await target.getByRole('option', { name: '曾改名的诊断会话' }).waitFor({ state: 'attached' })
      expect(await target.getByRole('option', { name: '普通会话' }).count()).toBe(0)
      const targetBounds = await target.boundingBox()
      const scenarioBounds = await scenarioPicker.boundingBox()
      expect(scenarioBounds.y).toBeCloseTo(targetBounds.y)
      expect(scenarioBounds.height).toBe(targetBounds.height)
      await scenarioPicker.click()
      await page.getByRole('option', { name: 'Responses 工具回传', exact: true }).click()
      await settings.getByRole('button', { name: '新建并打开诊断会话' }).click()
      await settings.waitFor({ state: 'hidden' })
      const chats = await call('conversations', 'listChats')
      const created = chats.find((chat) => chat.id !== oldChatId && chat.id !== normalChatId)
      expect(created?.diagnostic).toBe(true)
      const preferences = () => page.evaluate(() => window.dsakikoHost.getUiPreferences())
      await expect
        .poll(async () => (await preferences()).navigation)
        .toMatchObject({
          chatId: created.id,
          tab: 'single-character'
        })

      await page.getByRole('textbox', { name: '消息', exact: true }).click()
      const model = page.getByRole('combobox', { name: '对话模型' })
      const fake = (await call('diagnostics', 'getState')).fakeServer
      expect(fake.running).toBe(true)
      await expect.poll(() => model.inputValue()).toBe('临时 · ' + fake.responsesModelId)
      expect((await preferences()).recentModel?.connectionId).not.toBe(fake.connectionId)
      const chatScenario = page.getByRole('combobox', { name: '会话剧本' })
      await expect.poll(() => chatScenario.inputValue()).toContain('Responses 工具回传')
      await chatScenario.click()
      await page.getByRole('option', { name: /格式修复与工具幂等/ }).click()
      await expect.poll(() => model.inputValue()).toBe('临时 · ' + fake.modelId)

      await openDiagnostics()
      expect(await target.inputValue()).toBe(created.id)
      expect(await scenarioPicker.inputValue()).toContain('格式修复与工具幂等')
      await target.selectOption(oldChatId)
      await scenarioPicker.click()
      await page.getByRole('option', { name: '缓存用量三态', exact: true }).click()
      await settings.getByRole('button', { name: '应用到所选会话' }).click()
      await expect
        .poll(
          async () =>
            (await call('diagnostics', 'getState')).fakeServer.chatScenarios[oldChatId]?.scenarioId
        )
        .toBe('cache_sim')
      await settings.getByRole('button', { name: '关闭设置' }).click()

      const message = page.getByRole('textbox', { name: '消息', exact: true })
      const viewer = page.getByRole('dialog', { name: '开发者诊断与请求快照' })
      async function runCommand(command) {
        await message.fill(command)
        await page.getByRole('listbox', { name: '开发者命令' }).waitFor()
        await message.press('Enter')
      }
      await runCommand('$snapshot')
      await viewer.getByRole('switch').click()
      await expect.poll(() => viewer.getByRole('switch').getAttribute('aria-checked')).toBe('true')
      await viewer.getByRole('button', { name: '关闭诊断查看器' }).click()
      await message.fill('运行格式修复诊断')
      await page.getByRole('button', { name: '发送消息' }).click()
      const getRuns = async () => (await call('diagnostics', 'listChatRuns', created.id)).runs
      await expect
        .poll(async () => (await getRuns())[0]?.status, { timeout: 8000 })
        .toBe('completed')
      expect((await getRuns())[0].steps.map((step) => step.phase)).toEqual([
        'generation',
        'tool-followup',
        'format-repair'
      ])
      const files = await call('conversations', 'listWorkspaceFiles', created.id)
      expect(files.filter((item) => item.name === 'diag-format-repair.txt')).toHaveLength(1)
      await expect.poll(() => chatScenario.inputValue()).toContain('格式修复与工具幂等')

      async function scrollToEnd(region) {
        await expect
          .poll(() => region.evaluate((element) => element.scrollHeight - element.clientHeight))
          .toBeGreaterThan(10)
        await region.focus()
        await page.keyboard.press('End')
        await expect
          .poll(() =>
            region.evaluate((element) =>
              Math.abs(element.scrollHeight - element.clientHeight - element.scrollTop)
            )
          )
          .toBeLessThanOrEqual(2)
        expect(
          await region.evaluate(
            (element) =>
              element.getBoundingClientRect().bottom <=
              element.closest('dialog').getBoundingClientRect().bottom
          )
        ).toBe(true)
      }
      await runCommand('$snapshot')
      await viewer.getByText('本轮持续配置 · 完整发送').waitFor()
      await viewer.getByText('（首次生成）').waitFor()
      await viewer.getByRole('button', { name: /Step #2/ }).click()
      await viewer.getByText('台词生成 · 需要纠正').waitFor()
      await viewer.getByText(/JSON · 需要唯一完整的台词 JSON/).waitFor()
      await viewer.getByRole('button', { name: /Step #3/ }).click()
      await viewer.getByText('台词完整重写 · 校验通过').waitFor()
      await viewer.getByRole('button', { name: /Step #1/ }).click()
      await viewer.getByRole('button', { name: '组装后的 Prompt' }).click()
      const detail = viewer.getByRole('region', { name: '诊断详情' })
      await detail.locator('pre').waitFor()
      await scrollToEnd(detail)
      await viewer.getByRole('button', { name: '关闭诊断查看器' }).click()

      await runCommand('$export')
      await viewer.getByRole('checkbox', { name: /包含裁剪/ }).check()
      const preview = viewer.getByRole('region', { name: '导出 JSON 预览' })
      await expect.poll(() => preview.locator('pre').textContent()).toContain('"prompt"')
      await scrollToEnd(preview)
      await viewer.getByRole('button', { name: '关闭诊断查看器' }).click()

      await runCommand('$cache_sim')
      await expect.poll(() => message.inputValue()).toContain('缓存用量三态')
      expect(await getRuns()).toHaveLength(1)
      await page.getByRole('button', { name: '发送消息' }).click()
      await expect
        .poll(async () => (await getRuns())[1]?.status, { timeout: 8000 })
        .toBe('completed')
      await runCommand('$snapshot')
      await viewer.getByRole('button', { name: '前缀对比' }).click()
      await viewer.getByText(/对照请求来自上一次运行 · Step #3/).waitFor()
      await viewer.getByText(/条消息在开头逐条相同/).waitFor()
      await viewer.getByText(/最近一次 · 服务端缓存/).waitFor()
      await viewer.getByRole('button', { name: '关闭诊断查看器' }).click()

      await runCommand('$export')
      const currentRun = preview.getByRole('radio', { name: '当前选中的运行' })
      const wholeChat = preview.getByRole('radio', { name: '整个会话' })
      expect(await currentRun.isChecked()).toBe(true)
      await wholeChat.check()
      const readPreview = async () =>
        JSON.parse((await preview.locator('pre').textContent()) ?? '{}')
      const runIds = (await getRuns()).map((run) => run.runId)
      await expect
        .poll(async () => (await readPreview()).runs?.map((run) => run.runId))
        .toEqual(runIds)
      expect((await readPreview()).includeContent).toBe(false)
      await preview.getByRole('checkbox', { name: /包含裁剪/ }).check()
      await expect
        .poll(async () => (await readPreview()).runs?.every((run) => run.steps[0].prompt))
        .toBe(true)
      expect((await readPreview()).runs[0].steps[0].outbound.attempts[0]).toMatchObject({
        requestBodySha256: expect.stringMatching(/^[0-9a-f]{64}$/),
        responseCapture: { format: 'json', complete: true },
        responseBody: { usage: { prompt_tokens: expect.any(Number) } }
      })

      const exportPath = join(directory, 'conversation-diagnostics.json')
      await application.evaluate(({ dialog }, filePath) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath })
      }, exportPath)
      await preview.getByRole('button', { name: '导出 JSON', exact: true }).click()
      await preview.getByText('诊断快照 JSON 已保存。').waitFor()
      expect(JSON.parse(await readFile(exportPath, 'utf8'))).toEqual(await readPreview())

      await currentRun.check()
      await expect.poll(async () => (await readPreview()).run?.runId).toBe(runIds.at(-1))
      await viewer.getByRole('button', { name: '关闭诊断查看器' }).click()

      await page.getByRole('button', { name: '新对话', exact: true }).click()
      await model.waitFor({ state: 'hidden' })
      await openDiagnostics()
      const catalog = settings.getByRole('region', { name: '真实模型剧本' })
      await catalog.getByRole('textbox', { name: '搜索真实模型剧本' }).fill('缓存')
      await catalog.getByRole('button', { name: '填入输入框' }).click()
      await settings.waitFor({ state: 'hidden' })
      const scenario = findDiagnosticScenario('cache-health')
      await expect.poll(() => message.inputValue()).toBe(scenario.steps[0].prompt)
      await page
        .getByRole('group', { name: '诊断剧本进度' })
        .getByText(/步骤 1 \/ 3/)
        .waitFor()
    } finally {
      await application?.close()
      await backend?.close()
      await rm(directory, { recursive: true, force: true })
    }
  },
  45000
)
