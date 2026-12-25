// 확장이 wslc 출력을 읽어 만든 화면 모델. webview는 이 모양만 안다(원본 JSON은 모른다).
// 런타임 의존이 없는 타입·상수만 둔다.

export type Health = 'starting' | 'healthy' | 'unhealthy'

/** 게시한 포트 하나. `url`은 한 포트의 TCP일 때만 있다(범위·UDP는 복사만). */
export interface Endpoint {
  hostIp: string
  hostPort: number
  hostPortEnd: number
  containerPort: number
  containerPortEnd: number
  protocol: string
  /** `127.0.0.1:8080` 또는 `localhost:8080-8090` */
  address: string
  /** `80/tcp` */
  target: string
  url?: string
}

export interface ContainerSummary {
  id: string
  name: string
  image: string
  command: string
  /** `running`, `exited`, `created` … */
  state: string
  /** `Up 13 hours (healthy)` 같은 CLI 문구 */
  status: string
  createdAt: string
  runningFor: string
  running: boolean
  paused: boolean
  stopped: boolean
  /** 실행 중이고 상태 검사가 있을 때만 */
  health?: Health
  /** 묶음 라벨(설정의 `haven.groupLabels` 중 처음 값이 있는 것) */
  group?: string
  endpoints: Endpoint[]
  networks: string[]
  volumes: string[]
  /** 종료 코드(`Exited (255) …`에서 읽음). 읽지 못하면 없음 */
  exitCode?: number
  /** WSL 배포판 Docker Engine의 것이면 배포판 이름(없으면 wslc) */
  engine?: string
}

export interface ImageSummary {
  id: string
  repository: string
  tag: string
  /** `저장소:태그`, 태그가 없으면 ID */
  reference: string
  size: string
  sizeBytes?: number
  createdAt: string
  createdSince: string
  containers: number
  dangling: boolean
  engine?: string
}

export interface VolumeSummary {
  name: string
  driver: string
  mountpoint: string
  anonymous: boolean
  group?: string
  engine?: string
  /** 이 볼륨을 쓰는 컨테이너 이름 */
  usedBy: string[]
}

export interface NetworkSummary {
  id: string
  name: string
  driver: string
  internal: boolean
  ipv6: boolean
  builtin: boolean
  createdAt: string
  group?: string
  engine?: string
  usedBy: string[]
}

export interface StatsSample {
  id: string
  name: string
  /** 0–100(코어 수에 따라 100을 넘을 수 있다) */
  cpu?: number
  memPercent?: number
  memUsage: string
  memBytes?: number
  netIO: string
  blockIO: string
  pids: string
  /** 수집 시각(ms) */
  at: number
}

export const ACTIVITY_TYPES = [
  'created',
  'started',
  'exited',
  'removed',
  'renamed',
  'outOfMemory',
  'unhealthy',
  'healthy',
  'imagePulled',
  'imageRemoved',
  'imageTagged',
  'imageUntagged',
  'imageLoaded',
  'volumeCreated',
  'volumeRemoved',
  'networkCreated',
  'networkRemoved',
  'gap',
] as const
export type ActivityType = (typeof ACTIVITY_TYPES)[number]
export type ActivityCategory = 'container' | 'image' | 'volume' | 'network' | 'other'

/** 활동 기록 한 줄(Haven Desktop의 Activity와 같은 뜻). 문구는 화면이 만든다. */
export interface ActivityEntry {
  /** ms */
  time: number
  type: ActivityType
  category: ActivityCategory
  /** 컨테이너·이미지·볼륨·네트워크 이름(없으면 짧은 ID) */
  subject: string
  image?: string
  /** 종료 코드(exited) */
  code?: number
  /** 사용자가 멈춰서 끝난 것(kill 뒤 137·143) — 경고로 보지 않는다 */
  stopped?: boolean
  oldName?: string
  /** 같은 일이 잇달아 일어난 횟수(2 이상일 때만) */
  count?: number
  /** gap: 이벤트 연결이 끊긴 시각(ms). 그동안의 일은 기록되지 않았을 수 있다 */
  since?: number
}

export type Connection =
  | { status: 'checking' }
  | { status: 'ready'; version: string; session?: string }
  | { status: 'missing'; message: string; program: string }
  | { status: 'outdated'; version: string; minimum: string }
  | { status: 'error'; message: string }

export type FileKind = 'dir' | 'file' | 'link' | 'other'

export interface FileEntry {
  name: string
  kind: FileKind
  /** 링크가 폴더를 가리키면 true(들어갈 수 있다) */
  isDir: boolean
  linkTarget?: string
  size: number
  /** ms */
  modified: number
  mode: string
}

export interface HealthLogEntry {
  start: string
  end: string
  exitCode: number
  output: string
}

export interface MountView {
  kind: string
  source: string
  destination: string
  readOnly: boolean
}

export interface ContainerDetail {
  id: string
  name: string
  image: string
  created: string
  state: string
  running: boolean
  paused: boolean
  exitCode: number
  startedAt: string
  finishedAt: string
  health?: {
    status: string
    failingStreak: number
    test: string
    interval?: string
    retries?: number
    log: HealthLogEntry[]
  }
  command: string
  entrypoint: string
  workingDir: string
  user: string
  /** `KEY=***`로 가린 값(설정으로 보이게 할 수 있다) */
  env: string[]
  labels: Record<string, string>
  endpoints: Endpoint[]
  mounts: MountView[]
  networks: { name: string; ipAddress: string; gateway: string; macAddress: string }[]
  /** `on-failure:5`처럼 횟수 제한이 있으면 붙인다 */
  restartPolicy: string
  /** 재시작 정책이 다시 시작한 횟수(wslc는 3.1.0부터 알려 준다). 0이면 없음 */
  restartCount?: number
  memoryLimit?: number
  cpus?: number
}

export interface LogLine {
  stderr: boolean
  timestamp?: string
  text: string
}

/** 화면 이름. 사이드바 내비게이션 순서이기도 하다(Haven Desktop과 같음). */
export const PAGES = ['containers', 'images', 'volumes', 'networks', 'ports', 'activity', 'usage', 'system'] as const
export type Page = (typeof PAGES)[number]

export type Palette = 'vscode' | 'haven'

export type TransferKind = 'files' | 'imageSave' | 'imageLoad' | 'export' | 'import'
export type TransferDirection = 'up' | 'down'
export type TransferStatus = 'running' | 'done' | 'failed' | 'interrupted'

/** 파일 전송 한 항목(wslc 명령 한 번). `from`·`to`는 Windows 경로 또는 컨테이너 경로. */
export interface TransferItem {
  from: string
  to: string
  status: TransferStatus
  size?: number
  error?: string
}

/**
 * 파일 전송 기록(Haven Desktop transfers.rs). 사용자 동작 한 번이 하나다.
 * up = Windows → wslc(올리기·불러오기·가져오기), down = wslc → Windows(받기·저장·내보내기).
 */
export interface TransferEntry {
  id: number
  /** ms */
  started: number
  finished?: number
  kind: TransferKind
  direction: TransferDirection
  /** 컨테이너 이름 또는 이미지 참조 */
  target: string
  /** 같은 이름의 새 컨테이너와 헷갈리지 않게 */
  containerId?: string
  items: TransferItem[]
}

/** 이미지 새 버전 확인 결과(Haven Desktop registry.rs UpdateCheck). */
export type UpdateCheck =
  | { status: 'checking' }
  | { status: 'upToDate' }
  | { status: 'newVersion'; remote: string }
  /** 이 이름으로 받아 온 기록이 없다(이 PC에서 빌드·불러옴, 이름만 붙임) */
  | { status: 'notFromRegistry' }
  /** digest로 고정했거나 이름이 없다 */
  | { status: 'notCheckable' }
  | { status: 'needsLogin' }
  | { status: 'tagGone' }
  | { status: 'failed'; message: string }

/** 사용량 화면의 디스크 부분(Haven Desktop usage_view.rs). 바이트. */
export interface DiskUsage {
  session: string
  vhdxPath?: string
  fileSize?: number
  driveFree?: number
  driveTotal?: number
  guest?: { size: number; used: number; available: number }
  guestError?: string
  reclaimable?: number
}

export const WSLC_SETTING_KEYS = ['cpuCount', 'memorySize', 'maxStorageSize', 'idleTimeout'] as const
export type WslcSettingKey = (typeof WSLC_SETTING_KEYS)[number]

/** wslc 설정 파일의 세션 자원 설정. 값이 없으면 wslc 기본값. */
export interface WslcSettingsView {
  path: string
  values: Partial<Record<WslcSettingKey, string>>
  storagePath?: string
  /** 한 줄 형식이라 고칠 수 없다 */
  flowStyle: boolean
  /** 고친 뒤 세션을 다시 시작해야 한다 */
  changedSinceStart?: boolean
}

/** 경로 막대의 한 칸. */
export interface PathCrumb {
  label: string
  path: string
}

/** 옮길 곳에 같은 이름이 있는 항목(Haven Desktop clash_dialog.rs). */
export interface ClashRow {
  name: string
  /** overwrite: 파일 위의 파일, merge: 폴더 위의 폴더(합침), conflict: 종류가 달라 건너뜀 */
  kind: 'overwrite' | 'merge' | 'conflict'
  source: { isDir: boolean; size?: number; modified?: number }
  target: { isDir: boolean; size?: number; modified?: number }
}

/** Compose 미리 보기(Haven Desktop compose_view.rs). 확장이 읽은 계획을 화면에 보일 만큼만. */
export interface ComposePlanView {
  project: string
  file: string
  services: {
    service: string
    image: string
    container: string
    ports: string[]
    binds: string[]
    /** Docker Engine에서 올릴 때의 바인드 원본(배포판 경로는 적힌 그대로) */
    dockerBinds: string[]
    notes: string[]
    build: boolean
    profiles: string[]
    dependsOn: string[]
  }[]
  networks: { name: string; external: boolean }[]
  volumes: { name: string; external: boolean }[]
  /** wslc로 올릴 때 알릴 것 */
  warnings: string[]
  /** Docker Engine으로 올릴 때 알릴 것. `widening`은 권한이나 접근 범위를 넓히는 설정 */
  docker: { warnings: string[]; widening: string[] }
  profiles: Record<string, string[]>
  activeProfiles: string[]
}

/** 시스템 화면(Haven Desktop 설정 화면의 버전·세션 트리). */
export interface SystemInfo {
  extensionVersion: string
  program: string
  wslcVersion: string
  sessionManagerVersion: string
  kernelVersion: string
  windowsVersion: string
  settingsFile: string
  sessions: { id: number; name: string; creatorPid: number; current: boolean }[]
}
