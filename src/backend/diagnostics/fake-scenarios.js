import { failure } from '../core/support.js'

const pageUrl = 'https://diagnostics.example/guide'
const fileName = '诊断-排练记录.txt'

/** @returns {typeof fetch} 可控的天气和搜索响应。 */
export function fakeToolFetch() {
  return async (raw, init) => {
    init?.signal?.throwIfAborted()
    const url = new URL(raw)
    if (url.hostname === 'geocoding-api.open-meteo.com' && url.pathname === '/v1/search')
      return Response.json({
        results: [{ name: '上海', country: '中国', latitude: 31.23, longitude: 121.47 }]
      })
    if (url.hostname === 'api.open-meteo.com' && url.pathname === '/v1/forecast')
      return Response.json({
        timezone: 'Asia/Shanghai',
        current: { temperature_2m: 22, relative_humidity_2m: 58, weather_code: 0 },
        current_units: { temperature_2m: '°C', relative_humidity_2m: '%' }
      })
    if (url.pathname === '/v1/web-search')
      return Response.json({
        data: {
          webPages: { value: [{ name: '诊断指南', url: pageUrl, summary: '测试分页内容。' }] }
        }
      })
    throw failure('unexpected_fixture_url', '该地址没有诊断夹具。')
  }
}

/** @param {string} url 模型要求读取的地址。 @param {AbortSignal} signal 当前工具信号。 @returns {Promise<object>} 本地的静态网页夹具。 */
export async function fakeReadPage(url, signal) {
  signal.throwIfAborted()
  if (url !== pageUrl) throw failure('unexpected_fixture_url', '该网页没有诊断夹具。')
  return { url, title: '诊断指南', content: '这里是诊断网页的固定正文。'.repeat(650) }
}

function latestToolOutcome(messages, name, responses) {
  const reversed = [...messages].reverse()
  const call = responses
    ? reversed.find((item) => item.type === 'function_call' && item.name === name)
    : reversed.flatMap((item) => item.tool_calls ?? []).find((item) => item.function?.name === name)
  if (!call) return null
  const output = responses
    ? reversed.find((item) => item.type === 'function_call_output' && item.call_id === call.call_id)
        ?.output
    : reversed.find((item) => item.role === 'tool' && item.tool_call_id === call.id)?.content
  try {
    return typeof output === 'string' ? JSON.parse(output) : output
  } catch {
    return null
  }
}

function stepFor(messages, state, responses) {
  const index = state.steps
  const tool = (name, input = {}) => ({ name, input })
  const value = (name) => latestToolOutcome(messages, name, responses)?.value
  if (state.automatic) {
    return { text: '我收到诊断交互的结果了。' }
  }
  switch (state.scenarioId) {
    case 'ask_user':
      return index === 0
        ? {
            calls: [
              tool('ask_user', {
                question: '现在先排练还是先休息？',
                choices: ['先排练', '先休息']
              })
            ]
          }
        : { text: '请从问题卡片选择，也可以自己输入。' }
    case 'start_lottery':
      return index === 0
        ? { calls: [tool('start_lottery', { title: '抽取排练顺序', options: ['新曲', '旧曲'] })] }
        : { text: '点击卡片开始抽签。' }
    case 'live2d_chain': {
      if (!index) return { calls: [tool('fetch_all_live2d_models')] }
      const actor = value('fetch_all_live2d_models')?.characters?.[0]
      const model = actor?.models.find((item) => !item.selected) ?? actor?.models[0]
      if (index === 1 && model)
        return {
          calls: [
            tool('change_character_live2d', { character: actor.character, modelId: model.modelId })
          ]
        }
      return {
        text: model ? '我已经换好演出服了。' : '这个角色目前没有可用的服装。',
        performance: true
      }
    }
    case 'reminder': {
      if (!index) return { calls: [tool('get_current_datetime')] }
      const timestamp = value('get_current_datetime')?.timestampMs
      if (index === 1 && Number.isFinite(timestamp))
        return {
          calls: [
            tool('create_reminder', {
              title: '诊断计时结束',
              dueAt: new Date(timestamp + 10000).toISOString(),
              instruction: '提醒我诊断计时已结束。'
            })
          ]
        }
      return { text: '提醒已登记。' }
    }
    case 'file_roundtrip': {
      const calls = [
        tool('list_directory'),
        tool('read_file_content', { file_path: fileName, encoding: 'gbk' }),
        tool('grep_search_in_file', { file_path: fileName, query: '地点', encoding: 'gbk' }),
        tool('export_document', {
          filename: 'diag-file-roundtrip.md',
          content: '排练地点：音乐室。'
        })
      ]
      return calls[index] ? { calls: [calls[index]] } : { text: '排练记录已经整理为文档。' }
    }
    case 'system_info':
      return !index
        ? {
            calls: [
              tool('get_current_datetime'),
              tool('get_system_hardware_status', { include_gpu: false }),
              tool('get_weather', { city: '上海' })
            ]
          }
        : { text: '时间、设备和上海天气的结果已收到。' }
    case 'web_lookup': {
      if (!index) return { calls: [tool('web_search', { query: '诊断指南', top_k: 1 })] }
      const url = value('web_search')?.results?.[0]?.url
      if (index === 1 && url) return { calls: [tool('read_url', { url })] }
      const offset = value('read_url')?.next_offset
      if (url && offset != null) return { calls: [tool('read_url', { url, offset })] }
      return { text: '网页分页结果已收到。' }
    }
    case 'disabled_tool':
      return !index
        ? {
            calls: [
              tool('export_document', { filename: 'must-not-exist.txt', content: '不可写入' })
            ]
          }
        : {
            text: value('export_document')
              ? '出现了意外的文件写入。'
              : '导出工具未获授权，我直接提供内容。'
          }
    case 'max_steps':
      return { calls: [tool('get_current_datetime')] }
    case 'cache_sim':
      return index < 2
        ? { calls: [tool('get_current_datetime')], cached: index === 1 ? 0 : undefined }
        : { text: '缓存上报状态已验证。', cached: 120 }
    case 'slow_stream':
      return { text: '这是分段交付的诊断台词。', cached: 120 }
    case 'responses':
      return !index
        ? { calls: [tool('get_current_datetime')] }
        : { text: 'Responses 时间工具的结果已收到。', cached: 120 }
    default:
      return { text: '诊断已完成。', cached: 120 }
  }
}

/**
 * @param {object} body 厂商协议请求。
 * @param {object} state 同一应用运行内的夹具状态。
 * @param {object} options 响应协议及台词格式。
 * @returns {object} 协议无关的模拟调用和台词。
 */
export function fixtureStep(body, state, { responses = false, speaker, translation }) {
  const messages = responses ? body.input : body.messages
  const result = stepFor(Array.isArray(messages) ? messages : [], state, responses)
  const step = ++state.steps
  const calls = (result.calls ?? []).map((call, index) => ({
    ...call,
    id: `call_${state.fixtureId}_${step}_${index}`
  }))
  const text = result.text
    ? JSON.stringify({
        lines: [
          {
            speaker,
            text: result.text,
            translation: translation ? result.text : null,
            emotion: 'happiness',
            ...(result.performance ? { performance: { motion: 'auto', expression: 'auto' } } : {})
          }
        ]
      })
    : null
  return { calls, text, cached: result.cached }
}
