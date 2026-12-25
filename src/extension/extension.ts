import * as vscode from 'vscode'
import { fill, setLocale, tr } from '../shared/i18n'
import type { ActivityEntry, ComposePlanView, Connection, Page } from '../shared/model'
import { PAGES } from '../shared/model'
import { HOST_COMMANDS, type HostCommand } from '../shared/protocol'
import { Actions } from './actions'
import { effectiveLocale, readConfig, SECTION, type Config } from './config'
import { Store, type Alert } from './store'
import { TransferLog } from './transfers'
import { ComposeRunner } from './compose-runner'
import { DetailPanels } from './views/detail'
import { SIDEBAR_VIEW_ID, SidebarProvider } from './views/sidebar'
import { Wslc, type Backend } from './wslc/backend'
import { DEMO_LOCAL, DemoBackend } from './demo'
import { demoActivity, demoTransfers, runScene } from './demo-scenes'
import { locateWslc, Runner } from './wslc/runner'
import { describeStatus, DockerCli, isDistroName, isEngineKey as isObjectId, listDistros, MultiBackend } from './engines'
import type { EngineState } from '../shared/protocol'

const ACTIVITY_KEY = 'haven.activity'
/** 파일 전송 기록. 경로에 사용자 이름이 들어가므로 동기화 키로 등록하지 않는다(이 PC에만 남는다). */
const TRANSFERS_KEY = 'haven.transfers'

/** 안내서·홈페이지 화면을 찍을 때(HAVEN_DEMO=1) 꾸민 데이터를 쓴다. 실제 wslc는 부르지 않는다. */
const DEMO = process.env.HAVEN_DEMO === '1'

function createBackend(config: Config, output: vscode.LogOutputChannel): Backend {
  if (DEMO) return new DemoBackend()
  const program = locateWslc(config.wslcPath)
  // 세션 이름은 사용자 설정이다. 옵션처럼 보이거나 줄바꿈이 있으면 쓰지 않는다.
  const session = config.session && !config.session.startsWith('-') && !/[\r\n]/.test(config.session) ? config.session : ''
  const prefix = session ? ['--session', session] : []
  return new Wslc(new Runner(program, prefix, (line) => output.debug(line)))
}

function loadActivity(context: vscode.ExtensionContext): ActivityEntry[] {
  const saved = context.globalState.get<unknown>(ACTIVITY_KEY)
  return Array.isArray(saved)
    ? saved.filter((e): e is ActivityEntry => !!e && typeof e === 'object' && typeof (e as ActivityEntry).time === 'number' && typeof (e as ActivityEntry).type === 'string')
    : []
}

/** 다른 확장·통합 시험이 상태를 볼 수 있는 읽기 전용 API. */
export interface HavenApi {
  connection(): Connection
  /** 컨테이너 목록을 한 번이라도 읽었는가("0개"와 "아직 모름"을 가른다) */
  containersLoaded(): boolean
  containerCount(): number
  containerIds(): string[]
  sidebarReady(): boolean
  openDetailCount(): number
  readyDetailCount(): number
}

export function activate(context: vscode.ExtensionContext): HavenApi {
  let config = readConfig()
  setLocale(effectiveLocale(config))
  const output = vscode.window.createOutputChannel('Haven', { log: true })
  // wslc와 켠 WSL 배포판 Docker 엔진을 한 백엔드로 묶는다(Haven Desktop engine.rs Multi).
  const backend = new MultiBackend(createBackend(config, output))
  let engineStates: EngineState[] = []
  const store = new Store(backend, {
    groupKeys: config.groupLabels,
    refreshMs: config.refreshSeconds * 1000,
    activity: DEMO ? demoActivity() : loadActivity(context),
    ...(DEMO ? { disk: { fileSize: async () => 7_812_448_256, driveSpace: async () => ({ free: 186_312_441_856, total: 511_101_046_784 }) } } : {}),
  })

  const transfers = new TransferLog(
    DEMO
      ? { load: () => demoTransfers(), save: () => undefined }
      : { load: () => context.globalState.get<unknown>(TRANSFERS_KEY), save: (entries) => void context.globalState.update(TRANSFERS_KEY, entries) },
  )
  let actions!: Actions
  const sidebar = new SidebarProvider(context.extensionUri, store, transfers, () => actions, () => engineStates)
  const details = new DetailPanels({
    extensionUri: context.extensionUri,
    store,
    backend: () => backend,
    actions: () => actions,
    output,
    ...(DEMO
      ? {
          localFs: {
            home: 'C:\\Projects\\shop',
            list: async (dir: string) =>
              (DEMO_LOCAL[dir] ?? []).map(([name, isDir, size]) => ({ name, kind: isDir ? ('dir' as const) : ('file' as const), isDir, size, modified: Date.UTC(2026, 10, 26, 7, 13), mode: '' })),
          },
        }
      : {}),
  })
  actions = new Actions({
    store,
    backend: () => backend,
    config: () => config,
    output,
    logDir: context.logUri,
    transfers,
    ui: {
      openDetails: (id, tab) => details.open(id, tab),
      openForm: (form, image, values) => sidebar.openForm(form, image, values),
      navigate: (page) => sidebar.navigate(page),
    },
  })

  context.subscriptions.push(
    output,
    store,
    sidebar,
    details,
    vscode.window.registerWebviewViewProvider(SIDEBAR_VIEW_ID, sidebar, { webviewOptions: { retainContextWhenHidden: true } }),
  )

  // ── 활동 기록 저장(모아서) ─────────────────────────────────────────
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  const saveActivity = () => {
    saveTimer = undefined
    void context.globalState.update(ACTIVITY_KEY, store.activity)
  }
  const unsubActivity = store.onActivity((entry) => {
    if (!entry) {
      // 지우기는 바로 저장한다(다시 열었을 때 되살아나지 않게).
      if (saveTimer) clearTimeout(saveTimer)
      saveActivity()
      return
    }
    if (!saveTimer) saveTimer = setTimeout(saveActivity, 2_000)
  })
  context.subscriptions.push({
    dispose: () => {
      unsubActivity()
      if (saveTimer) {
        clearTimeout(saveTimer)
        saveActivity()
      }
    },
  })

  // ── 경고 알림 ───────────────────────────────────────────────────────
  const unsubAlert = store.onAlert((alert: Alert) => {
    if (alert.kind === 'unhealthy' && !config.notifyUnhealthy) return
    if (alert.kind === 'exited' && !config.notifyUnexpectedExit) return
    const name = alert.container.name
    const message =
      alert.kind === 'unhealthy'
        ? fill(tr('{name}이(가) 비정상(unhealthy) 상태가 되었습니다.', '{name} turned unhealthy.'), { name })
        : fill(tr('{name}이(가) 예기치 않게 종료되었습니다(종료 코드 {code}).', '{name} stopped unexpectedly (exit code {code}).'), {
            name,
            code: alert.code ?? '?',
          })
    const logs = tr('로그 보기', 'Show logs')
    const detail = tr('상세', 'Details')
    void vscode.window.showWarningMessage(message, logs, detail).then((choice) => {
      if (choice === logs) details.open(alert.container.id, 'logs')
      if (choice === detail) details.open(alert.container.id, 'info')
    })
  })
  context.subscriptions.push({ dispose: unsubAlert })

  // ── 상태 표시줄(Haven Desktop 트레이 아이콘의 실행 개수) ─────────────
  const status = vscode.window.createStatusBarItem('haven.status', vscode.StatusBarAlignment.Left, 10)
  status.name = 'Haven'
  status.command = `${SIDEBAR_VIEW_ID}.focus`
  const updateStatus = () => {
    if (!vscode.workspace.getConfiguration(SECTION).get<boolean>('statusBar', true)) {
      status.hide()
      return
    }
    if (store.connection.status !== 'ready') {
      status.text = '$(package) Haven'
      status.tooltip = tr('Haven: wslc에 연결되지 않았습니다', 'Haven: not connected to wslc')
    } else {
      const running = store.containers.filter((c) => c.running).length
      const unhealthy = store.containers.filter((c) => c.health === 'unhealthy').length
      status.text = `$(package) ${running}/${store.containers.length}${unhealthy > 0 ? ` $(warning) ${unhealthy}` : ''}`
      status.tooltip = fill(tr('Haven: 컨테이너 {running}개 실행 중 (전체 {total}개)', 'Haven: {running} of {total} containers running'), {
        running,
        total: store.containers.length,
      })
    }
    status.show()
  }
  const unsubStatus = store.onDidChange(updateStatus)
  context.subscriptions.push(status, { dispose: unsubStatus })
  updateStatus()

  // ── 명령 ────────────────────────────────────────────────────────────
  const register = (id: string, run: (...args: unknown[]) => unknown) => context.subscriptions.push(vscode.commands.registerCommand(id, run))
  for (const command of HOST_COMMANDS) {
    // 이 둘은 인자를 받거나 확장 쪽 상태를 쓰므로 아래에서 따로 등록한다.
    if (command === 'buildImage' || command === 'manageEngines' || command === 'composeUp') continue
    register(`haven.${command}`, () => actions.command(command as HostCommand))
  }
  register('haven.buildImage', (uri) => actions.build(uri instanceof vscode.Uri ? uri : undefined))
  // Compose: 탐색기에서 파일을 우클릭했으면 그 파일, 아니면 고르게 한다. 미리 보기는 사이드바에 뜬다.
  const demoRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
  const compose = new ComposeRunner({
    store,
    backend: () => backend,
    output,
    post: (plan, error, running) => sidebar.postCompose(plan, error, running),
    // 데모 화면에는 실제 작업 폴더(사용자 이름이 든 경로) 대신 꾸민 경로를 보인다.
    ...(DEMO && demoRoot ? { mapView: (view: ComposePlanView) => JSON.parse(JSON.stringify(view).split(JSON.stringify(demoRoot).slice(1, -1)).join(JSON.stringify('C:\\Projects\\shop').slice(1, -1))) as ComposePlanView } : {}),
  })
  sidebar.setCompose(compose)
  register('haven.composeUp', async (uri) => {
    if (await compose.open(uri instanceof vscode.Uri ? uri : undefined)) await sidebar.openForm('compose')
  })
  for (const page of PAGES) {
    register(`haven.show.${page}`, () => sidebar.navigate(page as Page))
  }

  const pickContainer = async (title: string, filter: (running: boolean) => boolean): Promise<string | undefined> => {
    const items = store.containers
      .filter((c) => filter(c.running))
      .map((c) => ({ label: c.name, description: c.image, detail: c.status, id: c.id }))
    if (items.length === 0) {
      void vscode.window.showInformationMessage(tr('고를 컨테이너가 없습니다.', 'There are no containers to choose from.'))
      return undefined
    }
    return (await vscode.window.showQuickPick(items, { title, matchOnDescription: true }))?.id
  }
  // 명령 팔레트에서 부를 때는 컨테이너를 고르게 하고, 다른 확장이 ID를 넘기면 그대로 쓴다.
  const withContainer = (title: string, running: boolean, run: (id: string) => unknown) => async (arg?: unknown) => {
    const id = typeof arg === 'string' && isObjectId(arg) ? arg : await pickContainer(title, (r) => !running || r)
    if (id) await run(id)
  }
  register('haven.openContainer', withContainer(tr('상세를 볼 컨테이너', 'Container to show'), false, (id) => details.open(id, 'info')))
  register('haven.showContainerLogs', withContainer(tr('로그를 볼 컨테이너', 'Container to show logs for'), false, (id) => details.open(id, 'logs')))
  register('haven.openTerminal', withContainer(tr('셸을 열 컨테이너', 'Container to open a shell in'), true, (id) => actions.container('terminal', id)))
  register('haven.browseFiles', withContainer(tr('파일을 볼 컨테이너', 'Container to browse'), true, (id) => details.open(id, 'files')))

  // ── 설정 변경 ───────────────────────────────────────────────────────
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration(SECTION)) return
      const previous = config
      config = readConfig()
      setLocale(effectiveLocale(config))
      if (previous.wslcPath !== config.wslcPath || previous.session !== config.session) {
        const fresh = new MultiBackend(createBackend(config, output))
        fresh.setDockers(backend.dockerList)
        backend.replaceWslc(fresh.wslc)
        void store.replaceBackend(backend)
      }
      if (previous.groupLabels.join('\n') !== config.groupLabels.join('\n')) store.setGroupKeys(config.groupLabels)
      if (previous.dockerEngines.join('\n') !== config.dockerEngines.join('\n')) void applyEngines(true)
      store.setRefreshInterval(config.refreshSeconds * 1000)
      sidebar.refreshSettings()
      details.refreshSettings()
      updateStatus()
    }),
  )

  /**
   * 설정의 Docker 엔진을 확인해 쓸 수 있는 것만 묶는다. 배포판이 멈춰 있으면 켜므로(수 초) wslc 화면을 먼저
   * 띄우고 뒤에서 한다. 엔진 묶음이 바뀌면 목록과 이벤트 구독을 처음부터 다시 한다.
   */
  let engineRun = 0
  const applyEngines = async (restart: boolean) => {
    const run = ++engineRun
    const wanted = [...new Set(config.dockerEngines.filter(isDistroName))]
    engineStates = wanted.map((distro) => ({ distro, ready: false, message: tr('확인하는 중…', 'Checking…') }))
    sidebar.refreshSettings()
    const results = await Promise.all(
      wanted.map(async (distro) => {
        const cli = new DockerCli(distro, (line) => output.debug(line))
        return { cli, status: await cli.probe() }
      }),
    )
    if (run !== engineRun) return
    for (const r of results) output.info(`Docker engine ${r.cli.distro}: ${describeStatus(r.status)}`)
    engineStates = results.map((r) => ({ distro: r.cli.distro, ready: r.status.status === 'ready', message: describeStatus(r.status) }))
    const before = backend.distros.join('\n')
    backend.setDockers(results.filter((r) => r.status.status === 'ready').map((r) => r.cli))
    sidebar.refreshSettings()
    if (restart || before !== backend.distros.join('\n')) await store.start()
  }

  register('haven.manageEngines', async () => {
    let distros: string[]
    try {
      distros = await listDistros((line) => output.debug(line))
    } catch (error) {
      void vscode.window.showErrorMessage(`${tr('WSL 배포판 목록', 'WSL distributions')}: ${(error as Error).message}`)
      return
    }
    if (distros.length === 0) {
      void vscode.window.showInformationMessage(tr('설치된 WSL 배포판이 없습니다.', 'No WSL distributions are installed.'))
      return
    }
    const picked = await vscode.window.showQuickPick(
      distros.map((d) => ({ label: d, picked: config.dockerEngines.includes(d), description: engineStates.find((e) => e.distro === d)?.message ?? '' })),
      {
        canPickMany: true,
        title: tr('Docker Engine을 함께 볼 WSL 배포판', 'WSL distributions whose Docker Engine to show'),
        placeHolder: tr('Docker Engine(docker-ce)을 설치한 배포판을 고르세요. 고른 배포판은 확인할 때 켜집니다.', 'Pick distributions with Docker Engine (docker-ce) installed. Picked ones are started when checked.'),
      },
    )
    if (!picked) return
    await vscode.workspace.getConfiguration(SECTION).update('dockerEngines', picked.map((p) => p.label), vscode.ConfigurationTarget.Global)
  })

  output.info(`Haven ${String(context.extension.packageJSON.version)} — wslc: ${backend.program}`)
  void store.start().then(async () => {
    if (DEMO) {
      // 데모 장면은 목록을 읽은 뒤 차린다.
      const scene = process.env.HAVEN_DEMO_SCENE
      if (scene) await runScene(scene, { store, compose, navigate: (page, tab) => sidebar.navigate(page, tab), openForm: (form, image) => sidebar.openForm(form, image), openDetails: (id, tab) => details.open(id, tab) })
      return
    }
    if (config.dockerEngines.length > 0) await applyEngines(false)
  })
  return {
    connection: () => store.connection,
    containersLoaded: () => store.loaded.containers,
    containerCount: () => store.containers.length,
    containerIds: () => store.containers.map((c) => c.id),
    sidebarReady: () => sidebar.isReady,
    openDetailCount: () => details.count,
    readyDetailCount: () => details.readyCount,
  }
}

export function deactivate(): void {
  // 정리는 context.subscriptions가 한다.
}
