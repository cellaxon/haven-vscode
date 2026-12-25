// 데모 백엔드(Haven Desktop demo.rs에 해당). 환경 변수 HAVEN_DEMO=1일 때만 쓴다.
// 홈페이지·안내서 화면을 찍을 때 실제 컨테이너 이름이나 사용자 경로가 나오지 않게, 꾸며 낸 프로젝트로
// wslc와 같은 모양의 JSON을 돌려준다. 시작·중지 같은 조작은 메모리 안의 상태만 바꾼다.

import type { FileEntry, LogLine } from '../shared/model'
import type { Backend, InfoResult, RawRow, TerminalCommand } from './wslc/backend'
import type { StreamHandle } from './wslc/runner'

interface DemoContainer {
  id: string
  name: string
  image: string
  project?: string
  service?: string
  state: 'running' | 'exited'
  exit?: number
  health?: 'healthy' | 'unhealthy'
  ports: string
  networks: string
  volumes: string[]
  command: string
  since: string
  cpu: number
  memMiB: number
}

const hex = (seed: string) => {
  let h = 2166136261
  let out = ''
  for (let i = 0; out.length < 64; i++) {
    h ^= seed.charCodeAt(i % seed.length) + i
    h = Math.imul(h, 16777619) >>> 0
    out += h.toString(16).padStart(8, '0')
  }
  return out.slice(0, 64)
}

function containers(): DemoContainer[] {
  const c = (name: string, rest: Omit<DemoContainer, 'id' | 'name'>): DemoContainer => ({ id: hex(name), name, ...rest })
  return [
    c('blog-db-1', { image: 'postgres:16-alpine', project: 'blog', service: 'db', state: 'running', health: 'healthy', ports: '', networks: 'blog_default', volumes: ['blog_db-data'], command: 'docker-entrypoint.sh postgres', since: '3 hours', cpu: 1.8, memMiB: 86 }),
    c('blog-migrate-1', { image: 'node:22-alpine', project: 'blog', service: 'migrate', state: 'exited', exit: 0, ports: '', networks: 'blog_default', volumes: [], command: 'npm run migrate', since: '3 hours', cpu: 0, memMiB: 0 }),
    c('blog-web-1', { image: 'nginx:1.27', project: 'blog', service: 'web', state: 'running', ports: '127.0.0.1:8080->80/tcp', networks: 'blog_default', volumes: [], command: 'nginx -g daemon off;', since: '3 hours', cpu: 0.4, memMiB: 12 }),
    c('shop-api-1', { image: 'shop/api:1.4.2', project: 'shop', service: 'api', state: 'running', health: 'unhealthy', ports: '127.0.0.1:8443->443/tcp', networks: 'shop_default', volumes: ['shop_uploads'], command: '/app/server --port 443', since: '2 hours', cpu: 14.2, memMiB: 312 }),
    c('shop-db-1', { image: 'postgres:16-alpine', project: 'shop', service: 'db', state: 'running', health: 'healthy', ports: '127.0.0.1:5432->5432/tcp', networks: 'shop_default', volumes: ['shop_pg-data'], command: 'docker-entrypoint.sh postgres', since: '2 hours', cpu: 3.1, memMiB: 140 }),
    c('shop-worker-1', { image: 'shop/api:1.4.2', project: 'shop', service: 'worker', state: 'running', ports: '', networks: 'shop_default', volumes: [], command: '/app/worker', since: '2 hours', cpu: 6.5, memMiB: 96 }),
    c('notebook', { image: 'python:3.12-slim', state: 'running', ports: '127.0.0.1:8888->8888/tcp', networks: 'bridge', volumes: ['notebook-home'], command: 'jupyter lab --ip 0.0.0.0', since: '25 minutes', cpu: 8.7, memMiB: 420 }),
    c('nightly-backup', { image: 'alpine:3.20', state: 'exited', exit: 1, ports: '', networks: 'bridge', volumes: [], command: '/backup.sh', since: '9 hours', cpu: 0, memMiB: 0 }),
  ]
}

const IMAGES: [string, string, string, string, number][] = [
  // 저장소, 태그, 크기, 만든 때, 쓰는 컨테이너 수
  ['postgres', '16-alpine', '294MB', '5 weeks ago', 2],
  ['nginx', '1.27', '192MB', '2 months ago', 1],
  ['node', '22-alpine', '161MB', '3 weeks ago', 1],
  ['shop/api', '1.4.2', '118MB', '2 days ago', 2],
  ['python', '3.12-slim', '153MB', '4 weeks ago', 1],
  ['redis', '7-alpine', '41MB', '6 weeks ago', 0],
  ['alpine', '3.20', '8MB', '3 months ago', 1],
  ['<none>', '<none>', '118MB', '5 days ago', 0],
]

const LOGS: Record<string, string[]> = {
  nginx: [
    '172.18.0.1 - - "GET / HTTP/1.1" 200 3412 "-" "Mozilla/5.0"',
    '172.18.0.1 - - "GET /assets/app.css HTTP/1.1" 200 18233 "-" "Mozilla/5.0"',
    '172.18.0.1 - - "GET /posts/hello-wslc HTTP/1.1" 200 5120 "-" "Mozilla/5.0"',
    '172.18.0.1 - - "GET /favicon.ico HTTP/1.1" 404 153 "-" "Mozilla/5.0"',
  ],
  postgres: ['LOG:  checkpoint starting: time', 'LOG:  checkpoint complete: wrote 42 buffers (0.3%)', 'LOG:  database system is ready to accept connections'],
  api: ['INFO  request GET /api/orders 200 12ms', 'INFO  request POST /api/cart 201 31ms', 'WARN  slow query on orders (812ms)', 'ERROR health: upstream payment service timed out'],
  default: ['ready', 'listening on 0.0.0.0'],
}

function logKind(c: DemoContainer): string {
  if (c.image.startsWith('nginx')) return 'nginx'
  if (c.image.startsWith('postgres')) return 'postgres'
  if (c.image.startsWith('shop/api')) return 'api'
  return 'default'
}

const DEMO_FS: Record<string, [string, 'd' | 'f', number][]> = {
  '/': [['app', 'd', 0], ['etc', 'd', 0], ['var', 'd', 0], ['usr', 'd', 0], ['tmp', 'd', 0]],
  '/app': [['config', 'd', 0], ['static', 'd', 0], ['server', 'f', 18_874_368], ['README.md', 'f', 2_140], ['app.yaml', 'f', 812]],
  '/app/config': [['app.yaml', 'f', 812], ['logging.yaml', 'f', 344]],
  '/etc': [['ssl', 'd', 0], ['hosts', 'f', 180], ['alpine-release', 'f', 7], ['nginx.conf', 'f', 640]],
}

export class DemoBackend implements Backend {
  readonly program = 'C:\\Program Files\\WSL\\wslc.exe'
  private list = containers()
  private tick = 0

  private find(id: string): DemoContainer | undefined {
    return this.list.find((c) => c.id === id || c.name === id)
  }

  async version(): Promise<string> {
    return 'wslc 3.0.5.0'
  }
  async info(): Promise<InfoResult> {
    return {
      version: '3.0.5.0',
      settingsFile: 'C:\\Users\\demo\\AppData\\Local\\wslc\\settings.yaml',
      kernelVersion: '6.18.58.1-1',
      windowsVersion: '10.0.26100.4652',
      sessionManagerVersion: '3.0.5',
      sessions: [{ id: 1, name: 'wslc-cli-demo', creatorPid: 11840 }],
    }
  }
  async listContainers(): Promise<RawRow[]> {
    return this.list.map((c) => {
      const labels = c.project ? `com.docker.compose.project=${c.project},com.docker.compose.service=${c.service ?? ''}` : ''
      const status =
        c.state === 'running' ? `Up ${c.since}${c.health ? ` (${c.health})` : ''}` : `Exited (${c.exit ?? 0}) ${c.since} ago`
      return {
        ID: c.id,
        Names: c.name,
        Image: c.image,
        Command: c.command,
        State: c.state,
        Status: status,
        HealthStatus: c.state === 'running' ? (c.health ?? '') : '',
        Labels: labels,
        Mounts: c.volumes.join(','),
        Networks: c.networks,
        Ports: c.ports,
        RunningFor: `${c.since} ago`,
        CreatedAt: '2026-11-27 09:12:44 +0900 KST',
      }
    })
  }
  async listImages(): Promise<RawRow[]> {
    return IMAGES.map(([repo, tag, size, since, used]) => ({
      ID: hex(`${repo}:${tag}`).slice(0, 12),
      Repository: repo,
      Tag: tag,
      Size: size,
      CreatedSince: since,
      CreatedAt: '2026-11-01 10:00:00 +0900 KST',
      Containers: String(used),
    }))
  }
  async listVolumes(): Promise<RawRow[]> {
    const vol = (name: string, project?: string) => ({ Name: name, Driver: 'guest', Mountpoint: `/var/lib/docker/volumes/${name}/_data`, Labels: project ? `com.docker.compose.project=${project}` : '', Scope: 'local' })
    return [vol('blog_db-data', 'blog'), vol('shop_pg-data', 'shop'), vol('shop_uploads', 'shop'), vol('notebook-home'), vol('old-cache')]
  }
  async listNetworks(): Promise<RawRow[]> {
    const net = (name: string, driver = 'bridge', project?: string) => ({ ID: hex(name).slice(0, 12), Name: name, Driver: driver, Internal: 'false', IPv6: 'false', Labels: project ? `com.docker.compose.project=${project}` : '', CreatedAt: '2026-11-27 00:12:01 +0000 UTC' })
    return [net('bridge'), net('host', 'host'), net('none', 'null'), net('blog_default', 'bridge', 'blog'), net('shop_default', 'bridge', 'shop')]
  }
  async stats(): Promise<RawRow[]> {
    this.tick++
    return this.list
      .filter((c) => c.state === 'running')
      .map((c, i) => {
        const wave = Math.sin((this.tick + i * 3) / 2.5) * 0.35 + Math.sin((this.tick + i) / 6.5) * 0.25
        const cpu = Math.max(0.1, c.cpu * (1 + wave))
        const mem = c.memMiB * (1 + wave / 8)
        return {
          ID: c.id,
          Name: c.name,
          CPUPerc: `${cpu.toFixed(2)}%`,
          MemUsage: `${mem.toFixed(1)}MiB / 7.75GiB`,
          MemPerc: `${((mem / 7936) * 100).toFixed(2)}%`,
          NetIO: `${(c.cpu * 3.1).toFixed(1)}MB / ${(c.cpu * 1.7).toFixed(1)}MB`,
          BlockIO: `${(c.memMiB / 3).toFixed(1)}MB / ${(c.memMiB / 9).toFixed(1)}MB`,
          PIDs: 4 + i,
        }
      })
  }
  async inspect(kind: 'container' | 'image' | 'volume' | 'network', id: string): Promise<RawRow[]> {
    if (kind !== 'container') return [{ Id: id, Name: id }]
    const c = this.find(id)
    if (!c) return []
    const ports: Record<string, { HostIp: string; HostPort: string }[]> = {}
    const m = /([\d.]+):(\d+)->(\d+)\/(\w+)/.exec(c.ports)
    if (m) ports[`${m[3]}/${m[4]}`] = [{ HostIp: m[1] ?? '', HostPort: m[2] ?? '' }]
    const failing = c.health === 'unhealthy'
    const log = [0, 1, 2].map((k) => ({
      Start: `2026-11-27T00:${30 - k * 1}:5${k}Z`,
      End: `2026-11-27T00:${30 - k * 1}:5${k}Z`,
      ExitCode: failing && k < 2 ? 1 : 0,
      Output: failing && k < 2 ? 'curl: (7) Failed to connect to localhost port 443' : 'ok',
    }))
    return [
      {
        Id: c.id,
        Name: `/${c.name}`,
        Created: '2026-11-27T00:12:44Z',
        Config: {
          Image: c.image,
          Cmd: c.command.split(' ').slice(1),
          Entrypoint: [c.command.split(' ')[0]],
          Env: ['APP_ENV=production', 'DATABASE_URL=postgres://app:secret@db:5432/app', 'TZ=Asia/Seoul'],
          WorkingDir: c.image.startsWith('shop') ? '/app' : '/',
          User: '',
          Labels: c.project ? { 'com.docker.compose.project': c.project, 'com.docker.compose.service': c.service ?? '' } : {},
          Healthcheck: c.health ? { Test: ['CMD-SHELL', c.image.startsWith('postgres') ? 'pg_isready -U postgres' : 'curl -f https://localhost/health'], Interval: 30e9, Retries: 3 } : undefined,
        },
        HostConfig: { RestartPolicy: { Name: c.project ? 'always' : 'no' }, Memory: c.image.startsWith('shop') ? 512 * 1024 * 1024 : 0, NanoCpus: c.image.startsWith('shop') ? 1.5e9 : 0 },
        Mounts: c.volumes.map((v) => ({ Type: 'volume', Name: v, Source: v, Destination: '/data', ReadWrite: true })),
        NetworkSettings: { Networks: { [c.networks]: { IPAddress: '172.19.0.4', Gateway: '172.19.0.1', MacAddress: '02:42:ac:13:00:04' } } },
        Ports: ports,
        State: {
          Status: c.state,
          Running: c.state === 'running',
          ExitCode: c.exit ?? 0,
          StartedAt: '2026-11-27T00:12:45Z',
          FinishedAt: c.state === 'running' ? '0001-01-01T00:00:00Z' : '2026-11-27T00:42:10Z',
          ...(c.health ? { Health: { Status: c.health, FailingStreak: failing ? 3 : 0, Log: log } } : {}),
        },
      },
    ]
  }
  private set(id: string, change: Partial<DemoContainer>): void {
    const c = this.find(id)
    if (c) Object.assign(c, change)
  }
  async start(id: string): Promise<void> {
    this.set(id, { state: 'running', since: 'Less than a second' })
  }
  async stop(id: string): Promise<void> {
    this.set(id, { state: 'exited', exit: 0, since: 'Less than a second' })
  }
  async restart(id: string): Promise<void> {
    this.set(id, { state: 'running', since: 'Less than a second' })
  }
  async kill(id: string): Promise<void> {
    this.set(id, { state: 'exited', exit: 137, since: 'Less than a second' })
  }
  async remove(id: string): Promise<void> {
    this.list = this.list.filter((c) => c.id !== id && c.name !== id)
  }
  async pruneContainers(): Promise<string> {
    const before = this.list.length
    this.list = this.list.filter((c) => c.state === 'running')
    return `Deleted ${before - this.list.length} containers`
  }
  events(): StreamHandle {
    // 데모에서는 이벤트가 오지 않지만 연결은 살아 있는 것처럼 둔다("Live").
    let close!: () => void
    const done = new Promise<void>((resolve) => (close = resolve))
    return { done, dispose: () => close() }
  }
  logs(id: string, tail: number, follow: boolean, onLine: (line: LogLine) => void): StreamHandle {
    const c = this.find(id)
    const lines = c ? (LOGS[logKind(c)] ?? LOGS.default ?? []) : []
    const base = Date.UTC(2026, 10, 27, 0, 40, 0)
    const count = Math.min(tail, 60)
    let n = 0
    const emit = () => {
      const text = lines[n % lines.length] ?? ''
      onLine({ stderr: text.startsWith('ERROR') || text.startsWith('WARN'), timestamp: new Date(base + n * 4100).toISOString().replace('Z', '000Z'), text })
      n++
    }
    for (let i = 0; i < count; i++) emit()
    let timer: ReturnType<typeof setInterval> | undefined
    let close!: () => void
    const done = new Promise<void>((resolve) => (close = resolve))
    if (follow) timer = setInterval(emit, 1500)
    else close()
    return {
      done,
      dispose: () => {
        if (timer) clearInterval(timer)
        close()
      },
    }
  }
  terminalCommand(): TerminalCommand {
    return { program: 'cmd.exe', args: ['/k', 'echo Haven demo: this would open a shell in the container'] }
  }
  attachCommand(): TerminalCommand {
    return this.terminalCommand()
  }
  private stream(lines: string[], onLine: (line: string) => void): StreamHandle {
    let close!: () => void
    const done = new Promise<void>((resolve) => (close = resolve))
    let i = 0
    const timer = setInterval(() => {
      if (i < lines.length) onLine(lines[i++] ?? '')
      else {
        clearInterval(timer)
        close()
      }
    }, 400)
    return { done, dispose: () => (clearInterval(timer), close()) }
  }
  pull(reference: string, onLine: (line: string) => void): StreamHandle {
    return this.stream([`Pulling ${reference}`, 'a2318d6c47ec: Download complete', 'Digest: sha256:4f3e…', `Status: Downloaded newer image for ${reference}`], onLine)
  }
  push(reference: string, onLine: (line: string) => void): StreamHandle {
    return this.stream([`Pushing ${reference}`, 'Pushed'], onLine)
  }
  build(_args: readonly string[], onLine: (line: string) => void): StreamHandle {
    return this.stream(['#1 [internal] load build definition from Dockerfile', '#5 [2/3] RUN npm ci', '#7 exporting to image', '#7 DONE 0.4s'], onLine)
  }
  async removeImage(): Promise<string> {
    return 'Untagged'
  }
  async pruneImages(): Promise<string> {
    return 'Total reclaimed space: 118MB'
  }
  async tagImage(): Promise<void> {}
  async run(): Promise<string> {
    return hex('new')
  }
  async saveImage(): Promise<void> {}
  async loadImage(): Promise<string> {
    return 'Loaded image: demo:latest'
  }
  async exportContainer(): Promise<void> {}
  async importImage(): Promise<string> {
    return 'sha256:demo'
  }
  async registryLogin(): Promise<string> {
    return 'Login Succeeded'
  }
  async registryLogout(): Promise<string> {
    return 'Removed login credentials'
  }
  async composeStep(): Promise<string> {
    return ''
  }
  async guestDf(): Promise<string> {
    return 'Filesystem 1B-blocks Used Available Use% Mounted on\n/dev/sdc 107374182400 6012954214 101361228186 6% /var/lib/docker\n'
  }
  async terminateSession(): Promise<void> {}
  async createVolume(): Promise<string> {
    return 'demo-volume'
  }
  async removeVolume(): Promise<void> {}
  async pruneVolumes(): Promise<string> {
    return 'Deleted Volumes: old-cache'
  }
  async createNetwork(): Promise<void> {}
  async removeNetwork(): Promise<void> {}
  async pruneNetworks(): Promise<string> {
    return ''
  }
  async connectNetwork(): Promise<void> {}
  async disconnectNetwork(): Promise<void> {}
  async listDir(_id: string, path: string): Promise<FileEntry[]> {
    const entries = DEMO_FS[path] ?? []
    return entries.map(([name, kind, size]) => ({ name, kind: kind === 'd' ? 'dir' : 'file', isDir: kind === 'd', size, modified: Date.UTC(2026, 10, 20, 9, 12), mode: kind === 'd' ? 'drwxr-xr-x' : '-rw-r--r--' }))
  }
  async copyFromContainer(): Promise<void> {}
  async copyToContainer(): Promise<void> {}
}

/** 파일 창 왼쪽(Windows)에 보일 꾸민 폴더. */
export const DEMO_LOCAL: Record<string, [string, boolean, number][]> = {
  '': [['C:\\', true, 0], ['D:\\', true, 0]],
  'C:\\Projects\\shop': [['config', true, 0], ['backup', true, 0], ['compose.yaml', false, 1_204], ['Dockerfile', false, 512], ['app.yaml', false, 812], ['seed.sql', false, 3_993]],
  'C:\\Projects\\shop\\config': [['app.yaml', false, 812], ['nginx.conf', false, 640]],
  'C:\\Projects\\shop\\backup': [['2026-11-26.sql', false, 48_220]],
}
