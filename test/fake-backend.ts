// 시험용 가짜 wslc. 목록은 wslc가 내는 JSON 행 모양으로 들고 있다(실제 파서를 거치게).

import type { Backend, InfoResult, RawRow, TerminalCommand, WslcEvent } from '../src/extension/wslc/backend'
import type { StreamHandle } from '../src/extension/wslc/runner'
import type { FileEntry, LogLine } from '../src/shared/model'

export function containerRow(name: string, state: string, extra: Record<string, string> = {}): RawRow {
  return {
    ID: `${name.replace(/[^a-f0-9]/g, 'a').padEnd(12, '0')}${'0'.repeat(52)}`.slice(0, 64),
    Names: name,
    Image: 'nginx:1.27',
    State: state,
    Status: state === 'running' ? 'Up 1 minute' : 'Exited (0) 1 minute ago',
    Labels: '',
    Mounts: '',
    Networks: 'bridge',
    Ports: '',
    HealthStatus: '',
    ...extra,
  }
}

export class FakeBackend implements Backend {
  readonly program = 'wslc'
  versionText = 'wslc 3.0.5.0'
  versionError: Error | undefined
  containers: RawRow[] = []
  images: RawRow[] = []
  volumes: RawRow[] = []
  networks: RawRow[] = [{ ID: '1', Name: 'bridge', Driver: 'bridge', Internal: 'false', IPv6: 'false', Labels: '' }]
  statsRows: RawRow[] = []
  calls: string[] = []
  listCount = 0
  private eventListener: ((event: WslcEvent) => void) | undefined
  private endEvents: (() => void) | undefined

  emit(event: Partial<WslcEvent> & { kind: string; action: string }): void {
    this.eventListener?.({ id: 'x', attributes: {}, time: 1_700_000_000, ...event })
  }

  /** 이벤트 스트림이 끊긴 것처럼 한다. */
  dropEvents(): void {
    this.endEvents?.()
  }

  get subscribed(): boolean {
    return this.eventListener !== undefined
  }

  async version(): Promise<string> {
    if (this.versionError) throw this.versionError
    return this.versionText
  }
  async info(): Promise<InfoResult> {
    return { version: '3.0.5.0', settingsFile: '', kernelVersion: '', windowsVersion: '', sessionManagerVersion: '3.0.5', sessions: [{ id: 1, name: 'wslc-cli-me', creatorPid: 1 }] }
  }
  async listContainers(): Promise<RawRow[]> {
    this.listCount++
    return this.containers.map((r) => ({ ...r }))
  }
  async listImages(): Promise<RawRow[]> {
    return this.images
  }
  async listVolumes(): Promise<RawRow[]> {
    return this.volumes
  }
  async listNetworks(): Promise<RawRow[]> {
    return this.networks
  }
  async stats(): Promise<RawRow[]> {
    return this.statsRows
  }
  async inspect(): Promise<RawRow[]> {
    return []
  }
  private record(name: string, ...args: unknown[]): void {
    this.calls.push([name, ...args.map(String)].join(' '))
  }
  async start(id: string): Promise<void> {
    this.record('start', id)
  }
  async stop(id: string): Promise<void> {
    this.record('stop', id)
  }
  async restart(id: string): Promise<void> {
    this.record('restart', id)
  }
  async kill(id: string): Promise<void> {
    this.record('kill', id)
  }
  async remove(id: string): Promise<void> {
    this.record('remove', id)
  }
  async pruneContainers(): Promise<string> {
    return ''
  }
  events(onEvent: (event: WslcEvent) => void): StreamHandle {
    this.eventListener = onEvent
    let resolve!: () => void
    const done = new Promise<void>((r) => (resolve = r))
    this.endEvents = () => {
      this.eventListener = undefined
      resolve()
    }
    return {
      done,
      dispose: () => {
        this.eventListener = undefined
        resolve()
      },
    }
  }
  logs(_id: string, _tail: number, _follow: boolean, _onLine: (line: LogLine) => void): StreamHandle {
    return { done: Promise.resolve(), dispose: () => undefined }
  }
  terminalCommand(id: string, shell: string): TerminalCommand {
    return { program: 'wslc', args: ['exec', '-it', id, shell] }
  }
  attachCommand(id: string): TerminalCommand {
    return { program: 'wslc', args: ['attach', id] }
  }
  pull(): StreamHandle {
    return { done: Promise.resolve(), dispose: () => undefined }
  }
  push(): StreamHandle {
    return { done: Promise.resolve(), dispose: () => undefined }
  }
  build(): StreamHandle {
    return { done: Promise.resolve(), dispose: () => undefined }
  }
  async removeImage(): Promise<string> {
    return ''
  }
  async pruneImages(): Promise<string> {
    return ''
  }
  async tagImage(): Promise<void> {}
  async run(): Promise<string> {
    return 'abc'
  }
  async saveImage(): Promise<void> {}
  async loadImage(): Promise<string> {
    return ''
  }
  async exportContainer(): Promise<void> {}
  async importImage(): Promise<string> {
    return ''
  }
  async registryLogin(): Promise<string> {
    return ''
  }
  async registryLogout(): Promise<string> {
    return ''
  }
  async composeStep(args: readonly string[]): Promise<string> {
    this.record('compose', ...args)
    return ''
  }
  async guestDf(): Promise<string> {
    return 'Filesystem 1B-blocks Used Available Use% Mounted on\n/dev/sdc 1000 300 700 30% /var/lib/docker\n'
  }
  async terminateSession(name: string): Promise<void> {
    this.record('terminate', name)
  }
  async createVolume(): Promise<string> {
    return ''
  }
  async removeVolume(): Promise<void> {}
  async pruneVolumes(): Promise<string> {
    return ''
  }
  async createNetwork(): Promise<void> {}
  async removeNetwork(): Promise<void> {}
  async pruneNetworks(): Promise<string> {
    return ''
  }
  async connectNetwork(): Promise<void> {}
  async disconnectNetwork(): Promise<void> {}
  async listDir(): Promise<FileEntry[]> {
    return []
  }
  async copyFromContainer(): Promise<void> {}
  async copyToContainer(): Promise<void> {}
}
