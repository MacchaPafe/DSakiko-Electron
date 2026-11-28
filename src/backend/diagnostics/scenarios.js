import { readFile } from 'node:fs/promises'
import { Buffer } from 'node:buffer'
import { defaultToolNames } from '../../shared/tool-options.js'
import {
  applyDiagnosticToolHint,
  findDiagnosticScenario
} from '../../shared/diagnostic-scenarios.js'
import { requireValue } from '../core/support.js'

/** @param {object} dependencies 诊断剧本所需的正式存档能力。 @returns {object} 供桌面和无头评测使用的剧本操作。 */
export function scenarioActions({ conversations, assets, diagnostics, settings }) {
  async function prepareScenario(chatId, scenarioId, stepIndex = null) {
    await diagnostics.requireEnabled()
    const scenario = findDiagnosticScenario(scenarioId)
    requireValue(scenario, 'invalid_diagnostic_scenario', '找不到该诊断剧本。')
    const step = stepIndex === null ? null : scenario.steps[stepIndex]
    requireValue(stepIndex === null || (Number.isInteger(stepIndex) && step), 'invalid_input')
    const files = stepIndex === null ? (scenario.workspaceFiles ?? []) : []
    if (!files.length && !step?.toolHint) return
    await assets.using({}, (owner) =>
      conversations.update(chatId, async (chat) => {
        requireValue(chat.mode === 'single-character', 'invalid_diagnostic_chat')
        if (step?.toolHint)
          chat.meta.settings.tools.enabled = applyDiagnosticToolHint(
            chat.meta.settings.tools.enabled,
            step.toolHint
          )
        if (!files.length) return
        const workspace = (chat.meta.workspaceFiles ??= [])
        // 先检查全部文件名，再写入，以免同名用户文件导致一半夹具落盘。
        const missing = []
        for (const file of files) {
          const bytes = Buffer.from(file.bytes)
          const existing = workspace.find((item) => item.name === file.filename)
          if (!existing) missing.push({ name: file.filename, bytes })
          else {
            const actual = await readFile(await assets.localPath(existing.asset))
            requireValue(
              actual.equals(bytes),
              'workspace_name_conflict',
              '工作区已有同名文件，请使用新的诊断会话准备夹具。'
            )
          }
        }
        for (const file of missing) {
          const { asset, name, mediaType } = await assets.writeWorkspaceFile(
            chatId,
            file.name,
            file.bytes,
            owner,
            { renameOnConflict: false, mediaType: 'text/plain' }
          )
          workspace.push({ asset, name, mediaType })
        }
      })
    )
  }

  async function createScenarioChat({ characterId, scenarioId, model = null, formId }) {
    await diagnostics.requireEnabled()
    const scenario = findDiagnosticScenario(scenarioId)
    requireValue(scenario, 'invalid_diagnostic_scenario', '找不到该诊断剧本。')
    if (model) await settings.assertUserSelection(model)
    else await settings.resolveConnection({}, { allowBuiltin: true })
    const title = '[诊断] ' + scenario.title
    const chatId = await conversations.createChat({
      title,
      characterIds: [characterId],
      mode: 'single-character',
      settings: {
        ...(model ? { generation: model } : {}),
        ...(formId ? { characters: { [characterId]: { formId } } } : {}),
        tools: {
          enabled: applyDiagnosticToolHint(defaultToolNames('single-character'), scenario.toolHint)
        }
      }
    })
    try {
      await conversations.renameChat(chatId, title)
      await prepareScenario(chatId, scenarioId)
      await prepareScenario(chatId, scenarioId, 0)
      return { chatId, characterId }
    } catch (error) {
      await conversations.deleteChat(chatId).catch((failure) => assets.reportMaintenance(failure))
      throw error
    }
  }

  return { prepareScenario, createScenarioChat }
}
