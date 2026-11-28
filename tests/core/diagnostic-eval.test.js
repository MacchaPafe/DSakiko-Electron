import { execFile } from 'node:child_process'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, test } from 'vitest'

const exec = promisify(execFile)
const script = fileURLToPath(new URL('../../scripts/manual/eval-tools.mjs', import.meta.url))

test('真实模型 CLI 要求显式启用，并在模型 HTTP 传输层执行总请求上限', async () => {
  await expect(exec(process.execPath, [script])).rejects.toMatchObject({
    code: 1,
    stderr: expect.stringContaining('live_authorization_required')
  })
  let requests = 0
  const server = createServer(async (request, response) => {
    let raw = ''
    for await (const chunk of request) raw += chunk
    requests += 1
    const body = JSON.parse(raw)
    const controls = body.messages
      .map((item) => {
        if (typeof item.content === 'string') return item.content
        return (item.content ?? []).map((part) => part.text ?? '').join('')
      })
      .findLast((text) => text.startsWith('[runtime_controls]'))
    const speaker = controls?.match(/"speaker"\s*:\s*"([^"]+)"/u)?.[1] ?? '丰川祥子'
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(
      JSON.stringify({
        id: 'cli-test',
        object: 'chat.completion',
        model: body.model,
        created: 1,
        choices: [
          {
            index: 0,
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: JSON.stringify({
                lines: [
                  {
                    speaker,
                    text: '本轮测试完成。',
                    translation: '本轮测试完成。',
                    emotion: 'happiness'
                  }
                ]
              })
            }
          }
        ],
        usage: {
          prompt_tokens: 100,
          completion_tokens: 10,
          total_tokens: 110,
          prompt_tokens_details: { cached_tokens: 20 }
        }
      })
    )
  })
  const directory = await mkdtemp(join(tmpdir(), 'dsakiko-eval-test-'))
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const args = [
      script,
      '--run-live',
      '--provider',
      'openai-compatible',
      '--model',
      'local-test',
      '--base-url',
      'http://127.0.0.1:' + server.address().port + '/v1',
      '--max-requests',
      '1'
    ]
    const options = { env: { ...process.env, DSAKIKO_EVAL_API_KEY: 'fixture-key' } }
    const passed = join(directory, 'completed.json')
    await exec(process.execPath, [...args, '--case', 'disabled-tool', '--json', passed], options)
    const result = JSON.parse(await readFile(passed, 'utf8'))
    expect(result.results[0]).toMatchObject({ passed: true, steps: [{ cacheHitRate: 0.2 }] })
    expect(requests).toBe(1)

    const capped = join(directory, 'capped.json')
    await expect(
      exec(process.execPath, [...args, '--case', 'cache-health', '--json', capped], options)
    ).rejects.toMatchObject({ code: 1 })
    const limited = JSON.parse(await readFile(capped, 'utf8'))
    expect(limited).toMatchObject({ requests: 1, stopped: 'model_request_budget' })
    expect(requests).toBe(2)
  } finally {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    await rm(directory, { recursive: true, force: true })
  }
}, 30000)
