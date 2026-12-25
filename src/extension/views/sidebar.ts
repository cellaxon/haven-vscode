// Activity Bar의 Haven 사이드바(React webview). 상태는 store 하나에서 오고, 바뀌면 통째로 보낸다
// (목록이 작아 차이만 보내는 복잡함보다 단순함이 낫다). 보이지 않을 때는 보내지 않는다.

import * as vscode from 'vscode'
import type { ComposePlanView, Page, SystemInfo } from '../../shared/model'
import { parseRequest, type EngineState, type FormKind, type HostMessage, type SidebarState } from '../../shared/protocol'
import type { Actions } from '../actions'
import type { ComposeRunner } from '../compose-runner'
import { readConfig, webviewSettings } from '../config'
import type { Store } from '../store'
import type { TransferLog } from '../transfers'
import { defaultSessionName } from '../wslc/validate'
import { renderHtml, webviewOptions } from './html'

export const SIDEBAR_VIEW_ID = 'haven.sidebar'
const STATE_THROTTLE_MS = 100

/** 지금 쓰는 세션: 설정의 세션, 없으면 이 사용자의 기본 세션. */
export function currentSession(): string | undefined {
  return readConfig().session || defaultSessionName()
}

function systemInfo(store: Store): SystemInfo | undefined {
  const info = store.info
  if (!info) return undefined
  const current = currentSession()
  return {
    extensionVersion: String(vscode.extensions.getExtension('cellaxon.haven-vscode')?.packageJSON.version ?? ''),
    program: store.program,
    wslcVersion: info.version,
    sessionManagerVersion: info.sessionManagerVersion,
    kernelVersion: info.kernelVersion,
    windowsVersion: info.windowsVersion,
    settingsFile: info.settingsFile,
    sessions: info.sessions.map((s) => ({ ...s, current: s.name === current })),
  }
}

export function sidebarState(store: Store, transfers: TransferLog, engines: EngineState[] = []): SidebarState {
  const system = systemInfo(store)
  return {
    ...(system ? { system } : {}),
    ...(store.infoError ? { systemError: store.infoError } : {}),
    connection: store.connection,
    live: store.live,
    containers: store.containers,
    images: store.images,
    volumes: store.volumes,
    networks: store.networks,
    stats: [...store.stats.values()],
    // 최근 것 먼저. 화면에는 200개까지만 보낸다(전체는 확장에 남는다).
    activity: store.activity.slice(-200).reverse(),
    transfers: transfers.entries.slice(-200).reverse(),
    updates: Object.fromEntries(store.updates),
    engines,
    ...(store.disk ? { disk: store.disk } : {}),
    ...(store.wslcSettings ? { wslcSettings: store.wslcSettings } : {}),
    ...(store.diskError ? { diskError: store.diskError } : {}),
    loaded: { ...store.loaded },
    errors: { ...store.errors },
    busy: Object.fromEntries(store.busy),
    settings: webviewSettings(readConfig()),
  }
}

export class SidebarProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private view: vscode.WebviewView | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private wantsStats = false
  private pending: HostMessage[] = []
  private ready = false
  private readonly disposables: vscode.Disposable[] = []
  private readonly extensionUri: vscode.Uri
  private readonly store: Store
  private readonly transfers: TransferLog
  private readonly engines: () => EngineState[]
  private compose: ComposeRunner | undefined
  private readonly actions: () => Actions

  constructor(extensionUri: vscode.Uri, store: Store, transfers: TransferLog, actions: () => Actions, engines: () => EngineState[] = () => []) {
    this.engines = engines
    this.extensionUri = extensionUri
    this.store = store
    this.transfers = transfers
    this.disposables.push({ dispose: transfers.onDidChange(() => this.schedule()) })
    this.actions = actions
    this.disposables.push({ dispose: store.onDidChange(() => this.schedule()) })
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view
    this.ready = false
    view.webview.options = webviewOptions(this.extensionUri)
    view.webview.html = renderHtml(view.webview, this.extensionUri, 'sidebar', 'Haven', sidebarState(this.store, this.transfers, this.engines()))
    const subs = [
      view.webview.onDidReceiveMessage((raw) => void this.receive(raw)),
      view.onDidChangeVisibility(() => {
        this.updateStatsDemand()
        if (view.visible) this.schedule()
      }),
    ]
    view.onDidDispose(() => {
      for (const s of subs) s.dispose()
      this.view = undefined
      this.ready = false
      this.updateStatsDemand()
    })
  }

  private updateStatsDemand(): void {
    this.store.demandStats('sidebar', this.wantsStats && !!this.view?.visible)
  }

  private schedule(): void {
    if (!this.view?.visible || !this.ready || this.timer) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.post({ type: 'state', state: sidebarState(this.store, this.transfers, this.engines()) })
    }, STATE_THROTTLE_MS)
  }

  setCompose(runner: ComposeRunner): void {
    this.compose = runner
  }

  postCompose(plan: ComposePlanView | undefined, error?: string, running?: boolean): void {
    this.post({ type: 'composePlan', ...(plan ? { plan } : {}), ...(error ? { error } : {}), ...(running ? { running } : {}) })
  }

  get isReady(): boolean {
    return this.ready
  }

  /** 설정이 바뀌면(언어·팔레트·묶음 라벨) 화면을 다시 그린다. */
  refreshSettings(): void {
    this.schedule()
  }

  private post(message: HostMessage): void {
    if (!this.view || !this.ready) {
      this.pending.push(message)
      return
    }
    void this.view.webview.postMessage(message)
  }

  /** 사이드바를 보이고(닫혀 있으면 연다) 화면을 바꾼다. */
  async navigate(page: Page, tab?: string): Promise<void> {
    await vscode.commands.executeCommand(`${SIDEBAR_VIEW_ID}.focus`)
    this.post({ type: 'navigate', page, ...(tab ? { tab } : {}) })
  }

  async openForm(form: FormKind, image?: string, values?: Record<string, string>): Promise<void> {
    await vscode.commands.executeCommand(`${SIDEBAR_VIEW_ID}.focus`)
    this.post({ type: 'openForm', form, ...(image ? { image } : {}), ...(values ? { values } : {}) })
  }

  private async receive(raw: unknown): Promise<void> {
    const request = parseRequest(raw)
    if (!request) return
    const actions = this.actions()
    switch (request.type) {
      case 'ready':
        this.ready = true
        void this.view?.webview.postMessage({ type: 'state', state: sidebarState(this.store, this.transfers, this.engines()) } satisfies HostMessage)
        for (const m of this.pending.splice(0)) void this.view?.webview.postMessage(m)
        return
      case 'container':
        return actions.container(request.action, request.id)
      case 'containers':
        return actions.containers(request.action, request.ids)
      case 'image':
        return actions.image(request.action, request.ref)
      case 'volume':
        return actions.volume(request.action, request.name)
      case 'network':
        return actions.network(request.action, request.name)
      case 'command':
        return actions.command(request.command)
      case 'openUrl':
        await vscode.env.openExternal(vscode.Uri.parse(request.url))
        return
      case 'copy':
        await vscode.env.clipboard.writeText(request.text)
        return
      case 'stats':
        this.wantsStats = request.on
        this.updateStatsDemand()
        return
      case 'system':
        if (request.action === 'load') return this.store.loadInfo()
        if (request.action === 'loadDisk') return this.store.loadDisk(currentSession())
        if (request.action === 'report') return actions.diagnosticReport()
        return actions.openSettingsFile()
      case 'transfer':
        return request.action === 'retry' ? actions.retryTransfer(request.id) : actions.revealTransfer(request.id)
      case 'compose': {
        const compose = this.compose
        if (!compose) return
        if (request.action === 'pick') {
          if (await compose.open()) await this.openForm('compose')
          return
        }
        if (request.action === 'replan') {
          compose.plan(request.profiles)
          return
        }
        return compose.up(request.profiles, request.rebuild, request.engine)
      }
      case 'composeDown':
        return this.compose?.down(request.group)
      case 'endSession':
        return actions.endSession(request.name)
      case 'browse': {
        const path = await actions.browse(request.purpose)
        if (path) this.post({ type: 'browsed', token: request.token, path })
        return
      }
      case 'submit': {
        const reply = await actions.submit(request.form)
        this.post({ type: 'formResult', token: request.token, ...reply })
        return
      }
      default:
        // 상세 패널 전용 요청은 사이드바에서 받지 않는다.
        return
    }
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer)
    for (const d of this.disposables) d.dispose()
  }
}
