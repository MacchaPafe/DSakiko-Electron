import { useEffect, useRef, useState } from 'react'
import { Check, MessageCircleQuestion, PenLine, Sparkles, X } from 'lucide-react'
import { Button } from '../../components/ui/button.jsx'
import { LOTTERY_HOLD_MS, useActiveInteraction } from './use-active-interaction.js'

/** 抽签光标停在最终签项后，正式播放中签揭晓动画前的停稳时长（毫秒）。 */
const LOTTERY_SETTLE_PAUSE_MS = 650

/**
 * 紧凑型角色提问卡片：支持数字键快速选定、自定义输入行与选项左对齐、跳过与回答合并在同一操作区。
 * @param {{item: object, pendingCount: number, client: object}} props 提问请求与客户端接口。
 * @returns {import('react').ReactElement} 提问卡片内容。
 */
function Question({ item, pendingCount, client }) {
  const [answer, setAnswer] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submitting = useRef(false)
  const choices = useRef([])

  async function submit(value) {
    if (submitting.current) return
    submitting.current = true
    setBusy(true)
    try {
      await client.interactions.complete({ requestId: item.requestId, status: 'succeeded', value })
    } catch (failure) {
      setError(failure.message)
      submitting.current = false
      setBusy(false)
    }
  }

  useEffect(() => {
    function handleShortcuts(event) {
      if (
        event.repeat ||
        event.isComposing ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        document.querySelector('dialog[open],[aria-modal="true"], :popover-open, [role="menu"]') ||
        event.target.closest?.('input,textarea,select,[contenteditable="true"]')
      ) {
        return
      }
      const current = choices.current.indexOf(document.activeElement)
      if (current >= 0 && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
        event.preventDefault()
        const delta = event.key === 'ArrowDown' ? 1 : -1
        const nextIndex = (current + choices.current.length + delta) % choices.current.length
        choices.current[nextIndex]?.focus()
      }
      if (!/^[1-9]$/.test(event.key)) return
      const button = choices.current[Number(event.key) - 1]
      if (!button) return
      event.preventDefault()
      if (document.activeElement === button) button.click()
      else button.focus()
    }
    window.addEventListener('keydown', handleShortcuts)
    return () => window.removeEventListener('keydown', handleShortcuts)
  }, [])

  function handleAnswerChange(event) {
    setAnswer(event.target.value)
  }

  function handleSend(event) {
    event.preventDefault()
    if (answer.trim()) void submit({ kind: 'answered', answer: answer.trim() })
  }

  function handleSkip() {
    void submit({ kind: 'skipped' })
  }

  const choiceList = item.payload.choices ?? []

  return (
    <>
      <header className="interaction-header">
        <span className="interaction-eyebrow">
          <MessageCircleQuestion size={13} aria-hidden="true" />
          <span>角色提问</span>
        </span>
        {pendingCount > 1 && <small className="interaction-counter">1 / {pendingCount}</small>}
      </header>
      <strong className="interaction-title">{item.payload.question}</strong>
      {choiceList.length > 0 && (
        <div className="interaction-options">
          {choiceList.map((text, i) => (
            <button
              key={i}
              type="button"
              className="interaction-option-btn"
              ref={(el) => {
                choices.current[i] = el
              }}
              disabled={busy}
              onClick={() => submit({ kind: 'answered', answer: text })}
            >
              <kbd>{i + 1}</kbd>
              <span className="interaction-option-text">{text}</span>
            </button>
          ))}
        </div>
      )}
      <form className="interaction-custom-row" onSubmit={handleSend}>
        <span className="interaction-custom-badge" aria-hidden="true">
          <PenLine size={12} />
        </span>
        <input
          className="interaction-custom-input"
          placeholder="输入你想到的回复"
          aria-label="输入你想到的回复"
          maxLength={4000}
          disabled={busy}
          value={answer}
          onChange={handleAnswerChange}
        />
        <div className="interaction-actions">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="interaction-skip-btn"
            disabled={busy}
            onClick={handleSkip}
          >
            跳过
          </Button>
          <Button type="submit" size="sm" disabled={busy || !answer.trim()}>
            回答
          </Button>
        </div>
      </form>
      {error && (
        <p className="interaction-error" role="alert">
          {error}
        </p>
      )}
    </>
  )
}

/**
 * 抽签动画缓动函数（前段平滑减速，后段严格匀速）：
 * 前 55% 从轻快平稳过渡，后 45%（最后 3~4 次跳变）保持近似匀速收尾，节奏干脆自然。
 * @param {number} progress 归一化进度 `[0, 1]`。
 * @returns {number} 缓动后的进度 `[0, 1]`。
 */
function easeLotteryProgress(progress) {
  const split = 0.55
  const tailSpeed = 0.72
  if (progress >= split) {
    return 1 - tailSpeed * (1 - progress)
  }
  const tailStartValue = 1 - tailSpeed * (1 - split)
  const coeff = (tailStartValue - tailSpeed * split) / (split * split)
  return tailSpeed * progress + coeff * progress * (2 * split - progress)
}

/**
 * 抽签互动卡片：签条卡片区分、减速阻尼轮转动画、揭晓高亮与自动收起。
 * @param {{item: object, pendingCount: number, chatId: string, client: object, now: number, onDismiss: (id: string) => void}} props 抽签状态与回调。
 * @returns {import('react').ReactElement} 抽签卡片内容。
 */
function Lottery({ item, pendingCount, chatId, client, now, onDismiss }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [frameTime, setFrameTime] = useState(Date.now)
  const list = useRef(null)

  const drawn = Date.parse(item.drawnAt)
  const duration = Math.max(1, item.revealAt - drawn)
  const remaining = item.revealAt - Math.max(now, frameTime, drawn)
  const animating = Boolean(item.result) && remaining > 0
  const shown = Boolean(item.result) && !animating

  let selected = -1
  let settling = false
  if (item.result) {
    if (animating) {
      const pauseMs = Math.min(LOTTERY_SETTLE_PAUSE_MS, duration * 0.35)
      if (remaining <= pauseMs) {
        // 光标已稳稳停在最终结果上，静置片刻后再在 revealAt 播放中签动画。
        selected = item.result.index
        settling = true
      } else {
        const rollDuration = Math.max(1, duration - pauseMs)
        const elapsed = duration - remaining
        const rollProgress = Math.max(0, Math.min(1, elapsed / rollDuration))
        const totalSteps = Math.max(item.options.length * 2, 8) + item.result.index
        selected = Math.floor(easeLotteryProgress(rollProgress) * totalSteps) % item.options.length
      }
    } else {
      selected = item.result.index
    }
  }

  useEffect(() => {
    if (!animating) return
    let rafId = 0
    function tick() {
      setFrameTime(Date.now())
      rafId = requestAnimationFrame(tick)
    }
    rafId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafId)
  }, [animating])

  useEffect(() => {
    if (selected < 0 || !list.current) return
    if (list.current.scrollHeight <= list.current.clientHeight + 1) return
    const el = list.current.children[selected]
    if (!el) return
    list.current.scrollTop = Math.max(
      0,
      el.offsetTop - list.current.offsetTop - list.current.clientHeight / 2 + el.clientHeight / 2
    )
  }, [selected])

  async function handleDraw() {
    setBusy(true)
    setError('')
    try {
      await client.conversations.drawLottery(
        chatId,
        item.id,
        matchMedia('(prefers-reduced-motion: reduce)').matches
      )
    } catch (failure) {
      setError(failure.message)
      setBusy(false)
    }
  }

  function handleDismiss() {
    onDismiss(item.id)
  }

  const useTwoColumns =
    item.options.length >= 4 && item.options.every((option) => option.length <= 24)

  let phase = 'idle'
  if (shown) phase = 'revealed'
  else if (settling) phase = 'settling'
  else if (animating) phase = 'rolling'

  return (
    <>
      <header className="interaction-header">
        <span className="interaction-eyebrow">
          <Sparkles size={13} aria-hidden="true" />
          <span>随机抽签</span>
        </span>
        <div className="interaction-header-right">
          {pendingCount > 1 && <small className="interaction-counter">1 / {pendingCount}</small>}
          {shown && (
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              className="interaction-close-btn"
              aria-label="收起抽签结果"
              onClick={handleDismiss}
            >
              <X size={13} aria-hidden="true" />
            </Button>
          )}
        </div>
      </header>
      <strong className="interaction-title">{item.title}</strong>
      <div
        className="interaction-options lottery-options"
        data-columns={useTwoColumns ? '2' : '1'}
        data-phase={phase}
        ref={list}
      >
        {item.options.map((option, i) => {
          const isCurrent = i === selected
          const isWinner = shown && i === item.result.index
          const isDimmed = shown && !isWinner
          return (
            <div
              key={i}
              className="lottery-option"
              data-current={isCurrent}
              data-winner={isWinner || undefined}
              data-dimmed={isDimmed || undefined}
            >
              <span className="lottery-index" aria-hidden="true">
                {String(i + 1).padStart(2, '0')}
              </span>
              <span className="lottery-label">{option}</span>
              {isWinner && (
                <span className="lottery-winner-badge" aria-hidden="true">
                  <Check size={11} />
                  中签
                </span>
              )}
            </div>
          )
        })}
      </div>
      <footer className="interaction-footer">
        {shown ? (
          <>
            <strong className="lottery-result-text">抽中：{item.result.option}</strong>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="interaction-skip-btn"
              onClick={handleDismiss}
            >
              收起
            </Button>
          </>
        ) : (
          <Button
            type="button"
            size="sm"
            className="lottery-draw-btn"
            disabled={busy || Boolean(item.result)}
            onClick={handleDraw}
          >
            {animating ? '正在抽签' : '开始抽签'}
          </Button>
        )}
      </footer>
      {shown && (
        <div
          className="lottery-hold-bar"
          style={{ '--lottery-hold-ms': `${LOTTERY_HOLD_MS}ms` }}
          aria-hidden="true"
        />
      )}
      {error && (
        <p className="interaction-error" role="alert">
          {error}
        </p>
      )}
    </>
  )
}

/**
 * 舞台底部的唯一前台互动卡片（提问或抽签），用于替换底部输入框区域以免挤压台词。
 * @param {{state?: object, active?: ActiveInteractionState, client: object, now: number}} props 互动状态及后端接口。
 * @returns {import('react').ReactElement|null} 唯一处于前台的互动卡。
 */
export function InteractionCards({ state, active, client, now }) {
  const fallback = useActiveInteraction(state ?? {}, now)
  const resolved = active ?? fallback
  const { item, pendingCount, chatId, dismiss } = resolved
  if (!item || !chatId) return null
  return (
    <section
      className="interaction-card"
      data-kind={item.kind === 'question' ? 'question' : 'lottery'}
      aria-label={item.kind === 'question' ? '角色提问' : '抽签'}
      key={item.requestId ?? item.id}
    >
      {item.kind === 'question' ? (
        <Question item={item} pendingCount={pendingCount} client={client} />
      ) : (
        <Lottery
          item={item}
          pendingCount={pendingCount}
          client={client}
          chatId={chatId}
          now={now}
          onDismiss={dismiss}
        />
      )}
    </section>
  )
}
