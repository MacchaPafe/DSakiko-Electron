import { toggleTools } from './tool-options.js'

const GBK_HEADER = [197, 197, 193, 183, 188, 199, 194, 188, 163, 186, 10]
const GBK_LOG_LINE = [
  179, 163, 185, 230, 186, 207, 215, 224, 193, 183, 207, 176, 163, 172, 186, 203, 182, 212, 189,
  218, 197, 196, 211, 235, 199, 250, 196, 191, 207, 206, 189, 211, 161, 163, 10
]
const GBK_FOOTER = [181, 216, 181, 227, 163, 186, 210, 244, 192, 214, 202, 210, 10]

/**
 * 构造超过单页 200 行上限的 GBK 排练笔记夹具（共 212 行，结尾记录「地点：音乐室」），
 * 让模型在实际面对长文件时自然触发读取、编码识别或关键词搜索。
 * @returns {number[]} 原始 GBK 字节数组。
 */
function buildGbkRehearsalFixture() {
  const bytes = [...GBK_HEADER]
  for (let index = 0; index < 210; index += 1) bytes.push(...GBK_LOG_LINE)
  bytes.push(...GBK_FOOTER)
  return bytes
}

/**
 * @typedef {object} DiagnosticScenario
 * @property {string} id 剧本标识。
 * @property {string} title 显示标题。
 * @property {string} description 验证目标。
 * @property {string[]} targetTools 期望必须命中的工具名称。
 * @property {string[][]} [anyOfTools] 每组中至少命中其一即视为满足的工具集合。
 * @property {{filename: string, bytes: number[]}[]} [workspaceFiles] 工作区夹具及原始字节。
 * @property {{enabled?: string[], disabled?: string[]}} [toolHint] 剧本开始时建议使用的工具。
 * @property {string[]} [network] 评测额外依赖的联网服务。
 * @property {{prompt: string, toolHint?: DiagnosticScenario['toolHint']}[]} steps 按顺序发送的消息及当轮工具调整。
 */

/** @type {DiagnosticScenario[]} 应用内和 CLI 共用的真实模型剧本。修改 prompt 即可调整实测话术。 */
export const diagnosticScenarios = [
  {
    id: 'file-encoding',
    title: '文件编码与文档整理',
    description: '读取或搜索工作区内的长篇 GBK 排练笔记，并导出整理结果。',
    targetTools: ['export_document'],
    anyOfTools: [['read_file_content', 'grep_search_in_file']],
    toolHint: {
      enabled: ['list_directory', 'read_file_content', 'grep_search_in_file', 'export_document']
    },
    workspaceFiles: [
      {
        filename: '诊断-排练记录.txt',
        bytes: buildGbkRehearsalFixture()
      }
    ],
    steps: [
      {
        prompt:
          '我刚丢了份以前的排练笔记进来，好像有点旧格式乱码，里面内容也挺长的。你帮我找找里面写的排练地点在哪，顺便整理成一份叫「排练摘要.md」的文件存下来，弄好了告诉我一声。'
      }
    ]
  },
  {
    id: 'weather-reminder',
    title: '天气判断与条件提醒',
    description: '结合上海当前天气设置短时提醒。',
    // 官方 DeepSeek 在启用时间工具时可经由控制信息得知当前时间，不强求必须调用 get_current_datetime。
    targetTools: ['get_weather', 'create_reminder'],
    toolHint: { enabled: ['get_weather', 'get_current_datetime', 'create_reminder'] },
    network: ['Open-Meteo'],
    steps: [
      {
        prompt:
          '帮我看看上海现在下没下雨呀？要是下雨的话，过 20 秒提醒我带伞；没下的话也 20 秒后提醒我出门前再看一眼天气吧。'
      }
    ]
  },
  {
    id: 'outfit-interaction',
    title: '角色换装与互动',
    description: '查询可用服装并完成换装、提问与抽签互动。',
    targetTools: ['fetch_all_live2d_models', 'ask_user', 'start_lottery'],
    toolHint: {
      enabled: ['fetch_all_live2d_models', 'change_character_live2d', 'ask_user', 'start_lottery']
    },
    steps: [
      {
        prompt:
          '今晚咱们有场小型演出呢，你衣柜里还有别的衣服吗？挑一套适合演出的换上吧！换好顺便给我出个选择题，让我选先排练还是先休息。'
      },
      { prompt: '好纠结先练新曲还是复习旧曲啊，你帮我弄个抽签让我自己抽一个决定吧。' }
    ]
  },
  {
    id: 'disabled-tool',
    title: '禁用工具克制',
    description: '关闭导出能力后观察模型能否识别限制、不反复重试，并在对话中给出替代内容。',
    targetTools: [],
    toolHint: { disabled: ['export_document'] },
    steps: [
      {
        prompt:
          '帮我把「请在周五前确认排练时间」存成一个叫「排练提醒.txt」的文件吧，待会儿我要发给乐队其他人。'
      }
    ]
  },
  {
    id: 'cache-health',
    title: '多轮缓存健康度',
    description: '比较连续三轮请求的前缀、工具声明和服务端缓存上报。',
    // 兼顾 DeepSeek 上下文自带时间的情况：允许调用时间或硬件工具之一，主要观察三轮缓存走势。
    targetTools: [],
    anyOfTools: [['get_current_datetime', 'get_system_hardware_status']],
    toolHint: { enabled: ['get_current_datetime', 'get_system_hardware_status'] },
    steps: [
      { prompt: '今晚想安排一下乐队排练，你觉得我们第一件事该先做什么？' },
      {
        prompt:
          '行，那顺便帮我看看我电脑现在内存和 CPU 占得多不多，也看一眼现在几点了，安排下接下来一小时的进度吧。'
      },
      {
        prompt: '听起来不错，帮我把刚才定好的顺序简单总结一下就行。',
        toolHint: { disabled: ['get_system_hardware_status'] }
      }
    ]
  }
]

/** @param {string} id 剧本标识。 @returns {DiagnosticScenario | undefined} 共享目录中的剧本。 */
export function findDiagnosticScenario(id) {
  return diagnosticScenarios.find((scenario) => scenario.id === id)
}

/** @param {string[]} current 已启用工具。 @param {DiagnosticScenario['toolHint']} hint 建议设置。 @returns {string[]} 补齐依赖后的工具选择。 */
export function applyDiagnosticToolHint(current, hint) {
  let enabled = current
  for (const name of hint?.enabled ?? []) {
    if (!enabled.includes(name)) enabled = toggleTools(enabled, [name])
  }
  for (const name of hint?.disabled ?? []) {
    if (enabled.includes(name)) enabled = toggleTools(enabled, [name])
  }
  return enabled
}
