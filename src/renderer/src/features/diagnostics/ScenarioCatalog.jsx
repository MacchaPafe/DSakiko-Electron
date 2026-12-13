import { platformHost } from '../../host/platform.js'
import { useState } from 'react'
import { Button } from '../../components/ui/button.jsx'
import { SelectField } from '../../components/ui/SelectField.jsx'
import { diagnosticScenarios } from '../../../../shared/diagnostic-scenarios.js'

/** @param {object} props 当前对话能力及真实模型剧本动作。 @returns {import('react').ReactElement} 设置页的真实模型剧本目录。 */
export function ScenarioCatalog({ canFill, canPrepare, onFill, onPrepare, onCreate }) {
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState(diagnosticScenarios[0].id)
  const [pending, setPending] = useState(false)
  const [result, setResult] = useState(null)
  const term = query.normalize('NFKC').trim().toLowerCase()
  const matches = diagnosticScenarios.filter((scenario) =>
    [scenario.id, scenario.title, scenario.description, ...scenario.targetTools].some((value) =>
      value.toLowerCase().includes(term)
    )
  )
  const selected = matches.find((scenario) => scenario.id === selectedId) ?? matches[0]

  async function run(action, success) {
    setResult(null)
    setPending(true)
    try {
      await action(selected)
      if (success) setResult({ text: success })
    } catch (error) {
      setResult({ text: error.message, error: true })
    } finally {
      setPending(false)
    }
  }

  return (
    <section aria-label="真实模型剧本">
      <h3>真实模型剧本</h3>
      <article className="settings-card settings-stack">
        <input
          className="field-input"
          aria-label="搜索真实模型剧本"
          placeholder="搜索剧本或工具"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        {matches.length > 0 && (
          <SelectField
            label="选择真实模型剧本"
            value={selected.id}
            options={matches.map(({ id, title }) => ({ value: id, label: title }))}
            onChange={setSelectedId}
          />
        )}
        {selected ? (
          <>
            <p>{selected.description}</p>
            <blockquote>{selected.steps[0].prompt}</blockquote>
            {selected.network?.length > 0 && <p>联网依赖：{selected.network.join('、')}</p>}
            <div className="settings-update-actions">
              <Button
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() =>
                  run(
                    (scenario) => platformHost().clipboard.writeText(scenario.steps[0].prompt),
                    '已复制首轮话术。'
                  )
                }
              >
                复制话术
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={pending || !canFill}
                onClick={() => run(onFill)}
              >
                填入输入框
              </Button>
              {selected.workspaceFiles?.length > 0 && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pending || !canPrepare}
                  onClick={() => run(onPrepare, '测试文件已准备好。')}
                >
                  准备测试文件
                </Button>
              )}
              <Button size="sm" disabled={pending || !canFill} onClick={() => run(onCreate)}>
                新建真实模型诊断会话
              </Button>
            </div>
          </>
        ) : (
          <p>没有匹配的剧本。</p>
        )}
        {result && <p role={result.error ? 'alert' : 'status'}>{result.text}</p>}
      </article>
    </section>
  )
}
