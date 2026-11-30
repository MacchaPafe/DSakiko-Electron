import { parameters, textParameter } from './definition.js'

export const questionKind = {
  requestSchema: parameters(
    {
      question: {
        ...textParameter,
        description: '问答卡片上展示的问题正文，必须用中文撰写，即使角色台词使用其他语言。'
      },
      choices: {
        type: 'array',
        maxItems: 30,
        items: { ...textParameter, description: '单个选项的展示文字，必须用中文撰写。' },
        description:
          '可选的预设候选项列表（最多 30 项）。每个选项都必须用中文撰写，即使角色台词使用其他语言。对方也可自由输入答案或跳过。'
      }
    },
    ['question']
  ),
  resultSchema: {
    oneOf: [
      parameters(
        {
          kind: { const: 'answered' },
          answer: { ...textParameter, pattern: '\\S' }
        },
        ['kind', 'answer']
      ),
      parameters({ kind: { const: 'skipped' } }, ['kind'])
    ]
  }
}

/** 用户交互完成后通过既有对话队列交付，不挂起当前生成。 */
export function questionTool() {
  return {
    definition: {
      name: 'ask_user',
      description:
        '通过选项卡界面，向对方提问。适用于需要明确抉择的场景；日常闲聊请直接在台词中提问。\n无论回复的语言要求如何，请始终使用中文编写问题和选项。\n调用后不会立刻得到结果，请在本轮最后正常输出台词引导对方作答。对方的回答会作为后续的消息返回。\n跳过表示未回答该问题，不代表同意、否定或默认选择，请自然继续而非反复追问。',
      dependencies: [],
      mode: 'async',
      parametersSchema: questionKind.requestSchema,
      resultSchema: questionKind.resultSchema,
      requiredCapabilities: ['interactions']
    },
    frontend: true,
    bind:
      ({ interactions }) =>
      (payload, source, signal) =>
        interactions.request(
          {
            requestId: source.turnId + ':' + source.callId,
            kind: 'question',
            source,
            payload
          },
          signal
        )
  }
}
