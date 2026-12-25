import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Wslc } from '../src/extension/wslc/backend'
import { WslcError } from '../src/extension/wslc/errors'
import { Runner } from '../src/extension/wslc/runner'

// node를 wslc 대신 띄우고, 접두 인자로 가짜 스크립트를 넘긴다.
const script = resolve(import.meta.dirname, 'fake-wslc.cjs')
const runner = (mode: string, log?: (line: string) => void) => new Runner(process.execPath, [script, mode], log)

describe('Runner', () => {
  it('passes arguments verbatim without a shell', async () => {
    const tricky = ['a b', '"quoted"', '$(whoami)', '; rm -rf /', '한글']
    expect(JSON.parse(await runner('echo-args').run(tricky))).toEqual(tricky)
  })

  it('reports non-zero exits with the CLI message as-is', async () => {
    const error = await runner('fail').run([]).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(WslcError)
    expect(error).toMatchObject({ kind: 'exit', code: 3, message: '오류: 세션이 없습니다' })
  })

  it('times out and can be cancelled', async () => {
    await expect(runner('hang').run([], { timeoutMs: 300 })).rejects.toMatchObject({ kind: 'timeout' })
    const abort = new AbortController()
    const pending = runner('hang').run([], { signal: abort.signal })
    setTimeout(() => abort.abort(), 100)
    await expect(pending).rejects.toMatchObject({ kind: 'cancelled' })
  })

  it('reports a missing program as notInstalled', async () => {
    await expect(new Runner('definitely-not-wslc-xyz').run(['--version'])).rejects.toMatchObject({ kind: 'notInstalled' })
  })

  it('streams lines from both outputs and keeps the last partial line', async () => {
    const seen: string[] = []
    const handle = runner('lines').stream([], (source, line) => seen.push(`${source}:${line}`))
    await handle.done
    expect(seen).toContain('stdout:one')
    expect(seen).toContain('stdout:two')
    expect(seen).toContain('stderr:warn')
    // 마지막 줄에 줄바꿈이 없으면 프로세스가 끝날 때 보낸다.
    expect(seen).toContain('stdout:three')
  })

  it('rejects a failed stream with stderr, but not a disposed one', async () => {
    await expect(runner('lines-fail').stream([], () => undefined).done).rejects.toMatchObject({ kind: 'exit', message: 'pull access denied' })
    const handle = runner('hang').stream([], () => undefined)
    handle.dispose()
    await expect(handle.done).resolves.toBeUndefined()
  })
})

describe('registry login', () => {
  it('passes the password on stdin only and never logs it', async () => {
    const logged: string[] = []
    const wslc = new Wslc(runner('echo-stdin', (line) => logged.push(line)))
    const out = await wslc.registryLogin('ghcr.io', 'me', 's3cr3t-token')
    expect(out).toContain('stdin:s3cr3t-token')
    expect(out).not.toMatch(/args:.*s3cr3t/)
    expect(logged.join('\n')).not.toContain('s3cr3t')
    await expect(wslc.registryLogin('ghcr.io', '--password', 'x')).rejects.toMatchObject({ kind: 'invalid' })
  })
})

describe('destructive, logout, push, and session CLI contracts', () => {
  it('passes exact force/all flags for prune commands', async () => {
    const wslc = new Wslc(runner('echo-args'))
    expect(JSON.parse(await wslc.pruneContainers())).toEqual(['container', 'prune', '--force'])
    expect(JSON.parse(await wslc.pruneImages(false))).toEqual(['image', 'prune', '--force'])
    expect(JSON.parse(await wslc.pruneImages(true))).toEqual(['image', 'prune', '--force', '--all'])
    expect(JSON.parse(await wslc.pruneVolumes(false))).toEqual(['volume', 'prune', '--force'])
    expect(JSON.parse(await wslc.pruneVolumes(true))).toEqual(['volume', 'prune', '--force', '--all'])
    expect(JSON.parse(await wslc.pruneNetworks())).toEqual(['network', 'prune', '--force'])
  }, 15_000)

  it('passes server arguments safely for registryLogout and streams push', async () => {
    const wslc = new Wslc(runner('echo-args'))
    expect(JSON.parse(await wslc.registryLogout(''))).toEqual(['registry', 'logout'])
    expect(JSON.parse(await wslc.registryLogout('ghcr.io'))).toEqual(['registry', 'logout', 'ghcr.io'])
    await expect(wslc.registryLogout('bad host')).rejects.toMatchObject({ kind: 'invalid' })

    const lines: string[] = []
    await wslc.push('ghcr.io/cellaxon/app:1', (line) => lines.push(line)).done
    expect(JSON.parse(lines.join(''))).toEqual(['push', 'ghcr.io/cellaxon/app:1'])
  }, 15_000)

  it('drops configured --session prefix when calling terminateSession', async () => {
    const base = new Runner(process.execPath, [script, 'echo-args', '--session', 'old'])
    expect(base.withPrefix([]).args(['--session', 'target'])).toEqual(['--session', 'target'])

    const seenPrefixes: (readonly string[])[] = []
    let forwardedArgs: string[] = []
    const r = runner('echo-args')
    r.withPrefix = (prefix) => {
      seenPrefixes.push(prefix)
      const inner = runner('echo-args')
      const origRun = inner.run.bind(inner)
      inner.run = async (args, opts) => {
        forwardedArgs = [...args]
        return origRun(args, opts)
      }
      return inner
    }
    const wslc = new Wslc(r)
    await wslc.terminateSession('wslc-cli-my user')
    expect(seenPrefixes).toEqual([[]])
    expect(forwardedArgs).toEqual(['--session', 'wslc-cli-my user', 'system', 'session', 'terminate'])
    await expect(wslc.terminateSession('--evil')).rejects.toMatchObject({ kind: 'invalid' })
  })
})

describe('files written through .partial', () => {
  const dir = mkdtempSync(join(tmpdir(), 'haven-partial-'))
  it('renames the finished file', async () => {
    const wslc = new Wslc(runner('write-output'))
    const target = join(dir, 'ok.tar')
    await wslc.saveImage('nginx:1', target)
    expect(readFileSync(target, 'utf8')).toBe('tar-bytes')
    expect(existsSync(`${target}.partial`)).toBe(false)
  })
  it('leaves nothing behind on failure and explains a running container', async () => {
    const wslc = new Wslc(runner('write-output'))
    const target = join(dir, 'fail.tar')
    await expect(wslc.exportContainer('fail', target)).rejects.toThrow(/Stop it first|먼저 중지/)
    expect(existsSync(target)).toBe(false)
    expect(existsSync(`${target}.partial`)).toBe(false)
  })
})
