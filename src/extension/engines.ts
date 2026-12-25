// WSL 배포판의 Docker Engine(wslc-core docker.rs·engine.rs 이식).
//
// - DockerCli: `wsl.exe -d <배포판> --exec docker …`로 docker CLI를 부른다(셸을 거치지 않는다).
//   docker의 `--format json` 출력은 wslc와 필드 이름이 같아 같은 파서로 읽는다. 명령 이름(`container ls`,
//   `rm`)과 Windows 경로(→ `/mnt/c/…`)를 바꿔 넘긴다. wslc 세션 전용 기능(세션 끝내기·세션 디스크)은 없다.
// - MultiBackend: wslc와 켠 Docker 엔진들을 한 Backend로 묶는다. Docker 객체의 키에는 엔진을 붙여
//   (`docker@Ubuntu-24.04::web`) wslc 객체와 섞이지 않게 하고, 조작은 접두어로 엔진을 골라 접두어를 뗀 값으로 부른다.
//   wslc 객체는 접두어가 없어 지금까지의 설정·기록과 그대로 맞는다.

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { displayKey, qualify, splitKey } from '../shared/engine-keys'
import { tr } from '../shared/i18n'
import type { FileEntry, LogLine } from '../shared/model'
import { writeViaPartial, type Backend, type InfoResult, type RawRow, type TerminalCommand, type WslcEvent } from './wslc/backend'
import { WslcError } from './wslc/errors'
import { LIST_SCRIPT, parseJsonDocument, parseJsonLines, parseListing, parseLogLine } from './wslc/parse'
import { FILE_TIMEOUT_MS, LONG_TIMEOUT_MS, Runner, type CommandLogger, type StreamHandle } from './wslc/runner'
import { checkContainerPath, checkHostPath, checkImageRef, checkObjectId, checkServer, checkShell } from './wslc/validate'

// ── 키 ────────────────────────────────────────────────────────────────

const PROJECT_LABEL = 'com.docker.compose.project'

/** 화면에서 받은 ID·이름: wslc 것이거나 접두어 + 유효한 ID. */
export function isEngineKey(key: string): boolean {
  const split = splitKey(key)
  const raw = split ? split[1] : key
  if (split && !isDistroName(split[0])) return false
  return /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(raw)
}

// ── 배포판 ────────────────────────────────────────────────────────────

/** 배포판 이름: 글자·숫자·`.`·`_`·`-`만, `-`로 시작하지 않는다(wsl.exe 옵션으로 읽히지 않게). */
export function isDistroName(name: string): boolean {
  return name.length > 0 && name.length <= 64 && !name.startsWith('-') && /^[A-Za-z0-9._-]+$/.test(name)
}

export function checkDistro(name: string): string {
  if (!isDistroName(name)) throw new WslcError('invalid', tr(`배포판 이름으로 쓸 수 없습니다: ${name}`, `Not a valid distribution name: ${name}`))
  return name
}

const PROBE_TIMEOUT_MS = 30_000
/** Docker Desktop이 만드는 배포판. 대상이 아니므로 찾기에서 뺀다. */
const DOCKER_DESKTOP_DISTROS = ['docker-desktop', 'docker-desktop-data']

export function wslExe(env: NodeJS.ProcessEnv = process.env): string {
  const candidate = env.SystemRoot ? join(env.SystemRoot, 'System32', 'wsl.exe') : undefined
  return candidate && existsSync(candidate) ? candidate : 'wsl.exe'
}

export function parseDistroList(out: string): string[] {
  return out
    .split(/\r?\n/)
    // WSL_UTF8을 모르는 오래된 wsl.exe는 UTF-16으로 쓴다. 그때 남는 NUL을 지운다.
    .map((l) => l.replace(/\0/g, '').trim())
    .filter((l) => l && !DOCKER_DESKTOP_DISTROS.includes(l) && isDistroName(l))
}

/** 설치된 배포판(Docker Desktop 것 제외). 배포판을 켜지 않는다. */
export async function listDistros(log?: CommandLogger): Promise<string[]> {
  return parseDistroList(await new Runner(wslExe(), [], log).run(['--list', '--quiet'], { timeoutMs: PROBE_TIMEOUT_MS }))
}

export type DockerStatus =
  | { status: 'ready'; version: string }
  | { status: 'notInstalled' }
  | { status: 'noPermission' }
  | { status: 'daemonDown' }
  | { status: 'failed'; message: string }

export function classifyFailure(message: string): DockerStatus {
  const lower = message.toLowerCase()
  if (lower.includes('execvpe(docker)') || lower.includes('docker: not found')) return { status: 'notInstalled' }
  if (lower.includes('permission denied')) return { status: 'noPermission' }
  if (lower.includes('cannot connect to the docker daemon') || lower.includes('is the docker daemon running')) return { status: 'daemonDown' }
  return { status: 'failed', message: message.trim() }
}

export function describeStatus(s: DockerStatus): string {
  switch (s.status) {
    case 'ready':
      return `Docker Engine ${s.version}`
    case 'notInstalled':
      return tr('Docker Engine이 설치되어 있지 않습니다.', "Docker Engine isn't installed.")
    case 'noPermission':
      return tr(
        '기본 사용자가 Docker에 접근할 수 없습니다. 배포판에서 `sudo usermod -aG docker $USER`를 실행한 뒤 배포판을 다시 시작하세요.',
        "The default user can't reach Docker. In the distribution, run `sudo usermod -aG docker $USER` and restart the distribution.",
      )
    case 'daemonDown':
      return tr('Docker 데몬이 실행 중이 아닙니다. 배포판에서 `sudo service docker start`로 시작하세요.', "The Docker daemon isn't running. Start it in the distribution with `sudo service docker start`.")
    case 'failed':
      return s.message
  }
}

// ── 경로 ──────────────────────────────────────────────────────────────

/** `C:\a b\x.tar` → `<root>c/a b/x.tar`. 드라이브 문자로 시작하지 않으면 undefined. */
export function toLinuxPath(mountRoot: string, path: string): string | undefined {
  const m = /^([A-Za-z]):[\\/]?(.*)$/.exec(path.trim())
  if (!m?.[1]) return undefined
  const rest = (m[2] ?? '').replace(/\\/g, '/').replace(/\/+$/, '')
  return `${mountRoot}${m[1].toLowerCase()}${rest ? `/${rest}` : ''}`
}

/** `wslpath -u 'C:\'`의 출력(`/mnt/c/`) → 드라이브 연결 위치(`/mnt/`). */
export function mountRootFrom(out: string): string | undefined {
  const m = /^(\/(?:.*\/)?)c\/?$/i.exec(out.trim())
  return m?.[1]
}

/** `\\wsl.localhost\<배포판>\home\x` 또는 `\\wsl$\<배포판>\…`이 그 배포판 안의 파일이면 그 안의 경로. */
export function wslUncInside(path: string, distro: string): string | undefined {
  const m = /^\\\\wsl(?:\.localhost|\$)\\([^\\]+)(\\.*)?$/i.exec(path)
  if (!m || m[1]?.toLowerCase() !== distro.toLowerCase()) return undefined
  return (m[2] ?? '\\').replace(/\\/g, '/')
}

/** `--volume` 값의 호스트 쪽이 Windows 경로(`C:\x:/y[:ro]`)면 [호스트, 나머지]. */
function splitWindowsHost(value: string): [string, string] | undefined {
  if (!/^[A-Za-z]:[\\/]/.test(value)) return undefined
  const at = value.indexOf(':', 2)
  return at < 0 ? undefined : [value.slice(0, at), value.slice(at)]
}

const RUN_SWITCHES = new Set(['-P', '--publish-all', '--detach', '-d', '--rm', '--interactive', '-i', '--tty', '-t', '-it', '--init', '--privileged', '--read-only', '--no-healthcheck'])

// ── Docker CLI ────────────────────────────────────────────────────────

/** wslc 모양의 목록 행에 엔진 정보를 붙인다(이름·라벨 값도 접두어로 묶어 엔진이 다른 같은 이름이 섞이지 않게). */
function qualifyRow(distro: string, row: RawRow, fields: readonly string[]): RawRow {
  const out: RawRow = { ...row, Engine: distro }
  for (const field of fields) {
    const value = row[field]
    if (typeof value === 'string' && value) {
      out[field] = value
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean)
        .map((v) => qualify(distro, v))
        .join(',')
    }
  }
  return out
}

export class DockerCli implements Backend {
  readonly distro: string
  readonly program: string
  private readonly runner: Runner
  private readonly log: CommandLogger | undefined
  private mountRoot: string | undefined

  constructor(distro: string, log?: CommandLogger) {
    this.distro = checkDistro(distro)
    this.program = wslExe()
    this.log = log
    this.runner = new Runner(this.program, ['-d', this.distro, '--exec', 'docker'], log)
  }

  /** 배포판의 Docker를 확인한다. 배포판이 멈춰 있으면 켠다(몇 초 걸릴 수 있다). */
  async probe(): Promise<DockerStatus> {
    try {
      const version = (await this.runner.run(['version', '--format', '{{.Server.Version}}'], { timeoutMs: PROBE_TIMEOUT_MS })).trim()
      return version ? { status: 'ready', version } : { status: 'daemonDown' }
    } catch (error) {
      return classifyFailure((error as Error).message)
    }
  }

  private async root(): Promise<string> {
    if (this.mountRoot) return this.mountRoot
    const out = await new Runner(this.program, ['-d', this.distro, '--exec'], this.log).run(['wslpath', '-u', 'C:\\'], { timeoutMs: PROBE_TIMEOUT_MS })
    const root = mountRootFrom(out)
    if (!root) {
      throw new WslcError('exit', tr(`배포판에서 Windows 드라이브 위치를 알 수 없습니다: ${out.trim()}`, `Couldn't find where the distribution mounts Windows drives: ${out.trim()}`))
    }
    this.mountRoot = root
    return root
  }

  /** Windows 절대 경로 → 배포판 경로. 같은 배포판 안의 UNC 경로는 그 안의 경로로. */
  async linuxPath(path: string): Promise<string> {
    const inside = wslUncInside(path.trim(), this.distro)
    if (inside) return inside
    const converted = toLinuxPath(await this.root(), checkHostPath(path))
    if (!converted) throw new WslcError('invalid', tr(`드라이브 문자로 시작하는 경로만 쓸 수 있습니다: ${path}`, `Only paths that start with a drive letter can be used: ${path}`))
    return converted
  }

  /** wslc 모양 인자를 docker 인자로 바꾼다(경로, 볼륨 드라이버). */
  async dockerize(args: readonly string[]): Promise<string[]> {
    const out: string[] = []
    const isRun = args[0] === 'run'
    const isBuild = args[0] === 'build'
    const isVolumeCreate = args[0] === 'volume' && args[1] === 'create'
    for (let i = 0; i < args.length; i++) {
      const arg = args[i] ?? ''
      if (isRun && out.length > 1 && !arg.startsWith('-')) {
        // 옵션이 아닌 첫 인자가 이미지다. 그 뒤는 컨테이너 명령이므로 그대로 둔다.
        out.push(...args.slice(i))
        break
      }
      const next = args[i + 1]
      if ((arg === '--volume' || arg === '-v') && next !== undefined) {
        const host = splitWindowsHost(next)
        out.push(arg, host ? `${await this.linuxPath(host[0])}${host[1]}` : next)
        i++
      } else if ((arg === '--env-file' || (arg === '--file' && isBuild)) && next !== undefined) {
        out.push(arg, await this.linuxPath(next))
        i++
      } else if (arg === '--driver' && isVolumeCreate) {
        // wslc의 guest 볼륨이 Docker의 기본(local)이다. vhd 볼륨은 Docker에 없다.
        if (next !== undefined && next !== 'guest') {
          throw new WslcError('invalid', tr(`Docker Engine에서는 '${next}' 볼륨을 만들 수 없습니다.`, `Docker Engine can't create a '${next}' volume.`))
        }
        i++
      } else if (isRun && arg.startsWith('-') && !arg.includes('=') && !RUN_SWITCHES.has(arg) && next !== undefined) {
        out.push(arg, next)
        i++
      } else {
        out.push(arg)
      }
    }
    if (isBuild) {
      // 예전 빌더(buildx 없는 배포판 docker.io)는 --progress를 받지 않는다. 진행 출력은 어느 쪽이든 줄 단위로 온다.
      const at = out.indexOf('--progress')
      if (at >= 0) out.splice(at, 2)
    }
    if (isBuild && out.length > 0) {
      // 마지막 인자가 빌드 컨텍스트(폴더)다.
      out[out.length - 1] = await this.linuxPath(out[out.length - 1] ?? '')
    }
    return out
  }

  private unsupported(what: string): WslcError {
    return new WslcError('invalid', tr(`Docker Engine에는 없는 기능입니다: ${what}`, `Not available with Docker Engine: ${what}`))
  }

  async version(): Promise<string> {
    return (await this.runner.run(['version', '--format', '{{.Server.Version}}'], { timeoutMs: PROBE_TIMEOUT_MS })).trim()
  }
  async info(): Promise<InfoResult> {
    throw this.unsupported('info')
  }
  async listContainers(): Promise<RawRow[]> {
    return parseJsonLines(await this.runner.run(['container', 'ls', '--all', '--no-trunc', '--format', 'json']))
  }
  async listImages(): Promise<RawRow[]> {
    return parseJsonLines(await this.runner.run(['image', 'ls', '--format', 'json']))
  }
  async listVolumes(): Promise<RawRow[]> {
    return parseJsonLines(await this.runner.run(['volume', 'ls', '--format', 'json']))
  }
  async listNetworks(): Promise<RawRow[]> {
    return parseJsonLines(await this.runner.run(['network', 'ls', '--format', 'json']))
  }
  async stats(): Promise<RawRow[]> {
    return parseJsonLines(await this.runner.run(['stats', '--no-stream', '--no-trunc', '--format', 'json']))
  }
  async inspect(kind: 'container' | 'image' | 'volume' | 'network', id: string): Promise<RawRow[]> {
    const target = kind === 'image' ? checkImageRef(id) : checkObjectId(id)
    const args = kind === 'container' ? ['container', 'inspect', target] : [kind, 'inspect', target]
    return parseJsonDocument(await this.runner.run(args))
  }
  async start(id: string): Promise<void> {
    await this.runner.run(['start', checkObjectId(id)])
  }
  async stop(id: string): Promise<void> {
    await this.runner.run(['stop', checkObjectId(id)], { timeoutMs: LONG_TIMEOUT_MS })
  }
  async restart(id: string): Promise<void> {
    await this.runner.run(['restart', checkObjectId(id)], { timeoutMs: LONG_TIMEOUT_MS })
  }
  async kill(id: string): Promise<void> {
    await this.runner.run(['kill', checkObjectId(id)])
  }
  async remove(id: string, options: { force: boolean; volumes: boolean }): Promise<void> {
    const args = ['rm']
    if (options.volumes) args.push('--volumes')
    if (options.force) args.push('--force')
    args.push(checkObjectId(id))
    await this.runner.run(args, { timeoutMs: LONG_TIMEOUT_MS })
  }
  async pruneContainers(): Promise<string> {
    throw this.unsupported(tr('정리(정리는 wslc만 합니다)', 'prune (prune only touches wslc)'))
  }
  events(onEvent: (event: WslcEvent) => void): StreamHandle {
    return this.runner.stream(['events', '--format', '{{json .}}'], (source, line) => {
      if (source !== 'stdout' || !line.trim()) return
      try {
        const raw = JSON.parse(line) as Record<string, unknown>
        const actor = (raw.Actor ?? {}) as Record<string, unknown>
        const attributes = (actor.Attributes ?? {}) as Record<string, unknown>
        onEvent({
          kind: String(raw.Type ?? ''),
          action: String(raw.Action ?? ''),
          id: String(actor.ID ?? ''),
          attributes: Object.fromEntries(Object.entries(attributes).map(([k, v]) => [k, String(v)])),
          time: Number(raw.time) || Math.floor(Date.now() / 1000),
        })
      } catch {
        // 줄에는 라벨 값이 들어 있으므로 내용은 남기지 않는다.
      }
    })
  }
  logs(id: string, tail: number, follow: boolean, onLine: (line: LogLine) => void): StreamHandle {
    const args = ['logs', '--timestamps', '--tail', String(Math.max(0, Math.trunc(tail)))]
    if (follow) args.push('--follow')
    args.push(checkObjectId(id))
    return this.runner.stream(args, (source, line) => onLine(parseLogLine(source === 'stderr', line)))
  }
  terminalCommand(id: string, shell: string): TerminalCommand {
    return { program: this.program, args: this.runner.args(['exec', '--interactive', '--tty', checkObjectId(id), checkShell(shell)]) }
  }
  attachCommand(id: string): TerminalCommand {
    return { program: this.program, args: this.runner.args(['attach', checkObjectId(id)]) }
  }
  pull(reference: string, onLine: (line: string) => void): StreamHandle {
    return this.runner.stream(['pull', checkImageRef(reference)], (_, line) => onLine(line.trimEnd()))
  }
  push(reference: string, onLine: (line: string) => void): StreamHandle {
    return this.runner.stream(['push', checkImageRef(reference)], (_, line) => onLine(line.trimEnd()))
  }
  build(args: readonly string[], onLine: (line: string) => void): StreamHandle {
    // 경로를 바꾸는 데 배포판에 물어야 하므로, 바꾼 뒤 스트림을 띄우는 핸들을 만든다.
    let inner: StreamHandle | undefined
    let disposed = false
    const done = (async () => {
      const converted = await this.dockerize(args)
      if (disposed) return
      inner = this.runner.stream(converted, (_, line) => onLine(line.trimEnd()))
      await inner.done
    })()
    done.catch(() => undefined)
    return {
      done,
      dispose: () => {
        disposed = true
        inner?.dispose()
      },
    }
  }
  async removeImage(reference: string, force: boolean): Promise<string> {
    const args = ['rmi']
    if (force) args.push('--force')
    args.push(checkImageRef(reference))
    return (await this.runner.run(args)).trim()
  }
  async pruneImages(): Promise<string> {
    throw this.unsupported(tr('정리(정리는 wslc만 합니다)', 'prune (prune only touches wslc)'))
  }
  async tagImage(source: string, target: string): Promise<void> {
    await this.runner.run(['tag', checkImageRef(source), checkImageRef(target)])
  }
  async run(args: readonly string[]): Promise<string> {
    const out = await this.runner.run(await this.dockerize(args), { timeoutMs: LONG_TIMEOUT_MS })
    return out.trim().split(/\r?\n/).pop() ?? ''
  }
  // 저장·내보내기는 wslc와 같이 `.partial`에 쓰고 다 되면 바꿔 넣는다(실패·취소 때 있던 파일을 덮거나 반쪽 파일을 남기지 않게).
  async saveImage(reference: string, path: string, signal?: AbortSignal): Promise<void> {
    const ref = checkImageRef(reference)
    await writeViaPartial(checkHostPath(path), async (partial) =>
      this.runner.run(['save', '--output', await this.linuxPath(partial), ref], signal ? { timeoutMs: FILE_TIMEOUT_MS, signal } : { timeoutMs: FILE_TIMEOUT_MS }),
    )
  }
  async loadImage(path: string, signal?: AbortSignal): Promise<string> {
    const source = await this.linuxPath(path)
    return (await this.runner.run(['load', '--quiet', '--input', source], signal ? { timeoutMs: FILE_TIMEOUT_MS, signal } : { timeoutMs: FILE_TIMEOUT_MS })).trim()
  }
  async exportContainer(id: string, path: string, signal?: AbortSignal): Promise<void> {
    const target = checkObjectId(id)
    await writeViaPartial(checkHostPath(path), async (partial) =>
      this.runner.run(['export', '--output', await this.linuxPath(partial), target], signal ? { timeoutMs: FILE_TIMEOUT_MS, signal } : { timeoutMs: FILE_TIMEOUT_MS }),
    )
  }
  async importImage(path: string, reference: string, signal?: AbortSignal): Promise<string> {
    const args = ['import', await this.linuxPath(path)]
    if (reference.trim()) args.push(checkImageRef(reference))
    const out = await this.runner.run(args, signal ? { timeoutMs: FILE_TIMEOUT_MS, signal } : { timeoutMs: FILE_TIMEOUT_MS })
    return out.trim().split(/\r?\n/).pop() ?? ''
  }
  async registryLogin(server: string, username: string, password: string): Promise<string> {
    if (!/^[^\s-][^\s]*$/.test(username)) throw new WslcError('invalid', `Invalid user name: ${username}`)
    const args = ['login', '--username', username, '--password-stdin']
    if (server.trim()) args.push(checkServer(server))
    return (await this.runner.run(args, { stdin: password })).trim()
  }
  async registryLogout(server: string): Promise<string> {
    const args = ['logout']
    if (server.trim()) args.push(checkServer(server))
    return (await this.runner.run(args)).trim()
  }
  async guestDf(): Promise<string> {
    throw this.unsupported(tr('세션 디스크', 'session disk'))
  }
  async composeStep(): Promise<string> {
    throw this.unsupported('compose step')
  }
  /**
   * 배포판의 `docker compose`로 올리고 내린다(Haven Desktop과 같음: Docker 엔진 프로젝트는 그 배포판의 Compose).
   * 프로젝트 이름은 Compose 규칙(소문자·숫자·`_`·`-`)만, 파일은 배포판 경로로 바꿔 넘긴다.
   */
  composeUp(project: string, file: string, profiles: readonly string[], build: boolean, onLine: (line: string) => void): StreamHandle {
    let inner: StreamHandle | undefined
    let disposed = false
    const done = (async () => {
      if (!/^[a-z0-9][a-z0-9_-]*$/.test(project)) throw new WslcError('invalid', `Invalid project name: ${project}`)
      const args = ['compose', '-p', project, '-f', await this.linuxPath(file)]
      for (const p of profiles) if (/^[A-Za-z0-9_.-]+$/.test(p)) args.push('--profile', p)
      args.push('up', '-d')
      if (build) args.push('--build')
      if (disposed) return
      inner = this.runner.stream(args, (_, line) => onLine(line.trimEnd()))
      await inner.done
    })()
    done.catch(() => undefined)
    return { done, dispose: () => { disposed = true; inner?.dispose() } }
  }
  async composeDown(project: string, volumes: boolean): Promise<string> {
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(project)) throw new WslcError('invalid', `Invalid project name: ${project}`)
    return (await this.runner.run(['compose', '-p', project, 'down', ...(volumes ? ['--volumes'] : [])], { timeoutMs: LONG_TIMEOUT_MS })).trim()
  }
  async terminateSession(): Promise<void> {
    throw this.unsupported(tr('세션 종료', 'end session'))
  }
  async createVolume(args: readonly string[]): Promise<string> {
    return (await this.runner.run(await this.dockerize(args))).trim()
  }
  async removeVolume(name: string): Promise<void> {
    await this.runner.run(['volume', 'rm', checkObjectId(name)])
  }
  async pruneVolumes(): Promise<string> {
    throw this.unsupported(tr('정리(정리는 wslc만 합니다)', 'prune (prune only touches wslc)'))
  }
  async createNetwork(args: readonly string[]): Promise<void> {
    await this.runner.run(await this.dockerize(args))
  }
  async removeNetwork(name: string): Promise<void> {
    await this.runner.run(['network', 'rm', checkObjectId(name)])
  }
  async pruneNetworks(): Promise<string> {
    throw this.unsupported(tr('정리(정리는 wslc만 합니다)', 'prune (prune only touches wslc)'))
  }
  async connectNetwork(network: string, container: string): Promise<void> {
    await this.runner.run(['network', 'connect', checkObjectId(network), checkObjectId(container)])
  }
  async disconnectNetwork(network: string, container: string): Promise<void> {
    await this.runner.run(['network', 'disconnect', checkObjectId(network), checkObjectId(container)])
  }
  async listDir(id: string, path: string): Promise<FileEntry[]> {
    return parseListing(await this.runner.run(['exec', checkObjectId(id), 'sh', '-c', LIST_SCRIPT, 'sh', checkContainerPath(path)]))
  }
  async copyFromContainer(id: string, path: string, hostDir: string, signal?: AbortSignal): Promise<void> {
    const target = await this.linuxPath(hostDir)
    await this.runner.run(['cp', '--quiet', `${checkObjectId(id)}:${checkContainerPath(path)}`, target], signal ? { timeoutMs: FILE_TIMEOUT_MS, signal } : { timeoutMs: FILE_TIMEOUT_MS })
  }
  async copyToContainer(id: string, hostPath: string, dir: string, signal?: AbortSignal): Promise<void> {
    const source = await this.linuxPath(hostPath)
    await this.runner.run(['cp', '--quiet', source, `${checkObjectId(id)}:${checkContainerPath(dir)}`], signal ? { timeoutMs: FILE_TIMEOUT_MS, signal } : { timeoutMs: FILE_TIMEOUT_MS })
  }
}

// ── 여러 엔진 ─────────────────────────────────────────────────────────

/** 여러 스트림을 하나로: 모두 끝나야 끝나고, 하나라도 실패하면 실패한다. */
function mergeStreams(handles: StreamHandle[]): StreamHandle {
  const done = Promise.all(handles.map((h) => h.done)).then(() => undefined)
  done.catch(() => undefined)
  return { done, dispose: () => handles.forEach((h) => h.dispose()) }
}

export class MultiBackend implements Backend {
  wslc: Backend
  private dockers = new Map<string, DockerCli>()

  constructor(wslc: Backend) {
    this.wslc = wslc
  }

  /** wslc 경로·세션 설정이 바뀌었을 때(Docker 엔진은 그대로 둔다). */
  replaceWslc(wslc: Backend): void {
    this.wslc = wslc
  }

  get dockerList(): DockerCli[] {
    return [...this.dockers.values()]
  }

  get program(): string {
    return this.wslc.program
  }

  setDockers(dockers: DockerCli[]): void {
    this.dockers = new Map(dockers.map((d) => [d.distro, d]))
  }

  get distros(): string[] {
    return [...this.dockers.keys()]
  }

  /** 새로 만들 엔진. `distro`가 비면 wslc. */
  engine(distro: string | undefined): Backend {
    if (!distro) return this.wslc
    const docker = this.dockers.get(distro)
    if (!docker) throw new WslcError('invalid', tr(`켜 둔 Docker 엔진이 아닙니다: ${distro}`, `Not an enabled Docker engine: ${distro}`))
    return docker
  }

  /** 키의 엔진과 접두어를 뗀 키. */
  route(key: string): [Backend, string] {
    const split = splitKey(key)
    return split ? [this.engine(split[0]), split[1]] : [this.wslc, key]
  }

  /** 목록: wslc 것은 그대로, Docker 것은 키에 접두어를 붙여 모은다. 꺼진 엔진의 실패가 wslc 목록을 막지 않는다. */
  private async gather(read: (b: Backend) => Promise<RawRow[]>, fields: readonly string[]): Promise<RawRow[]> {
    const own = await read(this.wslc)
    const others = await Promise.all(
      [...this.dockers.values()].map(async (d) => {
        try {
          return (await read(d)).map((row) => qualifyRow(d.distro, row, fields))
        } catch {
          return []
        }
      }),
    )
    return [...own, ...others.flat()]
  }

  version(): Promise<string> {
    return this.wslc.version()
  }
  info(): Promise<InfoResult> {
    return this.wslc.info()
  }
  async listContainers(): Promise<RawRow[]> {
    const rows = await this.gather((b) => b.listContainers(), ['ID', 'Names', 'Networks', 'Mounts'])
    // Compose 프로젝트 라벨 값에도 엔진을 붙여, 두 엔진의 같은 프로젝트 이름이 한 묶음이 되지 않게 한다.
    return rows.map((row) => {
      const distro = typeof row.Engine === 'string' ? row.Engine : undefined
      if (!distro || typeof row.Labels !== 'string') return row
      return { ...row, Labels: row.Labels.replace(new RegExp(`(^|,)${PROJECT_LABEL}=([^,]*)`), (_, lead: string, value: string) => `${lead}${PROJECT_LABEL}=${value} · ${distro}`) }
    })
  }
  listImages(): Promise<RawRow[]> {
    return this.gather((b) => b.listImages(), [])
  }
  listVolumes(): Promise<RawRow[]> {
    return this.gather((b) => b.listVolumes(), ['Name'])
  }
  listNetworks(): Promise<RawRow[]> {
    return this.gather((b) => b.listNetworks(), ['ID', 'Name'])
  }
  stats(): Promise<RawRow[]> {
    return this.gather((b) => b.stats(), ['ID'])
  }
  inspect(kind: 'container' | 'image' | 'volume' | 'network', id: string): Promise<RawRow[]> {
    const [b, raw] = this.route(id)
    return b.inspect(kind, raw)
  }
  start(id: string): Promise<void> {
    const [b, raw] = this.route(id)
    return b.start(raw)
  }
  stop(id: string): Promise<void> {
    const [b, raw] = this.route(id)
    return b.stop(raw)
  }
  restart(id: string): Promise<void> {
    const [b, raw] = this.route(id)
    return b.restart(raw)
  }
  kill(id: string): Promise<void> {
    const [b, raw] = this.route(id)
    return b.kill(raw)
  }
  remove(id: string, options: { force: boolean; volumes: boolean }): Promise<void> {
    const [b, raw] = this.route(id)
    return b.remove(raw, options)
  }
  /** 정리는 wslc만 한다(Haven Desktop과 같음). */
  pruneContainers(): Promise<string> {
    return this.wslc.pruneContainers()
  }
  events(onEvent: (event: WslcEvent) => void): StreamHandle {
    const handles = [this.wslc.events(onEvent)]
    for (const d of this.dockers.values()) {
      handles.push(
        d.events((e) => onEvent({ ...e, id: qualify(d.distro, e.id), attributes: { ...e.attributes, ...(e.attributes.name ? { name: `${e.attributes.name} · ${d.distro}` } : {}) } })),
      )
    }
    // Docker 엔진 쪽 스트림이 끊겨도 wslc 쪽을 끊김으로 보지 않는다(wslc 스트림의 끝만 따른다).
    const [own, ...rest] = handles
    return { done: (own as StreamHandle).done, dispose: () => [own, ...rest].forEach((h) => h?.dispose()) }
  }
  logs(id: string, tail: number, follow: boolean, onLine: (line: LogLine) => void): StreamHandle {
    const [b, raw] = this.route(id)
    return b.logs(raw, tail, follow, onLine)
  }
  terminalCommand(id: string, shell: string): TerminalCommand {
    const [b, raw] = this.route(id)
    return b.terminalCommand(raw, shell)
  }
  attachCommand(id: string): TerminalCommand {
    const [b, raw] = this.route(id)
    return b.attachCommand(raw)
  }
  pull(reference: string, onLine: (line: string) => void): StreamHandle {
    const [b, raw] = this.route(reference)
    return b.pull(raw, onLine)
  }
  push(reference: string, onLine: (line: string) => void): StreamHandle {
    const [b, raw] = this.route(reference)
    return b.push(raw, onLine)
  }
  build(args: readonly string[], onLine: (line: string) => void): StreamHandle {
    return this.wslc.build(args, onLine)
  }
  removeImage(reference: string, force: boolean): Promise<string> {
    const [b, raw] = this.route(reference)
    return b.removeImage(raw, force)
  }
  pruneImages(all: boolean): Promise<string> {
    return this.wslc.pruneImages(all)
  }
  tagImage(source: string, target: string): Promise<void> {
    const [b, raw] = this.route(source)
    return b.tagImage(raw, displayKey(target))
  }
  run(args: readonly string[]): Promise<string> {
    return this.wslc.run(args)
  }
  saveImage(reference: string, path: string, signal?: AbortSignal): Promise<void> {
    const [b, raw] = this.route(reference)
    return b.saveImage(raw, path, signal)
  }
  loadImage(path: string, signal?: AbortSignal): Promise<string> {
    return this.wslc.loadImage(path, signal)
  }
  exportContainer(id: string, path: string, signal?: AbortSignal): Promise<void> {
    const [b, raw] = this.route(id)
    return b.exportContainer(raw, path, signal)
  }
  importImage(path: string, reference: string, signal?: AbortSignal): Promise<string> {
    return this.wslc.importImage(path, reference, signal)
  }
  registryLogin(server: string, username: string, password: string): Promise<string> {
    return this.wslc.registryLogin(server, username, password)
  }
  registryLogout(server: string): Promise<string> {
    return this.wslc.registryLogout(server)
  }
  guestDf(): Promise<string> {
    return this.wslc.guestDf()
  }
  composeStep(args: readonly string[]): Promise<string> {
    return this.wslc.composeStep(args)
  }
  terminateSession(name: string): Promise<void> {
    return this.wslc.terminateSession(name)
  }
  createVolume(args: readonly string[]): Promise<string> {
    return this.wslc.createVolume(args)
  }
  removeVolume(name: string): Promise<void> {
    const [b, raw] = this.route(name)
    return b.removeVolume(raw)
  }
  pruneVolumes(all: boolean): Promise<string> {
    return this.wslc.pruneVolumes(all)
  }
  createNetwork(args: readonly string[]): Promise<void> {
    return this.wslc.createNetwork(args)
  }
  removeNetwork(name: string): Promise<void> {
    const [b, raw] = this.route(name)
    return b.removeNetwork(raw)
  }
  pruneNetworks(): Promise<string> {
    return this.wslc.pruneNetworks()
  }
  connectNetwork(network: string, container: string): Promise<void> {
    const [b, net] = this.route(network)
    const [b2, raw] = this.route(container)
    if (b !== b2) throw new WslcError('invalid', tr('다른 엔진의 네트워크에는 연결할 수 없습니다.', "Can't connect to a network of another engine."))
    return b.connectNetwork(net, raw)
  }
  disconnectNetwork(network: string, container: string): Promise<void> {
    const [b, net] = this.route(network)
    return b.disconnectNetwork(net, this.route(container)[1])
  }
  listDir(id: string, path: string): Promise<FileEntry[]> {
    const [b, raw] = this.route(id)
    return b.listDir(raw, path)
  }
  copyFromContainer(id: string, path: string, hostDir: string, signal?: AbortSignal): Promise<void> {
    const [b, raw] = this.route(id)
    return b.copyFromContainer(raw, path, hostDir, signal)
  }
  copyToContainer(id: string, hostPath: string, dir: string, signal?: AbortSignal): Promise<void> {
    const [b, raw] = this.route(id)
    return b.copyToContainer(raw, hostPath, dir, signal)
  }
}

export { mergeStreams, displayKey, qualify, splitKey }
