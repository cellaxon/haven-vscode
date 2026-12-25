// @vitest-environment jsdom
import { act, type ComponentType } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { ComposePlanView, ContainerDetail, ContainerSummary, DiskUsage, ImageSummary, NetworkSummary, StatsSample, SystemInfo, TransferEntry, VolumeSummary, WslcSettingsView } from '../src/shared/model'
import { setLocale } from '../src/shared/i18n'
import { parseRequest, type DetailState, type HostMessage, type Request, type SidebarState } from '../src/shared/protocol'

const sent: unknown[] = []
let viewState: unknown

let SidebarApp!: ComponentType
let DetailApp!: ComponentType

beforeAll(async () => {
  const g = globalThis as Record<string, unknown>
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.acquireVsCodeApi = () => ({
    postMessage: (message: unknown) => {
      sent.push(message)
    },
    getState: () => viewState,
    setState: (next: unknown) => {
      viewState = next
    },
  })
  // jsdom에는 scrollIntoView·CSS.escape가 빠져 있을 수 있다.
  if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => undefined
  }
  if (typeof g.CSS === 'undefined') {
    g.CSS = { escape: (v: string) => v.replace(/([^\w-])/g, '\\$1') }
  }
  SidebarApp = (await import('../webview/src/sidebar/App')).App
  DetailApp = (await import('../webview/src/detail/App')).App
})

let container!: HTMLDivElement
let root!: Root

beforeEach(() => {
  sent.length = 0
  viewState = undefined
  delete (window as { __HAVEN_INITIAL__?: unknown }).__HAVEN_INITIAL__
  setLocale('en')
  document.documentElement.lang = 'en'
  delete document.body.dataset.palette
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })
  container.remove()
  // 모든 나간 메시지는 확장의 parseRequest 계약을 통과해야 한다.
  for (const msg of sent) {
    expect(parseRequest(msg), `invalid protocol message: ${JSON.stringify(msg)}`).toBeDefined()
  }
})

async function render(Component: ComponentType) {
  await act(async () => {
    root.render(<Component />)
  })
}

async function dispatchHost(message: HostMessage) {
  await act(async () => {
    window.dispatchEvent(new MessageEvent('message', { data: message }))
  })
}

async function click(el: Element | null | undefined) {
  expect(el, 'expected clickable element').toBeTruthy()
  await act(async () => {
    ;(el as HTMLElement).click()
  })
}

async function setControlValue(el: Element | null | undefined, value: string) {
  expect(el, 'expected form control').toBeTruthy()
  await act(async () => {
    const proto =
      el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : el instanceof HTMLSelectElement
          ? HTMLSelectElement.prototype
          : HTMLInputElement.prototype
    const desc = Object.getOwnPropertyDescriptor(proto, 'value')
    desc?.set?.call(el, value)
    el!.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
    el!.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

async function toggleCheckbox(el: Element | null | undefined, checked: boolean) {
  expect(el, 'expected checkbox').toBeTruthy()
  const input = el as HTMLInputElement
  if (input.checked === checked) return
  await act(async () => {
    input.click()
  })
}

function findButtonByText(text: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll('button')].find((b) => b.textContent?.includes(text))
}

function findButtonByLabel(label: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === label || b.getAttribute('title') === label)
}

function requests(): Request[] {
  return sent.map((m) => parseRequest(m)).filter((r): r is Request => r !== undefined)
}

function makeSidebarState(overrides: Partial<SidebarState> = {}): SidebarState {
  const containers: ContainerSummary[] = [
    {
      id: 'aaaa1111bbbb2222cccc3333dddd4444eeee5555ffff66667777888899990000',
      name: 'shop-web-1',
      image: 'nginx:1.27',
      command: 'nginx -g "daemon off;"',
      state: 'running',
      status: 'Up 2 hours (healthy)',
      createdAt: '2026-11-30 10:00:00',
      runningFor: '2 hours ago',
      running: true,
      paused: false,
      stopped: false,
      health: 'healthy',
      group: 'shop',
      endpoints: [
        {
          hostIp: '127.0.0.1',
          hostPort: 8080,
          hostPortEnd: 8080,
          containerPort: 80,
          containerPortEnd: 80,
          protocol: 'tcp',
          address: '127.0.0.1:8080',
          target: '80/tcp',
          url: 'http://127.0.0.1:8080',
        },
      ],
      networks: ['shop_default'],
      volumes: ['shop_data'],
    },
    {
      id: 'docker@Ubuntu-24.04::bbbb2222cccc3333dddd4444eeee5555ffff666677778888999900001111',
      name: 'worker-job',
      image: 'alpine:3.20',
      command: 'sleep 60',
      state: 'exited',
      status: 'Exited (1) 5 minutes ago',
      createdAt: '2026-11-30 09:00:00',
      runningFor: '3 hours ago',
      running: false,
      paused: false,
      stopped: true,
      exitCode: 1,
      endpoints: [],
      networks: ['docker@Ubuntu-24.04::bridge'],
      volumes: [],
      engine: 'Ubuntu-24.04',
    },
  ]
  const images: ImageSummary[] = [
    { id: 'img-nginx', repository: 'nginx', tag: '1.27', reference: 'nginx:1.27', size: '192MB', sizeBytes: 192_000_000, createdAt: '2026-11-01', createdSince: '4 weeks ago', containers: 1, dangling: false },
    { id: 'docker@Ubuntu-24.04::img-alpine', repository: 'alpine', tag: '3.20', reference: 'docker@Ubuntu-24.04::alpine:3.20', size: '8MB', sizeBytes: 8_000_000, createdAt: '2026-10-01', createdSince: '2 months ago', containers: 1, dangling: false, engine: 'Ubuntu-24.04' },
  ]
  const volumes: VolumeSummary[] = [
    { name: 'shop_data', driver: 'guest', mountpoint: '/var/lib/docker/volumes/shop_data/_data', anonymous: false, group: 'shop', usedBy: ['shop-web-1'] },
    { name: 'unused_vol', driver: 'guest', mountpoint: '/var/lib/docker/volumes/unused_vol/_data', anonymous: false, usedBy: [] },
  ]
  const networks: NetworkSummary[] = [
    { id: 'net-bridge', name: 'bridge', driver: 'bridge', internal: false, ipv6: false, builtin: true, createdAt: '2026-11-01', usedBy: [] },
    { id: 'net-shop', name: 'shop_default', driver: 'bridge', internal: false, ipv6: false, builtin: false, createdAt: '2026-11-30', group: 'shop', usedBy: ['shop-web-1'] },
    { id: 'net-idle', name: 'idle_net', driver: 'bridge', internal: true, ipv6: false, builtin: false, createdAt: '2026-11-30', usedBy: [] },
  ]
  const stats: StatsSample[] = [
    { id: containers[0]!.id, name: 'shop-web-1', cpu: 2.5, memPercent: 1.5, memUsage: '64MiB / 4GiB', memBytes: 64 * 1024 * 1024, netIO: '1kB / 2kB', blockIO: '0B / 0B', pids: '4', at: 1_700_000_000_000 },
  ]
  const transfers: TransferEntry[] = [
    {
      id: 10,
      started: 1_700_000_000_000,
      finished: 1_700_000_005_000,
      kind: 'files',
      direction: 'up',
      target: 'shop-web-1',
      containerId: containers[0]!.id,
      items: [{ from: 'C:\\temp\\a.txt', to: '/tmp/a.txt', status: 'failed', size: 128, error: 'copy failed' }],
    },
  ]
  const disk: DiskUsage = {
    session: 'wslc-cli-demo',
    vhdxPath: 'C:\\Users\\demo\\AppData\\Local\\wslc\\sessions\\wslc-cli-demo\\storage.vhdx',
    fileSize: 2_000_000_000,
    driveFree: 50_000_000_000,
    driveTotal: 500_000_000_000,
    guest: { size: 100_000_000_000, used: 1_000_000_000, available: 99_000_000_000 },
    reclaimable: 1_000_000_000,
  }
  const wslcSettings: WslcSettingsView = {
    path: 'C:\\Users\\demo\\AppData\\Local\\wslc\\settings.yaml',
    values: { memorySize: '8GB', maxStorageSize: '100GB' },
    flowStyle: false,
    changedSinceStart: false,
  }
  const system: SystemInfo = {
    extensionVersion: '0.2.1',
    program: 'C:\\Program Files\\WSL\\wslc.exe',
    wslcVersion: '3.0.5.0',
    sessionManagerVersion: '3.0.5',
    kernelVersion: '6.18.58.1-1',
    windowsVersion: '10.0.19045',
    settingsFile: wslcSettings.path,
    sessions: [{ id: 1, name: 'wslc-cli-demo', creatorPid: 1234, current: true }],
  }
  return {
    connection: { status: 'ready', version: '3.0.5.0' },
    live: true,
    containers,
    images,
    volumes,
    networks,
    stats,
    activity: [
      { time: 1_700_000_000_000, type: 'started', category: 'container', subject: 'shop-web-1', image: 'nginx:1.27' },
      { time: 1_700_000_010_000, type: 'exited', category: 'container', subject: 'worker-job', image: 'alpine:3.20', code: 1 },
    ],
    transfers,
    updates: { 'nginx:1.27': { status: 'newVersion', remote: 'sha256:abcdef0123456789' } },
    engines: [{ distro: 'Ubuntu-24.04', ready: true, message: 'Docker Engine 29.9.3' }],
    disk,
    wslcSettings,
    system,
    loaded: { containers: true, images: true, volumes: true, networks: true },
    errors: {},
    busy: {},
    settings: { locale: 'en', palette: 'vscode', groupLabels: ['com.docker.compose.project'], groupByDefault: true },
    ...overrides,
  }
}

describe('Sidebar webview UI & protocol contract', () => {
  it('renders Setup states and emits guide/refresh/settings commands', async () => {
    await render(SidebarApp)
    expect(requests()).toContainEqual({ type: 'ready' })
    expect(container.textContent).toContain('Checking wslc')

    await dispatchHost({
      type: 'state',
      state: makeSidebarState({ connection: { status: 'missing', message: 'not found', program: 'wslc' } }),
    })
    expect(container.textContent).toContain("Can't find wslc")
    await click(findButtonByText('Check again'))
    await click(findButtonByText('Setup guide'))
    await click(findButtonByText('Settings'))
    await click(findButtonByText('Show diagnostic log'))
    expect(requests()).toContainEqual({ type: 'command', command: 'refresh' })
    expect(requests()).toContainEqual({ type: 'command', command: 'setupGuide' })
    expect(requests()).toContainEqual({ type: 'command', command: 'openSettings' })
    expect(requests()).toContainEqual({ type: 'command', command: 'showLog' })

    await dispatchHost({
      type: 'state',
      state: makeSidebarState({ connection: { status: 'outdated', version: '3.0.4.0', minimum: '3.0.5' } }),
    })
    expect(container.textContent).toContain('wslc is too old')
  })

  it('applies locale & palette settings and navigates all 8 pages + keyboard arrows', async () => {
    await render(SidebarApp)
    await dispatchHost({
      type: 'state',
      state: makeSidebarState({ settings: { locale: 'ko', palette: 'haven', groupLabels: ['com.docker.compose.project'], groupByDefault: true } }),
    })
    expect(document.documentElement.lang).toBe('ko')
    expect(document.body.dataset.palette).toBe('haven')
    expect(container.textContent).toContain('실행 중')

    await dispatchHost({
      type: 'state',
      state: makeSidebarState({ settings: { locale: 'en', palette: 'vscode', groupLabels: ['com.docker.compose.project'], groupByDefault: true } }),
    })
    expect(document.documentElement.lang).toBe('en')
    expect(document.body.dataset.palette).toBe('vscode')

    // ArrowRight 키보드 탐색으로 탭 전환
    const firstTab = container.querySelector('[role="tablist"] button[data-page="containers"]')
    await act(async () => {
      firstTab?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(container.querySelector('[data-page="images"]')?.getAttribute('aria-selected')).toBe('true')

    // 모든 8개 탭 순회 확인
    for (const page of ['containers', 'images', 'volumes', 'networks', 'ports', 'activity', 'usage', 'system'] as const) {
      const btn = container.querySelector(`[data-page="${page}"]`)
      await click(btn)
      expect(btn?.getAttribute('aria-selected')).toBe('true')
    }
  })

  it('exercises Containers, Images, Volumes, Networks, Ports, Activity/Transfers, Usage/Disk, and System pages', async () => {
    await render(SidebarApp)
    const state = makeSidebarState()
    await dispatchHost({ type: 'state', state })

    // ContainersPage: 검색 필터, 행 동작, 다중 선택 일괄 동작
    const search = container.querySelector('input[type="search"]')
    await setControlValue(search, 'worker')
    expect(container.textContent).toContain('worker-job')
    expect(container.textContent).not.toContain('shop-web-1')
    await setControlValue(search, '')

    await click(findButtonByLabel('Stop'))
    expect(requests()).toContainEqual({ type: 'container', action: 'stop', id: state.containers[0]!.id })

    const cb = container.querySelector('input[type="checkbox"][aria-label*="shop-web-1"]')
    await toggleCheckbox(cb, true)
    expect(container.textContent).toContain('1 selected')
    await click(findButtonByLabel('Restart'))
    expect(requests()).toContainEqual({ type: 'containers', action: 'restart', ids: [state.containers[0]!.id] })

    // PortsPage: 로컬 URL 열기
    await click(container.querySelector('[data-page="ports"]'))
    await click(findButtonByLabel('Open in browser (http://127.0.0.1:8080)'))
    expect(requests()).toContainEqual({ type: 'openUrl', url: 'http://127.0.0.1:8080' })

    // ImagesPage: 업데이트 확인 및 이미지에서 실행 열기
    await click(container.querySelector('[data-page="images"]'))
    expect(container.textContent).toContain('update')
    await click(findButtonByLabel('Check for newer versions (asks the registries of public images)'))
    expect(requests()).toContainEqual({ type: 'command', command: 'checkUpdates' })

    // VolumesPage & NetworksPage
    await click(container.querySelector('[data-page="volumes"]'))
    await click(findButtonByLabel('Inspect (JSON)'))
    expect(requests()).toContainEqual({ type: 'volume', action: 'inspect', name: 'shop_data' })
    await click(container.querySelector('[data-page="networks"]'))
    await click(findButtonByLabel('Connect a container…'))
    expect(requests()).toContainEqual({ type: 'network', action: 'connect', name: 'bridge' })

    // ActivityPage: Events + Transfers
    await click(container.querySelector('[data-page="activity"]'))
    expect(container.textContent).toContain('shop-web-1 started')
    await click(findButtonByText('File transfers'))
    await click(findButtonByLabel('Retry what failed'))
    expect(requests()).toContainEqual({ type: 'transfer', action: 'retry', id: 10 })
    await click(findButtonByLabel('Show in Explorer'))
    expect(requests()).toContainEqual({ type: 'transfer', action: 'reveal', id: 10 })

    // UsagePage: stats on/off + DiskPanel settings submit
    await click(container.querySelector('[data-page="usage"]'))
    expect(requests()).toContainEqual({ type: 'stats', on: true })
    await click(findButtonByText('Disk & session'))
    expect(requests()).toContainEqual({ type: 'stats', on: false })
    expect(requests()).toContainEqual({ type: 'system', action: 'loadDisk' })
    await setControlValue(container.querySelector('#ws-idleTimeout'), '600')
    await click(findButtonByText('Save'))
    const settingsSubmit = requests().find((r) => r.type === 'submit' && r.form.kind === 'wslcSettings')
    expect(settingsSubmit).toBeDefined()
    if (settingsSubmit?.type === 'submit') {
      await dispatchHost({ type: 'formResult', token: settingsSubmit.token, ok: true })
    }

    // SystemPage: load, report, openSettingsFile, endSession
    await click(container.querySelector('[data-page="system"]'))
    expect(requests()).toContainEqual({ type: 'system', action: 'load' })
    await click(findButtonByText('Make a copy to send'))
    expect(requests()).toContainEqual({ type: 'system', action: 'report' })
    await click(findButtonByText('End'))
    expect(requests()).toContainEqual({ type: 'endSession', name: 'wslc-cli-demo' })
  })

  it('exercises all 6 FormPanel kinds, validation errors, browse roundtrip, and Compose sheet', async () => {
    await render(SidebarApp)
    await dispatchHost({ type: 'state', state: makeSidebarState() })

    // 1. Run form + error feedback + engine selector + submit
    await dispatchHost({ type: 'openForm', form: 'run', image: 'nginx:1.27' })
    // wslc 3.0.5는 no·always만 받는다. Docker 엔진과 wslc 3.1.0은 모두 받는다.
    const blocked = () => [...container.querySelectorAll<HTMLOptionElement>('.sheet option:disabled')].map((o) => o.value)
    expect(blocked()).toEqual(['on-failure', 'unless-stopped'])
    expect(container.textContent).toContain('need wslc 3.1.0 or later')
    await dispatchHost({ type: 'state', state: makeSidebarState({ connection: { status: 'ready', version: '3.1.0.0' } }) })
    expect(blocked()).toEqual([])
    await dispatchHost({ type: 'state', state: makeSidebarState() })
    const engineSelect = container.querySelector('.engine-pick select')
    await setControlValue(engineSelect, 'Ubuntu-24.04')
    expect(blocked()).toEqual([])
    await click(findButtonByText('Ports & volumes'))
    await click(findButtonByText('Advanced'))
    await click(container.querySelector('.sheet-actions button[type="submit"]'))

    const runSubmit = requests().find((r) => r.type === 'submit' && r.form.kind === 'run')
    expect(runSubmit).toMatchObject({ type: 'submit', form: { kind: 'run', engine: 'Ubuntu-24.04', image: 'nginx:1.27' } })
    if (runSubmit?.type === 'submit') {
      await dispatchHost({ type: 'formResult', token: runSubmit.token, ok: false, field: 'ports', message: 'bad port' })
      expect(container.querySelector('[role="alert"]')?.textContent).toContain('bad port')
      await click(container.querySelector('.sheet-actions button[type="submit"]'))
      const runSubmit2 = requests().filter((r) => r.type === 'submit' && r.form.kind === 'run').at(-1)
      expect(runSubmit2).toBeDefined()
      if (runSubmit2?.type === 'submit') {
        await dispatchHost({ type: 'formResult', token: runSubmit2.token, ok: true })
      }
      expect(container.querySelector('[role="dialog"]')).toBeNull()
    }

    // 2. Build form + browse roundtrip
    await dispatchHost({ type: 'openForm', form: 'build', values: { tag: 'app:dev' } })
    await click(findButtonByLabel('Browse…'))
    const browseReq = requests().find((r) => r.type === 'browse')
    expect(browseReq).toMatchObject({ type: 'browse', purpose: 'buildContext' })
    if (browseReq?.type === 'browse') {
      await dispatchHost({ type: 'browsed', token: browseReq.token, path: 'C:\\Projects\\app' })
    }
    await click(container.querySelector('.sheet-actions button[type="submit"]'))
    expect(requests().some((r) => r.type === 'submit' && r.form.kind === 'build' && r.form.context === 'C:\\Projects\\app')).toBe(true)
    await click(findButtonByText('Cancel'))

    // 3. Pull, Volume (vhd), Network forms
    await dispatchHost({ type: 'openForm', form: 'pull' })
    await setControlValue(container.querySelector('.sheet input'), 'alpine:3.20')
    await click(container.querySelector('.sheet-actions button[type="submit"]'))
    expect(requests().some((r) => r.type === 'submit' && r.form.kind === 'pull' && r.form.reference === 'alpine:3.20')).toBe(true)
    await click(findButtonByText('Cancel'))

    await dispatchHost({ type: 'openForm', form: 'volume' })
    await setControlValue(container.querySelector('.sheet select:not(.engine-pick select)'), 'vhd')
    expect(container.textContent).toContain('Size')
    await click(findButtonByText('Cancel'))

    await dispatchHost({ type: 'openForm', form: 'network' })
    await setControlValue(container.querySelector('.sheet input'), 'app-net')
    await click(container.querySelector('.sheet-actions button[type="submit"]'))
    expect(requests().some((r) => r.type === 'submit' && r.form.kind === 'network' && r.form.name === 'app-net')).toBe(true)
    await click(findButtonByText('Cancel'))

    // 4. Compose sheet: composePlan -> profile toggle (replan) -> Bring up (up)
    await dispatchHost({ type: 'openForm', form: 'compose' })
    const plan: ComposePlanView = {
      project: 'shop',
      file: 'C:\\Projects\\shop\\compose.yaml',
      services: [
        { service: 'db', image: 'postgres:16-alpine', container: 'shop-db-1', ports: ['5432:5432'], binds: ['C:\\Projects\\shop\\data:/var/lib/postgresql/data'], dockerBinds: ['/srv/data'], notes: [], build: true, profiles: [], dependsOn: [] },
      ],
      networks: [{ name: 'shop_default', external: false }],
      volumes: [{ name: 'shop_data', external: false }],
      warnings: ['Ignored unsupported key: deploy'],
      docker: { warnings: ['Applied: read_only', 'Applied: secrets'], widening: ['Service db: privileged: true'] },
      profiles: { dev: ['tools'] },
      activeProfiles: [],
    }
    await dispatchHost({ type: 'composePlan', plan, running: false })
    expect(container.textContent).toContain('Before you start (1)')
    await toggleCheckbox(container.querySelector('.chip-check input[type="checkbox"]'), true)
    expect(requests()).toContainEqual({ type: 'compose', action: 'replan', profiles: ['dev'], rebuild: false, engine: '' })
    await click(findButtonByText('Bring up'))
    expect(requests()).toContainEqual({ type: 'compose', action: 'up', profiles: [], rebuild: false, engine: '' })
    expect(container.querySelector('.compose-widening')).toBeNull()
    expect(container.textContent).not.toContain('Applied: read_only')
  })

  it('shows what Docker Compose applies, not what wslc ignores, when an engine is chosen', async () => {
    const plan: ComposePlanView = {
      project: 'shop',
      file: 'C:\\Projects\\shop\\compose.yaml',
      services: [{ service: 'db', image: 'x', container: 'shop-db-1', ports: [], binds: ['C:\\Users\\me\\keys'], dockerBinds: ['~/keys'], notes: [], build: false, profiles: [], dependsOn: [] }],
      networks: [],
      volumes: [],
      warnings: ['Ignored: read_only'],
      docker: { warnings: ['Applied: read_only'], widening: ['Service db: privileged: true', 'include: extra.yaml'] },
      profiles: {},
      activeProfiles: [],
    }
    const { ComposeSheet } = await import('../webview/src/sidebar/ComposeSheet')
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => root.render(<ComposeSheet engine="Ubuntu-24.04" compose={{ plan, running: false }} onClose={() => undefined} />))
      const alert = host.querySelector('.compose-widening[role="alert"]')
      expect(alert?.textContent).toContain('privileged: true')
      expect(alert?.textContent).toContain('include: extra.yaml')
      expect(host.textContent).toContain('Applied: read_only')
      expect(host.textContent).not.toContain('Ignored: read_only')
      expect(host.querySelector('.bind')?.textContent).toContain('~/keys')
      // 눈에 띄게: 서비스 목록보다 앞에 나온다.
      expect(alert!.compareDocumentPosition(host.querySelector('.compose-services')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      await act(async () => root.render(<ComposeSheet engine="" compose={{ plan, running: false }} onClose={() => undefined} />))
      expect(host.querySelector('.compose-widening')).toBeNull()
      expect(host.textContent).toContain('Ignored: read_only')
    } finally {
      await act(async () => root.unmount())
      host.remove()
    }
  })
})

describe('Detail webview UI & protocol contract', () => {
  function makeDetailState(): DetailState {
    const summary: ContainerSummary = makeSidebarState().containers[0]!
    const detail: ContainerDetail = {
      id: summary.id,
      name: summary.name,
      image: summary.image,
      created: '2026-11-30T01:00:00Z',
      state: 'running',
      running: true,
      paused: false,
      exitCode: 0,
      startedAt: '2026-11-30T01:00:01Z',
      finishedAt: '0001-01-01T00:00:00Z',
      command: '-g "daemon off;"',
      entrypoint: 'nginx',
      workingDir: '/',
      user: '',
      env: ['SECRET=***', 'PATH=/usr/bin'],
      labels: { 'com.docker.compose.project': 'shop' },
      endpoints: summary.endpoints,
      mounts: [{ kind: 'volume', source: 'shop_data', destination: '/data', readOnly: false }],
      networks: [{ name: 'shop_default', ipAddress: '172.19.0.2', gateway: '172.19.0.1', macAddress: '02:42:ac:13:00:02' }],
      restartPolicy: 'no',
      memoryLimit: 256 * 1024 * 1024,
      cpus: 0.5,
    }
    return {
      id: summary.id,
      name: summary.name,
      summary,
      detail,
      settings: { locale: 'en', palette: 'vscode', groupLabels: ['com.docker.compose.project'], groupByDefault: true },
    }
  }

  it('exercises Info, Logs, Usage, and Files (with clash dialog & openFile)', async () => {
    const state = makeDetailState()
    ;(window as { __HAVEN_INITIAL__?: unknown }).__HAVEN_INITIAL__ = { state, tab: 'info' }
    await render(DetailApp)

    expect(requests()).toContainEqual({ type: 'ready' })
    expect(requests()).toContainEqual({ type: 'tab', tab: 'info' })
    expect(container.textContent).toContain('shop-web-1')
    await click(findButtonByText('Environment'))
    expect(container.textContent).toContain('SECRET=***')

    // Header actions
    await click(findButtonByText('Terminal'))
    expect(requests()).toContainEqual({ type: 'container', action: 'terminal', id: state.id })

    // LogsTab
    await click(container.querySelector('#tab-logs'))
    expect(requests()).toContainEqual({ type: 'tab', tab: 'logs' })
    expect(requests()).toContainEqual({ type: 'logs', follow: true, tail: 0 })
    await dispatchHost({
      type: 'logs',
      reset: true,
      defaultTail: 500,
      lines: [
        { stderr: false, timestamp: '2026-11-30T01:00:05Z', text: 'ready to serve' },
        { stderr: true, timestamp: '2026-11-30T01:00:06Z', text: 'warn: cache miss' },
      ],
    })
    expect(container.textContent).toContain('Default (500)')
    expect(container.textContent).toContain('ready to serve')
    expect(container.textContent).toContain('2 lines')
    await setControlValue(container.querySelector('#panel-logs select'), '100')
    expect(requests()).toContainEqual({ type: 'logs', follow: true, tail: 100 })
    await setControlValue(container.querySelector('#panel-logs input[type="search"]'), 'cache')
    expect(container.textContent).toContain('1 lines')
    await click(findButtonByLabel('Save to file…'))
    expect(requests().some((r) => r.type === 'saveLogs' && r.text.includes('warn: cache miss'))).toBe(true)

    // UsageTab
    await click(container.querySelector('#tab-usage'))
    await dispatchHost({
      type: 'usage',
      sample: { id: state.id, name: state.name, cpu: 12.4, memPercent: 25.0, memUsage: '64MiB / 256MiB', memBytes: 64 * 1024 * 1024, netIO: '1MB / 2MB', blockIO: '0B / 0B', pids: '7', at: Date.now() },
      cpu: [4, 8, 12.4],
      mem: [32 * 1024 * 1024, 64 * 1024 * 1024],
    })
    expect(container.textContent).toContain('12.4%')
    expect(container.querySelectorAll('svg.sparkline').length).toBe(2)

    // FilesTab: dual panes, openFile, copyFiles, ClashDialog -> resolveClash
    await click(container.querySelector('#tab-files'))
    const listDirReq = requests().find((r) => r.type === 'listDir')
    const listLocalReq = requests().find((r) => r.type === 'listLocal')
    expect(listDirReq).toBeDefined()
    expect(listLocalReq).toBeDefined()
    await dispatchHost({
      type: 'localFiles',
      seq: listLocalReq?.type === 'listLocal' ? listLocalReq.seq : 1,
      path: 'C:\\Work',
      crumbs: [{ label: 'This PC', path: '' }, { label: 'C:\\', path: 'C:\\' }, { label: 'Work', path: 'C:\\Work' }],
      parent: 'C:\\',
      entries: [{ name: 'local.txt', kind: 'file', isDir: false, size: 42, modified: 1_700_000_000_000, mode: '' }],
    })
    await dispatchHost({
      type: 'files',
      seq: listDirReq?.type === 'listDir' ? listDirReq.seq : 1,
      path: '/',
      crumbs: [{ label: '/', path: '/' }],
      entries: [
        { name: 'etc', kind: 'dir', isDir: true, size: 0, modified: 1_700_000_000_000, mode: 'drwxr-xr-x' },
        { name: 'hello.txt', kind: 'file', isDir: false, size: 15, modified: 1_700_000_000_000, mode: '-rw-r--r--' },
      ],
    })

    // 컨테이너 파일 더블 클릭 -> openFile
    const remoteFile = container.querySelector('[data-name="hello.txt"]')
    await act(async () => {
      remoteFile?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    expect(requests()).toContainEqual({ type: 'openFile', path: '/hello.txt' })

    // 로컬 파일 선택 후 컨테이너로 복사 -> ClashDialog -> resolveClash
    await click(container.querySelector('[data-name="local.txt"]'))
    await click(findButtonByLabel('Copy 1 selected to the container'))
    const copyReq = requests().find((r) => r.type === 'copyFiles')
    expect(copyReq).toMatchObject({ type: 'copyFiles', direction: 'up', toDir: '/' })
    if (copyReq?.type === 'copyFiles') {
      await dispatchHost({
        type: 'clashes',
        token: copyReq.token,
        direction: 'up',
        total: 1,
        rows: [
          {
            name: 'local.txt',
            kind: 'overwrite',
            source: { isDir: false, size: 42, modified: 1_700_000_000_000 },
            target: { isDir: false, size: 10, modified: 1_699_000_000_000 },
          },
        ],
      })
      expect(container.textContent).toContain('1 names already exist')
      await click(findButtonByText('Copy 1'))
      expect(requests()).toContainEqual({ type: 'resolveClash', token: copyReq.token, skip: [] })
      await dispatchHost({ type: 'copyDone', token: copyReq.token })
    }
  })
})
