import { useCallback, useEffect, useMemo, useState } from 'react'
import { Activity, ChartPie, Container, Globe, HardDrive, Layers, Network, Play, RefreshCw, Settings, type LucideIcon } from 'lucide-react'
import type { Page } from '../../../src/shared/model'
import type { FormKind, SidebarState } from '../../../src/shared/protocol'
import { tr } from '../../../src/shared/i18n'
import { applySettings, initial, loadViewState, saveViewState, send, useHostMessages } from '../ui/host'
import { IconButton } from '../ui/components'
import { ContainersPage } from './ContainersPage'
import { ImagesPage } from './ImagesPage'
import { VolumesPage, NetworksPage } from './ResourcePages'
import { PortsPage } from './PortsPage'
import { ActivityPage } from './ActivityPage'
import { UsagePage } from './UsagePage'
import { SystemPage } from './SystemPage'
import { FormPanel, type FormRequest } from './Forms'
import type { ComposeState } from './ComposeSheet'
import { Setup } from './Setup'

interface ViewState {
  page: Page
  activityTab?: 'events' | 'transfers'
  usageTab?: 'containers' | 'disk'
  groupBy?: boolean
  collapsed: string[]
}

interface NavItem {
  page: Page
  icon: LucideIcon
  label: () => string
  count: (s: SidebarState) => number | undefined
  section: 'resources' | 'monitoring' | 'system'
}

// Haven Desktop 사이드바와 같은 순서·아이콘(Lucide)·개수.
const NAV: NavItem[] = [
  { page: 'containers', icon: Container, label: () => tr('컨테이너', 'Containers'), count: (s) => (s.loaded.containers ? s.containers.length : undefined), section: 'resources' },
  { page: 'images', icon: Layers, label: () => tr('이미지', 'Images'), count: (s) => (s.loaded.images ? s.images.length : undefined), section: 'resources' },
  { page: 'volumes', icon: HardDrive, label: () => tr('볼륨', 'Volumes'), count: (s) => (s.loaded.volumes ? s.volumes.length : undefined), section: 'resources' },
  { page: 'networks', icon: Network, label: () => tr('네트워크', 'Networks'), count: (s) => (s.loaded.networks ? s.networks.length : undefined), section: 'resources' },
  { page: 'ports', icon: Globe, label: () => tr('포트', 'Ports'), count: (s) => s.containers.filter((c) => c.running).reduce((n, c) => n + c.endpoints.length, 0), section: 'monitoring' },
  {
    page: 'activity',
    icon: Activity,
    label: () => tr('활동·파일 전송', 'Activity & transfers'),
    // 진행 중인 파일 전송 수(Haven Desktop 사이드바의 File transfers 개수).
    count: (s) => s.transfers.filter((t) => t.items.some((i) => i.status === 'running')).length || undefined,
    section: 'monitoring',
  },
  { page: 'usage', icon: ChartPie, label: () => tr('사용량', 'Usage'), count: () => undefined, section: 'monitoring' },
  { page: 'system', icon: Settings, label: () => tr('시스템', 'System'), count: () => undefined, section: 'system' },
]

const EMPTY: SidebarState = {
  connection: { status: 'checking' },
  live: false,
  containers: [],
  images: [],
  volumes: [],
  networks: [],
  stats: [],
  activity: [],
  transfers: [],
  updates: {},
  engines: [],
  loaded: { containers: false, images: false, volumes: false, networks: false },
  errors: {},
  busy: {},
  settings: { locale: 'en', palette: 'vscode', groupLabels: [], groupByDefault: true },
}

export function App() {
  const [state, setState] = useState<SidebarState>(() => initial<SidebarState>() ?? EMPTY)
  const [view, setView] = useState<ViewState>(() => loadViewState<ViewState>({ page: 'containers', collapsed: [] }))
  const [form, setForm] = useState<FormRequest | undefined>()
  const [compose, setCompose] = useState<ComposeState>({ running: false })

  // 언어·팔레트는 그리기 전에 정한다(첫 화면부터 맞는 언어로).
  applySettings(state.settings)

  useHostMessages((message) => {
    switch (message.type) {
      case 'state':
        setState(message.state)
        break
      case 'composePlan':
        setCompose({ running: !!message.running, ...(message.plan ? { plan: message.plan } : {}), ...(message.error ? { error: message.error } : {}) })
        break
      case 'navigate':
        setView((v) => ({
          ...v,
          page: message.page,
          ...(message.page === 'activity' && (message.tab === 'events' || message.tab === 'transfers') ? { activityTab: message.tab } : {}),
          ...(message.page === 'usage' && (message.tab === 'containers' || message.tab === 'disk') ? { usageTab: message.tab } : {}),
        }))
        break
      case 'openForm':
        setForm({ kind: message.form, ...(message.image ? { image: message.image } : {}), ...(message.values ? { values: message.values } : {}) })
        if (message.form === 'run' || message.form === 'compose') setView((v) => ({ ...v, page: 'containers' }))
        if (message.form === 'pull' || message.form === 'build') setView((v) => ({ ...v, page: 'images' }))
        if (message.form === 'volume') setView((v) => ({ ...v, page: 'volumes' }))
        if (message.form === 'network') setView((v) => ({ ...v, page: 'networks' }))
        break
      default:
        break
    }
  }, true)

  useEffect(() => saveViewState(view), [view])

  // 사용량 화면이 보일 때만 확장이 통계를 읽는다.
  useEffect(() => {
    send({ type: 'stats', on: view.page === 'usage' && (view.usageTab ?? 'containers') === 'containers' })
  }, [view.page, view.usageTab])

  const go = useCallback((page: Page) => setView((v) => ({ ...v, page })), [])
  const openForm = useCallback((kind: FormKind, image?: string) => setForm({ kind, ...(image ? { image } : {}) }), [])
  const groupBy = view.groupBy ?? state.settings.groupByDefault
  const setCollapsed = useCallback((collapsed: string[]) => setView((v) => ({ ...v, collapsed })), [])

  const ready = state.connection.status === 'ready'
  const running = useMemo(() => state.containers.filter((c) => c.running).length, [state.containers])

  return (
    <div className="shell">
      <header className="top">
        {/* 제목(Haven)은 VS Code 뷰 머리에 이미 있으므로 여기서는 상태와 주요 동작만 둔다. */}
        {ready && (
          <span className="pill" title={state.live ? tr('wslc 이벤트를 실시간으로 받고 있습니다.', 'Receiving wslc events live.') : tr('이벤트 연결이 끊겨 주기적으로 다시 읽습니다.', 'Events disconnected; polling instead.')}>
            <span className={`dot ${state.live ? 'running' : 'working'}`} aria-hidden />
            {state.live ? 'Live' : tr('폴링', 'Polling')}
          </span>
        )}
        {ready && state.loaded.containers && (
          <span className="muted nowrap" title={tr('실행 중 / 전체 컨테이너', 'Running / all containers')}>
            {running}/{state.containers.length}
            <span className="wide-only"> {tr('실행 중', 'running')}</span>
          </span>
        )}
        <span className="spacer" />
        {ready && <IconButton icon={RefreshCw} label={tr('새로 고침', 'Refresh')} onClick={() => send({ type: 'command', command: 'refresh' })} />}
        {ready && (
          <button type="button" className="btn primary small" onClick={() => openForm('run')} title={tr('이미지로 새 컨테이너를 실행합니다.', 'Run a new container from an image.')}>
            <Play size={13} aria-hidden />
            {tr('실행', 'Run')}
          </button>
        )}
      </header>

      {!ready ? (
        <Setup connection={state.connection} />
      ) : (
        <>
          <nav className="nav" role="tablist" aria-label={tr('화면', 'Pages')}>
            {NAV.map((item, i) => {
              const count = item.count(state)
              const selected = view.page === item.page
              const label = item.label()
              const prev = NAV[i - 1]
              return (
                <button
                  key={item.page}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  className={`nav-item${prev && prev.section !== item.section ? ' gap' : ''}`}
                  title={count !== undefined ? `${label} (${count})` : label}
                  onClick={() => go(item.page)}
                  onKeyDown={(e) => {
                    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
                    const next = NAV[(i + (e.key === 'ArrowRight' ? 1 : NAV.length - 1)) % NAV.length]
                    if (next) {
                      go(next.page)
                      ;(e.currentTarget.parentElement?.querySelector(`[data-page="${next.page}"]`) as HTMLElement | null)?.focus()
                    }
                  }}
                  data-page={item.page}
                  tabIndex={selected ? 0 : -1}
                >
                  <item.icon size={16} aria-hidden />
                  <span className="nav-label">{label}</span>
                  {count !== undefined && count > 0 && <span className="nav-count">{count}</span>}
                </button>
              )
            })}
          </nav>
          <main className="page" role="tabpanel">
            {view.page === 'containers' && (
              <ContainersPage state={state} groupBy={groupBy} onGroupBy={(on) => setView((v) => ({ ...v, groupBy: on }))} collapsed={view.collapsed} onCollapsed={setCollapsed} />
            )}
            {view.page === 'images' && <ImagesPage state={state} onPull={() => openForm('pull')} onRun={(ref) => openForm('run', ref)} />}
            {view.page === 'volumes' && <VolumesPage state={state} onCreate={() => openForm('volume')} />}
            {view.page === 'networks' && <NetworksPage state={state} onCreate={() => openForm('network')} />}
            {view.page === 'ports' && <PortsPage state={state} />}
            {view.page === 'activity' && <ActivityPage state={state} tab={view.activityTab ?? 'events'} onTab={(activityTab) => setView((v) => ({ ...v, activityTab }))} />}
            {view.page === 'usage' && <UsagePage state={state} tab={view.usageTab ?? 'containers'} onTab={(usageTab) => setView((v) => ({ ...v, usageTab }))} />}
            {view.page === 'system' && <SystemPage state={state} />}
          </main>
        </>
      )}
      {form && ready && <FormPanel request={form} images={state.images} networks={state.networks} engines={state.engines.filter((e) => e.ready).map((e) => e.distro)} wslcVersion={state.connection.status === 'ready' ? state.connection.version : undefined} compose={compose} onClose={() => setForm(undefined)} />}
    </div>
  )
}
