import { useState } from 'react'
import { useCommandPalette } from '../../components/ui/use-command-palette.js'
import { slashCommandQuery } from '../chat/slash-command.js'
import { diagnosticCommandQuery } from '../chat/diagnostic-command.js'

/**
 * @param {{state: import('./home-flow.js').HomeState, flow: import('./home-flow.js').HomeFlow, options: import('./chat-commands.js').ChatCommand[], input: import('react').RefObject<HTMLTextAreaElement>, available: boolean}} props 聊天草稿和可用命令。
 * @returns {object} 聊天输入框的命令模式和确认状态。
 */
export function useComposerCommands({ state, flow, options, diagnosticOptions, input, available }) {
  const [openFor, setOpenFor] = useState(null)
  const [confirmation, setConfirmation] = useState(null)
  const [running, setRunning] = useState(null)
  const diagnosticQuery =
    available && diagnosticOptions ? diagnosticCommandQuery(state.draft) : null
  const query = diagnosticQuery ?? (available ? slashCommandQuery(state.draft) : null)
  const pending = running?.target === state.target
  const intent = confirmation?.target === state.target ? confirmation : null
  const open = query !== null && openFor === state.target && !intent && !pending

  function show() {
    setOpenFor(state.target)
  }

  function dismiss() {
    setOpenFor(null)
  }

  function restoreInput() {
    input.current?.focus()
    dismiss()
  }

  async function run(request) {
    if (pending || flow.getSnapshot().target !== request.target) return
    setRunning(request)
    try {
      await request.option.run()
      flow.consumeCommandText(request.session, request.text)
      if (request.option.confirm) {
        setConfirmation((current) => (current === request ? null : current))
        if (flow.getSnapshot().target === request.target) restoreInput()
      }
    } catch (error) {
      if (request.option.confirm)
        setConfirmation((current) =>
          current === request ? { ...current, error: error.message } : current
        )
      else if (flow.getSnapshot().target === request.target) flow.update({ problem: error.message })
    } finally {
      setRunning((current) => (current === request ? null : current))
    }
  }

  function select(option) {
    const session = flow.input()
    if (pending || flow.getSnapshot().target !== state.target || session.text !== state.draft)
      return
    const request = { target: state.target, session, text: session.text, option }
    dismiss()
    if (option.confirm) setConfirmation(request)
    else void run(request)
  }

  function cancel() {
    if (!pending) {
      dismissConfirmation()
      restoreInput()
    }
  }
  function dismissConfirmation() {
    setConfirmation(null)
  }

  const palette = useCommandPalette({
    query: query ?? '',
    open,
    options: diagnosticQuery === null ? options : diagnosticOptions,
    onSelect: select,
    onDismiss: dismiss
  })

  function submit() {
    if (intent || pending) return
    if (open) palette.choose()
    else {
      input.current?.focus()
      show()
    }
  }

  return {
    palette,
    mode: query !== null,
    diagnosticMode: diagnosticQuery !== null,
    pending,
    intent,
    show,
    dismiss,
    submit,
    cancel,
    dismissConfirmation,
    run
  }
}
