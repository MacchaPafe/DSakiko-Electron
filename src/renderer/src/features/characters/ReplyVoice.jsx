import { useEffect, useId, useState, useRef } from 'react'
import { TurboVoice } from './TurboVoice.jsx'
import { Play, Square, Trash2 } from 'lucide-react'
import { Button } from '../../components/ui/button.jsx'
import { Switch } from '../../components/ui/switch.jsx'
import { VoiceSample, DraftPreview } from './VoiceSample.jsx'
import { InstallResource } from '../settings/InstallResource.jsx'
import { Textarea } from '../../components/ui/fields.jsx'
import { SelectField } from '../../components/ui/SelectField.jsx'
import { catalogTextSaveDelay } from '../../hooks/use-catalog-editor.js'
import { StylePicker, StyleActions, DeliveryManager } from './VoiceLibrary.jsx'
import {
  styleDirectory,
  deliveryDirectory,
  usableReference,
  withStyles
} from '../../../../shared/voice-directory.js'
import {
  configuredVoice,
  emotionNames,
  hasAnyVoiceMaterials,
  missingVoiceMaterials,
  setReplyVoice
} from '../../../../shared/reply-voice.js'

const languages = Object.entries({
  all_zh: '中文',
  en: '英文',
  all_ja: '日文',
  all_yue: '粤语',
  all_ko: '韩文',
  zh: '中英混合',
  ja: '日英混合',
  yue: '粤英混合',
  ko: '韩英混合',
  auto: '多语种混合',
  auto_yue: '多语种混合（粤语）'
}).map(([value, label]) => ({ value, label }))

function FileSlot({ client, asset, label, extensions, purpose, choose, onChange }) {
  const [name, setName] = useState(null)
  const [audio, setAudio] = useState(null)
  const [error, setError] = useState('')
  const [playing, setPlaying] = useState(false)
  const id = asset?.id

  useEffect(() => {
    let current = true
    if (id)
      client.assets.inspect({ id }).then(
        (info) => {
          if (current) setName(info.name)
        },
        () => {
          if (current) setName('文件不可用')
        }
      )
    return () => {
      current = false
    }
  }, [client, id])

  useEffect(() => {
    if (!playing || !id) return
    let current = true
    let lease
    client.assets
      .access(
        { id },
        (next) => {
          if (current) setAudio(next)
        },
        (problem) => {
          if (current) {
            setError(problem.message)
            setPlaying(false)
          }
        }
      )
      .then(
        (value) => {
          if (current) {
            lease = value.leaseId
            setAudio(value)
          } else void client.assets.releaseAccess(value.leaseId).catch(() => {})
        },
        (failure) => {
          if (current) {
            setError(failure.message)
            setPlaying(false)
          }
        }
      )
    return () => {
      current = false
      if (lease) void client.assets.releaseAccess(lease).catch(() => {})
    }
  }, [client, id, playing])

  function stopPlayback() {
    setPlaying(false)
    setAudio(null)
  }

  function togglePlayback() {
    if (playing) {
      stopPlayback()
      return
    }
    setError('')
    setPlaying(true)
  }

  function handleAudioError() {
    setError('音频无法播放')
    stopPlayback()
  }

  function handleChoose() {
    if (playing) stopPlayback()
    choose(purpose, extensions, onChange)
  }

  return (
    <div className="role-file">
      <span>
        <strong>{label}</strong>
        <small>{id ? (name ?? '正在读取…') : '未选择'}</small>
      </span>
      <div className="role-file-actions">
        {purpose === 'audio' && id && (
          <Button
            type="button"
            size="xs"
            variant={playing ? 'secondary' : 'ghost'}
            aria-pressed={playing}
            onClick={togglePlayback}
          >
            {playing ? (
              <Square size={12} aria-hidden="true" />
            ) : (
              <Play size={12} aria-hidden="true" />
            )}
            {playing ? '停止' : '试听录音'}
          </Button>
        )}
        <Button type="button" size="xs" variant="outline" onClick={handleChoose}>
          {id ? '替换' : '选择文件'}
        </Button>
      </div>
      {/* 使用轻量的试听开关替代原生控件条，避免浏览器自带深色播放器破坏暖纸风格。 */}
      {playing && audio && (
        <audio
          hidden
          autoPlay
          aria-label={label}
          src={audio.url}
          onEnded={stopPlayback}
          onError={handleAudioError}
        />
      )}
      {error && (
        <small className="role-file-error" role="alert">
          {error}
        </small>
      )}
    </div>
  )
}

function Reference({ value, label, onChange, ...props }) {
  const textId = useId()
  const reference = value ?? { audio: null, text: '', language: '' }
  const options = [...languages]
  if (reference.language && !options.some((item) => item.value === reference.language))
    options.push({ value: reference.language, label: reference.language })

  function handleAudioChange(audio) {
    onChange({ ...reference, audio })
  }

  function handleTextChange(event) {
    onChange({ ...reference, text: event.target.value }, catalogTextSaveDelay)
  }

  function handleLanguageChange(language) {
    onChange({ ...reference, language })
  }

  return (
    <div className="role-reference">
      <FileSlot
        key={(props.hidden ? 'hidden:' : 'visible:') + (reference.audio?.id ?? '')}
        {...props}
        label={label + '录音'}
        asset={reference.audio}
        purpose="audio"
        extensions={['wav', 'mp3', 'ogg', 'flac', 'm4a']}
        onChange={handleAudioChange}
      />
      <div className="role-field">
        <label className="role-field-label" htmlFor={textId}>
          录音对应文本
        </label>
        <Textarea id={textId} value={reference.text} rows={2} onChange={handleTextChange} />
      </div>
      <div className="role-field">
        <span className="role-field-label">录音语言</span>
        <SelectField
          label={label + '语言'}
          value={reference.language}
          placeholder="选择语言"
          options={options}
          onChange={handleLanguageChange}
        />
      </div>
    </div>
  )
}

function ReferenceGroup({
  title,
  definitions,
  manage,
  selected,
  setSelected,
  names,
  references = {},
  language,
  onChange,
  ...fileProps
}) {
  const [local, setLocal] = useState(null)
  const active = setSelected ? selected : local
  const setActive = setSelected ?? setLocal
  const entries = [
    ...Object.entries(names),
    ...Object.keys(references)
      .filter((key) => !Object.hasOwn(names, key))
      .map((key) => [key, key])
  ]

  const activeLabel = names[active] ?? active
  // 展开空槽时不写入残缺材料，避免单纯查看配置就关闭角色语音。
  const activeReference = active
    ? (references[active] ?? { audio: null, text: '', language: language ?? '' })
    : null

  function update(reference, delay) {
    onChange({ ...references, [active]: reference }, delay)
  }

  function close() {
    setActive(null)
  }

  function remove() {
    const next = { ...references }
    delete next[active]
    onChange(next)
    close()
  }

  function chooseReference(event) {
    const key = event.currentTarget.value
    setActive(active === key ? null : key)
  }

  function renderChoice([key, label]) {
    return (
      <button
        key={key}
        type="button"
        value={key}
        className="role-emotion-pill"
        data-configured={usableReference(references[key]) || undefined}
        aria-pressed={active === key}
        onClick={chooseReference}
      >
        <span className="role-emotion-dot" aria-hidden="true" />
        <span>{label}</span>
      </button>
    )
  }

  return (
    <div className="role-emotions-block">
      <div className="role-row">
        <div className="role-emotions-heading">
          <h4>{title}</h4>
        </div>
        {manage && (
          <Button size="sm" variant="ghost" onClick={manage}>
            管理语气
          </Button>
        )}
      </div>
      <div
        className={
          names !== emotionNames ? 'role-emotion-pills role-deliveries' : 'role-emotion-pills'
        }
        role="group"
        aria-label={title + '列表'}
      >
        {entries.map(renderChoice)}
      </div>
      {activeReference && activeLabel && (
        <div className="role-emotion-editor">
          <div className="role-row">
            <h5>{activeLabel}参考音频</h5>
            <div className="role-actions">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="role-danger"
                disabled={!references[active]}
                onClick={remove}
              >
                移除录音
              </Button>
              <Button type="button" variant="ghost" size="xs" onClick={close}>
                收起
              </Button>
            </div>
          </div>
          {definitions?.[active]?.description && (
            <p className="role-section-desc">{definitions[active].description}</p>
          )}
          <Reference {...fileProps} label={activeLabel} value={activeReference} onChange={update} />
        </div>
      )}
    </div>
  )
}

/** 日常入口只提供安装、启用和试听。 */
export function ReplyVoice({
  client,
  characterId,
  form,
  option,
  install,
  changeForm,
  onEdit,
  active
}) {
  const voice = configuredVoice(form)
  const info = option?.forms?.find((item) => item.id === form.id)
  const ready = voice && !missingVoiceMaterials(voice).length
  const missingShared = ready && info?.missingShared
  const showInstall = !missingShared && option?.available && (!option.ready || !ready)
  const enabled = form.replyVoiceEnabled ?? !!form.voice
  function toggle(checked) {
    changeForm((draft) => setReplyVoice(draft, configuredVoice(draft), checked))
  }
  let hint = '可以导入自己的模型和参考录音。'
  if (showInstall) hint = '安装后，角色可以用语音回复。'
  if (ready) hint = enabled ? '语音已启用' : '已关闭，语音配置已保留'
  if (missingShared) hint = '共享资源已移除，补齐后可以继续使用。'
  return (
    <section className="role-card role-voice-section" tabIndex={-1}>
      <div className="role-row">
        <div className="role-card-header">
          <h3>角色语音</h3>
          <p className="role-section-desc">{hint}</p>
        </div>
        {ready && <Switch aria-label="启用语音合成" checked={enabled} onCheckedChange={toggle} />}
      </div>
      <div className="role-row">
        <div className="role-actions">
          {missingShared && (
            <InstallResource
              {...install}
              client={client}
              target="gsv.v5turbo"
              label="补齐语音资源"
            />
          )}
          {ready && !missingShared && active && (
            <VoiceSample
              client={client}
              characterId={characterId}
              formId={form.id}
              sample={info?.sample}
            />
          )}
          {showInstall && (
            <InstallResource
              {...install}
              client={client}
              target={option.id}
              revision={option.characterRevision}
              label={option.updateAvailable ? '更新语音包' : '安装语音包'}
            />
          )}
        </div>
        <Button variant="ghost" size="sm" onClick={onEdit}>
          自定义语音
        </Button>
      </div>
    </section>
  )
}

/** 子页保留本地草稿。返回时释放临时导入的文件，不触发主页面自动保存。 */
export function VoiceEditor({
  characterId,
  characterName,
  multipleForms,
  client,
  initial,
  choose,
  option,
  install,
  onSave,
  onClose,
  onDeleteVoice,
  releaseDraft
}) {
  const [form, setForm] = useState(initial)
  const dirty = form !== initial && JSON.stringify(form) !== JSON.stringify(initial)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const info = option?.forms?.find((item) => item.id === form.id)
  useEffect(
    () => () => {
      void releaseDraft().catch(() => {})
    },
    [releaseDraft]
  )
  function changeForm(update) {
    setForm((current) => {
      const next = structuredClone(current)
      update(next)
      return next
    })
  }
  async function save() {
    setBusy(true)
    try {
      await onSave(form)
      onClose()
    } catch (problem) {
      setError(problem.message)
      setBusy(false)
    }
  }
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [section, setSection] = useState('main')
  const [styleAction, setStyleAction] = useState('')
  const [deliveryAction, setDeliveryAction] = useState(null)
  const [confirmExit, setConfirmExit] = useState(false)
  const [styleSelection, selectStyle] = useState(null)
  const [delivery, selectDelivery] = useState(null)
  const root = useRef(null)
  const returnFocus = useRef(null)
  const [deleteStatus, setDeleteStatus] = useState('')
  const voice = configuredVoice(form) ?? {
    gptWeights: null,
    sovitsWeights: null,
    defaultReference: null,
    emotions: {}
  }
  const enabled = initial.replyVoiceEnabled ?? !!initial.voice
  const hasVoiceData = hasAnyVoiceMaterials(initial)
  const usingTurbo =
    form.voiceMode === 'v5turbo' || (!form.voiceMode && voice.sharedSovits === 'v5turbo')
  const missing = missingVoiceMaterials(voice)
  function handleRequestDeleteVoice() {
    setDeleteStatus('')
    setConfirmDelete(true)
  }
  async function handleConfirmDeleteVoice() {
    if (!onDeleteVoice) return
    setDeleteBusy(true)
    setDeleteStatus('')
    try {
      const feedback = await onDeleteVoice()
      setConfirmDelete(false)
      if (feedback) onClose()
      else setDeleteStatus('未能删除，请返回角色管理查看原因。')
    } finally {
      setDeleteBusy(false)
    }
  }

  function write(next, active = enabled, delay) {
    if (!next.sovitsWeights && usingTurbo) next = { ...next, sharedSovits: 'v5turbo' }
    if (next.sovitsWeights && next.sharedSovits) {
      next = { ...next }
      delete next.sharedSovits
    }
    changeForm(
      (draft) => setReplyVoice(draft, next, active && !missingVoiceMaterials(next).length),
      delay
    )
  }

  function changeEmotions(emotions, delay) {
    write({ ...voice, emotions }, enabled, delay)
  }

  function changeMode(mode) {
    changeForm((draft) => {
      draft.voiceMode = mode
      if (mode === 'v5turbo' && !voice.sovitsWeights) {
        const next = { ...voice, sharedSovits: 'v5turbo' }
        setReplyVoice(draft, next, enabled && !missingVoiceMaterials(next).length)
      }
    })
  }

  function handleGptWeightsChange(gptWeights) {
    write({ ...voice, gptWeights })
  }

  function handleSovitsWeightsChange(sovitsWeights) {
    write({ ...voice, sovitsWeights })
  }

  async function importFile(...args) {
    setBusy(true)
    try {
      await choose(...args)
    } catch (problem) {
      setError(problem.message)
    } finally {
      setBusy(false)
    }
  }

  const fileProps = { client, choose: importFile, hidden: section !== 'main' || confirmExit }
  const { styles, id: defaultId } = styleDirectory(voice)
  const styleId = Object.hasOwn(styles, styleSelection) ? styleSelection : defaultId
  const current = styles[styleId]
  const multiple = Object.keys(styles).length > 1
  const definitions = deliveryDirectory(voice)
  const labels = Object.fromEntries(
    Object.entries(definitions).map(([id, item]) => [id, item.name])
  )
  const roleName = multipleForms ? form.displayName : characterName
  const header = { main: '自定义语音', tones: '管理语气', preview: '生成试听' }[section]
  const editing = !!styleAction || !!deliveryAction
  const hasEmotions = Object.keys(voice.emotions ?? {}).length > 0
  const hasTones = Object.keys(definitions).length > 0
  const emotionsEditor = hasEmotions && (
    <details>
      <summary>{hasTones ? '旧版情绪录音' : '情绪参考'}</summary>
      <ReferenceGroup
        {...fileProps}
        title="情绪参考音频"
        names={emotionNames}
        references={voice.emotions}
        language={current.defaultReference?.language}
        onChange={changeEmotions}
      />
    </details>
  )
  function updateStyle(changes) {
    const next = { ...current, ...changes }
    // 旧包从录音推导语气。移除最后一条录音后仍需保留该语气，方便重新录制。
    let updated = voice
    if (
      changes.deliveries &&
      delivery &&
      !Object.hasOwn(changes.deliveries, delivery) &&
      definitions[delivery]
    ) {
      updated = {
        ...voice,
        deliveryDefinitions: { ...voice.deliveryDefinitions, [delivery]: definitions[delivery] }
      }
    }
    if (!multiple && !voice.defaultStyleId && !voice.voiceStyles?.[styleId])
      write({ ...updated, ...changes })
    else write(withStyles(updated, { ...styles, [styleId]: next }, defaultId))
  }
  function open(section) {
    returnFocus.current = document.activeElement
    setSection(section)
    requestAnimationFrame(() => root.current?.querySelector('header button')?.focus())
  }
  function back() {
    if (confirmExit) {
      setConfirmExit(false)
      return
    }
    if (confirmDelete) {
      setConfirmDelete(false)
      return
    }
    if (styleAction) {
      setStyleAction('')
      return
    }
    if (deliveryAction) {
      setDeliveryAction(null)
      return
    }
    if (section !== 'main') {
      setSection('main')
      requestAnimationFrame(() => returnFocus.current?.focus({ preventScroll: true }))
    } else if (dirty) setConfirmExit(true)
    else onClose()
  }
  useEffect(() => {
    const pane = root.current
    function escape(event) {
      event.preventDefault()
      back()
    }
    pane.addEventListener('dialog-escape', escape)
    return () => pane.removeEventListener('dialog-escape', escape)
  })
  useEffect(() => {
    if (!configuredVoice(initial)?.gptWeights) return
    void client.conversations
      .previewReading(characterId, '', { formId: initial.id, prepareOnly: true })
      .catch(() => {})
  }, [initial, client, characterId])
  const styleActions = (
    <StyleActions
      {...{ voice, styles, styleId, defaultId, write }}
      select={selectStyle}
      action={styleAction}
      setAction={setStyleAction}
    />
  )
  return (
    <div
      ref={root}
      className="voice-editor"
      data-dialog-escape=""
      data-dialog-busy={busy || deleteBusy ? true : undefined}
    >
      <header className="role-row">
        <div>
          <h2>{header}</h2>
          <p className="role-section-desc">
            {[...new Set([characterName, form.displayName])].filter(Boolean).join(' · ')}
          </p>
        </div>
        <div className="role-actions">
          <Button size="sm" variant="ghost" onClick={back} disabled={busy || deleteBusy}>
            返回
          </Button>
          {section === 'main' && !confirmExit && (
            <Button size="sm" disabled={busy || deleteBusy || !dirty || editing} onClick={save}>
              保存
            </Button>
          )}
        </div>
      </header>
      {error && <p role="alert">{error}</p>}
      {confirmExit && (
        <div className="voice-editor-body">
          <h3>保存对语音配置的修改？</h3>
          <div className="role-actions">
            <Button size="sm" variant="ghost" onClick={back}>
              继续编辑
            </Button>
            <Button size="sm" variant="outline" onClick={onClose} disabled={busy}>
              放弃修改
            </Button>
            <Button size="sm" onClick={save} disabled={busy}>
              保存
            </Button>
          </div>
        </div>
      )}
      {section === 'tones' && (
        <div className="voice-editor-body">
          <DeliveryManager
            {...{ voice, styles, defaultId, definitions, write }}
            action={deliveryAction}
            setAction={setDeliveryAction}
            onRemove={(key) => {
              if (key === delivery) selectDelivery(null)
            }}
          />
        </div>
      )}
      {section === 'preview' && (
        <div className="voice-editor-body">
          <DraftPreview
            {...{
              client,
              characterId,
              form,
              voice,
              styles,
              styleId,
              defaultId,
              definitions,
              delivery,
              missing
            }}
            sample={info?.sample}
          />
        </div>
      )}
      <div className="voice-editor-body" hidden={section !== 'main' || confirmExit}>
        {multiple && styleActions}
        {multiple && !styleAction && (
          <>
            <StylePicker
              styles={styles}
              value={styleId}
              defaultId={defaultId}
              onChange={selectStyle}
            />
            <p className="role-section-desc">{current.description}</p>
          </>
        )}
        <ReferenceGroup
          {...fileProps}
          title="语气参考录音"
          definitions={definitions}
          names={labels}
          references={current.deliveries}
          language={current.defaultReference?.language}
          selected={delivery}
          setSelected={selectDelivery}
          onChange={(deliveries) => updateStyle({ deliveries })}
          manage={editing ? null : () => open('tones')}
        />
        <VoiceDetails key={styleId} expanded={!usableReference(current.defaultReference)}>
          <summary>默认参考录音</summary>
          <Reference
            {...fileProps}
            label="默认参考"
            value={current.defaultReference}
            onChange={(defaultReference) => updateStyle({ defaultReference })}
          />
          {hasTones && styleId === defaultId && emotionsEditor}
        </VoiceDetails>
        {!hasTones && emotionsEditor}
        <VoiceDetails expanded={!voice.gptWeights || (!voice.sovitsWeights && !usingTurbo)}>
          <summary>语音模型</summary>
          <TurboVoice
            {...{ form, voice, client, characterId, option, info, install, dirty, onClose }}
            onChange={changeMode}
          />
          <div className="role-file-group">
            <FileSlot
              key={'gpt-' + voice.gptWeights?.id}
              {...fileProps}
              label="GPT 模型"
              asset={voice.gptWeights}
              purpose="model"
              extensions={['ckpt']}
              onChange={handleGptWeightsChange}
            />
            <FileSlot
              key={'sovits-' + voice.sovitsWeights?.id}
              {...fileProps}
              label="SoVITS 模型"
              asset={voice.sovitsWeights}
              purpose="model"
              extensions={['pth']}
              onChange={handleSovitsWeightsChange}
            />
          </div>
        </VoiceDetails>
        {missing.length > 0 && (
          <p className="role-voice-hint" role="note">
            启用前还需填写{missing.join('、')}。
          </p>
        )}
        <div className="role-actions">
          <Button
            variant="outline"
            size="sm"
            disabled={editing || busy}
            onClick={() => open('preview')}
          >
            <Play />
            生成试听
          </Button>
        </div>
        {!multiple && styleActions}
        {onDeleteVoice && hasVoiceData && !confirmDelete && (
          <Button
            variant="ghost"
            size="sm"
            className="role-danger"
            disabled={busy || dirty || editing}
            onClick={handleRequestDeleteVoice}
          >
            <Trash2 />
            删除语音配置
          </Button>
        )}
        {confirmDelete && (
          <div className="role-voice-confirm" role="group" aria-label="删除">
            <p>
              删除{roleName}的语音配置？{roleName}将无法用语音回复。
              {multipleForms && '其他人格不受影响。'}
            </p>
            <div className="role-voice-confirm-actions">
              <Button variant="ghost" size="sm" disabled={deleteBusy} onClick={back}>
                取消
              </Button>
              <Button
                variant="destructive"
                size="sm"
                disabled={deleteBusy}
                onClick={handleConfirmDeleteVoice}
              >
                确认删除
              </Button>
            </div>
          </div>
        )}
        {deleteStatus && <p role="status">{deleteStatus}</p>}
      </div>
    </div>
  )
}

/** 初次进入时展开待补充的材料，填写完成后保持用户的展开状态。 */
function VoiceDetails({ expanded, children }) {
  const [open] = useState(expanded)
  return <details open={open}>{children}</details>
}
