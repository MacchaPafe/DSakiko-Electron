import { useEffect, useRef, useState } from 'react'
import { SelectField } from '../../components/ui/SelectField.jsx'
import { Choice } from '../../components/ui/Choice.jsx'
import { Button } from '../../components/ui/button.jsx'
import { Input } from '../../components/ui/fields.jsx'
import { useSaveAction } from '../../components/ui/use-save-action.js'
import { dialogueMarkdown } from '../../../../shared/dialogue-markdown.js'
import { applyPronunciation, readingRows } from '../../../../shared/japanese-readings.js'
import './japanese-readings.css'

function ReadingTable({ speaker, settings, client }) {
  const [draft, setDraft] = useState(null)
  const [query, setQuery] = useState('')
  const rules = settings.japaneseReadings ?? []
  const rows = readingRows(rules, speaker)
  const search = query.trim().toLowerCase()
  const visible = rows.filter((row) =>
    [row.text, row.reading].some((value) => value.toLowerCase().includes(search))
  )
  const { saving, problem, save } = useSaveAction(async ({ row, remove }) => {
    const next = rules.filter((rule) => rule.characterId !== speaker?.id || rule.text !== row.text)
    if (!remove) {
      const entry = { text: row.text, reading: row.reading }
      if (speaker) entry.characterId = speaker.id
      if (row.disabled) entry.disabled = true
      next.push(entry)
    }
    await client.settings.update(
      { japaneseReadings: next },
      { expectedRevision: settings.revision }
    )
    setDraft(null)
    setQuery('')
  })
  function submit(event) {
    event.preventDefault()
    const text = draft.text.trim()
    const reading = draft.reading.trim()
    if (text && reading) void save({ row: { text, reading } })
  }
  function startAdding() {
    setDraft({ text: '', reading: '' })
  }
  function edit(row) {
    setDraft({ ...row, editing: true })
  }
  const duplicate = draft && !draft.editing && rows.some((row) => row.text === draft.text.trim())
  return (
    <>
      {draft ? (
        <form className="reading-actions" onSubmit={submit}>
          <Input
            autoFocus={!draft.editing}
            aria-label="原文"
            placeholder="原文（如：立希）"
            maxLength={100}
            value={draft.text}
            disabled={draft.editing || saving}
            onChange={(event) => setDraft({ ...draft, text: event.target.value })}
          />
          <span>→</span>
          <Input
            autoFocus={draft.editing}
            aria-label="朗读为"
            placeholder="朗读为（如：たき）"
            maxLength={100}
            value={draft.reading}
            disabled={saving}
            onChange={(event) => setDraft({ ...draft, reading: event.target.value })}
          />
          <Button
            type="submit"
            size="sm"
            disabled={saving || duplicate || !draft.text.trim() || !draft.reading.trim()}
          >
            保存
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={saving}
            onClick={() => setDraft(null)}
          >
            取消
          </Button>
        </form>
      ) : (
        <div className="reading-actions">
          <Input
            aria-label="搜索读音"
            placeholder="搜索原文或读音"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <Button type="button" size="sm" variant="outline" disabled={saving} onClick={startAdding}>
            添加规则
          </Button>
        </div>
      )}
      {duplicate && <p role="alert">原文已存在，请编辑已有规则。</p>}
      {problem && (
        <p role="alert" className="settings-error">
          {problem}
        </p>
      )}
      <div className="reading-scroll">
        <table aria-label={speaker ? '角色称呼' : '读音纠正'}>
          <thead>
            <tr>
              <th>原文</th>
              <th>朗读为</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => (
              <tr key={row.text} data-disabled={!!row.disabled}>
                <td>
                  {row.text}
                  <small>{row.custom ? '自定义' : '内置'}</small>
                </td>
                <td>{row.reading}</td>
                <td>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={saving || !!draft}
                    onClick={() => edit(row)}
                  >
                    编辑
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={saving || !!draft}
                    onClick={() => save({ row: { ...row, disabled: !row.disabled } })}
                  >
                    {row.disabled ? '启用' : '停用'}
                  </Button>
                  {row.custom && (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={saving || !!draft}
                      onClick={() => save({ row, remove: true })}
                    >
                      {row.builtin ? '恢复' : '删除'}
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!visible.length && <p>{search ? '没有匹配的读音。' : '暂无专属称呼，沿用通用读音。'}</p>}
      </div>
    </>
  )
}

function Audition({ client, speaker, settings }) {
  const [text, setText] = useState('立希、そろそろ休もっか？')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const player = useRef(null)
  const preview = applyPronunciation(
    dialogueMarkdown(text).speech,
    [],
    'ja',
    settings.japaneseReadings,
    speaker
  )
  useEffect(() => {
    return () => {
      const current = player.current
      if (current?.audio) {
        current.audio.pause()
        URL.revokeObjectURL(current.audio.src)
      }
      player.current = null
    }
  }, [])
  async function play() {
    const token = {}
    player.current = token
    setBusy(true)
    setError('')
    try {
      const bytes = await client.conversations.previewReading(speaker.id, text)
      if (player.current !== token) return
      const data = Uint8Array.from(atob(bytes), (s) => s.charCodeAt(0))
      const audio = new Audio(URL.createObjectURL(new Blob([data], { type: 'audio/mpeg' })))
      token.audio = audio
      audio.onended = finish
      audio.onerror = () => finish('音频无法播放。')
      await audio.play()
    } catch (failure) {
      finish(failure.message)
    }
    function finish(message) {
      if (player.current !== token) return
      if (token.audio) URL.revokeObjectURL(token.audio.src)
      player.current = null
      setBusy(false)
      if (typeof message === 'string') setError(message)
    }
  }
  return (
    <div className="reading-preview">
      <div className="reading-actions">
        <Input
          maxLength={120}
          aria-label="日语试听台词"
          value={text}
          disabled={busy}
          onChange={(event) => setText(event.target.value)}
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!speaker || !preview || busy}
          onClick={play}
        >
          {busy ? '试听中…' : '试听'}
        </Button>
      </div>
      <output>{preview || '输入日语台词预览读音'}</output>
      {error && (
        <p role="alert" className="settings-error">
          {error}
        </p>
      )}
    </div>
  )
}

function ReadingEditor({ client, settings }) {
  const [roles, setRoles] = useState([])
  const [loadError, setLoadError] = useState('')
  const [roleId, setRoleId] = useState('')
  const [tab, setTab] = useState('calls')
  useEffect(() => {
    let active = true
    client.characters
      .list()
      .then((items) => {
        if (active) setRoles(items)
      })
      .catch((error) => {
        if (active) setLoadError(error.message)
      })
    return () => {
      active = false
    }
  }, [client])
  const speaker = roles.find((role) => role.id === roleId) ?? roles[0] ?? null
  const options = roles.map((role) => ({
    value: role.id,
    label: role.name,
    keywords: [role.displayName, role.cardSubtitle].filter(Boolean)
  }))
  return (
    <>
      {loadError && <p role="alert">{loadError}</p>}
      {speaker && (
        <div className="reading-speaker">
          <strong>说话角色</strong>
          <SelectField
            label="说话角色"
            options={options}
            value={speaker.id}
            onChange={setRoleId}
            customPopover
          />
        </div>
      )}
      <Audition key={'play-' + speaker?.id} client={client} settings={settings} speaker={speaker} />
      <Choice
        label="规则类型"
        value={tab}
        segmented
        options={[
          { value: 'calls', label: '角色称呼' },
          { value: 'general', label: '读音纠正' }
        ]}
        onChange={setTab}
      />
      <p>{tab === 'calls' ? '仅影响所选角色。' : '适用于所有合成的语音。'}</p>
      {tab === 'calls' && !speaker ? (
        <p>请先添加一位角色。</p>
      ) : (
        <ReadingTable
          key={tab === 'calls' ? 'calls-' + speaker.id : 'general'}
          client={client}
          settings={settings}
          speaker={tab === 'calls' ? speaker : null}
        />
      )}
    </>
  )
}

/** @param {object} props 后端与全局设置快照。 @returns {import('react').ReactElement} 按需加载的日语规则编辑器。 */
export function JapaneseReadings(props) {
  const [open, setOpen] = useState(false)
  return (
    <section aria-label="高级设置">
      <h3>高级设置</h3>
      <details
        className="settings-card reading-editor"
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary>日语读音与角色称呼</summary>
        {open && (
          <div className="reading-content">
            <p>自定义容易读错的日语词句或角色称呼，让语音读得更准。</p>
            <ReadingEditor {...props} />
          </div>
        )}
      </details>
    </section>
  )
}
