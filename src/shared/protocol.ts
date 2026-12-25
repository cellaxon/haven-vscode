// 확장 ↔ webview 메시지 계약. 사이드바와 상세 패널이 같은 계약을 쓴다.
// webview는 신뢰 경계 밖이므로 확장은 들어온 메시지를 `parseRequest`로 검사한 뒤에만 처리한다.

import type {
  ActivityEntry,
  Connection,
  ContainerDetail,
  ContainerSummary,
  FileEntry,
  ImageSummary,
  SystemInfo,
  TransferEntry,
  ClashRow,
  ComposePlanView,
  PathCrumb,
  DiskUsage,
  WslcSettingsView,
  UpdateCheck,
  LogLine,
  NetworkSummary,
  Page,
  Palette,
  StatsSample,
  VolumeSummary,
} from './model'
import { PAGES } from './model'
import type { Locale } from './i18n'

// ── 확장 → webview ─────────────────────────────────────────────────────

export interface Settings {
  locale: Locale
  palette: Palette
  groupLabels: string[]
  groupByDefault: boolean
}

export interface EngineState {
  distro: string
  ready: boolean
  /** 상태 설명(버전 또는 쓸 수 없는 이유) */
  message: string
}

export interface SidebarState {
  connection: Connection
  live: boolean
  containers: ContainerSummary[]
  images: ImageSummary[]
  volumes: VolumeSummary[]
  networks: NetworkSummary[]
  stats: StatsSample[]
  activity: ActivityEntry[]
  loaded: { containers: boolean; images: boolean; volumes: boolean; networks: boolean }
  errors: Partial<Record<'containers' | 'images' | 'volumes' | 'networks' | 'stats', string>>
  busy: Record<string, string>
  settings: Settings
  /** 최근 것 먼저 */
  transfers: TransferEntry[]
  /** 켜 둔 WSL 배포판 Docker 엔진과 상태 */
  engines: EngineState[]
  /** 사용량 화면의 디스크·세션 설정(그 화면을 열 때 읽는다) */
  disk?: DiskUsage
  wslcSettings?: WslcSettingsView
  diskError?: string
  /** 이미지 참조 → 새 버전 확인 결과 */
  updates: Record<string, UpdateCheck>
  /** 시스템 화면을 열었을 때만 읽는다 */
  system?: SystemInfo
  systemError?: string
}

export interface DetailState {
  id: string
  name: string
  settings: Settings
  summary?: ContainerSummary
  detail?: ContainerDetail
  error?: string
  busy?: string
}

export type HostMessage =
  | { type: 'state'; state: SidebarState }
  /** `tab`은 그 화면 안의 탭(활동: events·transfers, 사용량: containers·disk) */
  | { type: 'navigate'; page: Page; tab?: string }
  | { type: 'detail'; state: DetailState }
  | { type: 'usage'; sample?: StatsSample; cpu: number[]; mem: number[] }
  /** `defaultTail`: 화면이 줄 수를 고르지 않아(0) `haven.logs.tail` 설정값으로 받았을 때 그 값. */
  | { type: 'logs'; reset: boolean; lines: LogLine[]; ended?: string; defaultTail?: number }
  | { type: 'files'; seq: number; path: string; entries: FileEntry[]; crumbs: PathCrumb[]; parent?: string; error?: string; loading?: boolean }
  | { type: 'localFiles'; seq: number; path: string; entries: FileEntry[]; crumbs: PathCrumb[]; parent?: string; error?: string; loading?: boolean }
  | { type: 'clashes'; token: number; rows: ClashRow[]; total: number; direction: 'up' | 'down' }
  | { type: 'copyDone'; token: number }
  | { type: 'composePlan'; plan?: ComposePlanView; error?: string; running?: boolean }
  | { type: 'focusTab'; tab: DetailTab }
  | { type: 'openForm'; form: FormKind; image?: string; values?: Record<string, string> }
  | { type: 'browsed'; token: number; path: string }
  | { type: 'formResult'; token: number; ok: boolean; field?: string; message?: string }

// ── 양식 ───────────────────────────────────────────────────────────────

export const FORM_KINDS = ['run', 'pull', 'volume', 'network', 'build', 'compose'] as const
export type FormKind = (typeof FORM_KINDS)[number]

export const RESTART_POLICIES = ['no', 'always', 'on-failure', 'unless-stopped'] as const
export type RestartPolicy = (typeof RESTART_POLICIES)[number]

/** 실행 양식의 고급 옵션(Haven Desktop의 접힌 "고급" 구역). 모두 글자로 받아 확장이 검사한다. */
export const ADVANCED_TEXT_FIELDS = [
  'network',
  'networkAlias',
  'memory',
  'cpus',
  'workdir',
  'user',
  'entrypoint',
  'hostname',
  'envFile',
  'labels',
  'healthCmd',
  'healthInterval',
  'extra',
] as const
export type AdvancedValues = Record<(typeof ADVANCED_TEXT_FIELDS)[number], string> & { gpus: boolean; interactive: boolean }

/** 경로를 고르는 대화 상자(webview는 직접 열 수 없다). */
export const BROWSE_PURPOSES = ['buildContext', 'dockerfile', 'envFile', 'importFile'] as const
export type BrowsePurpose = (typeof BROWSE_PURPOSES)[number]

export type FormSubmission =
  | {
      kind: 'run'
      image: string
      name: string
      ports: string
      volumes: string
      env: string
      restart: RestartPolicy
      removeOnExit: boolean
      command: string
      advanced: AdvancedValues
      /** 만들 엔진. 빈 값은 wslc, 아니면 WSL 배포판 이름 */
      engine: string
    }
  | { kind: 'pull'; reference: string; engine: string }
  | { kind: 'wslcSettings'; cpuCount: string; memorySize: string; maxStorageSize: string; idleTimeout: string }
  | { kind: 'build'; context: string; dockerfile: string; tag: string; buildArgs: string; target: string; noCache: boolean; engine: string }
  | { kind: 'volume'; name: string; driver: 'guest' | 'vhd'; size: string; engine: string }
  | { kind: 'network'; name: string; subnet: string; gateway: string; internal: boolean; engine: string }

export const DETAIL_TABS = ['info', 'logs', 'usage', 'files'] as const
export type DetailTab = (typeof DETAIL_TABS)[number]

// ── webview → 확장 ─────────────────────────────────────────────────────

export const CONTAINER_ACTIONS = [
  'start',
  'stop',
  'restart',
  'kill',
  'remove',
  'details',
  'logs',
  'files',
  'terminal',
  'attach',
  'inspect',
  'copyId',
  'export',
] as const
export type ContainerAction = (typeof CONTAINER_ACTIONS)[number]

export const GROUP_ACTIONS = ['start', 'stop', 'restart', 'remove'] as const
export type GroupAction = (typeof GROUP_ACTIONS)[number]

export const IMAGE_ACTIONS = ['run', 'remove', 'tag', 'push', 'save', 'inspect', 'copy', 'pull', 'checkUpdate'] as const
export type ImageAction = (typeof IMAGE_ACTIONS)[number]

export const VOLUME_ACTIONS = ['remove', 'inspect', 'copy'] as const
export type VolumeAction = (typeof VOLUME_ACTIONS)[number]

export const NETWORK_ACTIONS = ['remove', 'inspect', 'connect', 'disconnect', 'copy'] as const
export type NetworkAction = (typeof NETWORK_ACTIONS)[number]

/** 확장 명령으로 이어지는 단추(만들기·받기·정리 등). 값은 `haven.<이름>` 명령이다. */
export const HOST_COMMANDS = [
  'refresh',
  'runContainer',
  'pullImage',
  'buildImage',
  'loadImage',
  'importImage',
  'createVolume',
  'createNetwork',
  'pruneContainers',
  'pruneImages',
  'checkUpdates',
  'pruneVolumes',
  'pruneNetworks',
  'registryLogin',
  'registryLogout',
  'openSettings',
  'showLog',
  'clearActivity',
  'clearTransfers',
  'setupGuide',
  'manageEngines',
  'composeUp',
] as const
export type HostCommand = (typeof HOST_COMMANDS)[number]

export type Request =
  | { type: 'ready' }
  | { type: 'container'; action: ContainerAction; id: string }
  | { type: 'containers'; action: GroupAction; ids: string[] }
  | { type: 'image'; action: ImageAction; ref: string }
  | { type: 'volume'; action: VolumeAction; name: string }
  | { type: 'network'; action: NetworkAction; name: string }
  | { type: 'command'; command: HostCommand }
  | { type: 'openUrl'; url: string }
  | { type: 'copy'; text: string }
  | { type: 'stats'; on: boolean }
  // 상세 패널
  | { type: 'logs'; follow: boolean; tail: number }
  | { type: 'saveLogs'; text: string }
  | { type: 'listDir'; path: string; seq: number }
  | { type: 'download'; path: string }
  | { type: 'upload'; dir: string }
  | { type: 'openFile'; path: string }
  | { type: 'tab'; tab: DetailTab }
  | { type: 'submit'; token: number; form: FormSubmission }
  | { type: 'browse'; token: number; purpose: BrowsePurpose }
  | { type: 'system'; action: 'load' | 'report' | 'openSettingsFile' | 'loadDisk' }
  | { type: 'endSession'; name: string }
  | { type: 'compose'; action: 'pick' | 'replan' | 'up'; profiles: string[]; rebuild: boolean; engine: string }
  | { type: 'composeDown'; group: string }
  | { type: 'listLocal'; path: string; seq: number }
  | { type: 'copyFiles'; token: number; direction: 'up' | 'down'; sources: CopySourceMessage[]; toDir: string }
  /** 비교표의 결과. `skip`(건너뛸 이름)이 없으면 취소 */
  | { type: 'resolveClash'; token: number; skip?: string[] }
  | { type: 'dropUris'; token: number; uris: string[]; toDir: string }
  | { type: 'transfer'; action: 'retry' | 'reveal'; id: number }

/** 파일 창에서 옮길 원본 하나. up이면 Windows 경로, down이면 컨테이너 경로. */
export interface CopySourceMessage {
  path: string
  name: string
  isDir: boolean
  size?: number
  modified?: number
}

// ── 검사 ───────────────────────────────────────────────────────────────

type Unknown = Record<string, unknown>

function isString(value: unknown, max = 4096): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max
}

function oneOf<T extends string>(list: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (list as readonly string[]).includes(value)
}

function text(value: unknown, max = 20_000): value is string {
  return typeof value === 'string' && value.length <= max
}

function parseAdvanced(raw: unknown): AdvancedValues | undefined {
  if (raw === null || typeof raw !== 'object') return undefined
  const a = raw as Unknown
  if (typeof a.gpus !== 'boolean' || typeof a.interactive !== 'boolean') return undefined
  const out: Record<string, string | boolean> = { gpus: a.gpus, interactive: a.interactive }
  for (const key of ADVANCED_TEXT_FIELDS) {
    const value = a[key]
    if (!text(value, 4096)) return undefined
    out[key] = value
  }
  return out as AdvancedValues
}

/** 빈 값(wslc) 또는 배포판 이름. 실제로 켠 엔진인지는 확장이 다시 본다. */
function engineName(value: unknown): value is string {
  return typeof value === 'string' && (value === '' || /^[A-Za-z0-9._][A-Za-z0-9._-]{0,63}$/.test(value))
}

function parseForm(raw: unknown): FormSubmission | undefined {
  if (raw === null || typeof raw !== 'object') return undefined
  const f = raw as Unknown
  if (f.kind !== 'wslcSettings' && !engineName(f.engine)) return undefined
  const engine = typeof f.engine === 'string' ? f.engine : ''
  switch (f.kind) {
    case 'run': {
      const advanced = parseAdvanced(f.advanced)
      return advanced &&
        text(f.image, 512) &&
        text(f.name, 256) &&
        text(f.ports) &&
        text(f.volumes) &&
        text(f.env) &&
        oneOf(RESTART_POLICIES, f.restart) &&
        typeof f.removeOnExit === 'boolean' &&
        text(f.command)
        ? {
            kind: 'run',
            image: f.image,
            name: f.name,
            ports: f.ports,
            volumes: f.volumes,
            env: f.env,
            restart: f.restart,
            removeOnExit: f.removeOnExit,
            command: f.command,
            advanced,
            engine,
          }
        : undefined
    }
    case 'build':
      return text(f.context, 4096) &&
        text(f.dockerfile, 4096) &&
        text(f.tag, 512) &&
        text(f.buildArgs) &&
        text(f.target, 256) &&
        typeof f.noCache === 'boolean'
        ? { kind: 'build', context: f.context, dockerfile: f.dockerfile, tag: f.tag, buildArgs: f.buildArgs, target: f.target, noCache: f.noCache, engine }
        : undefined
    case 'wslcSettings':
      return text(f.cpuCount, 32) && text(f.memorySize, 32) && text(f.maxStorageSize, 32) && text(f.idleTimeout, 32)
        ? { kind: 'wslcSettings', cpuCount: f.cpuCount, memorySize: f.memorySize, maxStorageSize: f.maxStorageSize, idleTimeout: f.idleTimeout }
        : undefined
    case 'pull':
      return text(f.reference, 512) ? { kind: 'pull', reference: f.reference, engine } : undefined
    case 'volume':
      return text(f.name, 256) && (f.driver === 'guest' || f.driver === 'vhd') && text(f.size, 64)
        ? { kind: 'volume', name: f.name, driver: f.driver, size: f.size, engine }
        : undefined
    case 'network':
      return text(f.name, 256) && text(f.subnet, 64) && text(f.gateway, 64) && typeof f.internal === 'boolean'
        ? { kind: 'network', name: f.name, subnet: f.subnet, gateway: f.gateway, internal: f.internal, engine }
        : undefined
    default:
      return undefined
  }
}

/** 모르는 모양이면 undefined(조용히 버린다). 여기서는 모양만 본다. 값의 뜻(ID 형식 등)은 실행 직전에 다시 본다. */
export function parseRequest(raw: unknown): Request | undefined {
  if (raw === null || typeof raw !== 'object') return undefined
  const m = raw as Unknown
  switch (m.type) {
    case 'ready':
      return { type: 'ready' }
    case 'container':
      return oneOf(CONTAINER_ACTIONS, m.action) && isString(m.id, 256) ? { type: 'container', action: m.action, id: m.id } : undefined
    case 'containers':
      return oneOf(GROUP_ACTIONS, m.action) &&
        Array.isArray(m.ids) &&
        m.ids.length > 0 &&
        m.ids.length <= 500 &&
        m.ids.every((id) => isString(id, 256))
        ? { type: 'containers', action: m.action, ids: m.ids as string[] }
        : undefined
    case 'image':
      return oneOf(IMAGE_ACTIONS, m.action) && isString(m.ref, 512) ? { type: 'image', action: m.action, ref: m.ref } : undefined
    case 'volume':
      return oneOf(VOLUME_ACTIONS, m.action) && isString(m.name, 256) ? { type: 'volume', action: m.action, name: m.name } : undefined
    case 'network':
      return oneOf(NETWORK_ACTIONS, m.action) && isString(m.name, 256) ? { type: 'network', action: m.action, name: m.name } : undefined
    case 'command':
      return oneOf(HOST_COMMANDS, m.command) ? { type: 'command', command: m.command } : undefined
    case 'openUrl':
      // 게시한 포트를 여는 데만 쓴다. http(s)로 로컬·IP 주소만.
      return isString(m.url, 512) && /^https?:\/\/(localhost|\d{1,3}(\.\d{1,3}){3}|\[[0-9a-fA-F:]+\]):\d{1,5}\/?$/.test(m.url)
        ? { type: 'openUrl', url: m.url }
        : undefined
    case 'copy':
      // 로그 복사도 지나므로 로그 저장과 같은 한도를 쓴다.
      return isString(m.text, 50_000_000) ? { type: 'copy', text: m.text } : undefined
    case 'stats':
      return typeof m.on === 'boolean' ? { type: 'stats', on: m.on } : undefined
    case 'logs':
      return typeof m.follow === 'boolean' && typeof m.tail === 'number' && Number.isInteger(m.tail) && m.tail >= 0 && m.tail <= 100_000
        ? { type: 'logs', follow: m.follow, tail: m.tail }
        : undefined
    case 'saveLogs':
      return typeof m.text === 'string' && m.text.length <= 50_000_000 ? { type: 'saveLogs', text: m.text } : undefined
    case 'listDir':
      return isString(m.path, 4096) && m.path.startsWith('/') && typeof m.seq === 'number' && Number.isInteger(m.seq)
        ? { type: 'listDir', path: m.path, seq: m.seq }
        : undefined
    case 'download':
    case 'openFile':
      return isString(m.path, 4096) && m.path.startsWith('/') ? { type: m.type, path: m.path } : undefined
    case 'upload':
      return isString(m.dir, 4096) && m.dir.startsWith('/') ? { type: 'upload', dir: m.dir } : undefined
    case 'tab':
      return oneOf(DETAIL_TABS, m.tab) ? { type: 'tab', tab: m.tab } : undefined
    case 'system':
      return m.action === 'load' || m.action === 'report' || m.action === 'openSettingsFile' || m.action === 'loadDisk' ? { type: 'system', action: m.action } : undefined
    case 'transfer':
      return (m.action === 'retry' || m.action === 'reveal') && typeof m.id === 'number' && Number.isInteger(m.id)
        ? { type: 'transfer', action: m.action, id: m.id }
        : undefined
    case 'listLocal':
      return typeof m.path === 'string' && m.path.length <= 4096 && typeof m.seq === 'number' && Number.isInteger(m.seq)
        ? { type: 'listLocal', path: m.path, seq: m.seq }
        : undefined
    case 'copyFiles': {
      if (typeof m.token !== 'number' || (m.direction !== 'up' && m.direction !== 'down') || !isString(m.toDir, 4096) || !Array.isArray(m.sources)) return undefined
      if (m.sources.length === 0 || m.sources.length > 1000) return undefined
      const sources: CopySourceMessage[] = []
      for (const raw of m.sources) {
        const s = raw as Unknown
        if (!isString(s.path, 4096) || !isString(s.name, 1024) || typeof s.isDir !== 'boolean') return undefined
        // 이름은 경로 한 칸이어야 한다(대상 경로를 만들 때 위 폴더로 나가지 않게).
        if (s.name === '.' || s.name === '..' || /[\\/]/.test(s.name)) return undefined
        sources.push({
          path: s.path,
          name: s.name,
          isDir: s.isDir,
          ...(typeof s.size === 'number' ? { size: s.size } : {}),
          ...(typeof s.modified === 'number' ? { modified: s.modified } : {}),
        })
      }
      return { type: 'copyFiles', token: m.token, direction: m.direction, sources, toDir: m.toDir }
    }
    case 'resolveClash': {
      if (typeof m.token !== 'number' || !Number.isInteger(m.token)) return undefined
      if (m.skip === undefined) return { type: 'resolveClash', token: m.token }
      return Array.isArray(m.skip) && m.skip.length <= 1000 && m.skip.every((x) => typeof x === 'string') ? { type: 'resolveClash', token: m.token, skip: m.skip as string[] } : undefined
    }
    case 'dropUris':
      return typeof m.token === 'number' && isString(m.toDir, 4096) && Array.isArray(m.uris) && m.uris.length > 0 && m.uris.length <= 1000 && m.uris.every((u) => isString(u, 4096))
        ? { type: 'dropUris', token: m.token, uris: m.uris as string[], toDir: m.toDir }
        : undefined
    case 'compose':
      return (m.action === 'pick' || m.action === 'replan' || m.action === 'up') &&
        Array.isArray(m.profiles) &&
        m.profiles.length <= 64 &&
        m.profiles.every((p) => isString(p, 128)) &&
        typeof m.rebuild === 'boolean' &&
        engineName(m.engine)
        ? { type: 'compose', action: m.action, profiles: m.profiles as string[], rebuild: m.rebuild, engine: m.engine }
        : undefined
    case 'composeDown':
      return isString(m.group, 512) ? { type: 'composeDown', group: m.group } : undefined
    case 'endSession':
      return isString(m.name, 256) ? { type: 'endSession', name: m.name } : undefined
    case 'browse':
      return oneOf(BROWSE_PURPOSES, m.purpose) && typeof m.token === 'number' && Number.isInteger(m.token)
        ? { type: 'browse', token: m.token, purpose: m.purpose }
        : undefined
    case 'submit': {
      const form = parseForm(m.form)
      return form && typeof m.token === 'number' && Number.isInteger(m.token) ? { type: 'submit', token: m.token, form } : undefined
    }
    default:
      return undefined
  }
}

export function isPage(value: unknown): value is Page {
  return oneOf(PAGES, value)
}
