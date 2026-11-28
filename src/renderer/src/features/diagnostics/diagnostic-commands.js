import { diagnosticScenarios } from '../../../../shared/diagnostic-scenarios.js'
import { FAKE_DIAGNOSTIC_SCENARIOS } from '../../../../shared/contracts/diagnostics.js'

/* global __ENABLE_FAKE_DIAGNOSTICS__ */

/** @param {object} actions 当前会话可执行的诊断动作。 @returns {import('../home/chat-commands.js').ChatCommand[]} 美元命令及剧本快捷项。 */
export function diagnosticCommands({ openSnapshot, openExport, fillScenario, fillFakeScenario }) {
  const options = []
  if (openSnapshot)
    options.push(
      { id: 'snapshot', shortcut: '$snapshot', label: '查看当前会话快照', run: openSnapshot },
      { id: 'export', shortcut: '$export', label: '预览最近一轮诊断 JSON', run: openExport }
    )
  if (__ENABLE_FAKE_DIAGNOSTICS__ && fillFakeScenario) {
    for (const scenario of FAKE_DIAGNOSTIC_SCENARIOS) {
      options.push({
        id: scenario.id,
        shortcut: scenario.id === 'format_repair' ? '$repair' : '$' + scenario.id,
        label: scenario.title,
        description: scenario.description,
        run: () => fillFakeScenario(scenario)
      })
    }
  }
  for (const scenario of diagnosticScenarios) {
    options.push({
      id: scenario.id,
      shortcut: '$' + scenario.id,
      label: scenario.title,
      description: scenario.description,
      run: () => fillScenario(scenario)
    })
  }
  return options
}
