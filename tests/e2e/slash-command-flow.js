import { expect } from 'vitest'

/** 从当前正式对话逐条操作斜杠命令，覆盖剧情舞台和后端清空。 */
export async function verifySlashCommands(page, backend, chatId) {
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const palette = page.getByRole('listbox', { name: '聊天命令' })
  const selected = palette.getByRole('option', { selected: true })
  const execute = page.getByRole('button', { name: '执行命令', exact: true })
  const expand = page.getByRole('button', { name: '进入剧情模式', exact: true })
  const clear = page.getByRole('alertdialog', { name: '清空当前对话？' })
  const confirmClear = clear.getByRole('button', { name: '清空对话', exact: true })
  const snapshot = () => backend.conversations.getSnapshot(chatId)
  const focused = (locator) => locator.evaluate((element) => element === document.activeElement)

  await page.getByRole('tab', { name: '对话', exact: true }).click()
  // 抽签结果出现后，后台仍可能在完成当前轮。失败时保留阻塞原因，区分未结束和存档异常。
  await expect
    .poll(async () => (await snapshot()).admission, { timeout: 15000 })
    .toMatchObject({ canEditHistory: true, reasons: [] })

  await input.click()
  const voice = page.getByRole('button', { name: '语音合成', exact: true })
  const wasEnabled = (await voice.getAttribute('aria-pressed')) === 'true'
  const originalTurns = (await snapshot()).chat.turns
  const mute = page.getByRole('button', { name: '本机静音', exact: true })
  const speech = (await snapshot()).chat.meta.settings.speech
  await input.fill('/mute')
  await input.press('Enter')
  await expect.poll(() => mute.getAttribute('aria-pressed')).toBe('true')
  expect((await snapshot()).chat.meta.settings.speech).toEqual(speech)
  expect(await voice.getAttribute('aria-pressed')).toBe(String(wasEnabled))
  await mute.click()
  await voice.click()
  await expect
    .poll(async () => (await snapshot()).chat.meta.settings.speech.enabled)
    .toBe(!wasEnabled)
  await expect.poll(() => voice.getAttribute('aria-pressed')).toBe(String(!wasEnabled))
  await input.fill('/v')
  await selected.waitFor()
  expect(await selected.innerText()).toContain(wasEnabled ? '开启语音合成' : '关闭语音合成')
  await input.press('Enter')
  await expect.poll(() => voice.getAttribute('aria-pressed')).toBe(String(wasEnabled))
  expect((await snapshot()).chat.turns).toEqual(originalTurns)

  await input.fill('/l')
  await input.press('Enter')
  const settings = page.getByRole('dialog', { name: '设置', exact: true })
  const language = settings.getByRole('group', { name: '全局回复语言' })
  const japanese = language.getByRole('button', { name: '日语＋中文翻译' })
  const chinese = language.getByRole('button', { name: '全中文' })
  await language.waitFor()
  await expect
    .poll(() =>
      settings
        .getByRole('heading', { name: '全局回复语言' })
        .evaluate((heading) => heading === document.activeElement)
    )
    .toBe(true)
  expect(await japanese.getAttribute('aria-pressed')).toBe('true')
  await chinese.click()
  await expect
    .poll(async () => (await backend.settings.get()).generation)
    .toMatchObject({
      language: 'Chinese',
      translationLanguage: null
    })
  await expect.poll(() => chinese.getAttribute('aria-pressed')).toBe('true')
  await japanese.click()
  await expect
    .poll(async () => (await backend.settings.get()).generation)
    .toMatchObject({
      language: 'Japanese',
      translationLanguage: 'Chinese'
    })
  await settings.getByRole('button', { name: '关闭设置' }).click()
  await settings.waitFor({ state: 'hidden' })
  expect(await input.inputValue()).toBe('')

  await input.fill('/')
  await palette.waitFor()
  expect((await palette.boundingBox()).y).toBeLessThan((await input.boundingBox()).y)
  const initialOptions = await palette.getByRole('option').allInnerTexts()
  await input.press('ArrowDown')
  expect(await selected.innerText()).toBe(initialOptions[1])
  await input.press('ArrowUp')
  expect(await selected.innerText()).toBe(initialOptions[0])
  await page.locator('.home-brand').click()
  await palette.waitFor({ state: 'hidden' })
  expect(await input.inputValue()).toBe('/')

  await input.fill('/unknown')
  await page.getByText('没有匹配的命令', { exact: true }).waitFor()
  await input.press('Enter')
  expect(await input.inputValue()).toBe('/unknown')
  await input.press('Escape')
  await palette.waitFor({ state: 'hidden' })

  await input.fill('/换装')
  await input.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true })
  expect(await palette.isVisible()).toBe(true)
  await execute.click()
  const closeWardrobe = page.getByRole('button', { name: '收起服装', exact: true })
  await closeWardrobe.waitFor()
  expect(await input.inputValue()).toBe('')
  const outfitOptions = page.locator('[data-outfit-option]')
  await expect
    .poll(() =>
      outfitOptions.evaluateAll((buttons) => buttons.some((btn) => btn === document.activeElement))
    )
    .toBe(true)
  if ((await outfitOptions.count()) > 1) {
    const firstFocused = await page.evaluate(() => document.activeElement?.textContent)
    await page.keyboard.press('ArrowDown')
    const nextFocused = await page.evaluate(() => document.activeElement?.textContent)
    expect(nextFocused).not.toBe(firstFocused)
    await page.keyboard.press('ArrowUp')
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe(firstFocused)
  }
  await page.keyboard.press('Escape')
  await closeWardrobe.waitFor({ state: 'hidden' })
  await expect.poll(() => focused(input)).toBe(true)

  const wardrobeTrigger = page.getByRole('button', { name: '切换服装', exact: true })
  await wardrobeTrigger.click()
  await closeWardrobe.waitFor()
  await page.keyboard.press('Escape')
  await closeWardrobe.waitFor({ state: 'hidden' })
  await expect.poll(() => focused(wardrobeTrigger)).toBe(true)

  await expand.click()
  if (!(await input.isVisible())) await page.getByRole('button', { name: '展开输入框' }).click()
  await input.fill('/background')
  await palette.waitFor()
  await input.press('Escape')
  await palette.waitFor({ state: 'hidden' })
  expect(await expand.isVisible()).toBe(false)
  expect(await input.inputValue()).toBe('/background')
  await input.press('Enter')
  await palette.getByRole('option', { name: /切换背景/ }).click()
  const bgPicker = page.getByRole('dialog', { name: '切换舞台背景' })
  await bgPicker.waitFor()
  await expect
    .poll(() =>
      bgPicker
        .locator('[data-background-option][aria-pressed="true"]')
        .evaluate((button) => button === document.activeElement)
    )
    .toBe(true)
  await page.keyboard.press('Escape')
  await bgPicker.waitFor({ state: 'hidden' })
  await expect.poll(() => focused(input)).toBe(true)
  expect(await expand.isVisible()).toBe(false)
  await page.keyboard.press('Escape')
  await input.waitFor({ state: 'hidden' })
  expect(await expand.isVisible()).toBe(false)
  await page.keyboard.press('Escape')
  await expand.waitFor()

  const before = (await snapshot()).chat
  await input.fill('/conv')
  await palette.getByRole('option', { name: /切换到白祥/ }).waitFor()
  await input.press('Enter')
  await expect
    .poll(async () => (await snapshot()).chat.meta.settings.characters.sakiko.formId)
    .toBe('white')
  await expect.poll(() => input.inputValue()).toBe('')

  await input.fill('/clear')
  await input.press('Enter')
  await clear.waitFor()
  expect(await clear.innerText()).toContain(before.title)
  await expect.poll(() => focused(confirmClear)).toBe(true)
  await page.keyboard.press('Escape')
  expect(await input.inputValue()).toBe('/clear')
  expect(await input.evaluate((element) => element === document.activeElement)).toBe(true)
  expect((await snapshot()).chat.turns).toHaveLength(before.turns.length)

  await input.fill('/clr')
  await page.keyboard.down('Enter')
  try {
    await clear.waitFor()
    await expect.poll(() => focused(confirmClear)).toBe(true)
    await page.keyboard.down('Enter')
    expect(await confirmClear.isEnabled()).toBe(true)
    expect((await snapshot()).chat.turns).toHaveLength(before.turns.length)
  } finally {
    await page.keyboard.up('Enter')
  }
  await page.keyboard.press('Enter')
  await clear.waitFor({ state: 'hidden' })
  const after = (await snapshot()).chat
  expect(after.turns).toEqual([])
  expect(after.meta.settings.presentation).toEqual(before.meta.settings.presentation)
  expect(after.meta.settings.generation).toEqual(before.meta.settings.generation)
  expect(after.meta.settings.characters.sakiko.formId).toBe('white')

  const other = await backend.conversations.createChat({
    title: '切换命令目标',
    characterIds: ['anon'],
    mode: 'single-character'
  })
  const otherRow = page.getByRole('button', { name: '删除对话：切换命令目标', exact: true })
  // 角色组折叠时，命令仍覆盖组内已保存的对话。
  await input.fill('/switch')
  await palette.getByRole('option', { name: /切换对话/ }).waitFor()
  await input.press('Enter')
  await expect.poll(() => otherRow.locator('..').getAttribute('class')).toContain('selected')
  const otherChat = (await backend.conversations.getSnapshot(other)).chat
  expect(otherChat.turns).toEqual([])
  expect(otherChat.meta.settings.speech.enabled).toBeUndefined()
  await input.fill('/conv')
  await page.getByText('没有匹配的命令', { exact: true }).waitFor()
}
