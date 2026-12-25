// 화면이 보는 상태 한곳(Haven Desktop store.rs·resource_store.rs·image_store.rs에 해당).
//
// - 컨테이너 목록은 정해진 간격으로 읽고, `wslc events`가 오면 해당 목록을 곧바로 다시 읽는다.
// - 이미지·볼륨·네트워크는 관련 이벤트가 올 때와 1분마다 읽는다(사이드바 개수가 늘 맞게).
// - 사용량(stats)은 보고 있는 화면이 있을 때만 읽는다.
// - 경고(unhealthy, 예기치 않은 종료)는 목록의 앞뒤를 비교해 한 번만 낸다. 이벤트로 내면
//   이벤트를 놓쳤을 때 빠지고, 두 경로를 다 쓰면 두 번 나간다.
//
// VS Code API에 의존하지 않는다(시험에서 가짜 백엔드로 돌린다).

import { join } from 'node:path'
import type {
  ActivityEntry,
  Connection,
  ContainerSummary,
  DiskUsage,
  ImageSummary,
  WslcSettingsView,
  UpdateCheck,
  NetworkSummary,
  StatsSample,
  VolumeSummary,
} from '../shared/model'
import { ActivityTracker, affects, pushActivity } from './activity'
import type { Backend, InfoResult, RawRow } from './wslc/backend'
import { driveSpace, hostFileSize, parseDf, reclaimable, sessionDir } from './disk'
import { SESSION_KEYS, SettingsText, settingsPath } from './wslc/settings-file'
import { errorMessage, WslcError } from './wslc/errors'
import { toContainer, toImage, toNetwork, toStats, toVolume } from './wslc/parse'
import type { StreamHandle } from './wslc/runner'

export const MIN_VERSION = [3, 0, 5] as const
export const ACTIVITY_LIMIT = 500
export const HISTORY_LENGTH = 60
const RESOURCE_REFRESH_MS = 60_000
const STATS_INTERVAL_MS = 2_000
const EVENT_DEBOUNCE_MS = 150
/** 사용자가 멈춘 컨테이너를 이만큼 동안 경고에서 뺀다. 재시작처럼 멈춤이 목록에 안 보인 경우 표시가 남지 않게. */
const EXPECTED_EXIT_MS = 60_000
/** 같은 컨테이너의 예기치 않은 종료를 다시 알리기까지(Haven Desktop CRASH_COOLDOWN). 재시작 반복이 알림을 쏟지 않게. */
export const CRASH_COOLDOWN_MS = 10 * 60_000

export type ResourceKind = 'containers' | 'images' | 'volumes' | 'networks'

/** `wslc 3.0.5.0` → [3,0,5,0]. 숫자를 못 찾으면 undefined. */
export function parseVersion(text: string): number[] | undefined {
  const match = /(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?/.exec(text)
  if (!match) return undefined
  return match.slice(1).filter((p) => p !== undefined).map(Number)
}

export function isSupported(version: readonly number[]): boolean {
  for (let i = 0; i < MIN_VERSION.length; i++) {
    const a = version[i] ?? 0
    const b = MIN_VERSION[i] ?? 0
    if (a !== b) return a > b
  }
  return true
}

export type Alert =
  | { kind: 'unhealthy'; container: ContainerSummary }
  | { kind: 'exited'; container: ContainerSummary; code?: number }

export interface StoreOptions {
  groupKeys: readonly string[]
  refreshMs: number
  /** 이전 실행의 활동 기록 */
  activity?: readonly ActivityEntry[]
  /** 세션 디스크 파일 크기·드라이브 공간 재기(데모·시험에서 바꿔 끼운다). */
  disk?: { fileSize(path: string): Promise<number | undefined>; driveSpace(path: string): Promise<{ free: number; total: number } | undefined> }
  now?: () => number
}

export interface Usage {
  cpu: number[]
  mem: number[]
}

type Listener<T> = (value: T) => void

class Emitter<T> {
  private readonly listeners = new Set<Listener<T>>()
  on(listener: Listener<T>): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  emit(value: T): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(value)
      } catch {
        // 듣는 쪽의 오류가 다른 쪽과 store를 멈추지 않게 한다.
      }
    }
  }
}

export class Store {
  connection: Connection = { status: 'checking' }
  containers: ContainerSummary[] = []
  images: ImageSummary[] = []
  volumes: VolumeSummary[] = []
  networks: NetworkSummary[] = []
  stats = new Map<string, StatsSample>()
  activity: ActivityEntry[]
  /** events 스트림이 붙어 있는가(화면의 "Live" 표시) */
  live = false
  /** 마지막으로 실패한 목록 읽기 문구(성공하면 지운다) */
  errors: Partial<Record<ResourceKind | 'stats', string>> = {}
  /** 처음 한 번이라도 읽었는가(빈 목록과 "아직 모름"을 가른다) */
  loaded: Record<ResourceKind, boolean> = { containers: false, images: false, volumes: false, networks: false }
  /** 동작이 진행 중인 컨테이너 ID → 동작 이름 */
  busy = new Map<string, string>()
  /** 이미지 새 버전 확인 결과(참조 → 결과). 누를 때만 채운다. */
  updates = new Map<string, UpdateCheck>()
  /** 확인할 때의 이미지 ID(받아서 바뀌면 결과를 버린다) */
  readonly updatedIds = new Map<string, string>()
  /** 사용량 화면의 디스크·세션 설정. 그 화면을 열 때 읽는다. */
  disk: DiskUsage | undefined
  wslcSettings: WslcSettingsView | undefined
  diskError: string | undefined
  /** `wslc info`. 시스템 화면을 열 때 읽는다. */
  info: InfoResult | undefined
  infoError: string | undefined

  private backend: Backend
  private groupKeys: readonly string[]
  private refreshMs: number
  private readonly now: () => number
  private readonly diskProbe: NonNullable<StoreOptions['disk']>
  private readonly tracker = new ActivityTracker()
  private readonly history = new Map<string, Usage>()
  private readonly expectedExit = new Map<string, number>()
  private readonly crashAlerted = new Map<string, number>()
  private readonly changed = new Emitter<void>()
  private readonly alerted = new Emitter<Alert>()
  private readonly recorded = new Emitter<ActivityEntry | undefined>()
  private readonly statsDemand = new Set<string>()
  private readonly inFlight = new Map<ResourceKind | 'stats', Promise<void>>()
  private readonly again = new Set<ResourceKind | 'stats'>()
  private readonly pendingKinds = new Set<ResourceKind>()
  private rawVolumes: RawRow[] = []
  private rawNetworks: RawRow[] = []
  private timers: ReturnType<typeof setTimeout>[] = []
  private intervals: ReturnType<typeof setInterval>[] = []
  private pollTimer: ReturnType<typeof setInterval> | undefined
  private statsTimer: ReturnType<typeof setInterval> | undefined
  private eventTimer: ReturnType<typeof setTimeout> | undefined
  private events: StreamHandle | undefined
  private reconnectDelay = 2_000
  private changeScheduled = false
  private generation = 0

  constructor(backend: Backend, options: StoreOptions) {
    this.backend = backend
    this.groupKeys = options.groupKeys
    this.refreshMs = options.refreshMs
    this.now = options.now ?? Date.now
    this.diskProbe = options.disk ?? { fileSize: hostFileSize, driveSpace }
    this.activity = [...(options.activity ?? [])].slice(-ACTIVITY_LIMIT)
  }

  onDidChange(listener: () => void): () => void {
    return this.changed.on(listener)
  }

  onAlert(listener: Listener<Alert>): () => void {
    return this.alerted.on(listener)
  }

  onActivity(listener: Listener<ActivityEntry | undefined>): () => void {
    return this.recorded.on(listener)
  }

  /** 여러 변경을 한 번의 알림으로 모은다(webview로 보내는 횟수를 줄인다). */
  private notify(): void {
    if (this.changeScheduled) return
    this.changeScheduled = true
    queueMicrotask(() => {
      this.changeScheduled = false
      this.changed.emit()
    })
  }

  // ── 시작과 끝 ────────────────────────────────────────────────────────

  /** 버전을 확인하고, 되면 목록을 읽고 이벤트를 구독한다. 다시 부르면 처음부터 한다. */
  async start(): Promise<void> {
    this.stop()
    const generation = ++this.generation
    this.connection = { status: 'checking' }
    this.notify()
    let versionText: string
    try {
      versionText = await this.backend.version()
    } catch (error) {
      if (generation !== this.generation) return
      this.connection =
        error instanceof WslcError && error.kind === 'notInstalled'
          ? { status: 'missing', message: error.message, program: 'wslc' }
          : { status: 'error', message: errorMessage(error) }
      this.notify()
      return
    }
    if (generation !== this.generation) return
    const version = parseVersion(versionText)
    if (!version || !isSupported(version)) {
      this.connection = { status: 'outdated', version: versionText, minimum: MIN_VERSION.join('.') }
      this.notify()
      return
    }
    this.connection = { status: 'ready', version: version.join('.') }
    this.notify()
    await this.refresh(['containers', 'images', 'volumes', 'networks'])
    if (generation !== this.generation) return
    this.subscribe(generation)
    this.startPolling()
    this.intervals.push(setInterval(() => void this.refresh(['images', 'volumes', 'networks']), RESOURCE_REFRESH_MS))
    if (this.statsDemand.size > 0) this.startStats()
  }

  stop(): void {
    this.generation++
    this.events?.dispose()
    this.events = undefined
    this.live = false
    for (const t of this.timers) clearTimeout(t)
    for (const i of this.intervals) clearInterval(i)
    this.timers = []
    this.intervals = []
    if (this.pollTimer) clearInterval(this.pollTimer)
    this.pollTimer = undefined
    if (this.eventTimer) clearTimeout(this.eventTimer)
    this.eventTimer = undefined
    // 이전 세대의 읽기는 끝나도 결과를 버린다. 새 세대가 그것을 기다리지 않게 표를 비운다.
    this.inFlight.clear()
    this.again.clear()
    this.pendingKinds.clear()
    this.stopStats()
  }

  dispose(): void {
    this.stop()
  }

  get ready(): boolean {
    return this.connection.status === 'ready'
  }

  get program(): string {
    return this.backend.program
  }

  /** `wslc info`를 읽는다(버전·세션 목록). 실패해도 다른 화면에 영향을 주지 않는다. */
  async loadInfo(): Promise<void> {
    const generation = this.generation
    try {
      const info = await this.backend.info()
      if (generation !== this.generation) return
      this.info = info
      this.infoError = undefined
    } catch (error) {
      if (generation !== this.generation) return
      this.infoError = errorMessage(error)
    }
    this.notify()
  }

  /**
   * 세션 디스크와 wslc 세션 설정을 읽는다. `session`은 지금 쓰는 세션 이름. 설정 파일은 여기서
   * 읽기만 한다(고치기는 Actions). 세션 안 사용량은 세션을 깨우므로 이 화면을 열 때만 읽는다.
   */
  async loadDisk(session: string | undefined): Promise<void> {
    const generation = this.generation
    try {
      const path = settingsPath()
      const text = path ? await SettingsText.read(path) : new SettingsText()
      const values: WslcSettingsView['values'] = {}
      for (const key of SESSION_KEYS) {
        const v = text.get(key)
        if (v !== undefined) values[key] = v
      }
      const storagePath = text.get('storagePath')
      const settings: WslcSettingsView = { path: path ?? '', values, flowStyle: text.flowStyle }
      if (storagePath) settings.storagePath = storagePath
      if (this.wslcSettings?.changedSinceStart) settings.changedSinceStart = true
      const disk: DiskUsage = { session: session ?? '' }
      const dir = session ? sessionDir(storagePath, session) : undefined
      if (dir) {
        disk.vhdxPath = join(dir, 'storage.vhdx')
        const size = await this.diskProbe.fileSize(disk.vhdxPath)
        if (size !== undefined) disk.fileSize = size
        const space = await this.diskProbe.driveSpace(dir)
        if (space) {
          disk.driveFree = space.free
          disk.driveTotal = space.total
        }
      }
      try {
        disk.guest = parseDf(await this.backend.guestDf())
        if (disk.fileSize !== undefined) disk.reclaimable = reclaimable(disk.fileSize, disk.guest.used)
      } catch (error) {
        disk.guestError = errorMessage(error)
      }
      if (generation !== this.generation) return
      this.disk = disk
      this.wslcSettings = settings
      this.diskError = undefined
    } catch (error) {
      if (generation !== this.generation) return
      this.diskError = errorMessage(error)
    }
    this.notify()
  }

  /** 설정을 고친 뒤 세션을 다시 시작해야 함을 화면에 남긴다(세션을 끝내면 지운다). */
  markSettingsChanged(on: boolean): void {
    if (this.wslcSettings) this.wslcSettings = { ...this.wslcSettings, changedSinceStart: on }
    this.notify()
  }

  setUpdate(reference: string, result: UpdateCheck | undefined): void {
    if (result) this.updates.set(reference, result)
    else this.updates.delete(reference)
    this.notify()
  }

  /** wslc 경로·세션 설정이 바뀌었을 때. 처음부터 다시 연결한다. */
  replaceBackend(backend: Backend): Promise<void> {
    this.backend = backend
    // 다른 wslc·세션의 목록이므로 지난 것을 보이지 않는다.
    this.containers = []
    this.images = []
    this.volumes = []
    this.networks = []
    this.rawVolumes = []
    this.rawNetworks = []
    this.stats = new Map()
    this.history.clear()
    this.errors = {}
    this.info = undefined
    this.infoError = undefined
    this.loaded = { containers: false, images: false, volumes: false, networks: false }
    return this.start()
  }

  setGroupKeys(keys: readonly string[]): void {
    this.groupKeys = keys
    if (this.ready) void this.refresh(['containers'])
  }

  setRefreshInterval(ms: number): void {
    if (ms === this.refreshMs) return
    this.refreshMs = ms
    if (this.pollTimer) this.startPolling()
  }

  private startPolling(): void {
    if (this.pollTimer) clearInterval(this.pollTimer)
    this.pollTimer = setInterval(() => void this.refresh(['containers']), this.refreshMs)
  }

  // ── 이벤트 ───────────────────────────────────────────────────────────

  private subscribe(generation: number): void {
    const handle = this.backend.events((event) => {
      if (generation !== this.generation) return
      this.reconnectDelay = 2_000
      const entry = this.tracker.record(event, Math.floor(this.now() / 1000))
      if (entry) this.addActivity(entry)
      const hit = affects(event)
      if (hit.containers) this.pendingKinds.add('containers')
      if (hit.images) this.pendingKinds.add('images')
      if (hit.volumes) this.pendingKinds.add('volumes')
      if (hit.networks) this.pendingKinds.add('networks')
      if (this.pendingKinds.size > 0 && !this.eventTimer) {
        // 한 동작이 이벤트 여러 개를 내므로(create·start·…) 잠깐 모아 한 번 읽는다.
        this.eventTimer = setTimeout(() => {
          this.eventTimer = undefined
          const kinds = [...this.pendingKinds]
          this.pendingKinds.clear()
          void this.refresh(kinds)
        }, EVENT_DEBOUNCE_MS)
      }
    })
    this.events = handle
    this.live = true
    this.notify()
    handle.done.then(
      () => this.onEventsEnded(generation),
      () => this.onEventsEnded(generation),
    )
  }

  private onEventsEnded(generation: number): void {
    if (generation !== this.generation) return
    this.events = undefined
    this.live = false
    // 끊긴 동안의 일은 기록에 없을 수 있음을 남긴다(activity.rs의 Gap).
    const now = this.now()
    this.addActivity({ time: now, type: 'gap', category: 'other', subject: '', since: now })
    // 세션이 끝났거나 wslc가 다시 시작되었다. 점점 늦춰 다시 붙는다(폴링은 그동안 계속).
    const delay = this.reconnectDelay
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, 60_000)
    const timer = setTimeout(() => {
      this.timers = this.timers.filter((t) => t !== timer)
      if (generation === this.generation) this.subscribe(generation)
    }, delay)
    this.timers.push(timer)
  }

  private addActivity(entry: ActivityEntry): void {
    this.recorded.emit(pushActivity(this.activity, entry, ACTIVITY_LIMIT))
    this.notify()
  }

  /** 기록을 비운다. 저장하는 쪽이 알도록 `onActivity`로 알린다(값 없음 = 비움). */
  clearActivity(): void {
    this.activity = []
    this.recorded.emit(undefined)
    this.notify()
  }

  // ── 목록 읽기 ────────────────────────────────────────────────────────

  /** 같은 목록을 읽는 중이면 끝난 뒤 한 번 더 읽는다(겹쳐 부르지 않는다). */
  async refresh(kinds: readonly ResourceKind[] = ['containers', 'images', 'volumes', 'networks']): Promise<void> {
    if (!this.ready) return
    await Promise.all(kinds.map((kind) => this.load(kind)))
  }

  private load(kind: ResourceKind | 'stats'): Promise<void> {
    const current = this.inFlight.get(kind)
    if (current) {
      this.again.add(kind)
      return current
    }
    const generation = this.generation
    const task = (async () => {
      do {
        this.again.delete(kind)
        try {
          await this.read(kind, generation)
          if (generation !== this.generation) return
          if (this.errors[kind] !== undefined) {
            delete this.errors[kind]
            this.notify()
          }
        } catch (error) {
          if (generation !== this.generation) return
          this.errors[kind] = errorMessage(error)
          this.notify()
        }
      } while (this.again.has(kind) && generation === this.generation)
    })().finally(() => {
      if (this.inFlight.get(kind) === task) this.inFlight.delete(kind)
    })
    this.inFlight.set(kind, task)
    return task
  }

  private async read(kind: ResourceKind | 'stats', generation: number): Promise<void> {
    switch (kind) {
      case 'containers': {
        const rows = await this.backend.listContainers()
        if (generation !== this.generation) return
        this.setContainers(rows.map((r) => toContainer(r, this.groupKeys)))
        break
      }
      case 'images': {
        const rows = await this.backend.listImages()
        if (generation !== this.generation) return
        this.images = rows.map(toImage).sort((a, b) => a.reference.localeCompare(b.reference))
        // 지워졌거나 새로 받은 이미지(ID가 바뀜)의 확인 결과는 버린다.
        for (const [ref, check] of this.updates) {
          const image = this.images.find((i) => i.reference === ref)
          if (!image || (check.status === 'newVersion' && this.updatedIds.get(ref) !== image.id)) this.updates.delete(ref)
        }
        this.loaded.images = true
        this.notify()
        break
      }
      case 'volumes': {
        const rows = await this.backend.listVolumes()
        if (generation !== this.generation) return
        this.rawVolumes = rows
        this.loaded.volumes = true
        this.deriveResources()
        break
      }
      case 'networks': {
        const rows = await this.backend.listNetworks()
        if (generation !== this.generation) return
        this.rawNetworks = rows
        this.loaded.networks = true
        this.deriveResources()
        break
      }
      case 'stats': {
        const rows = await this.backend.stats()
        if (generation !== this.generation) return
        this.setStats(rows.map((r) => toStats(r, this.now())))
        break
      }
    }
  }

  /** 볼륨·네트워크의 "쓰는 컨테이너"는 컨테이너 목록에서 나온다. 둘 중 하나가 바뀌면 다시 만든다. */
  private deriveResources(): void {
    this.volumes = this.rawVolumes
      .map((r) => toVolume(r, this.containers, this.groupKeys))
      .sort((a, b) => a.name.localeCompare(b.name))
    this.networks = this.rawNetworks
      .map((r) => toNetwork(r, this.containers, this.groupKeys))
      .sort((a, b) => Number(b.builtin) - Number(a.builtin) || a.name.localeCompare(b.name))
    this.notify()
  }

  private setContainers(next: ContainerSummary[]): void {
    const previous = new Map(this.containers.map((c) => [c.id, c]))
    if (this.loaded.containers) {
      for (const c of next) {
        const before = previous.get(c.id)
        if (!before) continue
        if (before.health !== 'unhealthy' && c.health === 'unhealthy') {
          this.alerted.emit({ kind: 'unhealthy', container: c })
        }
        if (before.running && !c.running) {
          const at = this.expectedExit.get(c.id)
          this.expectedExit.delete(c.id)
          const expected = at !== undefined && this.now() - at < EXPECTED_EXIT_MS
          // 0으로 끝난 것(일을 마친 작업)과 사용자가 멈춘 것은 알리지 않는다.
          const last = this.crashAlerted.get(c.id)
          const cooling = last !== undefined && this.now() - last < CRASH_COOLDOWN_MS
          if (!expected && !cooling && c.exitCode !== undefined && c.exitCode !== 0) {
            this.crashAlerted.set(c.id, this.now())
            this.alerted.emit({ kind: 'exited', container: c, code: c.exitCode })
          }
        }
      }
    }
    const ids = new Set(next.map((c) => c.id))
    for (const id of this.history.keys()) if (!ids.has(id)) this.history.delete(id)
    for (const id of this.crashAlerted.keys()) if (!ids.has(id)) this.crashAlerted.delete(id)
    for (const [id, at] of this.expectedExit) {
      if (!ids.has(id) || this.now() - at >= EXPECTED_EXIT_MS) this.expectedExit.delete(id)
    }
    this.containers = next.sort((a, b) => (a.group ?? '￿').localeCompare(b.group ?? '￿') || a.name.localeCompare(b.name))
    this.loaded.containers = true
    this.deriveResources()
  }

  /** 사용자가 멈추는 컨테이너(중지·강제 종료·삭제). 끝나도 경고하지 않는다. */
  expectExit(id: string): void {
    this.expectedExit.set(id, this.now())
  }

  /** 재시작처럼 끝난 뒤 다시 도는 동작이 끝나면 표시를 지운다(그 뒤의 진짜 비정상 종료는 알린다). */
  clearExpectedExit(id: string): void {
    this.expectedExit.delete(id)
  }

  setBusy(id: string, action: string | undefined): void {
    if (action) this.busy.set(id, action)
    else this.busy.delete(id)
    this.notify()
  }

  // ── 사용량 ───────────────────────────────────────────────────────────

  /** 사용량을 보는 화면이 열리고 닫힐 때 부른다. 하나라도 있으면 2초마다 읽는다. */
  demandStats(key: string, on: boolean): void {
    const before = this.statsDemand.size
    if (on) this.statsDemand.add(key)
    else this.statsDemand.delete(key)
    if (before === 0 && this.statsDemand.size > 0 && this.ready) this.startStats()
    if (this.statsDemand.size === 0) this.stopStats()
  }

  private startStats(): void {
    if (this.statsTimer) return
    void this.load('stats')
    this.statsTimer = setInterval(() => void this.load('stats'), STATS_INTERVAL_MS)
  }

  private stopStats(): void {
    if (this.statsTimer) clearInterval(this.statsTimer)
    this.statsTimer = undefined
  }

  private setStats(samples: StatsSample[]): void {
    this.stats = new Map(samples.map((s) => [s.id, s]))
    for (const s of samples) {
      const usage = this.history.get(s.id) ?? { cpu: [], mem: [] }
      usage.cpu.push(s.cpu ?? 0)
      usage.mem.push(s.memBytes ?? 0)
      if (usage.cpu.length > HISTORY_LENGTH) usage.cpu.shift()
      if (usage.mem.length > HISTORY_LENGTH) usage.mem.shift()
      this.history.set(s.id, usage)
    }
    this.notify()
  }

  usage(id: string): Usage {
    const usage = this.history.get(id)
    return usage ? { cpu: [...usage.cpu], mem: [...usage.mem] } : { cpu: [], mem: [] }
  }

  container(idOrName: string): ContainerSummary | undefined {
    return this.containers.find((c) => c.id === idOrName || c.name === idOrName)
  }
}
