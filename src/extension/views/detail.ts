// 컨테이너 상세(Haven Desktop의 상세 패널: 정보·로그·사용량 + 파일 창).
// 편집기 영역의 webview 패널로 열고, 컨테이너마다 하나만 둔다(다시 열면 앞으로 가져온다).

import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import { baseName, containerCrumbs, containerParent, downloadName, downloadNameError, findClashes, listLocal, localCrumbs, localParent, THIS_PC, type CopySource } from '../local-files'
import * as vscode from 'vscode'
import { fill, tr } from '../../shared/i18n'
import type { ClashRow, FileEntry, LogLine } from '../../shared/model'
import { parseRequest, type DetailState, type DetailTab, type HostMessage } from '../../shared/protocol'
import type { Actions } from '../actions'
import { readConfig, webviewSettings } from '../config'
import type { Store } from '../store'
import type { Backend } from '../wslc/backend'
import { errorMessage } from '../wslc/errors'
import { toContainerDetail } from '../wslc/parse'
import type { StreamHandle } from '../wslc/runner'
import { checkContainerPath, joinContainerPath, normalizeContainerPath, parentContainerPath } from '../wslc/validate'
import { isEngineKey as isObjectId } from '../engines'
import { renderHtml, webviewOptions } from './html'

const LOG_BATCH_MS = 100
const MAX_OPEN_BYTES = 10 * 1024 * 1024

interface Deps {
  extensionUri: vscode.Uri
  store: Store
  backend: () => Backend
  actions: () => Actions
  output: vscode.LogOutputChannel
  /** 파일 창 왼쪽(Windows) 목록. 데모에서 꾸민 폴더로 바꾼다. */
  localFs?: { list(dir: string): Promise<FileEntry[]>; home: string }
}

export class DetailPanels implements vscode.Disposable {
  private readonly panels = new Map<string, DetailPanel>()
  private readonly deps: Deps

  constructor(deps: Deps) {
    this.deps = deps
  }

  open(id: string, tab: DetailTab = 'info'): void {
    if (!isObjectId(id)) return
    const container = this.deps.store.container(id)
    const key = container?.id ?? id
    const existing = this.panels.get(key)
    if (existing) {
      existing.reveal(tab)
      return
    }
    const panel = new DetailPanel(this.deps, key, container?.name ?? id.slice(0, 12), tab, () => this.panels.delete(key))
    this.panels.set(key, panel)
  }

  refreshSettings(): void {
    for (const p of this.panels.values()) p.sendState()
  }

  get count(): number {
    return this.panels.size
  }

  /** webview가 떠서 ready를 보낸 패널 수(통합 시험용). */
  get readyCount(): number {
    return [...this.panels.values()].filter((p) => p.isReady).length
  }

  dispose(): void {
    for (const p of [...this.panels.values()]) p.dispose()
  }
}

class DetailPanel {
  private readonly panel: vscode.WebviewPanel
  private readonly deps: Deps
  private readonly id: string
  private name: string
  private tab: DetailTab
  private ready = false
  /** ready 전에 보낸 메시지. 탭 컴포넌트의 요청(로그·폴더 목록)이 App의 ready보다 먼저 오므로 답을 버리지 않고 모아 둔다. */
  private pending: HostMessage[] = []
  private state: DetailState
  private logs: StreamHandle | undefined
  private logBuffer: LogLine[] = []
  private logReset = false
  /** 이번 로그를 설정값(`haven.logs.tail`)으로 받았으면 그 줄 수(화면에 알린다). */
  private logDefaultTail: number | undefined
  private logTimer: ReturnType<typeof setTimeout> | undefined
  private inspectTimer: ReturnType<typeof setTimeout> | undefined
  private lastStatus = ''
  private lastListSeq = 0
  private lastLocalSeq = 0
  private containerDir: string | undefined
  private localDir: string | undefined
  private readonly pendingCopies = new Map<number, { direction: 'up' | 'down'; sources: CopySource[]; toDir: string; clashes: ClashRow[] }>()
  private tempDirs: string[] = []
  private disposed = false
  private readonly subs: (() => void)[] = []
  private readonly onClose: () => void

  constructor(deps: Deps, id: string, name: string, tab: DetailTab, onClose: () => void) {
    this.deps = deps
    this.id = id
    this.name = name
    this.tab = tab
    this.onClose = onClose
    this.state = { id, name, settings: webviewSettings(readConfig()) }
    const summary = deps.store.container(id)
    if (summary) this.state.summary = summary
    this.panel = vscode.window.createWebviewPanel('haven.detail', name, vscode.ViewColumn.Active, {
      ...webviewOptions(deps.extensionUri),
      retainContextWhenHidden: true,
    })
    this.panel.iconPath = {
      light: vscode.Uri.joinPath(deps.extensionUri, 'resources', 'container-light.svg'),
      dark: vscode.Uri.joinPath(deps.extensionUri, 'resources', 'container-dark.svg'),
    }
    this.panel.webview.html = renderHtml(this.panel.webview, deps.extensionUri, 'detail', name, { state: this.state, tab })
    this.panel.webview.onDidReceiveMessage((raw) => void this.receive(raw))
    this.panel.onDidDispose(() => this.dispose())
    this.panel.onDidChangeViewState(() => this.updateStatsDemand())
    this.subs.push(deps.store.onDidChange(() => this.onStoreChange()))
    void this.inspect()
  }

  get isReady(): boolean {
    return this.ready
  }

  reveal(tab: DetailTab): void {
    this.panel.reveal()
    this.post({ type: 'focusTab', tab })
  }

  private post(message: HostMessage): void {
    if (this.disposed) return
    if (!this.ready) {
      this.pending.push(message)
      return
    }
    void this.panel.webview.postMessage(message)
  }

  sendState(): void {
    this.state = { ...this.state, settings: webviewSettings(readConfig()) }
    this.post({ type: 'detail', state: this.state })
  }

  private updateStatsDemand(): void {
    this.deps.store.demandStats(`detail:${this.id}`, !this.disposed && this.tab === 'usage' && this.panel.visible)
  }

  private onStoreChange(): void {
    const summary = this.deps.store.container(this.id)
    const busy = this.deps.store.busy.get(this.id)
    if (!summary) {
      if (this.deps.store.loaded.containers && !this.state.error) {
        this.state = { ...this.state, error: tr('컨테이너가 지워졌습니다.', 'The container was removed.') }
        delete this.state.summary
        this.logs?.dispose()
        this.sendState()
      }
      return
    }
    const status = `${summary.state}|${summary.status}|${summary.health ?? ''}`
    const changed = status !== this.lastStatus || busy !== this.state.busy
    this.lastStatus = status
    if (summary.name !== this.name) {
      this.name = summary.name
      this.panel.title = summary.name
    }
    this.state = { ...this.state, summary, name: summary.name }
    if (busy) this.state.busy = busy
    else delete this.state.busy
    if (changed) {
      this.sendState()
      // 상태가 바뀌면 상세(상태 검사 기록 등)도 다시 읽는다.
      if (this.inspectTimer) clearTimeout(this.inspectTimer)
      this.inspectTimer = setTimeout(() => void this.inspect(), 300)
    }
    if (this.tab === 'usage') {
      const usage = this.deps.store.usage(this.id)
      const sample = this.deps.store.stats.get(this.id)
      this.post(sample ? { type: 'usage', sample, ...usage } : { type: 'usage', ...usage })
    }
  }

  private async inspect(): Promise<void> {
    try {
      const [raw] = await this.deps.backend().inspect('container', this.id)
      if (this.disposed) return
      if (!raw) throw new Error(tr('상세 정보가 비어 있습니다.', 'The details are empty.'))
      this.state = { ...this.state, detail: toContainerDetail(raw, readConfig().revealEnv) }
      delete this.state.error
    } catch (error) {
      if (this.disposed) return
      this.state = { ...this.state, error: errorMessage(error) }
    }
    this.sendState()
  }

  // ── 로그 ────────────────────────────────────────────────────────────

  private startLogs(follow: boolean, tail: number): void {
    this.logs?.dispose()
    this.logBuffer = []
    this.logReset = true
    // 백엔드가 logs() 안에서 바로 줄을 넘겨도 되도록, 핸들을 받기 전 줄은 이 세대 것으로 본다.
    let current: StreamHandle | undefined
    const generation = this.deps.backend().logs(this.id, tail, follow, (line) => {
      if (current && this.logs !== current) return
      this.logBuffer.push(line)
      this.scheduleLogs()
    })
    current = this.logs = generation
    this.scheduleLogs()
    generation.done.then(
      () => this.endLogs(generation, follow ? tr('로그 따라가기가 종료되었습니다.', 'Log stream ended.') : undefined),
      (error) => this.endLogs(generation, errorMessage(error)),
    )
  }

  private endLogs(handle: StreamHandle, message: string | undefined): void {
    if (this.logs !== handle) return
    this.flushLogs(message ?? '')
  }

  private scheduleLogs(): void {
    if (this.logTimer) return
    this.logTimer = setTimeout(() => this.flushLogs(), LOG_BATCH_MS)
  }

  private flushLogs(ended?: string): void {
    if (this.logTimer) clearTimeout(this.logTimer)
    this.logTimer = undefined
    const lines = this.logBuffer
    this.logBuffer = []
    const message: HostMessage = { type: 'logs', reset: this.logReset, lines }
    if (this.logReset && this.logDefaultTail !== undefined) message.defaultTail = this.logDefaultTail
    if (ended !== undefined) message.ended = ended
    this.logReset = false
    this.post(message)
  }

  // ── 파일 ────────────────────────────────────────────────────────────

  /** 화면이 붙인 요청 번호를 그대로 돌려준다. 화면은 마지막 요청의 답만 받는다(늦게 온 답이 덮지 않게). */
  private async listDir(path: string, seq: number): Promise<void> {
    const dir = normalizeContainerPath(path)
    this.lastListSeq = seq
    this.containerDir = dir
    const base = { type: 'files' as const, seq, path: dir, crumbs: containerCrumbs(dir), ...(containerParent(dir) !== undefined ? { parent: containerParent(dir) as string } : {}) }
    this.post({ ...base, entries: [], loading: true })
    try {
      const entries = await this.deps.backend().listDir(this.id, checkContainerPath(dir))
      this.post({ ...base, entries })
    } catch (error) {
      this.post({ ...base, entries: [], error: errorMessage(error) })
    }
  }

  /** 왼쪽 Windows 폴더. 빈 경로는 처음 폴더(작업 영역, 없으면 사용자 폴더), `THIS_PC`면 드라이브 목록. */
  private async listLocalDir(path: string, seq: number): Promise<void> {
    // "내 PC"(빈 경로) 또는 드라이브 문자로 시작하는 절대 경로만. 상대 경로·UNC(다른 컴퓨터의 공유)는 열지 않는다.
    if (path !== THIS_PC && !/^[A-Za-z]:[\\/]/.test(path)) return
    const dir = path === '' && this.localDir === undefined ? (this.deps.localFs?.home ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? homedir()) : path
    this.lastLocalSeq = seq
    this.localDir = dir
    const parent = localParent(dir)
    const base = { type: 'localFiles' as const, seq, path: dir, crumbs: localCrumbs(dir, tr('내 PC', 'This PC')), ...(parent !== undefined ? { parent } : {}) }
    this.post({ ...base, entries: [], loading: true })
    try {
      this.post({ ...base, entries: await (this.deps.localFs ? this.deps.localFs.list(dir) : listLocal(dir)) })
    } catch (error) {
      this.post({ ...base, entries: [], error: errorMessage(error) })
    }
  }

  /** Windows 경로를 견주기 좋게(대소문자·구분자). */
  private static same(a: string, b: string): boolean {
    return win32.normalize(a).replace(/[\\/]+$/, '').toLowerCase() === win32.normalize(b).replace(/[\\/]+$/, '').toLowerCase()
  }

  /**
   * 파일 창의 복사(끌어 놓기·가운데 단추). webview가 보낸 경로는 믿지 않는다: 원본은 이 패널이 지금 연 건너편
   * 폴더 바로 안의 것이어야 하고, 대상은 이 패널이 지금 연 폴더여야 한다. 이름은 경로에서 다시 얻는다.
   * 대상 폴더에 같은 이름이 있으면 먼저 비교표(`clashes`)를 보내고, 고른 결과(`resolveClash`)가 오면 옮긴다.
   */
  private async copyFiles(token: number, direction: 'up' | 'down', raw: CopySource[], toDir: string, trusted = false): Promise<void> {
    const done = () => this.post({ type: 'copyDone', token })
    const fromDir = direction === 'up' ? this.localDir : this.containerDir
    const intoDir = direction === 'up' ? this.containerDir : this.localDir
    const intoOk = intoDir !== undefined && (direction === 'up' ? toDir === intoDir : DetailPanel.same(toDir, intoDir))
    if (direction === 'down' && (toDir === THIS_PC || !/^[A-Za-z]:[\\/]/.test(toDir))) {
      void vscode.window.showInformationMessage(tr('받을 Windows 폴더를 먼저 여세요.', 'Open a Windows folder to copy into first.'))
      return done()
    }
    if (!intoOk) return done()
    const sources: CopySource[] = []
    for (const s of raw) {
      if (!trusted) {
        const parentOk = fromDir !== undefined && (direction === 'up' ? DetailPanel.same(win32.dirname(s.path), fromDir) : parentContainerPath(s.path) === fromDir)
        if (!parentOk) return done()
      }
      const name = direction === 'up' ? win32.basename(s.path) : downloadName(s.path)
      if (direction === 'down' && !name) void vscode.window.showErrorMessage(downloadNameError(s.path))
      if (!name || name === '.' || name === '..') return done()
      sources.push({ ...s, name })
    }
    let target: FileEntry[]
    try {
      target = direction === 'down' ? await (this.deps.localFs ? this.deps.localFs.list(toDir) : listLocal(toDir)) : await this.deps.backend().listDir(this.id, checkContainerPath(toDir))
    } catch (error) {
      void vscode.window.showErrorMessage(errorMessage(error))
      return done()
    }
    const clashes = findClashes(sources, target, direction === 'down')
    if (clashes.length > 0) {
      this.pendingCopies.set(token, { direction, sources, toDir, clashes })
      this.post({ type: 'clashes', token, rows: clashes, total: sources.length, direction })
      return
    }
    await this.runCopy(token, direction, sources, toDir, new Set())
  }

  /** 비교표의 결과. `skip`이 없으면 취소. */
  private async resolveClash(token: number, skip: string[] | undefined): Promise<void> {
    const pending = this.pendingCopies.get(token)
    this.pendingCopies.delete(token)
    if (!pending || skip === undefined) {
      this.post({ type: 'copyDone', token })
      return
    }
    // 종류가 다른 겹침은 언제나 건너뛴다(있던 것이 지워지므로).
    const excluded = new Set([...skip, ...pending.clashes.filter((c) => c.kind === 'conflict').map((c) => c.name)])
    await this.runCopy(token, pending.direction, pending.sources, pending.toDir, excluded)
  }

  private async runCopy(token: number, direction: 'up' | 'down', sources: CopySource[], toDir: string, excluded: Set<string>): Promise<void> {
    const chosen = sources.filter((s) => !excluded.has(s.name))
    if (chosen.length > 0) {
      const items = chosen.map((s) => ({
        from: s.path,
        to: direction === 'down' ? join(toDir, s.name) : joinContainerPath(toDir, s.name),
        ...(s.size !== undefined && !s.isDir ? { size: s.size } : {}),
      }))
      await this.deps.actions().transfer('files', direction, this.name, items, this.id)
    }
    this.post({ type: 'copyDone', token })
    if (this.localDir !== undefined) await this.listLocalDir(this.localDir, this.lastLocalSeq)
    if (this.containerDir !== undefined) await this.listDir(this.containerDir, this.lastListSeq)
  }

  /** VS Code 탐색기에서 끌어 온 파일. 이 PC의 file: URI만 받는다(다른 컴퓨터의 공유 폴더는 열지 않는다). */
  private async dropUris(token: number, uris: string[], toDir: string): Promise<void> {
    const sources: CopySource[] = []
    for (const text of uris) {
      let uri: vscode.Uri
      try {
        uri = vscode.Uri.parse(text, true)
      } catch {
        continue
      }
      if (uri.scheme !== 'file' || uri.authority !== '' || !/^[A-Za-z]:[\\/]/.test(uri.fsPath)) continue
      const info = await stat(uri.fsPath).catch(() => undefined)
      if (!info) continue
      sources.push({ path: uri.fsPath, name: baseName(uri.fsPath), isDir: info.isDirectory(), ...(info.isFile() ? { size: info.size } : {}), modified: info.mtimeMs })
    }
    if (sources.length === 0) {
      this.post({ type: 'copyDone', token })
      return
    }
    await this.copyFiles(token, 'up', sources, toDir, true)
  }

  private async download(path: string): Promise<void> {
    await this.deps.actions().downloadFromContainer(this.id, [path])
  }

  private async upload(dir: string): Promise<void> {
    await this.deps.actions().uploadToContainer(this.id, dir)
    await this.listDir(dir, this.lastListSeq)
  }

  /** 작은 파일을 임시 폴더로 받아 편집기에서 연다(읽기용 사본). */
  private async openFile(path: string): Promise<void> {
    // `/x/..` 같은 경로는 폴더(그 위 폴더 전체)를 받게 된다. 파일 경로만.
    if (normalizeContainerPath(path) !== path || path === '/') return
    const name = downloadName(path)
    if (!name) {
      void vscode.window.showErrorMessage(downloadNameError(path))
      return
    }
    const base = join(tmpdir(), 'haven-vscode')
    await mkdir(base, { recursive: true })
    const dir = await mkdtemp(join(base, `${this.name.replace(/[^\w.-]/g, '_')}-`))
    this.tempDirs.push(dir)
    const ok = await this.transfer(fill(tr('{name} 여는 중', 'Opening {name}'), { name }), (signal) => this.deps.backend().copyFromContainer(this.id, path, dir, signal))
    if (!ok) return
    const local = join(dir, name)
    try {
      const info = await stat(local)
      if (!info.isFile()) return
      if (info.size > MAX_OPEN_BYTES) {
        void vscode.window.showInformationMessage(tr('10 MiB가 넘는 파일은 열지 않습니다. 받기를 쓰세요.', "Files over 10 MiB aren't opened. Use Download instead."))
        return
      }
      await vscode.window.showTextDocument(vscode.Uri.file(local), { preview: true })
      void vscode.window.setStatusBarMessage(tr('컨테이너 파일의 사본입니다. 수정해도 컨테이너에는 반영되지 않습니다.', "This is a copy of the container file. Edits aren't written back."), 8000)
    } catch (error) {
      void vscode.window.showErrorMessage(errorMessage(error))
    }
  }

  private transfer(title: string, run: (signal: AbortSignal) => Promise<void>): Thenable<boolean> {
    return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title, cancellable: true }, async (_p, token) => {
      const abort = new AbortController()
      const sub = token.onCancellationRequested(() => abort.abort())
      try {
        await run(abort.signal)
        this.deps.output.info(title)
        return true
      } catch (error) {
        if (!token.isCancellationRequested) {
          this.deps.output.error(`${title}: ${errorMessage(error)}`)
          void vscode.window.showErrorMessage(`${title}: ${errorMessage(error)}`)
        }
        return false
      } finally {
        sub.dispose()
      }
    })
  }

  private async saveLogs(text: string): Promise<void> {
    const target = await vscode.window.showSaveDialog({
      title: tr('로그 저장', 'Save logs'),
      defaultUri: vscode.Uri.joinPath(vscode.workspace.workspaceFolders?.[0]?.uri ?? vscode.Uri.file(tmpdir()), `${this.name}.log`),
      filters: { Log: ['log', 'txt'] },
    })
    if (!target) return
    await writeFile(target.fsPath, text, 'utf8')
  }

  // ── 메시지 ──────────────────────────────────────────────────────────

  private async receive(raw: unknown): Promise<void> {
    const request = parseRequest(raw)
    if (!request) return
    switch (request.type) {
      case 'ready': {
        this.ready = true
        this.sendState()
        this.post({ type: 'focusTab', tab: this.tab })
        const pending = this.pending
        this.pending = []
        for (const message of pending) this.post(message)
        return
      }
      case 'tab':
        this.tab = request.tab
        this.updateStatsDemand()
        if (request.tab === 'usage') this.onStoreChange()
        return
      case 'logs':
        // 0이면 화면이 고르지 않은 것: 설정값으로 받는다.
        this.logDefaultTail = request.tail === 0 ? readConfig().logTail : undefined
        this.startLogs(request.follow, this.logDefaultTail ?? request.tail)
        return
      case 'saveLogs':
        return this.saveLogs(request.text)
      case 'listDir':
        return this.listDir(request.path, request.seq)
      case 'listLocal':
        return this.listLocalDir(request.path, request.seq)
      case 'copyFiles':
        return this.copyFiles(request.token, request.direction, request.sources, request.toDir)
      case 'resolveClash':
        return this.resolveClash(request.token, request.skip)
      case 'dropUris':
        return this.dropUris(request.token, request.uris, request.toDir)
      case 'download':
        return this.download(request.path)
      case 'upload':
        return this.upload(request.dir)
      case 'openFile':
        return this.openFile(request.path)
      case 'container':
        // 이 패널의 컨테이너에만 동작한다.
        if (request.id !== this.id) return
        return this.deps.actions().container(request.action, request.id)
      case 'openUrl':
        await vscode.env.openExternal(vscode.Uri.parse(request.url))
        return
      case 'copy':
        await vscode.env.clipboard.writeText(request.text)
        return
      default:
        return
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.logs?.dispose()
    this.logs = undefined
    if (this.logTimer) clearTimeout(this.logTimer)
    if (this.inspectTimer) clearTimeout(this.inspectTimer)
    for (const unsub of this.subs) unsub()
    this.deps.store.demandStats(`detail:${this.id}`, false)
    // 편집기에 연 사본은 패널을 닫으면 지운다(열린 편집기는 내용을 이미 읽었다).
    for (const dir of this.tempDirs) void rm(dir, { recursive: true, force: true }).catch(() => undefined)
    this.onClose()
    this.panel.dispose()
  }
}
