import { useEffect, useRef, useState } from 'react'
import { Textarea } from '../../components/ui/fields.jsx'
import { SelectField } from '../../components/ui/SelectField.jsx'
import { StylePicker } from './VoiceLibrary.jsx'
import { usableReference } from '../../../../shared/voice-directory.js'
import { LoaderCircle, Play, Square } from 'lucide-react'
import { Button } from '../../components/ui/button.jsx'
import { configuredVoice } from '../../../../shared/reply-voice.js'

const lines = {
  'sakiko.black': 'ごきげんよう。今日は、どのようなご用件でしょうか。',
  'sakiko.white': 'ねえ、今日は一緒にピアノを弾きませんか？',
  anon: 'やっほー！今日も一緒に頑張ろうね！',
  soyo: 'ふふっ、今日はどんなお話をしましょうか？'
}
const fallback = {
  ja: 'こんにちは。今日はどんな一日でしたか？',
  zh: '你好，今天过得怎么样？',
  en: 'Hello! How was your day?',
  yue: '你好，今日過成點呀？',
  ko: '안녕하세요. 오늘 하루는 어땠어요?'
}

/** 试听使用已保存的配置或显式传入的编辑草稿。停止、切换人格或关闭浮窗后丢弃迟到的结果。 */
export function VoiceSample({ client, characterId, formId, sample, disabled, draft, options }) {
  const player = useRef(null)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  function release() {
    const audio = player.current?.audio
    player.current = null
    if (audio) {
      audio.pause()
      URL.revokeObjectURL(audio.src)
    }
  }
  useEffect(() => release, [])
  async function play() {
    if (player.current) {
      release()
      setStatus('')
      return
    }
    const token = {}
    player.current = token
    setStatus('正在准备声音…')
    setError('')
    function finish(message) {
      if (player.current !== token) return
      release()
      setStatus('')
      if (message) setError(message)
    }
    try {
      let request = options
      if (!request) {
        const role = await client.characters.get(characterId)
        const form = role.forms.find((item) => item.id === formId)
        request = sampleDefaults(
          characterId,
          formId,
          configuredVoice(form)?.defaultReference,
          sample
        )
      }
      if (token !== player.current) return
      const { text, ...settings } = request
      const bytes = await client.conversations.previewReading(characterId, text, {
        formId,
        ...settings,
        ...(draft && { draft })
      })
      if (token !== player.current) return
      const data = Uint8Array.from(atob(bytes), (s) => s.charCodeAt(0))
      const audio = new Audio(URL.createObjectURL(new Blob([data], { type: 'audio/mpeg' })))
      token.audio = audio
      audio.onended = () => finish()
      audio.onerror = () => finish('音频无法播放。')
      setStatus('停止')
      await audio.play()
    } catch (problem) {
      finish(problem.message)
    }
  }
  return (
    <>
      <Button size="sm" variant="outline" onClick={play} disabled={disabled}>
        {status === '正在准备声音…' ? (
          <LoaderCircle className="welcome-spinner" />
        ) : status ? (
          <Square />
        ) : (
          <Play />
        )}
        {status || (draft ? '生成试听' : '试听')}
      </Button>
      {status === '正在准备声音…' && (
        <small role="status">首次使用可能需要一点时间，点击可停止。</small>
      )}
      {error && (
        <small className="role-file-error" role="alert">
          {error}
        </small>
      )}
    </>
  )
}

function sampleDefaults(characterId, formId, ref, sample) {
  const lang = ref?.language?.replace(/^all_/, '')
  const language = Object.hasOwn(fallback, lang) ? lang : 'ja'
  const custom = lines[characterId + '.' + formId] ?? lines[characterId]
  return {
    text:
      sample || (language === 'ja' && typeof custom === 'string' && custom) || fallback[language],
    language
  }
}

export function DraftPreview({
  client,
  characterId,
  form,
  voice,
  styles,
  styleId,
  defaultId,
  definitions,
  delivery,
  sample,
  missing
}) {
  const [selected, setSelected] = useState(styleId)
  const style = styles[selected]
  const [tone, setTone] = useState(delivery ?? 'default')
  const [options, setOptions] = useState(() =>
    sampleDefaults(characterId, form.id, style.defaultReference, sample)
  )
  const languages = { ja: '日语', zh: '中文', en: '英语', yue: '粤语', ko: '韩语' }
  const choices = [{ label: '默认', value: 'default' }]
  for (const [id, item] of Object.entries(definitions)) {
    if (usableReference(style.deliveries?.[id])) choices.push({ label: item.name, value: id })
  }
  const active = choices.some((item) => item.value === tone) ? tone : 'default'
  const blocked = missing.length > 0 || !usableReference(style.defaultReference)
  return (
    <>
      <label className="role-field">
        试听文本
        <Textarea
          maxLength={120}
          rows={3}
          value={options.text}
          onChange={(e) => setOptions({ ...options, text: e.target.value })}
        />
      </label>
      <div className="role-field">
        <h3>语言</h3>
        <SelectField
          label="试听语言"
          value={options.language}
          options={Object.entries(languages).map(([value, label]) => ({ value, label }))}
          onChange={(language) => setOptions({ ...options, language })}
        />
      </div>
      <StylePicker styles={styles} value={selected} defaultId={defaultId} onChange={setSelected} />
      <div className="role-field">
        <h3>语气</h3>
        <SelectField label="试听语气" value={active} options={choices} onChange={setTone} />
      </div>
      {blocked && <p role="note">请先补齐模型和当前声线的默认录音。</p>}
      <VoiceSample
        key={JSON.stringify([selected, active, options])}
        client={client}
        characterId={characterId}
        formId={form.id}
        disabled={blocked || !options.text.trim()}
        draft={{ voice, voiceMode: form.voiceMode }}
        options={{ ...options, delivery: active, voiceStyle: selected }}
      />
    </>
  )
}
