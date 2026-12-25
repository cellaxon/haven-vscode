// wslc `--format json` 출력 읽기(wslc-core model.rs·endpoints.rs·files.rs 이식).
//
// CLI는 숫자까지 문자열로 내보내는 경우가 많다. 모르는 필드는 무시하고 빠진 필드는 기본값으로
// 둔다(버전이 바뀌어도 최대한 읽기 위함). 한 줄이라도 JSON이 아니면 오류로 알린다. 목록이 일부만
// 보이는 것보다 형식 변화를 알리는 편이 낫다.

import type {
  ContainerDetail,
  ContainerSummary,
  Endpoint,
  FileEntry,
  Health,
  ImageSummary,
  LogLine,
  NetworkSummary,
  StatsSample,
  VolumeSummary,
} from '../../shared/model'
import { WslcError } from './errors'
import { displayKey, qualify } from '../../shared/engine-keys'

type Json = Record<string, unknown>

function str(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

function num(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const n = Number(value.trim())
    return Number.isFinite(n) ? n : 0
  }
  return 0
}

function obj(value: unknown): Json {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {}
}

function arr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/** 한 줄에 JSON 객체 하나씩인 출력. 빈 줄은 건너뛴다. */
export function parseJsonLines(output: string): Json[] {
  const out: Json[] = []
  const lines = output.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? '').trim()
    if (line.length === 0) continue
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch (error) {
      // 줄 내용은 넣지 않는다. 라벨·환경 변수 값(암호 등)이 들어 있을 수 있다.
      throw WslcError.parse(`${(error as Error).message} (line ${i + 1}, ${line.length} bytes)`)
    }
    out.push(obj(value))
  }
  return out
}

/** `inspect`의 출력(배열 또는 객체 하나). */
export function parseJsonDocument(output: string): Json[] {
  const text = output.trim()
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    throw WslcError.parse(`${(error as Error).message} (${text.length} bytes)`)
  }
  return Array.isArray(value) ? value.map(obj) : [obj(value)]
}

/**
 * `Labels` 문자열(`k=v,k2=v2`)을 나눈다. 값 안에 JSON이 들어 있는 라벨
 * (`com.microsoft.wsl.container.metadata={"V1":{…}}`)이 있으므로 괄호·따옴표 안의 쉼표에서는 나누지 않는다.
 */
export function parseLabels(text: string): Record<string, string> {
  const parts: string[] = []
  let depth = 0
  let inQuotes = false
  let escaped = false
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQuotes) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inQuotes = false
      continue
    }
    if (ch === '"') inQuotes = true
    else if (ch === '{' || ch === '[') depth++
    else if (ch === '}' || ch === ']') depth = Math.max(0, depth - 1)
    else if (ch === ',' && depth === 0) {
      parts.push(text.slice(start, i))
      start = i + 1
    }
  }
  parts.push(text.slice(start))
  const labels: Record<string, string> = {}
  for (const part of parts) {
    const item = part.trim()
    if (item.length === 0) continue
    const eq = item.indexOf('=')
    if (eq < 0) labels[item] = ''
    else labels[item.slice(0, eq).trim()] = item.slice(eq + 1)
  }
  return labels
}

function splitList(text: string): string[] {
  return text
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

export function parseHealth(text: string): Health | undefined {
  const value = text.trim().toLowerCase()
  return value === 'starting' || value === 'healthy' || value === 'unhealthy' ? value : undefined
}

/** 첫 번째로 값이 있는 묶음 라벨. */
export function groupOf(labels: Record<string, string>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = labels[key]
    if (value) return value
  }
  return undefined
}

// ── 포트 ────────────────────────────────────────────────────────────────

const MAX_RANGE = 64

function portRange(text: string): [number, number] | undefined {
  const t = text.trim()
  const dash = t.indexOf('-')
  const parse = (s: string) => {
    if (!/^\d{1,5}$/.test(s.trim())) return undefined
    const n = Number(s.trim())
    return n <= 65535 ? n : undefined
  }
  if (dash < 0) {
    const p = parse(t)
    return p === undefined ? undefined : [p, p]
  }
  const a = parse(t.slice(0, dash))
  const b = parse(t.slice(dash + 1))
  return a !== undefined && b !== undefined && a <= b ? [a, b] : undefined
}

function isIp(text: string): boolean {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(text)) return text.split('.').every((p) => Number(p) <= 255)
  return /^[0-9a-fA-F:]+$/.test(text) && text.includes(':')
}

function isAnyAddress(ip: string): boolean {
  return ip === '' || ip === '0.0.0.0' || ip === '::'
}

function makeEndpoint(hostIp: string, hosts: [number, number], targets: [number, number], protocol: string): Endpoint {
  const host = isAnyAddress(hostIp) ? 'localhost' : hostIp.includes(':') ? `[${hostIp}]` : hostIp
  const range = hosts[0] !== hosts[1]
  const address = range ? `${host}:${hosts[0]}-${hosts[1]}` : `${host}:${hosts[0]}`
  const target = targets[0] === targets[1] ? `${targets[0]}/${protocol}` : `${targets[0]}-${targets[1]}/${protocol}`
  const endpoint: Endpoint = {
    hostIp,
    hostPort: hosts[0],
    hostPortEnd: hosts[1],
    containerPort: targets[0],
    containerPortEnd: targets[1],
    protocol,
    address,
    target,
  }
  if (protocol === 'tcp' && !range) {
    const scheme = targets[0] === 443 || targets[0] === 8443 ? 'https' : 'http'
    endpoint.url = `${scheme}://${address}`
  }
  return endpoint
}

/**
 * 목록의 `Ports` 글(`127.0.0.1:18080->80/tcp, [::]:80->80/tcp`)에서 게시한 포트를 읽는다.
 * 게시하지 않은 포트(`80/tcp`)는 빼고, 모든 주소에 묶인 IPv4·IPv6 쌍은 하나로 합친다.
 * 주소 자리는 IP일 때만 받는다("열기"가 엉뚱한 곳을 열지 않게).
 */
export function parsePorts(text: string): Endpoint[] {
  const out: Endpoint[] = []
  const keys = new Set<string>()
  for (const item of splitList(text)) {
    const arrow = item.indexOf('->')
    if (arrow < 0) continue
    const host = item.slice(0, arrow).trim()
    const target = item.slice(arrow + 2).trim()
    const slash = target.indexOf('/')
    const targetPorts = slash < 0 ? target : target.slice(0, slash)
    const protocol = slash < 0 ? 'tcp' : target.slice(slash + 1).trim().toLowerCase()
    if (protocol !== 'tcp' && protocol !== 'udp' && protocol !== 'sctp') continue
    const colon = host.lastIndexOf(':')
    const ip = colon < 0 ? '' : host.slice(0, colon).replace(/^\[/, '').replace(/\]$/, '')
    const hostPorts = colon < 0 ? host : host.slice(colon + 1)
    if (ip !== '' && !isIp(ip)) continue
    const hosts = portRange(hostPorts)
    const targets = portRange(targetPorts)
    if (!hosts || !targets) continue
    const span = hosts[1] - hosts[0]
    const candidates: Endpoint[] = []
    if (span > 0 && span === targets[1] - targets[0] && span < MAX_RANGE) {
      for (let i = 0; i <= span; i++) {
        candidates.push(makeEndpoint(ip, [hosts[0] + i, hosts[0] + i], [targets[0] + i, targets[0] + i], protocol))
      }
    } else {
      candidates.push(makeEndpoint(ip, hosts, targets, protocol))
    }
    for (const e of candidates) {
      const key = [e.hostPort, e.hostPortEnd, e.protocol, e.containerPort, e.containerPortEnd, isAnyAddress(e.hostIp) ? '' : e.hostIp].join('|')
      if (keys.has(key)) continue
      keys.add(key)
      out.push(e)
    }
  }
  out.sort((a, b) => a.hostPort - b.hostPort || a.protocol.localeCompare(b.protocol) || a.hostIp.localeCompare(b.hostIp))
  return out
}

// ── 목록 ────────────────────────────────────────────────────────────────

export function toContainer(raw: Json, groupKeys: readonly string[]): ContainerSummary {
  const state = str(raw.State)
  const status = str(raw.Status)
  const lower = state.toLowerCase()
  const running = lower === 'running' || lower === 'paused'
  const paused = lower === 'paused' || status.endsWith('(Paused)')
  const stopped = lower === 'exited' || lower === 'created' || lower === 'dead'
  const labels = parseLabels(str(raw.Labels))
  const exit = /^Exited \((-?\d+)\)/.exec(status)
  const summary: ContainerSummary = {
    id: str(raw.ID),
    // `Names`는 쉼표로 여러 개일 수 있다. 첫 이름을 쓴다.
    name: displayKey(splitList(str(raw.Names))[0] ?? str(raw.ID).slice(0, 12)),
    image: str(raw.Image),
    command: str(raw.Command),
    state,
    status,
    createdAt: str(raw.CreatedAt),
    runningFor: str(raw.RunningFor),
    running,
    paused,
    stopped,
    endpoints: parsePorts(str(raw.Ports)),
    networks: splitList(str(raw.Networks)),
    // `--no-trunc`의 Mounts는 바인드 경로(`/mnt/{guid}`)와 볼륨 이름을 섞어 준다. 볼륨만.
    volumes: splitList(str(raw.Mounts)).filter((m) => !m.startsWith('/')),
  }
  // Docker Engine의 목록에는 HealthStatus가 없어 Status 글(`Up 2 hours (healthy)`)에서 읽는다.
  const healthText = str(raw.HealthStatus) || (/\((healthy|unhealthy)\)|\(health: (starting)\)/.exec(status)?.slice(1).find(Boolean) ?? '')
  const health = running ? parseHealth(healthText) : undefined
  if (health) summary.health = health
  const group = groupOf(labels, groupKeys)
  if (group) summary.group = group
  if (exit?.[1] !== undefined) summary.exitCode = Number(exit[1])
  const engine = str(raw.Engine)
  if (engine) summary.engine = engine
  return summary
}

export function imageReference(repository: string, tag: string, id: string): string {
  if (repository === '' || repository === '<none>') return id
  if (tag === '' || tag === '<none>') return repository
  return `${repository}:${tag}`
}

export function toImage(raw: Json): ImageSummary {
  const engine = str(raw.Engine)
  const own = (key: string) => (engine ? qualify(engine, key) : key)
  const id = str(raw.ID)
  const repository = str(raw.Repository)
  const tag = str(raw.Tag)
  const size = str(raw.Size)
  const image: ImageSummary = {
    id: own(id),
    repository,
    tag,
    reference: own(imageReference(repository, tag, id)),
    size,
    createdAt: str(raw.CreatedAt),
    createdSince: str(raw.CreatedSince),
    containers: Math.max(0, Math.trunc(num(raw.Containers))),
    dangling: repository === '<none>' || tag === '<none>',
  }
  const bytes = parseSize(size)
  if (bytes !== undefined) image.sizeBytes = bytes
  if (engine) image.engine = engine
  return image
}

export function toVolume(raw: Json, containers: readonly ContainerSummary[], groupKeys: readonly string[]): VolumeSummary {
  const name = str(raw.Name)
  const labels = parseLabels(str(raw.Labels))
  const volume: VolumeSummary = {
    name,
    driver: str(raw.Driver),
    mountpoint: str(raw.Mountpoint),
    anonymous: 'com.docker.volume.anonymous' in labels,
    usedBy: containers.filter((c) => c.volumes.includes(name)).map((c) => c.name),
  }
  const group = groupOf(labels, groupKeys)
  if (group) volume.group = group
  if (str(raw.Engine)) volume.engine = str(raw.Engine)
  return volume
}

export const BUILTIN_NETWORKS = ['bridge', 'host', 'none'] as const

export function toNetwork(raw: Json, containers: readonly ContainerSummary[], groupKeys: readonly string[]): NetworkSummary {
  const name = str(raw.Name)
  const labels = parseLabels(str(raw.Labels))
  const network: NetworkSummary = {
    id: str(raw.ID),
    name,
    driver: str(raw.Driver),
    internal: str(raw.Internal).toLowerCase() === 'true',
    ipv6: str(raw.IPv6).toLowerCase() === 'true',
    builtin: (BUILTIN_NETWORKS as readonly string[]).includes(displayKey(name)),
    createdAt: str(raw.CreatedAt),
    usedBy: containers.filter((c) => c.networks.includes(name)).map((c) => c.name),
  }
  const group = groupOf(labels, groupKeys)
  if (group) network.group = group
  if (str(raw.Engine)) network.engine = str(raw.Engine)
  return network
}

// ── 통계 ────────────────────────────────────────────────────────────────

export function parsePercent(text: string): number | undefined {
  const value = text.trim().replace(/%$/, '').trim()
  if (value === '') return undefined
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}

const SIZE_UNITS: Record<string, number> = {
  '': 1,
  B: 1,
  kB: 1e3,
  KB: 1e3,
  MB: 1e6,
  GB: 1e9,
  TB: 1e12,
  KiB: 1024,
  MiB: 1024 ** 2,
  GiB: 1024 ** 3,
  TiB: 1024 ** 4,
}

/** `120.9MiB`, `1.11kB`, `0B` → 바이트. 이진·십진 단위를 모두 읽는다. */
export function parseSize(text: string): number | undefined {
  const match = /^\s*(\d+(?:\.\d+)?)\s*([A-Za-z]*)\s*$/.exec(text)
  if (!match?.[1]) return undefined
  const factor = SIZE_UNITS[match[2] ?? '']
  if (factor === undefined) return undefined
  return Math.round(Number(match[1]) * factor)
}

export function toStats(raw: Json, at: number): StatsSample {
  const memUsage = str(raw.MemUsage)
  const sample: StatsSample = {
    id: str(raw.ID),
    name: str(raw.Name),
    memUsage,
    netIO: str(raw.NetIO),
    blockIO: str(raw.BlockIO),
    pids: str(raw.PIDs),
    at,
  }
  const cpu = parsePercent(str(raw.CPUPerc))
  if (cpu !== undefined) sample.cpu = cpu
  const mem = parsePercent(str(raw.MemPerc))
  if (mem !== undefined) sample.memPercent = mem
  const used = parseSize(memUsage.split('/')[0] ?? '')
  if (used !== undefined) sample.memBytes = used
  return sample
}

// ── 로그 ────────────────────────────────────────────────────────────────

/** 터미널 제어 문자(ANSI CSI·OSC)를 지운다. 탭은 남긴다. */
export function stripAnsi(text: string): string {
  return text
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
    .replace(/\u001b[@-Z\\-_]/g, '')
    .replace(/[\u0000-\u0008\u000a-\u001f\u007f]/g, '')
}

/** `wslc logs --timestamps`의 한 줄. 시각처럼 생기지 않았으면 줄 전체를 본문으로 둔다. */
export function parseLogLine(stderr: boolean, line: string): LogLine {
  const space = line.indexOf(' ')
  if (space >= 20) {
    const head = line.slice(0, space)
    if (/^\d/.test(head) && head[10] === 'T' && head.endsWith('Z')) {
      return { stderr, timestamp: head, text: stripAnsi(line.slice(space + 1)) }
    }
  }
  return { stderr, text: stripAnsi(line) }
}

// ── 파일 목록 ──────────────────────────────────────────────────────────

/**
 * 컨테이너 안 폴더 목록 스크립트. 경로는 스크립트 글에 넣지 않고 위치 인자(`$1`)로 넘긴다.
 * - 항목마다 `<종류>|<크기>|<수정 시각>|<권한>|<이름>` (이름이 맨 끝이라 `|`가 있어도 된다)
 * - 링크마다 `@L\t<폴더면 d>\t<대상>\t<이름>`
 */
export const LIST_SCRIPT = `cd -- "$1" || exit 2
[ -r . ] || { echo "$1: Permission denied" >&2; exit 3; }
set -- * .[!.]* ..?*
stat -c '%F|%s|%Y|%A|%n' -- "$@" 2>/dev/null
for f do
  if [ -L "$f" ]; then
    d=; [ -d "$f" ] && d=d
    printf '@L\\t%s\\t%s\\t%s\\n' "$d" "$(readlink -- "$f")" "$f"
  fi
done
exit 0`

const LINK_PREFIX = '@L\t'

/** 폴더가 먼저, 그 안에서는 이름 순. */
export function parseListing(output: string): FileEntry[] {
  const lines = output.split(/\r?\n/)
  const links = new Map<string, { toDir: boolean; target: string }>()
  for (const line of lines) {
    if (!line.startsWith(LINK_PREFIX)) continue
    const [flag, target, ...rest] = line.slice(LINK_PREFIX.length).split('\t')
    const name = rest.join('\t')
    if (name) links.set(name, { toDir: flag === 'd', target: target ?? '' })
  }
  const entries: FileEntry[] = []
  for (const line of lines) {
    if (line.startsWith(LINK_PREFIX) || line.length === 0) continue
    const parts = line.split('|')
    if (parts.length < 5) continue
    const [kindText = '', size = '0', modified = '0', mode = ''] = parts
    const name = parts.slice(4).join('|')
    if (!name) continue
    let entry: FileEntry
    if (kindText === 'directory') {
      entry = { name, kind: 'dir', isDir: true, size: 0, modified: 0, mode }
    } else if (kindText === 'symbolic link') {
      const link = links.get(name)
      entry = { name, kind: 'link', isDir: link?.toDir ?? false, size: 0, modified: 0, mode }
      if (link?.target) entry.linkTarget = link.target
    } else {
      entry = { name, kind: kindText.includes('regular') ? 'file' : 'other', isDir: false, size: 0, modified: 0, mode }
    }
    entry.size = Number(size) || 0
    entry.modified = (Number(modified) || 0) * 1000
    entries.push(entry)
  }
  entries.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
  return entries
}

// ── 상세 ────────────────────────────────────────────────────────────────

function commandText(value: unknown): string {
  if (typeof value === 'string') return value
  return arr(value)
    .map((part) => {
      const s = str(part)
      return /^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`
    })
    .join(' ')
}

function nanos(value: unknown): string | undefined {
  const n = num(value)
  if (n <= 0) return undefined
  const seconds = n / 1e9
  return seconds >= 60 && seconds % 60 === 0 ? `${seconds / 60}m` : `${seconds}s`
}

function portsFromInspect(ports: Json): Endpoint[] {
  const items: string[] = []
  for (const [target, bindings] of Object.entries(ports)) {
    for (const b of arr(bindings).map(obj)) {
      const ip = str(b.HostIp)
      const host = ip.includes(':') ? `[${ip}]` : ip
      items.push(`${host ? `${host}:` : ''}${str(b.HostPort)}->${target}`)
    }
  }
  return parsePorts(items.join(','))
}

/** `KEY=VALUE` → `KEY=***`. */
export function maskEnv(entry: string): string {
  const eq = entry.indexOf('=')
  return eq < 0 ? entry : `${entry.slice(0, eq)}=***`
}

export function toContainerDetail(raw: Json, revealEnv: boolean): ContainerDetail {
  const state = obj(raw.State)
  const config = obj(raw.Config)
  const host = obj(raw.HostConfig)
  const network = obj(raw.NetworkSettings)
  const ports = Object.keys(obj(raw.Ports)).length > 0 ? obj(raw.Ports) : obj(network.Ports)
  const restart = obj(host.RestartPolicy)
  const status = str(state.Status)
  const detail: ContainerDetail = {
    id: str(raw.Id) || str(raw.ID),
    name: str(raw.Name).replace(/^\//, ''),
    image: str(config.Image) || str(raw.Image),
    created: str(raw.Created),
    state: status,
    running: state.Running === true,
    paused: state.Paused === true || status === 'paused',
    exitCode: num(state.ExitCode),
    startedAt: str(state.StartedAt),
    finishedAt: str(state.FinishedAt),
    command: commandText(config.Cmd),
    entrypoint: commandText(config.Entrypoint),
    workingDir: str(config.WorkingDir),
    user: str(config.User),
    env: arr(config.Env).map(str).map((e) => (revealEnv ? e : maskEnv(e))),
    labels: Object.fromEntries(Object.entries(obj(config.Labels)).map(([k, v]) => [k, str(v)])),
    endpoints: portsFromInspect(ports),
    mounts: arr(raw.Mounts)
      .map(obj)
      .map((m) => ({
        kind: str(m.Type),
        source: str(m.Name) || str(m.Source),
        destination: str(m.Destination),
        readOnly: m.RW === false || m.ReadWrite === false,
      })),
    networks: Object.entries(obj(network.Networks)).map(([name, value]) => {
      const n = obj(value)
      return { name, ipAddress: str(n.IPAddress), gateway: str(n.Gateway), macAddress: str(n.MacAddress) }
    }),
    restartPolicy: typeof host.RestartPolicy === 'string' ? host.RestartPolicy : str(restart.Name) || 'no',
  }
  const retries = num(restart.MaximumRetryCount)
  if (detail.restartPolicy === 'on-failure' && retries > 0) detail.restartPolicy += `:${retries}`
  const restarts = num(raw.RestartCount)
  if (restarts > 0) detail.restartCount = restarts
  const memory = num(host.Memory)
  if (memory > 0) detail.memoryLimit = memory
  const cpus = num(host.NanoCpus)
  if (cpus > 0) detail.cpus = cpus / 1e9
  const health = obj(state.Health)
  const check = obj(config.Healthcheck)
  if (Object.keys(health).length > 0 || Object.keys(check).length > 0) {
    const test = arr(check.Test).map(str)
    const shown = test[0] === 'CMD-SHELL' ? test.slice(1).join(' ') : test[0] === 'CMD' ? commandText(test.slice(1)) : test.join(' ')
    detail.health = {
      status: str(health.Status),
      failingStreak: num(health.FailingStreak),
      test: shown,
      log: arr(health.Log)
        .map(obj)
        .map((l) => ({ start: str(l.Start), end: str(l.End), exitCode: num(l.ExitCode), output: str(l.Output).trim() })),
    }
    const interval = nanos(check.Interval)
    if (interval) detail.health.interval = interval
    if (num(check.Retries) > 0) detail.health.retries = num(check.Retries)
  }
  return detail
}
