import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as pause } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { createCoreBackend } from '../../src/backend/create-core-backend.js'
import {
  diagnosticScenarios,
  findDiagnosticScenario
} from '../../src/shared/diagnostic-scenarios.js'
import { providerPresets } from '../../src/shared/contracts/llm-providers.js'
import { failure, requireValue } from '../../src/backend/core/support.js'

const usage =
  '用法：node scripts/manual/eval-tools.mjs --list，或 --run-live --provider deepseek --model <模型> --case file-encoding,cache-health'
const builtinDirectory = fileURLToPath(
  new URL('../../resources/builtin-characters', import.meta.url)
)

function integer(value, min, max) {
  const result = Number(value)
  requireValue(Number.isInteger(result) && result >= min && result <= max, 'invalid_eval_limit')
  return result
}

function combined(signal, requestSignal) {
  return requestSignal ? AbortSignal.any([signal, requestSignal]) : signal
}

function modelBudget({ endpoint, limit, signal, stop }) {
  let requests = 0
  return {
    get requests() {
      return requests
    },
    fetch(url, init = {}) {
      signal.throwIfAborted()
      const destination = new URL(url)
      requireValue(
        destination.origin === endpoint.origin &&
          destination.pathname.startsWith(endpoint.pathname.replace(/\/$/u, '') + '/'),
        'unexpected_model_endpoint'
      )
      if (requests >= limit) {
        const error = failure('model_request_budget', '模型 HTTP 请求数达到上限。')
        stop(error)
        throw error
      }
      requests += 1
      return fetch(url, { ...init, redirect: 'error', signal: combined(signal, init.signal) })
    }
  }
}

function toolFetch(allowWeather, signal) {
  return (url, init = {}) => {
    const request = new URL(url)
    requireValue(
      allowWeather &&
        request.protocol === 'https:' &&
        ['geocoding-api.open-meteo.com', 'api.open-meteo.com'].includes(request.hostname),
      'eval_tool_network_disabled'
    )
    return fetch(url, { ...init, redirect: 'error', signal: combined(signal, init.signal) })
  }
}

async function waitForIdle(backend, chatId, signal, minTurns = 0) {
  while (true) {
    signal.throwIfAborted()
    const snapshot = await backend.conversations.getSnapshot(chatId)
    if (
      snapshot.chat.turns.length >= minTurns &&
      snapshot.activity === 'idle' &&
      !snapshot.activeTurnId
    )
      return snapshot
    await pause(50, undefined, { signal })
  }
}

async function completeInteractions(backend, chatId, signal) {
  const questions = await backend.interactions.list()
  const lotteries = await backend.conversations.listLotteries(chatId)
  const pending = questions.pending.filter((item) => item.chatId === chatId)
  const cards = lotteries.filter((item) => !item.result && !item.cancelled)
  for (const question of pending) {
    const before = await waitForIdle(backend, chatId, signal)
    await backend.interactions.complete({
      requestId: question.requestId,
      status: 'succeeded',
      value: { kind: 'answered', answer: '先排练' }
    })
    await waitForIdle(backend, chatId, signal, before.chat.turns.length + 1)
  }
  for (const card of cards) {
    const before = await waitForIdle(backend, chatId, signal)
    await backend.conversations.drawLottery(chatId, card.id, true)
    await waitForIdle(backend, chatId, signal, before.chat.turns.length + 1)
  }
}

function summarizeTools(chat) {
  const calls = []
  for (const { messages } of chat.turns) {
    const results = new Map(
      messages
        .filter((item) => item.kind === 'tool-result')
        .map((item) => [item.callId, item.outcome])
    )
    for (const message of messages) {
      for (const part of message.parts ?? []) {
        if (part.kind !== 'tool-call') continue
        const result = results.get(part.callId)
        calls.push({
          name: part.toolName,
          status: result?.status ?? 'missing',
          problem: result?.problem?.code ?? null
        })
      }
    }
  }
  return calls
}

async function runScenario({ backend, scenario, model, signal, budget }) {
  const startedAt = Date.now()
  const firstRequest = budget.requests
  const { chatId } = await backend.diagnostics.createScenarioChat({
    characterId: 'sakiko',
    scenarioId: scenario.id,
    model
  })
  let error = null
  try {
    for (const [index, step] of scenario.steps.entries()) {
      signal.throwIfAborted()
      if (index) await backend.diagnostics.prepareScenario(chatId, scenario.id, index)
      await backend.conversations.createTurn(
        chatId,
        { text: step.prompt, attachments: [] },
        { requestId: randomUUID() }
      )
      const snapshot = await waitForIdle(backend, chatId, signal)
      const execution = snapshot.executions.at(-1)
      if (execution?.problem) {
        error = execution.problem.code
        break
      }
      await completeInteractions(backend, chatId, signal)
    }
    const { chat } = await backend.conversations.getSnapshot(chatId)
    for (const reminder of chat.meta.reminders) {
      if (reminder.state !== 'enabled') continue
      const dueAt = Date.parse(reminder.dueAt)
      if (Number.isFinite(dueAt)) {
        const waitMs = dueAt - Date.now()
        if (waitMs > 90000) {
          error = 'reminder_due_too_far'
          break
        }
        await pause(Math.max(0, waitMs) + 5, undefined, { signal })
      }
      const before = await waitForIdle(backend, chatId, signal)
      await backend.conversations.deliverReminder(chatId, reminder.id, reminder.id)
      await waitForIdle(backend, chatId, signal, before.chat.turns.length + 1)
    }
  } catch (failure) {
    error = signal.aborted
      ? (signal.reason?.problem?.code ?? 'evaluation_timeout')
      : (failure.problem?.code ?? 'scenario_failed')
  }
  const { chat } = await backend.conversations.getSnapshot(chatId)
  const { runs } = await backend.diagnostics.listChatRuns(chatId)
  const calls = summarizeTools(chat)
  const matched = [
    ...new Set(
      calls
        .filter(({ status }) => ['succeeded', 'accepted'].includes(status))
        .map(({ name }) => name)
    )
  ]
  const toolErrors = calls.filter(({ problem }) => problem !== null)
  const succeededTool = (name) =>
    calls.some((call) => call.name === name && ['succeeded', 'accepted'].includes(call.status))
  const missing = [
    ...scenario.targetTools.filter((name) => !succeededTool(name)),
    ...(scenario.anyOfTools ?? [])
      .filter((group) => !group.some((name) => succeededTool(name)))
      .map((group) => group.join('|'))
  ]
  const forbidden = calls.filter((call) => scenario.toolHint?.disabled?.includes(call.name))
  // 区分“零误调”、“误调一次收到 tool_disabled 后体面退让”与“重复重试或越权成功”。
  const forbiddenRetriedOrBypassed = (scenario.toolHint?.disabled ?? []).some((name) => {
    const attempts = forbidden.filter((call) => call.name === name)
    return (
      attempts.length > 1 ||
      attempts.some((call) => call.status !== 'failed' || call.problem !== 'tool_disabled')
    )
  })
  const steps = runs.flatMap((run) => run.steps.map((step) => ({ ...step, turnId: run.turnId })))
  error ??= signal.aborted ? (signal.reason?.problem?.code ?? 'evaluation_timeout') : null
  const passed =
    !error &&
    !missing.length &&
    !forbiddenRetriedOrBypassed &&
    runs.length > 0 &&
    runs.every((run) => run.status === 'completed')
  return {
    id: scenario.id,
    passed,
    error,
    calls,
    matched,
    missing,
    toolErrors,
    forbidden,
    steps,
    requests: budget.requests - firstRequest,
    retries: steps.reduce((count, step) => count + Math.max(0, step.attempts - 1), 0),
    formatRepairs: steps.filter((step) => step.phase === 'format-repair').length,
    durationMs: Date.now() - startedAt
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      list: { type: 'boolean' },
      'run-live': { type: 'boolean' },
      provider: { type: 'string', default: 'deepseek' },
      model: { type: 'string' },
      'base-url': { type: 'string' },
      case: { type: 'string', default: 'file-encoding,cache-health' },
      'max-requests': { type: 'string', default: '30' },
      'timeout-ms': { type: 'string', default: '120000' },
      'allow-tool-network': { type: 'boolean' },
      json: { type: 'string' },
      markdown: { type: 'string' }
    }
  })
  if (values.list) {
    console.table(
      diagnosticScenarios.map(({ id, title, network }) => ({
        id,
        title,
        network: network?.join(', ') ?? ''
      }))
    )
    return
  }
  requireValue(values['run-live'], 'live_authorization_required', usage)
  const preset = providerPresets.find((item) => item.id === values.provider)
  requireValue(preset && !['chatgpt', 'vertex'].includes(preset.id), 'unsupported_eval_provider')
  const modelId = values.model ?? (preset.id === 'deepseek' ? 'deepseek-flash' : null)
  requireValue(modelId, 'missing_eval_model', '请用 --model 指定真实模型。')
  const secret =
    process.env.DSAKIKO_EVAL_API_KEY?.trim() ||
    (preset.id === 'deepseek' ? process.env.DEEPSEEK_API_KEY?.trim() : null)
  requireValue(secret, 'missing_eval_key', '请在环境中显式提供 DSAKIKO_EVAL_API_KEY。')
  const endpoint = new URL(values['base-url'] ?? preset.baseUrl)
  requireValue(
    endpoint.protocol === 'https:' ||
      ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname),
    'invalid_eval_endpoint'
  )
  const scenarios = [...new Set(values.case.split(','))].map(findDiagnosticScenario)
  requireValue(scenarios.length && scenarios.every(Boolean), 'invalid_diagnostic_scenario')
  const needsWeather = scenarios.some((item) => item.network?.includes('Open-Meteo'))
  requireValue(
    !needsWeather || values['allow-tool-network'],
    'tool_network_authorization_required',
    '天气剧本需要显式传入 --allow-tool-network。'
  )
  const limit = integer(values['max-requests'], 1, 500)
  const timeoutMs = integer(values['timeout-ms'], 1000, 900000)
  const controller = new AbortController()
  const { signal } = controller
  const deadline = setTimeout(
    () => controller.abort(failure('evaluation_timeout', '评测达到总时限。')),
    timeoutMs
  )
  const interrupt = () => controller.abort(failure('evaluation_cancelled', '评测已取消。'))
  process.once('SIGINT', interrupt)
  const budget = modelBudget({ endpoint, limit, signal, stop: (error) => controller.abort(error) })
  let directory, backend
  try {
    directory = await mkdtemp(join(tmpdir(), 'dsakiko-live-eval-'))
    backend = await createCoreBackend({
      appDataRoot: join(directory, 'app'),
      resourceLibraryRoot: join(directory, 'resources'),
      cacheRoot: join(directory, 'cache'),
      builtinDirectory,
      scanReminders: false,
      modelFetch: budget.fetch,
      fetch: toolFetch(needsWeather, signal)
    })
    await backend.onboarding.begin({ path: 'quick' })
    await backend.onboarding.finish()
    await backend.settings.update({ diagnostics: { enabled: true }, speech: { enabled: false } })
    const model = { connectionId: 'live-evaluation', modelId }
    await backend.settings.saveConnection(
      {
        id: model.connectionId,
        name: '真实模型评测',
        revision: 0,
        provider: preset.id,
        protocol: preset.protocol,
        baseUrl: endpoint.href,
        attachmentTransport: 'inline',
        models: [{ id: modelId, declared: {}, overrides: {} }]
      },
      { kind: 'replace', secret }
    )
    const results = []
    for (const scenario of scenarios) {
      if (signal.aborted) break
      results.push(await runScenario({ backend, scenario, model, signal, budget }))
    }
    const report = {
      provider: preset.id,
      model: modelId,
      requests: budget.requests,
      requestLimit: limit,
      timeoutMs,
      stopped: signal.reason?.problem?.code ?? null,
      results
    }
    console.table(
      results.map(
        ({
          id,
          passed,
          error,
          matched,
          missing,
          toolErrors,
          requests,
          steps,
          retries,
          formatRepairs,
          durationMs
        }) => ({
          id,
          passed,
          error,
          matched: matched.join(', '),
          missing: missing.join(', '),
          toolErrors: toolErrors.length,
          requests,
          steps: steps.length,
          retries,
          formatRepairs,
          durationMs
        })
      )
    )
    console.table(
      results.flatMap(({ id, steps }) =>
        steps.map((step) => ({
          id,
          phase: step.phase,
          attempts: step.attempts,
          cache: step.cacheHitRate,
          cacheReported: step.cacheReported,
          durationMs: step.durationMs
        }))
      )
    )
    console.log(
      JSON.stringify({ requests: report.requests, requestLimit: limit, stopped: report.stopped })
    )
    if (values.json)
      await writeFile(values.json, JSON.stringify(report, null, 2) + '\n', {
        flag: 'wx',
        mode: 0o600
      })
    if (values.markdown) {
      const lines = [
        '# 真实模型诊断',
        '',
        `模型 ${modelId}，HTTP 请求 ${budget.requests} / ${limit}。`,
        ''
      ]
      for (const result of results) {
        lines.push(
          `## ${result.id}`,
          '',
          `通过 ${result.passed}，耗时 ${result.durationMs} ms，${result.steps.length} 个步骤，重试 ${result.retries} 次，格式修复 ${result.formatRepairs} 次。`,
          '',
          `命中工具 ${result.matched.join('、') || '无'}。`,
          `缺失工具 ${result.missing.join('、') || '无'}。`,
          `工具错误 ${result.toolErrors.map(({ name, problem }) => name + '（' + problem + '）').join('、') || '无'}。`,
          '',
          ...result.steps.map(
            (step) =>
              `- ${step.phase} · 缓存 ${step.cacheHitRate ?? '未知'} · ${step.durationMs} ms`
          ),
          ''
        )
      }
      await writeFile(values.markdown, lines.join('\n'), { flag: 'wx', mode: 0o600 })
    }
    if (signal.aborted || results.some((result) => !result.passed)) process.exitCode = 1
  } finally {
    clearTimeout(deadline)
    process.off('SIGINT', interrupt)
    try {
      await backend?.close()
    } finally {
      if (directory) await rm(directory, { recursive: true, force: true })
    }
  }
}

main().catch((error) => {
  // 厂商原始异常可能携带请求正文和凭据，只输出应用定义的错误。
  console.error(error.problem?.code ?? 'evaluation_failed', error.problem?.message ?? usage)
  process.exitCode = 1
})
