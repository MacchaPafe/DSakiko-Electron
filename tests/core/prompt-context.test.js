import { expect, test } from 'vitest'
import { Agent } from '../../src/backend/llm/interface.js'
import { characterContext } from '../../src/backend/llm/context.js'
import { Conversations } from '../../src/backend/conversation/interface.js'
import { defaultSettings } from '../../src/backend/core/defaults.js'
import { trimHistory } from '../../src/backend/llm/context-budget.js'
import { questionTool } from '../../src/backend/tools/question.js'

function request(version = 'v2', formId = 'black') {
  const forms = [
    { id: 'black', displayName: '黑祥', description: '{{ literal }} 黑祥的设定' },
    { id: 'white', displayName: '白祥', description: '白祥的设定' }
  ]
  return {
    turnId: 'turn',
    mode: 'single-character',
    userPersona: null,
    characters: [
      {
        id: 'sakiko',
        name: '祥子',
        formId,
        forms,
        ...Object.fromEntries(
          Object.entries(forms.find((form) => form.id === formId)).filter(([key]) => key !== 'id')
        ),
        modelVersion: version,
        performances: {
          motions: [{ id: 'nod', description: '点头' }],
          expressions: [{ id: 'smile', description: '微笑' }],
          presets: []
        }
      }
    ],
    history: [],
    input: { kind: 'message', message: { kind: 'user', text: '你好', attachments: [] } },
    options: {
      ...structuredClone(defaultSettings.generation),
      language: 'Japanese',
      translationLanguage: 'Chinese'
    },
    scenario: null,
    connection: { capabilities: {} },
    supplementalContext: [],
    tools: []
  }
}
const agent = new Agent({ credential: () => '', assets: {} })

test('已知大窗口覆盖兜底预算、90% 阈值跟随；未知窗口保留 300000/270000', async () => {
  const input = request()
  const unknown = await agent.inspectContext(input)
  expect(unknown).toMatchObject({
    modelLimit: null,
    effectiveBudget: 300000,
    thresholdTokens: 270000
  })
  input.connection.capabilities = { contextTokens: 1000000, outputTokens: 2000 }
  expect(await agent.inspectContext(input)).toMatchObject({
    effectiveBudget: 1000000,
    thresholdTokens: 900000,
    reservedOutputTokens: 2000
  })
  input.connection.capabilities.inputTokens = 20
  expect(await agent.inspectContext(input)).toMatchObject({
    fit: 'over-budget',
    thresholdTokens: 20
  })
  input.connection.capabilities = { contextTokens: 128000 }
  expect(await agent.inspectContext(input)).toMatchObject({
    effectiveBudget: 128000,
    thresholdTokens: 115200
  })
})

test('兜底整轮移除工具链，保留摘要、连续后缀、当时人物快照与原存档', async () => {
  const input = request()
  const initial = await agent.inspectContext(input)
  input.connection.capabilities.contextTokens =
    initial.estimatedInputTokens + input.options.maxOutputTokens + 350
  input.history = [
    {
      ...turn(input),
      turnId: 'summary',
      messages: [{ kind: 'abstract', text: '必须保留的累计记忆' }]
    },
    {
      ...turn(input),
      turnId: 'old',
      messages: [
        { kind: 'user', text: '旧输入'.repeat(3000), attachments: [] },
        {
          kind: 'assistant',
          parts: [{ kind: 'tool-call', callId: 'call', toolName: 'echo', arguments: {} }]
        },
        {
          kind: 'tool-result',
          callId: 'call',
          toolName: 'echo',
          outcome: { status: 'succeeded', value: '旧结果' }
        }
      ]
    },
    { ...turn(input, '最近的输入'), turnId: 'recent' }
  ]
  const archived = input.history
  const before = structuredClone(archived)
  const result = await trimHistory(input, (value) => agent.inspectContext(value))
  expect(result.removedTurnIds).toEqual(['old'])
  expect(input.history.map((item) => item.turnId)).toEqual(['summary', 'recent'])
  expect(archived).toEqual(before)
  const messages = await agent.messages(input)
  expect(JSON.stringify(messages)).toContain('必须保留的累计记忆')
  expect(JSON.stringify(messages)).toContain('黑祥的设定')
  expect(JSON.stringify(messages)).not.toContain('旧结果')
  input.connection.capabilities.contextTokens = 10
  const impossible = await trimHistory(input, (value) => agent.inspectContext(value))
  expect(impossible.inspection.fit).toBe('over-budget')
  expect(input.history[0].messages[0].kind).toBe('abstract')
})
function contextMessages(messages) {
  return messages.filter(
    (message) =>
      typeof message.content === 'string' && message.content.startsWith('[character_context]')
  )
}
const replacementNotice = '以下为人物资料，替代此前版本。'

function turn(input, text = '你好') {
  return {
    turnId: 'old',
    characterContext: characterContext(input),
    messages: [{ kind: 'user', text, attachments: [] }]
  }
}
function example(messages) {
  return JSON.parse(
    messages
      .at(-1)
      .content.split('\n')
      .find((line) => line.startsWith('{"lines":'))
  )
}

test('固定 system 与人格更新位置；旧存档缺失的控制块不会重建', async () => {
  const black = request()
  const first = await agent.messages(black)
  expect(contextMessages(first)).toHaveLength(1)
  expect(first[0].content).toContain('### 祥子\n{{ literal }} 黑祥的设定')
  expect(first[0].content).not.toContain(replacementNotice)
  expect(first[0].content).not.toContain('白祥的设定')
  expect(first[0].content).not.toContain('### 祥子（黑祥）')
  expect(first.at(-1).content).toContain('角色名：祥子。被问及自己的名字时，以「祥子」自然回答。')
  expect(first.at(-1).content).not.toContain('黑祥')

  const sameBlack = request()
  sameBlack.history = [turn(black)]
  expect(contextMessages(await agent.messages(sameBlack))).toHaveLength(1)

  const white = request('v3', 'white')
  white.history = [turn(black)]
  const second = await agent.messages(white)
  expect(contextMessages(second)).toHaveLength(2)
  expect(contextMessages(second)[1].content).toContain('### 祥子\n白祥的设定')
  expect(contextMessages(second)[1].content).toContain(replacementNotice)
  expect(contextMessages(second)[1].content).not.toContain('黑祥的设定')
  expect(second.at(-1).content).toContain('nod')
  expect(second.at(-1).content).not.toContain('白祥')

  black.history = [...white.history, turn(white, '回去吧')]
  const third = await agent.messages(black)
  expect(contextMessages(third)).toHaveLength(3)
  expect(
    contextMessages(third).map(({ content }) => content.includes('先前的台词反映了角色当时的状态'))
  ).toEqual([false, true, true])
  expect(third.at(-1).content).not.toContain('nod')
  expect(agent.system(black).split('\n')[0]).toBe(
    '你正在扮演角色，与对话者互动。请遵循人物的口吻、性格与记忆，避免普通 AI 助手式套话和无关的服务性说明。'
  )
  expect(agent.system(black)).toBe(agent.system(white))
  expect(agent.system(white)).not.toContain('祥子')
  expect(
    third.filter(
      (message) =>
        typeof message.content === 'string' && message.content.startsWith('[runtime_controls]')
    )
  ).toHaveLength(1)
  expect(third.slice(0, first.length - 1)).toEqual(first.slice(0, -1))
})

test('小剧场只提醒切换人格的演员，修改同一人格的介绍或自称不触发提示', async () => {
  const cast = request()
  cast.mode = 'scripted-dialogue'
  cast.characters.push({ ...structuredClone(cast.characters[0]), id: 'anon', name: '爱音' })
  const updated = structuredClone(cast)
  updated.characters[1].forms[0].description = '用轻快的语气回应'
  updated.characters[1].selfNameMode = 'form'
  updated.history = [turn(cast)]
  const note = '从本轮起，请按以下人物资料回应。'
  expect(contextMessages(await agent.messages(updated)).at(-1).content).not.toContain(note)

  const switched = structuredClone(updated)
  switched.history.push(turn(updated))
  switched.characters[0] = request('v2', 'white').characters[0]
  const profiles = contextMessages(await agent.messages(switched))
  const profile = profiles.at(-1).content
  expect(profile).toContain('关于祥子：' + note)
  expect(profile).toContain('请记住对方说过的话和你们已有的约定')
  expect(profile).not.toContain('关于爱音：' + note)
  switched.history.push(turn(switched))
  expect(contextMessages(await agent.messages(switched))).toEqual(profiles)
})

test('导入历史缺少人物快照时，续聊和切换人格只在对应输入之前追加介绍', async () => {
  const imported = {
    turnId: 'python',
    messages: [
      { kind: 'user', text: '导入的旧问题', attachments: [] },
      {
        kind: 'assistant',
        parts: [
          {
            kind: 'dialogue',
            lines: [{ speakerId: 'sakiko', speakerLabel: '祥子', text: '导入的旧台词' }]
          }
        ]
      }
    ]
  }
  const black = request()
  black.history = [imported]
  const first = await agent.messages(black)
  expect(first[0].content).toEqual([{ type: 'text', text: '导入的旧问题' }])
  expect(first[1].content[0].text).toContain('导入的旧台词')
  expect(first[2].content).toContain('黑祥的设定')
  expect(first[2].content).not.toContain(replacementNotice)
  expect(first[2].content).not.toContain('从本轮起，请按以下人物资料回应。')
  const white = request('v2', 'white')
  white.history = [imported, turn(black)]
  const switched = await agent.messages(white)
  expect(switched.slice(0, 4)).toEqual(first.slice(0, 4))
  expect(contextMessages(switched)).toHaveLength(2)
  expect(switched[4].content).toContain('白祥的设定')
  expect(switched[5].content).toEqual([{ type: 'text', text: white.input.message.text }])
})

test('摘要实际请求按当轮自称展示人物和台词，保留导入发言、旧摘要与工具结果', async () => {
  let prompt
  const summarizer = new Agent({
    assets: {},
    credential: () => 'test',
    generate: async (options) => {
      prompt = options.prompt
      return { text: '测试摘要' }
    }
  })
  const black = request()
  black.characters[0].forms[0].description = '正在准备演出'
  const blackTurn = turn(black)
  const white = request('v2', 'white')
  white.characters[0].selfNameMode = 'form'
  white.characters[0].forms[1].description = '正在社团排练'
  const whiteTurn = turn(white)
  for (const [entry, label, formId] of [
    [blackTurn, '祥子', 'black'],
    [whiteTurn, '白祥', 'white']
  ]) {
    entry.messages.push({
      kind: 'assistant',
      parts: [
        { kind: 'reasoning', text: '私有推理' },
        {
          kind: 'dialogue',
          lines: [{ speakerId: 'sakiko', speakerLabel: label, formId, text: '开始吧' }]
        }
      ]
    })
  }
  const imported = Conversations.prototype.history.call(Conversations.prototype, {
    meta: { extensions: { characterNames: { sakiko: '祥子' } } },
    turns: [
      {
        id: 'imported',
        meta: {},
        messages: [
          { kind: 'abstract', text: '旧摘要' },
          {
            kind: 'assistant',
            parts: [
              {
                kind: 'dialogue',
                lines: [{ speakerId: 'sakiko', formId: null, text: '导入的发言' }]
              }
            ]
          }
        ]
      }
    ]
  })
  whiteTurn.messages.push({
    kind: 'tool-result',
    callId: 'c',
    toolName: 'echo',
    outcome: { value: '工具结果' }
  })
  await summarizer.compress({
    history: [...imported, blackTurn, whiteTurn, turn(white)],
    options: { ...black.options, reasoning: { enabled: false, effort: null } },
    connection: {
      provider: 'openai-compatible',
      protocol: 'chat-completions',
      modelId: 'test',
      baseUrl: 'https://example.invalid/v1'
    }
  })
  expect(prompt).not.toMatch(/黑祥|sakiko|"black"|"white"|speakerId|formId|selfNameMode|私有推理/)
  const turns = JSON.parse(prompt)
  expect(turns[0].messages[0].text).toBe('旧摘要')
  expect(turns[0].messages[1].parts[0].lines[0]).toMatchObject({
    speaker: '祥子',
    text: '导入的发言'
  })
  expect(turns[1].characterContext).toContain('### 祥子\n正在准备演出')
  expect(turns[1].characterContext).not.toContain(replacementNotice)
  expect(turns[2].characterContext).toContain('### 祥子（白祥）\n正在社团排练')
  expect(turns[2].characterContext).toContain(replacementNotice)
  expect(turns[3].characterContext).toBeNull()
  expect(turns[1].messages[1].parts[0].lines[0].speaker).toBe('祥子')
  expect(turns[2].messages[1].parts[0].lines[0].speaker).toBe('白祥')
  expect(turns[2].messages[2].outcome.value).toBe('工具结果')
})

test('人物编辑追加完整更新，压缩和存档恢复后仍保留最新激活人格', async () => {
  const original = request('v2', 'white')
  const changed = request('v2', 'white')
  changed.characters[0].forms[1].description = '更新后的白祥设定'
  changed.characters[0].description = '更新后的白祥设定'
  changed.history = [turn(original)]
  const messages = await agent.messages(changed)
  expect(contextMessages(messages)).toHaveLength(2)
  expect(contextMessages(messages)[1].content).toContain('更新后的白祥设定')
  expect(contextMessages(messages)[1].content).toContain(replacementNotice)
  const chat = {
    turns: [
      {
        id: 'a',
        meta: { characterContext: characterContext(original) },
        messages: [{ id: 'u1', kind: 'user', text: '之前', source: {}, attachments: [] }]
      },
      {
        id: 'b',
        meta: {
          characterContext: characterContext(changed),
          runtimeControls: { text: '被累计摘要覆盖的旧控制块', placement: 'separate' }
        },
        messages: [{ id: 'summary', kind: 'abstract', text: '累计记忆' }]
      }
    ]
  }
  const history = Conversations.prototype.history.call(
    Conversations.prototype,
    JSON.parse(JSON.stringify(chat))
  )
  changed.history = history
  const restored = await agent.messages(changed)
  expect(contextMessages(restored)).toHaveLength(1)
  expect(restored[0].content).toContain('更新后的白祥设定')
  expect(restored[0].content).not.toContain(replacementNotice)
  expect(JSON.stringify(restored)).not.toContain('之前')
  expect(JSON.stringify(restored)).not.toContain('被累计摘要覆盖的旧控制块')
})

test('示例遵守实际翻译和 v2/v3 协议；角色名称映射到冻结的内部身份', async () => {
  for (const version of ['v2', 'v3']) {
    const input = request(version, 'white')
    const messages = await agent.messages(input)
    const controls = messages.at(-1).content
    expect(controls).toContain('每条台词都必须提供 emotion')
    expect(controls.includes('可以填写 performance')).toBe(version === 'v3')
    const output = example(messages)
    expect(output.lines[0]).toMatchObject({
      speaker: '祥子',
      text: 'また会えて嬉しい。',
      translation: '很高兴又见到你。'
    })
    expect(Boolean(output.lines[0].performance)).toBe(version === 'v3')
    expect(agent.lines(JSON.stringify(output), input)[0]).toMatchObject({
      speakerId: 'sakiko',
      formId: 'white'
    })
    output.lines[0].speaker = '白祥'
    expect(() => agent.lines(JSON.stringify(output), input)).toThrow()
  }
  const input = request('v2')
  input.options.language = 'Chinese'
  input.options.translationLanguage = null
  const messages = await agent.messages(input)
  expect(messages.at(-1).content).toContain('请省略 translation 字段')
  const output = example(messages)
  expect(output.lines[0]).toMatchObject({ text: '很高兴又见到你。' })
  expect(output.lines[0]).not.toHaveProperty('translation')
  expect(agent.lines(JSON.stringify(output), input)[0].translation).toBeNull()
  const legacy = structuredClone(output)
  legacy.lines[0].translation = null
  expect(agent.lines(JSON.stringify(legacy), input)[0].translation).toBeNull()
  const duplicateTranslation = structuredClone(output)
  duplicateTranslation.lines[0].translation = duplicateTranslation.lines[0].text
  expect(agent.lines(JSON.stringify(duplicateTranslation), input)[0].translation).toBeNull()
  output.lines[0].performance = { motion: 'old-v3-motion', expression: 'old-v3-expression' }
  expect(agent.lines(JSON.stringify(output), input)[0].performance).toEqual({
    motion: 'auto',
    expression: 'auto'
  })
})

test('日语台词的提示单独约束已启用的 ask_user 中文参数', () => {
  const input = request()
  const instruction = '问答卡片的 question 和 choices 中每一项都必须用中文编写'
  expect(agent.runtimeControls(input).text).not.toContain(instruction)

  const { definition } = questionTool()
  const { question, choices } = definition.parametersSchema.properties
  expect(question.description).toContain('必须用中文')
  expect(choices.description).toContain('必须用中文')
  expect(choices.items.description).toContain('必须用中文')

  input.tools = [definition]
  const controls = agent.runtimeControls(input).text
  expect(controls).toContain(instruction)
  expect(controls).toContain('text 是角色台词，使用日语')
  expect(controls).toContain('引导对方作答的角色台词仍使用日语')
  expect(controls).toContain('translation 为对应 text 的非空中文翻译')

  input.options.language = 'Chinese'
  input.options.translationLanguage = null
  const chinese = agent.runtimeControls(input).text
  expect(chinese).toContain('text 是角色台词，使用中文')
  expect(chinese).toContain('无需翻译，请省略 translation 字段')
  expect(chinese).not.toContain(instruction)
})

test('V3 分别将省略或留空的动作和表情处理为 auto', async () => {
  const input = request('v3')
  const messages = await agent.messages(input)
  expect(messages.at(-1).content).toContain('也可以省略其中一个')
  const output = example(messages)
  for (const [selection, expected] of [
    [{ motion: 'nod' }, { motion: 'nod', expression: 'auto' }],
    [{ expression: 'smile' }, { motion: 'auto', expression: 'smile' }],
    [
      { motion: null, expression: 'smile' },
      { motion: 'auto', expression: 'smile' }
    ],
    [
      { motion: 'nod', expression: '' },
      { motion: 'nod', expression: 'auto' }
    ],
    [
      { motion: ' ', expression: null },
      { motion: 'auto', expression: 'auto' }
    ],
    [{}, { motion: 'auto', expression: 'auto' }]
  ]) {
    output.lines[0].performance = selection
    expect(agent.lines(JSON.stringify(output), input)[0].performance).toEqual(expected)
  }
  for (const selection of [false, [], { motion: 0 }, { expression: 'unknown' }]) {
    output.lines[0].performance = selection
    expect(agent.lines(JSON.stringify(output), input)[0].performance).toEqual({
      motion: 'auto',
      expression: 'auto'
    })
  }
})

test('同场按人格自我介绍，重名时限定署名，输出能定位到各自的人格', async () => {
  const input = request('v2', 'white')
  input.characters[0].selfNameMode = 'form'
  const actor = input.characters[0]
  const single = example(await agent.messages(input))
  expect(single.lines[0].speaker).toBe('白祥')
  input.characters.push({ ...actor, id: 'another', name: '另一位角色', modelVersion: 'v3' })
  const messages = await agent.messages(input)
  expect(contextMessages(messages)[0].content).toContain('### 祥子（白祥）')
  const controls = messages.at(-1).content
  expect(controls).toContain('ta 的自称：白祥。被问及自己的名字时，以「白祥」自然回答。')
  const outputRules = controls.split('[台词输出格式]')[1]
  expect(outputRules).toContain('- 祥子："祥子（白祥）"')
  expect(outputRules).toContain('- 另一位角色："另一位角色（白祥）"')
  expect(outputRules).toContain(
    '当 speaker 名称为 ["另一位角色（白祥）"] 时，可以填写 performance。'
  )
  const output = example(messages)
  expect(output.lines.map((line) => line.speaker)).toEqual(['祥子（白祥）', '另一位角色（白祥）'])
  expect(agent.lines(JSON.stringify(output), input).map((line) => line.speakerId)).toEqual([
    'sakiko',
    'another'
  ])
})

test('历史保留旧 v3 选择且不向 LLM 发送内部角色和人格编号', async () => {
  const input = request('v2')
  input.history = [
    {
      ...turn(input),
      messages: [
        {
          kind: 'assistant',
          parts: [
            {
              kind: 'dialogue',
              lines: [
                {
                  id: 'line-id',
                  speakerId: 'sakiko',
                  formId: 'white',
                  text: '旧台词',
                  translation: null,
                  emotion: 'like',
                  performance: { motion: 'old-motion', expression: 'old-expression' }
                }
              ]
            }
          ]
        }
      ]
    }
  ]
  const messages = await agent.messages(input)
  const history = messages.find((message) => message.role === 'assistant').content[0].text
  expect(JSON.parse(history).lines[0]).toMatchObject({
    speaker: '祥子',
    performance: { motion: 'old-motion', expression: 'old-expression' }
  })
  expect(history).not.toContain('speakerId')
  expect(history).not.toContain('formId')
})

test('小剧场可以混用 v2/v3，逐角色决定输出字段，示例可通过真实解析器', async () => {
  const input = request('v2')
  input.mode = 'scripted-dialogue'
  input.input = { kind: 'scenario' }
  input.scenario = {
    situation: '放学后的练习室',
    characters: { sakiko: { speakingStyle: '简洁', interaction: '讨论排练' } }
  }
  input.characters.push({
    ...structuredClone(request('v3').characters[0]),
    id: 'anon',
    name: '爱音'
  })
  expect(agent.system(input).split('\n')[0]).toBe(
    '你是一个资深的情景编剧，正在根据情景创作角色小剧场。请遵循人物的口吻、性格与记忆，保持各角色的声音和关系差异。'
  )
  const messages = await agent.messages(input)
  const controls = messages.at(-1).content
  expect(controls).toContain('约 15 条')
  expect(controls).toContain('放学后的练习室')
  expect(controls).toContain('简洁')
  expect(controls.match(/\[台词输出格式\]/g)).toHaveLength(1)
  expect(controls.indexOf('motions：')).toBeLessThan(controls.indexOf('[台词输出格式]'))
  expect(controls).toContain('每条台词都必须提供 emotion')
  expect(controls).toContain('当 speaker 名称为 ["爱音"] 时，可以填写 performance。')
  const output = example(messages)
  expect(output.lines[0].performance).toBeUndefined()
  expect(output.lines[1].performance).toEqual({ motion: 'auto', expression: 'auto' })
  expect(agent.lines(JSON.stringify(output), input).map((line) => line.speakerId)).toEqual([
    'sakiko',
    'anon'
  ])
  const automatic = structuredClone(output)
  delete automatic.lines[1].performance
  expect(agent.lines(JSON.stringify(automatic), input)[1].performance).toEqual({
    motion: 'auto',
    expression: 'auto'
  })
  delete automatic.lines[1].emotion
  expect(agent.lines(JSON.stringify(automatic), input)[1].emotion).toBe('neutral')
  output.lines[1].performance.motion = 'invalid'
  output.lines[1].performance.expression = 'smile'
  expect(agent.lines(JSON.stringify(output), input)[1].performance).toEqual({
    motion: 'auto',
    expression: 'smile'
  })
  output.lines[1].performance.motion = 'nod'
  output.lines[1].translation = null
  expect(() => agent.lines(JSON.stringify(output), input)).toThrow()
  delete output.lines[1].translation
  expect(() => agent.lines(JSON.stringify(output), input)).toThrow()

  input.characters[0].modelVersion = 'v3'
  const bothV3 = agent.runtimeControls(input).text
  expect(bothV3).toContain('当 speaker 名称为 ["祥子","爱音"] 时，可以填写 performance。')
  expect(bothV3.match(/可以填写 performance/g)).toHaveLength(1)
})

test('定时提醒沿用完整配置，仅追加提醒和本轮时间，清空设置时显式替换', async () => {
  const input = request('v3')
  input.deepseek = { native: [] }
  input.tools = [{ name: 'get_weather' }, { name: 'create_reminder' }]
  input.workspaceFiles = []
  input.supplementalContext = ['当前时间 00:46:03']
  const first = agent.runtimeControls(input)
  const original = await agent.messages(input)
  input.history = [{ ...turn(input, input.input.message.text), runtimeControls: first }]
  input.input.message.text = '[scheduled_reminder] 出门前再看一眼天气'
  input.supplementalContext = ['当前时间 00:46:23']
  expect(agent.runtimeControls(input)).toMatchObject({ mode: 'inherit', sent: {} })
  const messages = await agent.messages(input)
  expect(messages.slice(0, original.length)).toEqual(original)
  expect(messages.at(-1).content.map((part) => part.text)).toEqual([
    input.input.message.text,
    '[turn_context]\n当前时间 00:46:23\n[/turn_context]'
  ])

  input.tools = []
  input.options.translationLanguage = null
  const changed = agent.runtimeControls(input)
  expect(Object.keys(changed.sent)).toEqual(['tools', 'translation', 'example'])
  expect(changed.text).toContain('允许调用的工具名称：[]')
  expect(changed.text).toContain('请省略 translation 字段')
  expect(changed.text).not.toContain('motions：')
  expect(changed.text).not.toContain('每条台词都必须提供 emotion')
})

test('按可见历史恢复配置，分叉、裁剪和旧存档均使用当前分支的设置', async () => {
  const input = request('v3')
  const full = { ...turn(input), runtimeControls: agent.runtimeControls(input) }
  input.history = [full]
  input.options.translationLanguage = null
  const partial = { ...turn(input), runtimeControls: agent.runtimeControls(input) }
  input.history = [full, partial]
  expect(agent.runtimeControls(input)).toMatchObject({ text: '', mode: 'inherit' })
  input.history = [full]
  expect(agent.runtimeControls(input).sent).toEqual(partial.runtimeControls.sent)
  input.history = [partial]
  input.controlsHistoryTrimmed = true
  const recovered = agent.runtimeControls(input)
  expect(recovered).toMatchObject({ mode: 'full', reason: '历史裁剪后配置不全' })
  expect(recovered.text).toContain('motions：')
  input.history.push({ ...turn(input), runtimeControls: recovered })
  expect(agent.runtimeControls(input).mode).toBe('inherit')
  input.controlsHistoryTrimmed = false
  input.history = [
    { ...turn(input), runtimeControls: { placement: 'separate', text: '旧配置原文' } }
  ]
  const legacy = await agent.messages(input)
  expect(legacy.map((item) => item.content)).toContain('旧配置原文')
  expect(agent.runtimeControls(input)).toMatchObject({ mode: 'full', reason: '旧记录首次续聊' })
  input.history = [{ ...turn(input), messages: [{ kind: 'abstract', text: '使用日语' }] }]
  expect(agent.runtimeControls(input)).toMatchObject({ mode: 'full', reason: '历史摘要后配置不全' })
})

test('只追加变更角色的语气说明，已发送消息保持原样，清空时明确撤销目录', async () => {
  const input = request('v3')
  input.characters[0].deliveries = [{ id: 'softly', name: '轻声', description: '夜间交谈' }]
  const first = agent.runtimeControls(input)
  expect(first.text).toContain('夜间交谈')
  const original = await agent.messages(input)
  input.history = [{ ...turn(input, input.input.message.text), runtimeControls: first }]
  expect(agent.runtimeControls(input)).toMatchObject({ mode: 'inherit', sent: {} })
  input.characters[0].deliveries[0].description = '担心吵醒朋友'
  const changed = agent.runtimeControls(input)
  expect(Object.keys(changed.sent)).toEqual(['voice:0'])
  expect(changed.text).toContain('担心吵醒朋友')
  expect((await agent.messages(input)).slice(0, original.length)).toEqual(original)
  input.characters[0].deliveries = []
  expect(agent.runtimeControls(input).text).toContain('省略 delivery')
})
