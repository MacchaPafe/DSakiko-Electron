import { parameters, syncTool, textParameter } from './definition.js'

/** @returns {object} 启用提醒管理的创建工具，同时为旧存档解析查询与取消能力。 */
export function reminderTool() {
  return syncTool(
    {
      name: 'create_reminder',
      description:
        '创建到期后触发角色主动开口的定时提醒；调用前必须先通过 get_current_datetime 获取当前时间与时区。',
      dependencies: ['get_current_datetime', 'cancel_reminder'],
      requiredCapabilities: ['reminders'],
      parametersSchema: parameters(
        {
          title: { ...textParameter, description: '显示给用户的简短事项标题，例如“出门带伞”。' },
          dueAt: {
            ...textParameter,
            description:
              '提醒到期的 ISO 8601 时间字符串（必须包含时区偏移或 Z，例如 "2026-10-28T20:00:00+08:00"）。'
          },
          instruction: {
            ...textParameter,
            description:
              '到期触发时提供给角色自身的行动指令。在到期时，该信息会像用户说的话一样发给你，写明届时要主动对对方说什么或提醒什么事项。'
          }
        },
        ['title', 'dueAt', 'instruction']
      )
    },
    ({ reminders }, input, source) => reminders.create(input, source)
  )
}

/** @returns {object[]} 绑定当前对话的待提醒查询和取消工具。 */
export function reminderManagementTools() {
  return [
    syncTool(
      {
        name: 'list_reminders',
        description: '按时间查看当前对话尚未触发的提醒，含精确 ID 和是否为本轮创建。',
        requiredCapabilities: ['reminders'],
        parametersSchema: parameters()
      },
      ({ reminders }, _input, source) => reminders.list(source)
    ),
    syncTool(
      {
        name: 'cancel_reminder',
        description:
          '根据对话上下文，按 ID 取消一条待提醒。若成功取消且 createdThisTurn 为 false，请在本轮回复里用角色自己的口吻自然提到撤掉了哪条提醒（时间和事项）。本轮误建或重复的提醒可以安静纠正。',
        dependencies: ['list_reminders'],
        requiredCapabilities: ['reminders'],
        parametersSchema: parameters({ reminderId: textParameter }, ['reminderId'])
      },
      ({ reminders }, input, source) => reminders.cancel(input.reminderId, source)
    )
  ]
}
