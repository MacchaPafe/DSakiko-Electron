import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { renewOnVisible } from '../host/lifecycle.js'
import { platformHost } from '../host/platform.js'
import { WelcomePage } from '../features/onboarding/WelcomePage.jsx'
import { SetupFlow } from '../features/setup/setup-flow.js'
import { SetupPage, SetupLoading } from '../features/setup/SetupPage.jsx'
import { CharacterPreview } from '../features/onboarding/CharacterPreview.jsx'
import { LegacyPage } from '../features/setup/LegacyPage.jsx'
import { LaboratoryProvider } from '../features/labs/LaboratoryProvider.jsx'
import { HomePage } from '../features/home/HomePage.jsx'

const stageStartupLimitMs = 600

async function connectBackend() {
  const { connection, preferences } = platformHost()
  const [client] = await Promise.all([connection.connect(), preferences.load()])
  return client
}

function WindowFrame({ controls, children }) {
  const placement = useSyncExternalStore(controls.subscribe, controls.getPlacement)
  return (
    <div className="app-window" data-window-controls-overlay={placement}>
      <div className="window-drag-region" aria-hidden="true" />
      {children}
    </div>
  )
}

/** @returns {import('react').ReactElement} 在所有应用页面提供窗口拖动区，随原生全屏状态调整。 */
export function App() {
  const controls = platformHost().windowControls
  if (!controls)
    return (
      <div className="app-window">
        <AppContent />
      </div>
    )
  return (
    <WindowFrame controls={controls}>
      <AppContent />
    </WindowFrame>
  )
}

function AppContent() {
  const [flow] = useState(
    () =>
      new SetupFlow({
        connect: connectBackend,
        selectLegacyDirectory: platformHost().localAdministration?.selectLegacyDirectory
      })
  )
  const state = useSyncExternalStore(flow.subscribe, flow.getSnapshot)
  const [stageRevealed, setStageRevealed] = useState(false)
  const revealStage = useCallback(() => setStageRevealed(true), [])
  const client = flow.client
  useEffect(() => {
    if (!client) return
    return renewOnVisible(platformHost().lifecycle, client.assets)
  }, [client])
  useEffect(() => {
    if (state.view !== 'welcome' || state.pending) return
    return platformHost().windowControls?.onPrepareRelease(() => true)
  }, [state.view, state.pending])
  const home = state.view === 'home'
  const startupPending = home && state.restoringHome && !stageRevealed
  useLayoutEffect(() => {
    if (!startupPending) return
    const deadline = setTimeout(revealStage, stageStartupLimitMs)
    return () => clearTimeout(deadline)
  }, [startupPending, revealStage])
  useEffect(() => {
    void flow.mount()
    return () => flow.dispose()
  }, [flow])
  if (home || state.view === 'loading' || state.view === 'error')
    return (
      <>
        {home && (
          <LaboratoryProvider>
            <HomePage
              client={flow.client}
              setup={flow}
              setupState={state}
              startupPending={startupPending}
              onStartupReady={revealStage}
            />
          </LaboratoryProvider>
        )}
        {(!home || startupPending) && (
          <SetupLoading
            coveringHome={startupPending}
            problem={state.problem}
            onRetry={flow.retry}
          />
        )}
      </>
    )
  const welcome = state.view === 'welcome'
  let content = <SetupPage state={state} flow={flow} />
  if (welcome)
    content = (
      <WelcomePage
        onQuick={flow.quickStart}
        onLegacy={flow.openLegacy}
        legacyDisabled={Boolean(state.onboarding?.path) || !flow.selectLegacyDirectory}
        busy={Boolean(state.pending)}
        problem={state.problem}
      />
    )
  else if (state.view === 'legacy' || state.view === 'import')
    content = <LegacyPage state={state} flow={flow} />
  // 舞台保持在同一挂载位置，右侧换页不能销毁模型、画布或鼠标追踪。
  return (
    <main
      className={'onboarding-shell ' + (welcome ? 'welcome-page' : 'setup-page')}
      aria-label={welcome ? '欢迎使用数字小祥' : '初始化与资源准备'}
    >
      <CharacterPreview showCharacterPicker={welcome} />
      {content}
    </main>
  )
}
