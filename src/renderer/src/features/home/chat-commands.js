/** @typedef {import('./home-flow.js').HomeState} HomeState */
/** @typedef {import('../../../../shared/contracts/conversation.js').ChatSummary} ChatSummary */
/** @typedef {import('../../components/ui/use-command-palette.js').CommandOption & {run: () => void|Promise<void>, confirm?: {title: string, count: number}}} ChatCommand */
/** @typedef {{enabled: boolean, disabledReason?: string, hint?: string, toggle: () => Promise<void>}} ReplyVoiceControl 当前对话的语音开关。 */

/**
 * @param {ChatSummary[]} chats 对话目录，按组内显示顺序排列。
 * @param {string} characterId 角色分组。
 * @returns {ChatSummary[]} 可进入该角色侧栏分组的普通对话。
 */
export function characterChats(chats, characterId) {
  return chats.filter(
    (chat) =>
      chat.mode === 'single-character' &&
      !chat.participantIssue &&
      chat.characterIds[0] === characterId
  )
}

function nextChat(state) {
  const available = state.characters.flatMap((role) => characterChats(state.chats, role.id))
  if (!available.length) return
  const current = available.findIndex((chat) => chat.id === state.target.chatId)
  const next = available[(current + 1) % available.length]
  if (next?.id !== state.target.chatId) return next
}

function clearDisabledReason(state) {
  if (!state.snapshot) return '正在读取对话。'
  if (state.snapshot.persistence.state === 'failed') return '重试保存后可清空。'
  if (state.snapshot.activity === 'compressing') return '整理历史结束后可清空。'
  if (state.sending || !state.snapshot.admission.canEditHistory) return '回复结束后可清空。'
}

/**
 * @param {{state: HomeState, role: object|undefined, activeForm: string|undefined, backgroundReason?: string, wardrobeReason?: string, personaReason?: string, onSwitch: (chat: ChatSummary) => void, onClear: (chatId: string, expected: string[]) => Promise<void>, onBackground: () => void, onWardrobe: () => void, onForm: (formId: string) => Promise<void>, sound: {muted: boolean, toggle: () => void}, replyVoice: ReplyVoiceControl, onReplyLanguage: () => void}} context 页面状态和已有动作入口。
 * @returns {ChatCommand[]} 当前普通对话的命令。
 */
export function chatCommands({
  state,
  role,
  activeForm,
  backgroundReason,
  wardrobeReason,
  personaReason,
  onSwitch,
  onClear,
  onBackground,
  onWardrobe,
  onForm,
  replyVoice,
  sound,
  onReplyLanguage
}) {
  const options = []
  const next = nextChat(state)
  if (next)
    options.push({
      id: 's',
      shortcut: '/s',
      label: '切换对话',
      description: '切换到下一条普通对话',
      aliases: ['switch'],
      run: () => onSwitch(next)
    })

  const chat = state.snapshot?.chat
  const count = chat?.turns.length ?? 0
  const chatId = state.target.chatId
  if (chatId && (!chat || count > 0))
    options.push({
      id: 'clr',
      shortcut: '/clr',
      label: '清空对话',
      description: '清空当前对话的聊天历史和摘要',
      aliases: ['clear'],
      disabledReason: clearDisabledReason(state),
      confirm: { title: chat?.title || '未命名对话', count },
      run: () => onClear(chatId, state.snapshot?.history?.turns)
    })

  if (!role) return options
  options.push(
    {
      id: 'v',
      shortcut: '/v',
      label: replyVoice.enabled ? '关闭语音合成' : '开启语音合成',
      description: '切换当前对话的语音合成',
      aliases: ['voice', '语音合成'],
      disabledReason: replyVoice.disabledReason,
      run: replyVoice.toggle
    },
    {
      id: 'mute',
      shortcut: '/mute',
      label: sound.muted ? '解除本机静音' : '本机静音',
      description: '只控制本机舞台语音和背景音乐，语音合成不变',
      aliases: ['静音', '音量'],
      run: sound.toggle
    },
    {
      id: 'l',
      shortcut: '/l',
      label: '全局回复语言',
      description: '打开设置，为所有对话选择回复语言',
      aliases: ['language', 'lang', '语言'],
      run: onReplyLanguage
    },
    {
      id: 'bg',
      shortcut: '/bg',
      label: '切换背景',
      description: '打开舞台背景图库',
      aliases: ['background', 'change_l2d_background'],
      disabledReason: backgroundReason,
      run: onBackground
    },
    {
      id: 'model',
      shortcut: '/model',
      label: '更换 Live2D 模型',
      description: '打开当前角色的换装面板',
      aliases: ['l2d', 'change_l2d_model', '换装'],
      disabledReason: wardrobeReason,
      run: onWardrobe
    }
  )

  const forms = role.forms ?? []
  const sakiko = role.id === 'sakiko' || role.bangDreamId === 'sakiko'
  const alternate = activeForm === 'black' ? 'white' : 'black'
  if (
    sakiko &&
    ['black', 'white'].includes(activeForm) &&
    forms.some(({ id }) => id === activeForm)
  ) {
    const target = forms.find(({ id }) => id === alternate)
    if (target)
      options.push({
        id: 'conv',
        shortcut: '/conv',
        label: '切换到' + target.displayName,
        description: '在黑祥与白祥之间切换',
        aliases: ['convert', 'sakiko', '祥子状态'],
        disabledReason:
          state.snapshot?.persistence.state === 'failed' ? '重试保存后可切换人格。' : personaReason,
        run: () => onForm(target.id)
      })
  }
  return options
}
