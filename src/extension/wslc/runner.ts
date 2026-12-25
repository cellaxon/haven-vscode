// wslc 프로세스 실행(wslc-core process.rs 이식).
//
// - 셸을 거치지 않는다(`shell: false`). 인자는 배열 그대로 넘긴다.
// - 창을 띄우지 않는다(`windowsHide`).
// - 시간 제한과 취소(AbortSignal)를 지원하고, 넘으면 프로세스를 끝낸다.
// - 0이 아닌 코드로 끝나면 표준 오류(없으면 표준 출력)를 그대로 오류 문구로 쓴다.

import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { WslcError } from './errors'

export const DEFAULT_TIMEOUT_MS = 120_000
export const LONG_TIMEOUT_MS = 600_000
export const FILE_TIMEOUT_MS = 3 * 60 * 60 * 1000

export interface RunOptions {
  timeoutMs?: number
  /** 표준 입력으로 넘길 글(암호 등). 인자·로그에 남기지 않기 위함. */
  stdin?: string
  signal?: AbortSignal
}

export type Source = 'stdout' | 'stderr'

export interface StreamHandle {
  /** 프로세스가 끝나면 풀린다. 0이 아닌 코드면 거부된다(취소는 정상 끝으로 본다). */
  readonly done: Promise<void>
  /** 프로세스를 끝낸다. 여러 번 불러도 된다. */
  dispose(): void
}

/** 실행한 명령 기록(진단 출력 창). 값이 민감할 수 있는 인자는 가린다. */
export type CommandLogger = (line: string) => void

/** 진단 기록에 남길 때 값을 가릴 옵션. */
const SECRET_OPTIONS = new Set(['--env', '-e', '--build-arg', '--health-cmd', '--label', '-l'])

export function describeArgs(args: readonly string[]): string {
  // `run`(과 Compose 단계의 run)은 명령·상태 검사·라벨·진입점에 비밀이 섞이기 쉽다(Compose 변수 치환 등).
  // 이름과 이미지 자리를 알 수 없으므로 동사와 컨테이너 이름만 남긴다.
  // 동사 앞에 올 수 있는 것은 전역 접두(`--session <이름>`, `-d <배포판> --exec docker`)뿐이다.
  const runAt = args.indexOf('run')
  const prefixes = [[], ['--session', args[1]], ['-d', args[1], '--exec', 'docker']]
  const isRun = runAt >= 0 && prefixes.some((p) => p.length === runAt && p.every((x, i) => x === args[i]))
  if (isRun) {
    const name = args[args.indexOf('--name') + 1]
    return [...args.slice(0, runAt + 1), ...(args.includes('--name') && name ? ['--name', name] : []), `(${args.length - runAt - 1} args)`].join(' ')
  }
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? ''
    out.push(/[\s"]/.test(arg) ? JSON.stringify(arg) : arg)
    const prev = args[i - 1]
    if (prev !== undefined && SECRET_OPTIONS.has(prev)) {
      const eq = arg.indexOf('=')
      out[out.length - 1] = eq < 0 ? arg : `${arg.slice(0, eq)}=***`
    }
  }
  return out.join(' ')
}

/**
 * wslc 실행 파일 위치. 설정 → 환경 변수(`HAVEN_DESKTOP_WSLC`) → PATH → `%ProgramFiles%\WSL` 순.
 * PATH에 없고 기본 설치 경로에도 없으면 `wslc`를 그대로 돌려주어 실행 시 "없음"으로 알린다.
 */
export function locateWslc(configured: string | undefined, env: NodeJS.ProcessEnv = process.env): string {
  const explicit = configured?.trim() || env.HAVEN_DESKTOP_WSLC?.trim() || env.WSLC_DESKTOP_WSLC?.trim()
  if (explicit) return explicit
  const exe = process.platform === 'win32' ? 'wslc.exe' : 'wslc'
  const dirs = (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)
  for (const dir of dirs) {
    const candidate = join(dir, exe)
    if (existsSync(candidate)) return candidate
  }
  const programFiles = env.ProgramFiles
  if (programFiles) {
    const candidate = join(programFiles, 'WSL', exe)
    if (existsSync(candidate)) return candidate
  }
  return 'wslc'
}

export class Runner {
  readonly program: string
  readonly prefix: readonly string[]
  private readonly log: CommandLogger | undefined

  constructor(program: string, prefix: readonly string[] = [], log?: CommandLogger) {
    this.program = program
    this.prefix = prefix
    this.log = log
  }

  /** 전역 옵션(`--session` 등)을 앞에 붙인 인자. */
  args(args: readonly string[]): string[] {
    return [...this.prefix, ...args]
  }

  withPrefix(prefix: readonly string[]): Runner {
    return new Runner(this.program, prefix, this.log)
  }

  private start(args: readonly string[]): ChildProcess {
    const full = this.args(args)
    this.log?.(`wslc ${describeArgs(full)}`)
    return spawn(this.program, full, {
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, WSL_UTF8: '1' },
    })
  }

  /** 끝날 때까지 기다려 표준 출력을 돌려준다. */
  run(args: readonly string[], options: RunOptions = {}): Promise<string> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    return new Promise<string>((resolve, reject) => {
      if (options.signal?.aborted) {
        reject(WslcError.cancelled())
        return
      }
      const child = this.start(args)
      const stdout: Buffer[] = []
      const stderr: Buffer[] = []
      let settled = false
      const finish = (error: WslcError | undefined, value = '') => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', onAbort)
        if (error) reject(error)
        else resolve(value)
      }
      const onAbort = () => {
        child.kill()
        finish(WslcError.cancelled())
      }
      const timer = setTimeout(() => {
        child.kill()
        this.log?.(`  → timeout after ${Math.round(timeoutMs / 1000)}s`)
        finish(WslcError.timeout(Math.round(timeoutMs / 1000)))
      }, timeoutMs)
      options.signal?.addEventListener('abort', onAbort, { once: true })
      child.stdout?.on('data', (chunk: Buffer) => stdout.push(chunk))
      child.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk))
      child.on('error', (error: NodeJS.ErrnoException) => {
        finish(error.code === 'ENOENT' ? WslcError.notInstalled() : new WslcError('spawn', error.message))
      })
      child.on('close', (code) => {
        const out = Buffer.concat(stdout).toString('utf8')
        if (code === 0) {
          finish(undefined, out)
          return
        }
        const err = Buffer.concat(stderr).toString('utf8').trim()
        const message = err || out.trim() || `wslc exited with code ${code ?? '?'}`
        this.log?.(`  → exit ${code ?? '?'}: ${message.split(/\r?\n/)[0] ?? ''}`)
        finish(new WslcError('exit', message, code ?? undefined))
      })
      if (options.stdin !== undefined) {
        child.stdin?.end(options.stdin)
      } else {
        child.stdin?.end()
      }
    })
  }

  /**
   * 줄 단위로 출력을 보낸다(로그·이벤트·진행 상황). 표준 출력과 오류를 모두 `onLine`으로 보낸다.
   * 0이 아닌 코드로 끝나면 `done`이 표준 오류 문구로 거부된다. `dispose()`로 끝낸 것은 정상 끝이다.
   */
  stream(args: readonly string[], onLine: (source: Source, line: string) => void): StreamHandle {
    const child = this.start(args)
    child.stdin?.end()
    let disposed = false
    const stderrTail: string[] = []
    const emit = (source: Source, line: string) => {
      if (source === 'stderr') {
        stderrTail.push(line)
        if (stderrTail.length > 20) stderrTail.shift()
      }
      if (!disposed) onLine(source, line)
    }
    // 줄바꿈으로 끝나지 않은 마지막 줄은 파이프가 닫힐 때 보낸다. setEncoding은 여러 바이트 글자
    // (한글)가 청크 경계에서 잘려도 깨지지 않게 이어 붙인다.
    const attach = (stream: NodeJS.ReadableStream | null, source: Source) => {
      if (!stream) return
      let pending = ''
      stream.setEncoding('utf8')
      stream.on('data', (chunk: string) => {
        pending += chunk
        const lines = pending.split(/\r?\n/)
        pending = lines.pop() ?? ''
        for (const line of lines) emit(source, line)
      })
      stream.on('end', () => {
        if (pending) emit(source, pending)
        pending = ''
      })
    }
    attach(child.stdout, 'stdout')
    attach(child.stderr, 'stderr')
    const done = new Promise<void>((resolve, reject) => {
      child.on('error', (error: NodeJS.ErrnoException) => {
        reject(error.code === 'ENOENT' ? WslcError.notInstalled() : new WslcError('spawn', error.message))
      })
      child.on('close', (code) => {
        if (disposed || code === 0) {
          resolve()
          return
        }
        const message = stderrTail.join('\n').trim() || `wslc exited with code ${code ?? '?'}`
        reject(new WslcError('exit', message, code ?? undefined))
      })
    })
    // 끝을 기다리지 않는 호출도 있으므로 처리되지 않은 거부로 남기지 않는다.
    done.catch(() => undefined)
    return {
      done,
      dispose: () => {
        if (disposed) return
        disposed = true
        child.kill()
      },
    }
  }
}
