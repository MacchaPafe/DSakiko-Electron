import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { extractDiagnosticUsage } from '../../src/backend/diagnostics/usage.js'
import { DiagnosticsStore } from '../../src/backend/diagnostics/store.js'
import { fitStepSnapshot, MAX_STEP_SNAPSHOT_BYTES } from '../../src/backend/diagnostics/sanitize.js'
import { createDiagnosticTransport } from '../../src/backend/diagnostics/transport.js'
import { createCoreBackend } from '../../src/backend/create-core-backend.js'

const tempDirs = []

async function makeTempRoot() {
  const root = await mkdtemp(path.join(tmpdir(), 'dsakiko-diag-test-'))
  tempDirs.push(root)
  return {
    appDataRoot: path.join(root, 'app'),
    resourceLibraryRoot: path.join(root, 'resources'),
    cacheRoot: path.join(root, 'cache')
  }
}

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()
    await rm(dir, { recursive: true, force: true })
  }
})

describe('adjacent outbound requests', () => {
  it('locates changed reasoning and tools, preserves zero hits and stops at capture gaps', async () => {
    const store = new DiagnosticsStore({
      readEnabled: async () => true,
      readShowUsage: async () => true
    })
    const chatId = 'prefix-test'
    await store.setChatCapture(chatId, true)
    const start = () => store.beginRun({ chatId, connectionId: 'same', modelId: 'model' })
    async function record(run, reasoning, tools, cacheReadTokens) {
      const collector = createDiagnosticTransport(async () => new Response(null), true)
      await collector.fetch('https://example.test/v1/chat/completions?key=private', {
        body: JSON.stringify({
          messages: [
            { role: 'system', content: 'shared' },
            { role: 'assistant', reasoning_content: reasoning }
          ],
          tools
        })
      })
      store.recordStep(run, {
        phase: 'generation',
        attempts: 1,
        status: 'completed',
        usage: { cacheReadTokens, cacheReported: cacheReadTokens !== null },
        snapshot: { overview: {}, prompt: {}, outbound: { attempts: collector.attempts } }
      })
    }
    const first = await start()
    await record(first, 'old', [], 7040)
    const second = await start()
    await record(second, 'new', [{ type: 'deepseek_web_search' }], 0)
    const snapshot = await store.getStepSnapshot(chatId, second.runId, 1)
    expect(snapshot.outbound.attempts[0].comparison).toMatchObject({
      previous: { runId: first.runId, stepIndex: 1, attemptIndex: 1 },
      common: 1,
      previousCount: 2,
      currentCount: 2,
      changedFields: ['tools'],
      changedMessageFields: ['reasoning_content'],
      currentCacheReadTokens: 0,
      cacheReadDelta: -7040
    })
    const exported = await store.buildExportPreview(chatId, second.runId, { includeContent: true })
    expect(JSON.parse(exported.content).run.steps[0].outbound.attempts[0].comparison).toEqual(
      snapshot.outbound.attempts[0].comparison
    )

    await store.setChatCapture(chatId, false)
    const gap = await start()
    await record(gap, 'gap', [], 100)
    await store.setChatCapture(chatId, true)
    const afterGap = await start()
    await record(afterGap, 'new', [], null)
    const after = await store.getStepSnapshot(chatId, afterGap.runId, 1)
    expect(after.outbound.attempts[0].comparison).toMatchObject({
      previous: { runId: gap.runId },
      reason: expect.stringContaining('未采集')
    })
    expect(after.outbound.attempts[0].comparison.common).toBeUndefined()
  })
})

describe('diagnostics usage normalization', () => {
  it('distinguishes missing cache fields from explicit zero and positive hits', () => {
    // 即使 SDK 填了 0，原始响应缺失缓存字段时仍必须标记 cacheReported: false。
    const missing = extractDiagnosticUsage({
      protocol: 'chat-completions',
      response: {
        usage: {
          inputTokens: 1000,
          outputTokens: 50,
          inputTokenDetails: { cacheReadTokens: 0 },
          raw: { prompt_tokens: 1000, completion_tokens: 50 }
        }
      }
    })
    expect(missing.cacheReported).toBe(false)
    expect(missing.cacheReadTokens).toBe(null)
    expect(missing.cacheHitRate).toBe(null)

    const zero = extractDiagnosticUsage({
      protocol: 'chat-completions',
      rawBody: {
        usage: {
          prompt_tokens: 1000,
          completion_tokens: 40,
          prompt_tokens_details: { cached_tokens: 0 }
        }
      }
    })
    expect(zero.cacheReported).toBe(true)
    expect(zero.cacheReadTokens).toBe(0)
    expect(zero.cacheHitRate).toBe(0)

    const hit = extractDiagnosticUsage({
      protocol: 'chat-completions',
      provider: 'deepseek',
      rawBody: {
        usage: {
          prompt_tokens: 2000,
          completion_tokens: 100,
          prompt_cache_hit_tokens: 1500,
          prompt_cache_miss_tokens: 500
        }
      }
    })
    expect(hit.cacheReported).toBe(true)
    expect(hit.cacheReadTokens).toBe(1500)
    expect(hit.cacheHitRate).toBeCloseTo(0.75)
  })

  it('handles invalid totals and Anthropic cache read+write input totals', () => {
    const invalidTotal = extractDiagnosticUsage({
      protocol: 'responses',
      rawBody: {
        usage: {
          input_tokens: 0,
          output_tokens: 20,
          input_tokens_details: { cached_tokens: 10 }
        }
      }
    })
    expect(invalidTotal.cacheReported).toBe(true)
    expect(invalidTotal.cacheHitRate).toBe(null)

    const anthropic = extractDiagnosticUsage({
      protocol: 'anthropic-messages',
      rawBody: {
        usage: {
          input_tokens: 200,
          cache_read_input_tokens: 600,
          cache_creation_input_tokens: 200,
          output_tokens: 80
        }
      }
    })
    expect(anthropic.inputTokens).toBe(1000)
    expect(anthropic.cacheReadTokens).toBe(600)
    expect(anthropic.cacheWriteTokens).toBe(200)
    expect(anthropic.cacheHitRate).toBeCloseTo(0.6)

    const google = extractDiagnosticUsage({
      protocol: 'google-generative-ai',
      rawBody: {
        usageMetadata: {
          promptTokenCount: 1000,
          candidatesTokenCount: 50,
          cachedContentTokenCount: 400
        }
      }
    })
    expect(google.cacheReported).toBe(true)
    expect(google.cacheHitRate).toBeCloseTo(0.4)
  })
})

describe('diagnostics HTTP transport', () => {
  it('preserves SSE bytes for the SDK and exports safe wire events and request metadata', async () => {
    const secret = 'sk-example-stream-secret'
    const content = { content: `中文 ${secret}`, signature: 'opaque-fixture-signature' }
    const usage = { prompt_tokens: 256, prompt_cache_hit_tokens: 128 }
    const text = [content, { usage }, '[DONE]']
      .map((event) => `data: ${event === '[DONE]' ? event : JSON.stringify(event)}\n\n`)
      .join('')
    const bytes = new TextEncoder().encode(text)
    const source = new Response(
      new ReadableStream({
        start(controller) {
          const split = text.indexOf('中文') + 1
          controller.enqueue(bytes.subarray(0, split))
          controller.enqueue(bytes.subarray(split))
          controller.close()
        }
      }),
      {
        headers: {
          'content-type': 'text/event-stream',
          'set-cookie': 'private-cookie=1',
          'x-request-id': 'stream-request'
        }
      }
    )
    const collector = createDiagnosticTransport(async () => source, true)
    const requestBody = {
      messages: [{ role: 'user', content: '测试' }],
      tools: [
        {
          function: {
            parameters: {
              properties: { entries: { type: 'array', items: { type: 'string' } } }
            }
          }
        }
      ]
    }
    const response = await collector.fetch('https://example.test/v1?key=hidden', {
      headers: { authorization: `Bearer ${secret}` },
      body: JSON.stringify(requestBody)
    })
    expect(await response.text()).toBe(text)
    collector.finish()
    const { snapshot } = fitStepSnapshot(
      { overview: {}, prompt: {}, outbound: { attempts: collector.attempts } },
      [secret]
    )
    const attempt = snapshot.outbound.attempts[0]
    expect(attempt.requestBody).toEqual(requestBody)
    expect(attempt.requestMessageDigests).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/)])
    expect(attempt.requestFieldDigests.tools).toMatch(/^[0-9a-f]{64}$/)
    expect(attempt.responseHeaders).toEqual({
      'content-type': 'text/event-stream',
      'x-request-id': 'stream-request'
    })
    expect(attempt.responseCapture).toEqual({
      format: 'sse',
      bytesRead: bytes.byteLength,
      complete: true,
      truncated: false
    })
    expect(attempt.responseBody).toEqual({
      events: [
        { data: { content: '中文 [已遮盖凭据]', signature: '[已排除敏感字段]' } },
        { data: { usage } },
        { data: '[DONE]' }
      ],
      omittedEvents: 0
    })
    const serialized = JSON.stringify(attempt)
    expect(serialized).not.toMatch(/private-cookie|key=hidden|opaque-fixture-signature/)
    expect(serialized).not.toContain(secret)
  })

  it('retains trailing SSE usage events after exceeding both stream capture limits', async () => {
    const events = Array.from({ length: 300 }, (_, index) => ({
      index,
      text: '测试'.repeat(100)
    }))
    const usage = { prompt_tokens: 14400, prompt_cache_hit_tokens: 13952 }
    const text = [...events, { usage }]
      .map((event) => `data: ${JSON.stringify(event)}\n\n`)
      .join('')
    const collector = createDiagnosticTransport(
      async () =>
        new Response(text, {
          headers: { 'content-type': 'text/event-stream' }
        }),
      true
    )
    const response = await collector.fetch('https://example.test/v1')
    expect(await response.text()).toBe(text)
    collector.finish()
    const [attempt] = collector.attempts
    expect(attempt.responseCapture).toMatchObject({ complete: true, truncated: true })
    expect(attempt.responseBody).toMatchObject({ omittedEvents: 181, headEventCount: 112 })
    expect(attempt.responseBody.events.at(0).data).toEqual(events[0])
    expect(attempt.responseBody.events.at(-1).data).toEqual({ usage })
  })
})

describe('diagnostics store sanitization, isolation and generation guard', () => {
  it('sanitizes secrets, inline binary payloads, and enforces per-step byte cap', () => {
    const secret = 'sk-super-secret-value-123456'
    const huge = 'A'.repeat(300 * 1024)
    const fitted = fitStepSnapshot(
      {
        overview: {
          authorization: `Bearer ${secret}`,
          credentialScope: 'scope-1',
          signature: 'sig-opaque',
          url: 'https://api.example.com/v1/chat?api_key=abc#frag'
        },
        prompt: {
          text: `leak check ${secret}`,
          huge,
          image: {
            type: 'image',
            mediaType: 'image/png',
            data: 'data:image/png;base64,' + 'B'.repeat(2048)
          }
        },
        outbound: { attempts: [] }
      },
      [secret]
    )
    expect(fitted.byteSize).toBeLessThanOrEqual(MAX_STEP_SNAPSHOT_BYTES)
    const serialized = JSON.stringify(fitted.snapshot)
    expect(serialized).not.toContain(secret)
    expect(serialized).not.toContain('api_key=abc')
    expect(serialized).not.toContain('sig-opaque')
    expect(serialized).toContain('[已排除敏感字段]')
  })

  it('isolates per-chat capture switches, blocks stale in-flight writes, and defaults export without content', async () => {
    let enabled = true
    const store = new DiagnosticsStore({
      readEnabled: async () => enabled,
      readShowUsage: async () => true
    })
    await store.syncEnabled()
    await store.setChatCapture('chat-a', true)
    await store.setChatCapture('chat-b', false)

    const runA = await store.beginRun({
      chatId: 'chat-a',
      kind: 'turn',
      connectionName: 'Conn',
      modelId: 'm1',
      protocol: 'chat-completions'
    })
    const runB = await store.beginRun({
      chatId: 'chat-b',
      kind: 'turn',
      connectionName: 'Conn',
      modelId: 'm1',
      protocol: 'chat-completions'
    })

    // 在途请求完成前关闭 chat-a 采集，验证后续回调不能重新写回快照。
    await store.setChatCapture('chat-a', false)
    store.recordStep(runA, {
      phase: 'generation',
      status: 'completed',
      attempts: 1,
      durationMs: 120,
      usage: {
        inputTokens: 100,
        outputTokens: 20,
        reasoningTokens: null,
        cacheReadTokens: 50,
        cacheWriteTokens: null,
        cacheHitRate: 0.5,
        cacheReported: true
      },
      snapshot: { overview: { ok: true }, prompt: { secretPrompt: 'private' }, outbound: {} }
    })
    expect(await store.getStepSnapshot('chat-a', runA.runId, 1)).toBe(null)
    expect(runB.captureEnabled).toBe(false)

    // 重新开启采集后记录完整快照并检查默认导出预览。
    await store.setChatCapture('chat-a', true)
    const runA2 = await store.beginRun({
      chatId: 'chat-a',
      kind: 'turn',
      connectionName: 'Conn',
      modelId: 'm1',
      protocol: 'chat-completions'
    })
    store.recordStep(runA2, {
      phase: 'generation',
      status: 'completed',
      attempts: 1,
      durationMs: 80,
      usage: {
        inputTokens: 200,
        outputTokens: 30,
        reasoningTokens: null,
        cacheReadTokens: 100,
        cacheWriteTokens: null,
        cacheHitRate: 0.5,
        cacheReported: true
      },
      snapshot: {
        overview: { modelId: 'm1' },
        prompt: { system: 'PRIVATE_SYSTEM_PROMPT' },
        outbound: { attempts: [] }
      }
    })

    const summaryExport = await store.buildExportPreview('chat-a', runA2.runId, {
      includeContent: false
    })
    expect(summaryExport.content).not.toContain('PRIVATE_SYSTEM_PROMPT')

    const fullExport = await store.buildExportPreview('chat-a', runA2.runId, {
      includeContent: true
    })
    expect(fullExport.content).toContain('PRIVATE_SYSTEM_PROMPT')

    // 关闭开发者模式清空全部缓冲。
    enabled = false
    await store.syncEnabled()
    enabled = true
    expect((await store.listChatRuns('chat-a')).runs).toHaveLength(0)
  })

  it('exports a whole chat in run order with optional snapshots and no other chat data', async () => {
    const store = new DiagnosticsStore({
      readEnabled: async () => true,
      readShowUsage: async () => true
    })
    await store.setChatCapture('chat-a', true)
    await store.setChatCapture('chat-b', true)
    const first = await store.beginRun({ chatId: 'chat-a' })
    const other = await store.beginRun({ chatId: 'chat-b' })
    const last = await store.beginRun({ chatId: 'chat-a', kind: 'manual-summary' })
    for (const [run, system] of [
      [first, 'private prompt'],
      [other, 'other chat prompt']
    ]) {
      store.recordStep(run, {
        phase: 'generation',
        status: 'completed',
        snapshot: { overview: {}, prompt: { system }, outbound: {} }
      })
      store.finishRun(run, 'completed')
    }
    store.recordStep(last, {
      phase: 'summary',
      status: 'failed',
      usage: { inputTokens: 12 }
    })
    store.finishRun(last, 'failed')

    const summary = await store.buildExportPreview('chat-a', null, { scope: 'chat' })
    expect(summary).toMatchObject({
      filename: 'diagnostic-chat-chat-a-summary.json',
      runCount: 2,
      includeContent: false
    })
    const parsedSummary = JSON.parse(summary.content)
    expect(parsedSummary).toMatchObject({
      schemaVersion: 2,
      chatId: 'chat-a',
      includeContent: false
    })
    expect(parsedSummary.runs.map((run) => run.runId)).toEqual([first.runId, last.runId])
    expect(parsedSummary.runs[0].steps[0].prompt).toBeUndefined()
    expect(parsedSummary.runs[1].steps[0].inputTokens).toBe(12)

    const full = await store.buildExportPreview('chat-a', null, {
      scope: 'chat',
      includeContent: true
    })
    const parsedFull = JSON.parse(full.content)
    const single = await store.buildExportPreview('chat-a', first.runId, { includeContent: true })
    expect(JSON.parse(single.content)).toMatchObject({ schemaVersion: 1, run: parsedFull.runs[0] })
    expect(parsedFull.runs[0].steps[0].prompt.system).toBe('private prompt')
    expect(parsedFull.runs[1].steps[0].prompt).toBeUndefined()
    expect(full.content).not.toContain('other chat prompt')
    expect(full.byteSize).toBe(Buffer.byteLength(full.content, 'utf8'))
    await expect(store.buildExportPreview('chat-a', other.runId)).rejects.toMatchObject({
      problem: { code: 'diagnostic_run_not_found' }
    })
  })
})

describe('fake protocol server end-to-end format_repair verification', () => {
  it('runs format_repair via real backend HTTP, writes document once, and enforces isolation on stop', async () => {
    const roots = await makeTempRoot()
    const backend = await createCoreBackend({ ...roots, scanReminders: false })
    try {
      await backend.settings.update({ diagnostics: { enabled: true } })
      await backend.characters.save({
        id: 'sakiko',
        revision: 0,
        defaultFormId: 'default',
        forms: [
          {
            id: 'default',
            displayName: '丰川祥子',
            description: '诊断测试角色。',
            avatar: null,
            themeColor: null,
            models: [],
            defaultModelId: null,
            voice: null
          }
        ],
        knowledgeMappings: [],
        extensions: {}
      })

      const fakeStatus = await backend.diagnostics.startFakeServer()
      expect(fakeStatus.running).toBe(true)
      expect(fakeStatus.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/)

      const { chatId } = await backend.diagnostics.createDiagnosticChat('sakiko')
      await backend.diagnostics.setChatCapture(chatId, true)
      await backend.conversations.patchSettings(chatId, {
        generation: {
          connectionId: fakeStatus.connectionId,
          modelId: fakeStatus.modelId
        }
      })

      // 确认临时连接未写入持久化会话存档。
      const persisted = await backend.store.load(chatId)
      expect(JSON.stringify(persisted.chat)).not.toContain('diag-fake-')

      await backend.diagnostics.setPendingFakeScenario(chatId, 'format_repair', {
        httpStatus: 500,
        httpErrorCount: 1
      })

      const turnId = await backend.conversations.createTurn(
        chatId,
        {
          text: '请执行首版格式修复诊断剧本。',
          attachments: []
        },
        { requestId: 'diag-turn-1' }
      )
      const state = await backend.conversations.state(chatId)
      await state.active?.done

      // 1. 验证工作区文档被写入且只写入一次。
      const files = await backend.conversations.listWorkspaceFiles(chatId)
      expect(files.some((item) => item.name === 'diag-format-repair.txt')).toBe(true)
      const exported = files.find((item) => item.name === 'diag-format-repair.txt')
      const content = await readFile(await backend.assets.localPath(exported.asset), 'utf8')
      expect(content).toContain('Diagnostic format_repair payload verified.')

      // 2. 验证 3 个应用层 Step、首步 HTTP 重试 attempt >= 2、以及 3 种缓存上报态。
      const { runs } = await backend.diagnostics.listChatRuns(chatId)
      const run = runs.find((item) => item.turnId === turnId)
      expect(run).toBeTruthy()
      expect(run.steps).toHaveLength(3)
      expect(run.steps.map((s) => s.phase)).toEqual([
        'generation',
        'tool-followup',
        'format-repair'
      ])
      expect(run.steps[0].attempts).toBe(2)
      expect(run.steps[0].cacheReported).toBe(false)
      expect(run.steps[1].cacheReported).toBe(true)
      expect(run.steps[1].cacheHitRate).toBe(0)
      expect(run.steps[2].cacheReported).toBe(true)
      expect(run.steps[2].cacheHitRate).toBeCloseTo(0.8)
      expect(run.events).toContain('format_repaired')
      expect(run.steps[1].dialogue).toMatchObject({
        result: '需要纠正',
        issues: [{ field: 'JSON' }]
      })
      expect(run.steps[2].dialogue).toMatchObject({ mode: '完整重写', result: '校验通过' })

      // 3. 验证快照可按需读取。
      const step3Snap = await backend.diagnostics.getStepSnapshot(chatId, run.runId, 3)
      expect(step3Snap).toBeTruthy()
      expect(step3Snap.outbound.attempts.length).toBeGreaterThanOrEqual(1)
      const step1Snap = await backend.diagnostics.getStepSnapshot(chatId, run.runId, 1)
      expect(
        step1Snap.outbound.attempts.map(({ status, responseBody }) => [
          status,
          Boolean(responseBody)
        ])
      ).toEqual([
        [500, true],
        [200, true]
      ])

      expect(step1Snap.outbound.attempts[1].comparison).toMatchObject({
        previous: { runId: run.runId, stepIndex: 1, attemptIndex: 1 },
        changedFields: [],
        cacheReadDelta: null
      })

      // 4. 下一轮从存档回放上一轮控制块、工具和格式修复提示。
      const { chat } = await backend.store.load(chatId)
      const oldControls = chat.turns[0].meta.runtimeControls
      expect(oldControls.mode).toBe('full')
      expect(run.steps[0].runtimeControls.reason).toBe('首次生成')
      await backend.diagnostics.setPendingFakeScenario(chatId, 'cache_sim')
      const nextId = await backend.conversations.createTurn(
        chatId,
        { text: '继续诊断', attachments: [] },
        { requestId: 'diag-turn-2' }
      )
      await state.active?.done
      const nextRun = (await backend.diagnostics.listChatRuns(chatId)).runs.find(
        (item) => item.turnId === nextId
      )
      const nextSnap = await backend.diagnostics.getStepSnapshot(chatId, nextRun.runId, 1)
      const oldMessages = step3Snap.outbound.attempts[0].requestBody.messages
      const nextMessages = nextSnap.outbound.attempts[0].requestBody.messages
      expect(nextMessages.slice(0, oldMessages.length)).toEqual(oldMessages)
      const oldDigests = step3Snap.outbound.attempts[0].requestMessageDigests
      expect(
        nextSnap.outbound.attempts[0].requestMessageDigests.slice(0, oldDigests.length)
      ).toEqual(oldDigests)
      expect(nextSnap.outbound.attempts[0].comparison).toMatchObject({
        previous: { runId: run.runId, stepIndex: 3, attemptIndex: 1 },
        previousCount: oldDigests.length,
        common: oldDigests.length,
        currentCount: nextMessages.length,
        previousCacheReadTokens: run.steps[2].cacheReadTokens,
        currentCacheReadTokens: null,
        cacheReadDelta: null
      })
      expect(nextRun.steps[0].runtimeControls).toEqual(nextSnap.overview.runtimeControls)
      expect(nextRun.steps[0].runtimeControls.mode).not.toBe('完整发送')
      expect(nextMessages.at(-1).content).not.toContain('每条台词都必须提供 emotion')

      // 5. 停止 Fake 服务后再次发送必须明确失败，不得回退到真实模型。
      await backend.diagnostics.stopFakeServer()
      await expect(
        backend.conversations.createTurn(
          chatId,
          { text: '停服后再次发送', attachments: [] },
          { requestId: 'diag-turn-after-stop' }
        )
      ).rejects.toThrow()
    } finally {
      await backend.close()
    }
  }, 15000)
})
