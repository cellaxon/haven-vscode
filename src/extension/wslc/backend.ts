// 화면이 쓰는 wslc 조작(wslc-core의 Backend trait 이식).
// 시험에서 가짜 구현으로 바꿔 끼울 수 있게 인터페이스로 둔다. 목록은 wslc가 준 JSON 행 그대로
// 돌려주고, 화면 모델로 바꾸는 일은 store가 parse.ts로 한다(가짜 백엔드도 같은 파서를 거친다).

import { rename, rm } from 'node:fs/promises'
import { tr } from '../../shared/i18n'
import { WslcError } from './errors'
import { checkImportFile, checkLoadFile } from './tar-peek'
import { GUEST_DATA_PATH } from '../disk'
import { allowedStep } from '../compose'
import { LIST_SCRIPT, parseJsonDocument, parseJsonLines, parseListing, parseLogLine } from './parse'
import { FILE_TIMEOUT_MS, LONG_TIMEOUT_MS, type Runner, type StreamHandle } from './runner'
import { checkContainerPath, checkHostPath, checkImageRef, checkObjectId, checkServer, checkSessionName, checkShell } from './validate'
import type { FileEntry, LogLine } from '../../shared/model'

export type RawRow = Record<string, unknown>

export interface InfoResult {
  version: string
  settingsFile: string
  kernelVersion: string
  windowsVersion: string
  sessionManagerVersion: string
  sessions: { id: number; name: string; creatorPid: number }[]
}

export interface WslcEvent {
  kind: string
  action: string
  id: string
  attributes: Record<string, string>
  /** 초 */
  time: number
}

export interface TerminalCommand {
  program: string
  args: string[]
}

export interface Backend {
  /** wslc 실행 파일 경로(시스템 화면·진단용) */
  readonly program: string
  /** `wslc --version`의 첫 줄. 예: `wslc 3.0.5.0`. */
  version(): Promise<string>
  info(): Promise<InfoResult>
  listContainers(): Promise<RawRow[]>
  listImages(): Promise<RawRow[]>
  listVolumes(): Promise<RawRow[]>
  listNetworks(): Promise<RawRow[]>
  stats(): Promise<RawRow[]>
  inspect(kind: 'container' | 'image' | 'volume' | 'network', id: string): Promise<RawRow[]>

  start(id: string): Promise<void>
  stop(id: string): Promise<void>
  restart(id: string): Promise<void>
  kill(id: string): Promise<void>
  remove(id: string, options: { force: boolean; volumes: boolean }): Promise<void>
  pruneContainers(): Promise<string>

  /** 실시간 이벤트. 핸들을 버리면 구독을 끝낸다. */
  events(onEvent: (event: WslcEvent) => void): StreamHandle
  logs(id: string, tail: number, follow: boolean, onLine: (line: LogLine) => void): StreamHandle
  terminalCommand(id: string, shell: string): TerminalCommand
  attachCommand(id: string): TerminalCommand

  /** 진행 상황을 줄 단위로 보낸다. 핸들을 버리면 중단한다. */
  pull(reference: string, onLine: (line: string) => void): StreamHandle
  push(reference: string, onLine: (line: string) => void): StreamHandle
  build(args: readonly string[], onLine: (line: string) => void): StreamHandle
  removeImage(reference: string, force: boolean): Promise<string>
  pruneImages(all: boolean): Promise<string>
  tagImage(source: string, target: string): Promise<void>
  /** 백그라운드로 만들고 시작한다. 만든 컨테이너 ID. */
  run(args: readonly string[]): Promise<string>
  saveImage(reference: string, path: string, signal?: AbortSignal): Promise<void>
  loadImage(path: string, signal?: AbortSignal): Promise<string>
  /** 멈춘 컨테이너의 파일 시스템을 tar로 내보낸다. */
  exportContainer(id: string, path: string, signal?: AbortSignal): Promise<void>
  /** 파일 시스템 tar를 이미지로 가져온다. 만든 이미지(출력 마지막 줄). */
  importImage(path: string, reference: string, signal?: AbortSignal): Promise<string>
  registryLogin(server: string, username: string, password: string): Promise<string>
  registryLogout(server: string): Promise<string>

  /** Compose 실행 단계(허용한 꼴만: run·start·stop·remove·restart·network create/connect/remove·volume create). */
  composeStep(args: readonly string[]): Promise<string>
  /** 세션 안 컨테이너 데이터 디스크의 `df -B1` 출력. */
  guestDf(): Promise<string>
  /** 세션을 끝낸다. 그 세션의 컨테이너가 모두 멈춘다. */
  terminateSession(name: string): Promise<void>

  createVolume(args: readonly string[]): Promise<string>
  removeVolume(name: string): Promise<void>
  pruneVolumes(all: boolean): Promise<string>
  createNetwork(args: readonly string[]): Promise<void>
  removeNetwork(name: string): Promise<void>
  pruneNetworks(): Promise<string>
  connectNetwork(network: string, container: string): Promise<void>
  disconnectNetwork(network: string, container: string): Promise<void>

  listDir(id: string, path: string): Promise<FileEntry[]>
  copyFromContainer(id: string, path: string, hostDir: string, signal?: AbortSignal): Promise<void>
  copyToContainer(id: string, hostPath: string, dir: string, signal?: AbortSignal): Promise<void>
}

/**
 * `run`이 `<path>.partial`에 쓰게 한 뒤 성공하면 `path`로 바꾸고, 실패하면 임시 파일을 지운다
 * (wslc 3.0.5는 실패해도 0바이트 파일을 남긴다. 반쯤 쓴 파일이 진짜 결과처럼 남지 않게).
 */
export async function writeViaPartial(path: string, run: (partial: string) => Promise<unknown>): Promise<void> {
  const partial = `${path}.partial`
  await rm(partial, { force: true })
  try {
    await run(partial)
    await rename(partial, path).catch((error: Error) => {
      throw new WslcError('exit', tr(`다 쓴 파일을 ${path}(으)로 옮기지 못했습니다: ${error.message}`, `Couldn't move the finished file to ${path}: ${error.message}`))
    })
  } catch (error) {
    await rm(partial, { force: true }).catch(() => undefined)
    throw error
  }
}

function fileOptions(signal?: AbortSignal) {
  return signal ? { timeoutMs: FILE_TIMEOUT_MS, signal } : { timeoutMs: FILE_TIMEOUT_MS }
}

function lastLine(text: string): string {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  return lines[lines.length - 1] ?? ''
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''
}

/** `create`·`run` 같은 인자 묶음은 각 양식(forms.ts)이 검사해 만든다. 여기서는 첫 낱말만 확인한다. */
function expectVerb(args: readonly string[], verbs: readonly string[][]): readonly string[] {
  const ok = verbs.some((verb) => verb.every((word, i) => args[i] === word))
  if (!ok) throw new WslcError('invalid', `Unexpected command: ${args.slice(0, 2).join(' ')}`)
  return args
}

export class Wslc implements Backend {
  private readonly runner: Runner

  constructor(runner: Runner) {
    this.runner = runner
  }

  get program(): string {
    return this.runner.program
  }

  async version(): Promise<string> {
    const out = await this.runner.run(['--version'])
    return out.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? ''
  }

  async info(): Promise<InfoResult> {
    const [doc] = parseJsonDocument(await this.runner.run(['info', '--format', 'json']))
    const client = (doc?.Client ?? {}) as Record<string, unknown>
    const server = (doc?.Server ?? {}) as Record<string, unknown>
    const sessions = Array.isArray(server.Sessions) ? (server.Sessions as Record<string, unknown>[]) : []
    return {
      version: str(client.Version),
      settingsFile: str(client.SettingsFile),
      kernelVersion: str(client.KernelVersion),
      windowsVersion: str(client.WindowsVersion),
      sessionManagerVersion: str(server.SessionManagerVersion),
      sessions: sessions.map((s) => ({ id: Number(s.ID) || 0, name: str(s.Name), creatorPid: Number(s.CreatorPid) || 0 })),
    }
  }

  async listContainers(): Promise<RawRow[]> {
    return parseJsonLines(await this.runner.run(['list', '--all', '--no-trunc', '--format', 'json']))
  }

  async listImages(): Promise<RawRow[]> {
    return parseJsonLines(await this.runner.run(['images', '--format', 'json']))
  }

  async listVolumes(): Promise<RawRow[]> {
    return parseJsonLines(await this.runner.run(['volume', 'list', '--format', 'json']))
  }

  async listNetworks(): Promise<RawRow[]> {
    return parseJsonLines(await this.runner.run(['network', 'list', '--format', 'json']))
  }

  async stats(): Promise<RawRow[]> {
    return parseJsonLines(await this.runner.run(['stats', '--no-trunc', '--format', 'json']))
  }

  async inspect(kind: 'container' | 'image' | 'volume' | 'network', id: string): Promise<RawRow[]> {
    const target = kind === 'image' ? checkImageRef(id) : checkObjectId(id)
    const args =
      kind === 'container'
        ? ['inspect', '--type', 'container', '--format', 'json', target]
        : kind === 'image'
          ? ['image', 'inspect', target]
          : [kind, 'inspect', target]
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
    const args = ['remove']
    if (options.volumes) args.push('--volumes')
    if (options.force) args.push('--force')
    args.push(checkObjectId(id))
    // --force는 실행 중인 컨테이너를 먼저 멈추므로 중지만큼 걸릴 수 있다.
    await this.runner.run(args, { timeoutMs: LONG_TIMEOUT_MS })
  }

  async pruneContainers(): Promise<string> {
    // --force: 표준 입력이 없으므로 확인 질문을 건너뛴다(확장이 먼저 확인을 받는다).
    return (await this.runner.run(['container', 'prune', '--force'], { timeoutMs: LONG_TIMEOUT_MS })).trim()
  }

  events(onEvent: (event: WslcEvent) => void): StreamHandle {
    return this.runner.stream(['events', '--format', 'json'], (source, line) => {
      if (source !== 'stdout' || line.trim() === '') return
      let raw: Record<string, unknown>
      try {
        raw = JSON.parse(line) as Record<string, unknown>
      } catch {
        // 줄에는 라벨 값이 들어 있으므로 내용은 남기지 않는다.
        return
      }
      const actor = (raw.Actor ?? {}) as Record<string, unknown>
      const attributes = (actor.Attributes ?? {}) as Record<string, unknown>
      onEvent({
        kind: str(raw.Type),
        action: str(raw.Action),
        id: str(actor.ID),
        attributes: Object.fromEntries(Object.entries(attributes).map(([k, v]) => [k, str(v)])),
        time: Number(raw.time) || Math.floor(Date.now() / 1000),
      })
    })
  }

  logs(id: string, tail: number, follow: boolean, onLine: (line: LogLine) => void): StreamHandle {
    const args = ['logs', '--timestamps', '--tail', String(Math.max(0, Math.trunc(tail)))]
    if (follow) args.push('--follow')
    args.push(checkObjectId(id))
    // 컨테이너의 표준 출력·오류가 각각 wslc의 표준 출력·오류로 나온다.
    return this.runner.stream(args, (source, line) => onLine(parseLogLine(source === 'stderr', line)))
  }

  terminalCommand(id: string, shell: string): TerminalCommand {
    return {
      program: this.runner.program,
      args: this.runner.args(['exec', '--interactive', '--tty', checkObjectId(id), checkShell(shell)]),
    }
  }

  attachCommand(id: string): TerminalCommand {
    return { program: this.runner.program, args: this.runner.args(['attach', checkObjectId(id)]) }
  }

  pull(reference: string, onLine: (line: string) => void): StreamHandle {
    return this.runner.stream(['pull', checkImageRef(reference)], (_, line) => onLine(line.trimEnd()))
  }

  push(reference: string, onLine: (line: string) => void): StreamHandle {
    return this.runner.stream(['push', checkImageRef(reference)], (_, line) => onLine(line.trimEnd()))
  }

  build(args: readonly string[], onLine: (line: string) => void): StreamHandle {
    return this.runner.stream(expectVerb(args, [['build']]), (_, line) => onLine(line.trimEnd()))
  }

  async removeImage(reference: string, force: boolean): Promise<string> {
    const args = ['rmi']
    if (force) args.push('--force')
    args.push(checkImageRef(reference))
    return (await this.runner.run(args)).trim()
  }

  async pruneImages(all: boolean): Promise<string> {
    const args = ['image', 'prune', '--force']
    if (all) args.push('--all')
    return (await this.runner.run(args, { timeoutMs: LONG_TIMEOUT_MS })).trim()
  }

  async tagImage(source: string, target: string): Promise<void> {
    await this.runner.run(['tag', checkImageRef(source), checkImageRef(target)])
  }

  async run(args: readonly string[]): Promise<string> {
    const out = await this.runner.run(expectVerb(args, [['run', '--detach']]), { timeoutMs: LONG_TIMEOUT_MS })
    return lastLine(out)
  }

  async saveImage(reference: string, path: string, signal?: AbortSignal): Promise<void> {
    const ref = checkImageRef(reference)
    await writeViaPartial(checkHostPath(path), (partial) => this.runner.run(['save', '--output', partial, ref], fileOptions(signal)))
  }

  async loadImage(path: string, signal?: AbortSignal): Promise<string> {
    checkLoadFile(checkHostPath(path))
    return (await this.runner.run(['load', '--quiet', '--input', path], fileOptions(signal))).trim()
  }

  async exportContainer(id: string, path: string, signal?: AbortSignal): Promise<void> {
    const target = checkObjectId(id)
    try {
      await writeViaPartial(checkHostPath(path), (partial) => this.runner.run(['export', '--output', partial, target], fileOptions(signal)))
    } catch (error) {
      if (error instanceof WslcError && error.message.includes('WSLC_E_CONTAINER_IS_RUNNING')) {
        throw new WslcError('exit', tr('실행 중인 컨테이너는 내보낼 수 없습니다. 먼저 중지하세요.', "A running container can't be exported. Stop it first."), error.code)
      }
      throw error
    }
  }

  async importImage(path: string, reference: string, signal?: AbortSignal): Promise<string> {
    checkImportFile(checkHostPath(path))
    const args = ['import', path]
    if (reference.trim()) args.push(checkImageRef(reference))
    return lastLine(await this.runner.run(args, fileOptions(signal)))
  }

  async registryLogin(server: string, username: string, password: string): Promise<string> {
    if (!/^[^\s-][^\s]*$/.test(username)) {
      throw new WslcError('invalid', `Invalid user name: ${username}`)
    }
    const args = ['registry', 'login', '--username', username, '--password-stdin']
    if (server.trim()) args.push(checkServer(server))
    // 암호는 표준 입력으로만 넘긴다. 인자·진단 기록에 남지 않는다.
    return (await this.runner.run(args, { stdin: password })).trim()
  }

  async registryLogout(server: string): Promise<string> {
    const args = ['registry', 'logout']
    if (server.trim()) args.push(checkServer(server))
    return (await this.runner.run(args)).trim()
  }

  async composeStep(args: readonly string[]): Promise<string> {
    if (!allowedStep(args)) throw new WslcError('invalid', `Compose step not allowed: ${args.slice(0, 2).join(' ')}`)
    return (await this.runner.run(args, { timeoutMs: LONG_TIMEOUT_MS })).trim()
  }

  async guestDf(): Promise<string> {
    return this.runner.run(['system', 'session', 'run', 'df', '-B1', GUEST_DATA_PATH])
  }

  async terminateSession(name: string): Promise<void> {
    // `--session`은 전역 옵션이라 `system` 앞에 와야 한다. 설정의 세션 접두는 쓰지 않는다(고른 세션을 끝낸다).
    await this.runner.withPrefix([]).run(['--session', checkSessionName(name), 'system', 'session', 'terminate'], { timeoutMs: LONG_TIMEOUT_MS })
  }

  async createVolume(args: readonly string[]): Promise<string> {
    return lastLine(await this.runner.run(expectVerb(args, [['volume', 'create']])))
  }

  async removeVolume(name: string): Promise<void> {
    await this.runner.run(['volume', 'remove', checkObjectId(name)])
  }

  async pruneVolumes(all: boolean): Promise<string> {
    const args = ['volume', 'prune', '--force']
    if (all) args.push('--all')
    return (await this.runner.run(args, { timeoutMs: LONG_TIMEOUT_MS })).trim()
  }

  async createNetwork(args: readonly string[]): Promise<void> {
    await this.runner.run(expectVerb(args, [['network', 'create']]))
  }

  async removeNetwork(name: string): Promise<void> {
    await this.runner.run(['network', 'remove', checkObjectId(name)])
  }

  async pruneNetworks(): Promise<string> {
    return (await this.runner.run(['network', 'prune', '--force'])).trim()
  }

  async connectNetwork(network: string, container: string): Promise<void> {
    await this.runner.run(['network', 'connect', checkObjectId(network), checkObjectId(container)])
  }

  async disconnectNetwork(network: string, container: string): Promise<void> {
    await this.runner.run(['network', 'disconnect', checkObjectId(network), checkObjectId(container)])
  }

  async listDir(id: string, path: string): Promise<FileEntry[]> {
    // 경로는 스크립트 글에 넣지 않고 위치 인자로 넘긴다.
    const out = await this.runner.run(['exec', checkObjectId(id), 'sh', '-c', LIST_SCRIPT, 'sh', checkContainerPath(path)])
    return parseListing(out)
  }

  async copyFromContainer(id: string, path: string, hostDir: string, signal?: AbortSignal): Promise<void> {
    const source = `${checkObjectId(id)}:${checkContainerPath(path)}`
    const options = signal ? { timeoutMs: FILE_TIMEOUT_MS, signal } : { timeoutMs: FILE_TIMEOUT_MS }
    await this.runner.run(['cp', '--quiet', source, checkHostPath(hostDir)], options)
  }

  async copyToContainer(id: string, hostPath: string, dir: string, signal?: AbortSignal): Promise<void> {
    const target = `${checkObjectId(id)}:${checkContainerPath(dir)}`
    const options = signal ? { timeoutMs: FILE_TIMEOUT_MS, signal } : { timeoutMs: FILE_TIMEOUT_MS }
    await this.runner.run(['cp', '--quiet', checkHostPath(hostPath), target], options)
  }
}
