import { useState } from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { Plus, MoreHorizontal, Trash2 } from 'lucide-react'
import { Input, Textarea } from '../../components/ui/fields.jsx'
import { Button } from '../../components/ui/button.jsx'
import { Choice } from '../../components/ui/Choice.jsx'
import { deliveryNames } from '../../../../shared/reply-voice.js'
import { deliveryHints, usableReference, withStyles } from '../../../../shared/voice-directory.js'

/** 名称变化不改变标识，既有台词仍能找到该录音。 */
function newId(prefix) {
  return (
    prefix +
    Array.from(crypto.getRandomValues(new Uint8Array(10)), (n) =>
      n.toString(16).padStart(2, '0')
    ).join('')
  )
}

function Definition({ kind, initial, entries, onDone, onCancel }) {
  const [name, setName] = useState(initial?.name ?? '')
  const [description, setDescription] = useState(initial?.description ?? '')
  const duplicate = Object.values(entries).some(
    (entry) => entry !== initial && entry.name === name.trim()
  )
  function finish() {
    onDone({ name: name.trim(), description: description.trim() })
  }
  return (
    <section className="role-reference">
      <label className="role-field">
        {kind}名称
        <Input autoFocus maxLength={32} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="role-field">
        什么时候使用
        <Textarea
          rows={2}
          maxLength={240}
          value={description}
          placeholder="例如，私下与熟悉的朋友聊天时。"
          onChange={(e) => setDescription(e.target.value)}
        />
      </label>
      {duplicate && <small role="alert">这个名称已使用。</small>}
      <div className="role-actions">
        <Button variant="ghost" size="sm" onClick={onCancel}>
          取消
        </Button>
        <Button
          size="sm"
          disabled={!name.trim() || !description.trim() || duplicate}
          onClick={finish}
        >
          完成
        </Button>
      </div>
    </section>
  )
}

export function StylePicker({ styles, value, onChange, defaultId }) {
  const options = Object.entries(styles).map(([id, style]) => ({
    value: id,
    label: style.name + (id === defaultId ? ' ★' : '')
  }))
  if (options.length < 2) return null
  return (
    <Choice
      segmented={options.length < 4}
      label="声线"
      options={options}
      value={value}
      onChange={onChange}
    />
  )
}

/** 当前选项卡就是编辑对象。菜单只管理说明与默认选择，不重复渲染录音。 */
export function StyleActions({
  voice,
  styles,
  styleId,
  defaultId,
  write,
  select,
  action,
  setAction
}) {
  const current = styles[styleId]
  const multiple = Object.keys(styles).length > 1
  const close = () => setAction('')
  function save(info) {
    const key = action === 'edit' ? styleId : newId('style')
    const source =
      action === 'add' ? { defaultReference: null, deliveries: {} } : structuredClone(current)
    const next = { ...styles, [key]: { ...source, ...info } }
    write(withStyles(voice, next, defaultId))
    select(key)
    close()
  }
  function remove() {
    const next = { ...styles }
    delete next[styleId]
    const id = styleId === defaultId ? Object.keys(next)[0] : defaultId
    write(withStyles(voice, next, id))
    select(id)
    close()
  }
  function makeDefault() {
    write(withStyles(voice, styles, styleId))
  }
  if (action === 'delete')
    return (
      <div className="role-voice-confirm">
        <p>删除「{current.name}」和这套声线的录音配置？</p>
        <div className="role-actions">
          <Button variant="ghost" size="sm" onClick={close}>
            取消
          </Button>
          <Button size="sm" variant="destructive" onClick={remove}>
            确认删除
          </Button>
        </div>
      </div>
    )
  if (action)
    return (
      <Definition
        key={action}
        kind="声线"
        initial={
          action === 'edit'
            ? current
            : action === 'copy'
              ? { ...current, name: current.name + ' 副本' }
              : null
        }
        entries={styles}
        onDone={save}
        onCancel={close}
      />
    )
  return (
    <div className="role-row">
      {multiple && <h3>声线</h3>}
      <div className="role-actions">
        <Button
          size="sm"
          variant="ghost"
          aria-label="添加声线"
          title="添加声线"
          onClick={() => setAction('add')}
        >
          <Plus />
          {!multiple && '添加声线'}
        </Button>
        {multiple && (
          <Menu.Root modal={false}>
            <Menu.Trigger asChild>
              <Button size="icon-sm" variant="ghost" aria-label="声线操作">
                <MoreHorizontal />
              </Button>
            </Menu.Trigger>
            <Menu.Content align="end" className="settings-resource-menu voice-actions-menu">
              <Menu.Item onSelect={() => setAction('edit')}>编辑名称与说明</Menu.Item>
              <Menu.Item
                disabled={styleId === defaultId || !usableReference(current.defaultReference)}
                onSelect={makeDefault}
              >
                设为默认声线
              </Menu.Item>
              <Menu.Item onSelect={() => setAction('copy')}>复制声线</Menu.Item>
              <Menu.Item disabled={styleId === defaultId} onSelect={() => setAction('delete')}>
                删除声线
              </Menu.Item>
            </Menu.Content>
          </Menu.Root>
        )}
      </div>
    </div>
  )
}

/** 语气说明由本人格的全部声线共享，移除录音则只改当前声线。 */
export function DeliveryManager({
  voice,
  styles,
  defaultId,
  definitions,
  write,
  action,
  setAction,
  onRemove
}) {
  function save(info) {
    const key = action.id ?? newId('tone')
    write({ ...voice, deliveryDefinitions: { ...voice.deliveryDefinitions, [key]: info } })
    setAction(null)
  }
  function remove(key) {
    const next = structuredClone(styles)
    for (const style of Object.values(next)) if (style.deliveries) delete style.deliveries[key]
    const kept = { ...voice.deliveryDefinitions }
    delete kept[key]
    const updated =
      voice.defaultStyleId || Object.keys(styles).length > 1
        ? withStyles(voice, next, defaultId)
        : { ...voice, deliveries: next[defaultId].deliveries }
    write({ ...updated, deliveryDefinitions: kept })
    onRemove(key)
    setAction(null)
  }
  function row([id, item]) {
    if (action?.id === id && action.edit)
      return (
        <Definition
          key={id}
          kind="语气"
          initial={item}
          entries={definitions}
          onDone={save}
          onCancel={() => setAction(null)}
        />
      )
    if (action?.id === id && action.remove)
      return (
        <div key={id} className="role-voice-confirm">
          <p>
            删除「{item.name}」语气？
            {Object.keys(styles).length > 1
              ? '所有声线中的对应录音配置也会移除。'
              : '对应录音配置也会移除。'}
          </p>
          <div className="role-actions">
            <Button size="sm" variant="ghost" onClick={() => setAction(null)}>
              取消
            </Button>
            <Button size="sm" variant="destructive" onClick={() => remove(id)}>
              确认删除
            </Button>
          </div>
        </div>
      )
    return (
      <div key={id} className="role-row voice-definition">
        <div>
          <strong>{item.name}</strong>
          <p className="role-section-desc">{item.description}</p>
        </div>
        <div className="role-actions">
          <Button
            size="sm"
            variant="ghost"
            disabled={!!action}
            onClick={() => setAction({ id, edit: true })}
          >
            编辑
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            disabled={!!action}
            aria-label={'删除' + item.name + '语气'}
            onClick={() => setAction({ id, remove: true })}
          >
            <Trash2 />
          </Button>
        </div>
      </div>
    )
  }
  const presets = Object.keys(deliveryNames).filter((key) => !Object.hasOwn(definitions, key))
  return (
    <>
      {action?.add ? (
        <Definition
          kind="语气"
          initial={
            action.id
              ? { name: deliveryNames[action.id], description: deliveryHints[action.id] }
              : null
          }
          entries={definitions}
          onDone={save}
          onCancel={() => setAction(null)}
        />
      ) : (
        <div className="role-actions">
          <Button
            size="sm"
            variant="outline"
            disabled={!!action}
            onClick={() => setAction({ add: true })}
          >
            <Plus />
            添加语气
          </Button>
          {!!presets.length && (
            <Menu.Root modal={false}>
              <Menu.Trigger asChild>
                <Button size="sm" variant="ghost" disabled={!!action}>
                  从预设添加
                </Button>
              </Menu.Trigger>
              <Menu.Content align="start" className="settings-resource-menu voice-actions-menu">
                {presets.map((id) => (
                  <Menu.Item key={id} onSelect={() => setAction({ id, add: true })}>
                    {deliveryNames[id]}
                  </Menu.Item>
                ))}
              </Menu.Content>
            </Menu.Root>
          )}
        </div>
      )}
      {Object.entries(definitions).map(row)}
    </>
  )
}
