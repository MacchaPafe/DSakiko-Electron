import { useLookDismiss } from './use-look-dismiss.js'
import { characterFormName } from './character-form.js'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, ChevronRight, X } from 'lucide-react'
import { Button } from '../../components/ui/button.jsx'
import { Choice } from '../../components/ui/Choice.jsx'
import { stageModelKey } from '../../performance/stage-layout.js'

/**
 * 在服装列表内用方向键与 Home/End 切换聚焦项，阻止列表滚动条接管按键。
 * @param {import('react').KeyboardEvent<HTMLElement>} event 面板内的键盘事件。
 * @returns {void}
 */
function navigateOutfits(event) {
  if (
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.nativeEvent.isComposing ||
    event.keyCode === 229
  )
    return
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  if (event.target.closest?.('input, textarea, select, [role="radiogroup"]')) return
  const options = [...event.currentTarget.querySelectorAll('[data-outfit-option]')]
  if (!options.length) return
  const index = options.indexOf(event.target)
  let nextIndex
  if (event.key === 'Home') nextIndex = 0
  else if (event.key === 'End') nextIndex = options.length - 1
  else if (index < 0) {
    const activeIndex = options.findIndex(
      (item) => item.getAttribute('aria-pressed') === 'true' || item.dataset.selected === 'true'
    )
    if (activeIndex >= 0) nextIndex = activeIndex
    else nextIndex = event.key === 'ArrowDown' ? 0 : options.length - 1
  } else {
    const step = event.key === 'ArrowDown' ? 1 : -1
    nextIndex = Math.max(0, Math.min(options.length - 1, index + step))
  }
  event.preventDefault()
  const target = options[nextIndex]
  if (target) {
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'nearest' })
  }
}

function wardrobeSubtitle(definition, role, form, theatreMode) {
  const characterName = definition?.name || role.name || role.displayName
  const hasMultipleForms = Boolean(definition && definition.forms.length > 1 && form)
  if (theatreMode) return hasMultipleForms ? characterFormName(definition, form) : null
  return characterName
}

/**
 * @param {object} props 当前角色、对话选择及舞台加载状态。
 * @returns {import('react').ReactElement|null} 换装与单人对话人格切换浮窗。
 */
export function StageWardrobe({
  open,
  panelRef,
  id,
  role,
  client,
  chatSelection,
  draftOutfit,
  hasChat,
  personaBusy,
  onChooseForm,
  stageState,
  savingDraft,
  participants,
  onActor,
  onChoose,
  previewActor,
  pickerDismiss,
  onApplied,
  onManage,
  onRetryModel,
  onClose
}) {
  const [catalog, setCatalog] = useState(null)
  const [retry, setRetry] = useState(0)
  const [savingId, setSavingId] = useState(null)
  const [saveError, setSaveError] = useState(null)
  const [switchingForm, setSwitchingForm] = useState(false)
  const [formError, setFormError] = useState(null)
  const [switchHintSeq, setSwitchHintSeq] = useState(0)
  const initialFocusDone = useRef(false)
  const result = catalog?.roleId === role.id && catalog.retry === retry ? catalog : null

  useEffect(() => {
    if (!open) return
    let current = true
    void client.characters.get(role.id).then(
      (definition) => {
        if (current) setCatalog({ roleId: role.id, retry, definition })
      },
      (error) => {
        if (current) setCatalog({ roleId: role.id, retry, error: error.message })
      }
    )
    return () => {
      current = false
    }
  }, [open, client, role, retry])

  useLayoutEffect(() => {
    if (!open) {
      initialFocusDone.current = false
      return
    }
    if (initialFocusDone.current || !result || result.error) return
    initialFocusDone.current = true
    const dialog = panelRef?.current
    if (!dialog) return
    const target =
      dialog.querySelector('[data-outfit-option][aria-pressed="true"]') ??
      dialog.querySelector('[data-outfit-option][data-selected="true"]') ??
      dialog.querySelector('[data-outfit-option]')
    if (target) {
      target.focus({ preventScroll: true })
      target.scrollIntoView({ block: 'nearest' })
    }
  }, [open, result, panelRef])

  useEffect(() => {
    if (!switchHintSeq) return
    const timer = setTimeout(() => setSwitchHintSeq(0), open ? 4500 : 0)
    return () => clearTimeout(timer)
  }, [open, switchHintSeq])

  useEffect(() => {
    if (open || !formError) return
    const timer = setTimeout(() => setFormError(null), 0)
    return () => clearTimeout(timer)
  }, [open, formError])

  const [preview, setPreview] = useState(null)
  const definition = result?.definition
  const forms = definition?.forms ?? role?.forms ?? []
  const hasMultipleForms = Boolean(!participants && forms.length > 1)
  const formId =
    chatSelection?.formId ?? draftOutfit?.formId ?? definition?.defaultFormId ?? role?.defaultFormId
  const form = definition?.forms.find((item) => item.id === formId)
  const models = form?.models ?? []
  const selectedId =
    chatSelection?.modelOverrides?.[formId] ?? draftOutfit?.model?.id ?? form?.defaultModelId
  const selected = models.find((item) => item.id === selectedId)
  const candidate =
    open && previewActor && models.includes(preview) && preview !== selected ? preview : null
  useEffect(() => {
    if (!previewActor || !candidate) return
    previewActor.previewOutfit(candidate.presentation)
    return () => previewActor.previewOutfit(null)
  }, [previewActor, candidate])
  const chosen = candidate ?? selected
  const shown = stageState.shownOutfitKey
  const current = shown
    ? (models.find((item) => item === chosen && stageModelKey(item.presentation) === shown) ??
      models.find((item) => stageModelKey(item.presentation) === shown))
    : null

  async function choose(model) {
    if (savingDraft || savingId !== null) return
    setSaveError(null)
    if (model === selected) {
      if (stageState.failedOutfitKey === stageModelKey(model.presentation)) onRetryModel()
      return
    }
    setSavingId(model.id)
    try {
      await onChoose(form.id, model)
      if (previewActor) {
        if (selected) onApplied?.(role.id, form.id, selected, model.id)
        onClose()
      }
    } catch (error) {
      setSaveError({
        id: model.id,
        message: error.message,
        previous: error.code === 'form_changed' ? { form, model, roleId: role.id } : null
      })
    } finally {
      setSavingId(null)
    }
  }

  function dismiss() {
    if (savingId !== null) return
    if (
      candidate &&
      candidate === current &&
      !savingDraft &&
      !switchingForm &&
      stageState.failedOutfitKey !== shown
    )
      void choose(candidate)
    else onClose()
  }
  const swipe = useLookDismiss(open ? pickerDismiss : null, dismiss)
  if (!open) return null
  async function handleChooseForm(nextFormId) {
    if (!onChooseForm || switchingForm || personaBusy || nextFormId === formId) return
    setFormError(null)
    setSwitchingForm(true)
    try {
      await onChooseForm(nextFormId)
      if (hasChat) setSwitchHintSeq((value) => value + 1)
    } catch (error) {
      setFormError(error.message)
    } finally {
      setSwitchingForm(false)
    }
  }

  async function switchBack() {
    const { form, model, roleId } = saveError.previous
    setSavingId(model.id)
    setSaveError(null)
    try {
      await onChoose(form.id, model, roleId, false)
    } catch (error) {
      setFormError(error.message)
    } finally {
      setSavingId(null)
    }
  }
  function retryCatalog() {
    setRetry((value) => value + 1)
  }

  function manage() {
    onManage(formId ?? role.defaultFormId)
  }

  function selectOutfit(model, failed) {
    if (savingDraft || savingId !== null) return
    if (!previewActor) return void choose(model)
    if (failed) return onRetryModel()
    if (candidate === model && current === model) return dismiss()
    setPreview(model)
  }

  function renderModel(model) {
    const active = current?.id === model.id
    const failed =
      model === chosen && stageState.failedOutfitKey === stageModelKey(model.presentation)
    const changing = savingId === model.id || (model === chosen && !active && !failed)
    const error = saveError?.id === model.id ? saveError.message : null
    return (
      <div className="stage-outfit" key={model.id}>
        <Button
          variant="ghost"
          className="stage-outfit-option"
          data-outfit-option
          data-selected={model === chosen || undefined}
          aria-pressed={active}
          aria-disabled={
            savingDraft || savingId !== null || (!failed && model === chosen && model !== candidate)
          }
          onClick={() => selectOutfit(model, failed)}
        >
          <span className="stage-outfit-name">
            <span>{model.name || model.id}</span>
            {model.version && (
              <span className="stage-outfit-version">{model.version.toUpperCase()}</span>
            )}
          </span>
          {active && (
            <span className="stage-outfit-current">
              <Check size={14} />
              {!pickerDismiss && '当前'}
            </span>
          )}
          {changing && (
            <span className="stage-outfit-status" role="status">
              加载中…
            </span>
          )}
          {failed && <span className="stage-outfit-status">重试</span>}
        </Button>
        {failed && (
          <p className="home-inline-problem" role="alert">
            服装加载失败
          </p>
        )}
        {error && (
          <p className="home-inline-problem" role="alert">
            {error}
          </p>
        )}
      </div>
    )
  }

  const subtitle = wardrobeSubtitle(definition, role, form, Boolean(participants))

  return (
    <section
      className="stage-wardrobe"
      data-look-left={participants?.[1]?.id === role.id || undefined}
      ref={panelRef}
      id={id}
      role="dialog"
      aria-labelledby={id + '-title'}
      onKeyDown={navigateOutfits}
    >
      <header {...swipe} className="stage-wardrobe-heading">
        <div>
          <h2 id={id + '-title'}>{hasMultipleForms ? '人格与服装' : '服装'}</h2>
          {subtitle && <p>{subtitle}</p>}
        </div>
        <Button variant="ghost" size="icon" aria-label="收起服装" onClick={dismiss}>
          <X size={17} />
        </Button>
      </header>
      {participants && (
        <div className="theatre-actor-tabs" role="group" aria-label="选择换装演员">
          {participants.map((actor) => (
            <Button
              variant="ghost"
              size="sm"
              key={actor.id}
              aria-pressed={actor.id === role.id}
              onClick={() => onActor(actor.id)}
            >
              {actor.name ?? actor.displayName}
            </Button>
          ))}
        </div>
      )}
      {hasMultipleForms && (
        <div className="stage-wardrobe-persona">
          <div className="stage-wardrobe-persona-row">
            <span className="stage-wardrobe-section-label">当前人格</span>
            <Choice
              label="当前人格"
              value={formId}
              onChange={handleChooseForm}
              disabled={Boolean(personaBusy)}
              options={forms.map((item) => ({ value: item.id, label: item.displayName }))}
            />
          </div>
          {formError && (
            <p className="home-inline-problem" role="alert">
              {formError}
            </p>
          )}
          {hasChat && switchHintSeq > 0 && (
            <p className="stage-wardrobe-hint" role="status">
              对话中切换人格可能导致身份混淆与缓存率下降
            </p>
          )}
        </div>
      )}
      {saveError?.previous?.roleId === role.id && (
        <div className="stage-wardrobe-hint" role="alert">
          {saveError.message}
          <Button variant="outline" size="sm" disabled={personaBusy} onClick={switchBack}>
            切回{saveError.previous.form.displayName}并换上{saveError.previous.model.name}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setSaveError(null)}>
            保留当前人格
          </Button>
        </div>
      )}
      <div className="stage-wardrobe-list">
        {!result && <p role="status">正在读取服装…</p>}
        {result?.error && (
          <>
            <p className="home-inline-problem" role="alert">
              {result.error}
            </p>
            <Button variant="ghost" size="sm" onClick={retryCatalog}>
              重试
            </Button>
          </>
        )}
        {result && !result.error && !models.length && <p>当前人格暂无服装</p>}
        {models.map(renderModel)}
      </div>
      <footer>
        <Button variant="ghost" size="sm" onClick={manage}>
          管理服装
          <ChevronRight size={14} aria-hidden="true" />
        </Button>
      </footer>
    </section>
  )
}
