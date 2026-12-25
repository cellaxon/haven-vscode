import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { HOST_COMMANDS, parseRequest } from '../src/shared/protocol'
import { PAGES } from '../src/shared/model'
import { contentSecurityPolicy } from '../src/extension/views/csp'

describe('parseRequest', () => {
  it('accepts known shapes', () => {
    expect(parseRequest({ type: 'ready' })).toEqual({ type: 'ready' })
    expect(parseRequest({ type: 'container', action: 'stop', id: 'web' })).toEqual({ type: 'container', action: 'stop', id: 'web' })
    expect(parseRequest({ type: 'containers', action: 'remove', ids: ['a', 'b'] })).toMatchObject({ ids: ['a', 'b'] })
    expect(parseRequest({ type: 'logs', follow: true, tail: 500 })).toEqual({ type: 'logs', follow: true, tail: 500 })
    // 0: 화면이 줄 수를 고르지 않음(확장이 haven.logs.tail 설정값을 쓴다).
    expect(parseRequest({ type: 'logs', follow: true, tail: 0 })).toEqual({ type: 'logs', follow: true, tail: 0 })
    expect(parseRequest({ type: 'openUrl', url: 'http://127.0.0.1:8080' })).toBeDefined()
    expect(parseRequest({ type: 'openUrl', url: 'https://[::1]:8443/' })).toBeDefined()
    expect(
      parseRequest({
        type: 'submit',
        token: 3,
        form: {
          kind: 'run', image: 'nginx', name: '', ports: '', volumes: '', env: '', restart: 'always', removeOnExit: false, command: '',
          advanced: { network: '', networkAlias: '', memory: '1g', cpus: '', workdir: '', user: '', entrypoint: '', hostname: '', envFile: '', labels: '', healthCmd: '', healthInterval: '', extra: '', gpus: false, interactive: false },
          engine: '',
        },
      }),
    ).toMatchObject({ token: 3, form: { kind: 'run', restart: 'always' } })
  })

  it('drops unknown or malformed messages', () => {
    expect(parseRequest(null)).toBeUndefined()
    expect(parseRequest('ready')).toBeUndefined()
    expect(parseRequest({ type: 'container', action: 'format-disk', id: 'web' })).toBeUndefined()
    expect(parseRequest({ type: 'container', action: 'stop', id: '' })).toBeUndefined()
    expect(parseRequest({ type: 'containers', action: 'stop', ids: [] })).toBeUndefined()
    expect(parseRequest({ type: 'command', command: 'workbench.action.terminal.sendSequence' })).toBeUndefined()
    expect(parseRequest({ type: 'logs', follow: true, tail: -1 })).toBeUndefined()
    expect(parseRequest({ type: 'listDir', path: 'etc' })).toBeUndefined()
    expect(parseRequest({ type: 'submit', token: 1, form: { kind: 'run', image: 'x', restart: 'sometimes' } })).toBeUndefined()
    expect(parseRequest({ type: 'browse', token: 1, purpose: 'anything' })).toBeUndefined()
  })

  it('only opens local http(s) addresses', () => {
    for (const url of ['file:///C:/Windows', 'http://evil.example:80', 'javascript:alert(1)', 'http://127.0.0.1:8080/../x', 'vscode://settings']) {
      expect(parseRequest({ type: 'openUrl', url })).toBeUndefined()
    }
  })
})

describe('manifest', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
    contributes: { commands: { command: string; title: string }[]; configuration: { properties: Record<string, unknown> } }
  }
  const en = JSON.parse(readFileSync('package.nls.json', 'utf8')) as Record<string, string>
  const ko = JSON.parse(readFileSync('package.nls.ko.json', 'utf8')) as Record<string, string>
  const declared = new Set(pkg.contributes.commands.map((c) => c.command))

  it('declares every command the webview can trigger and every page command', () => {
    for (const command of HOST_COMMANDS) expect(declared).toContain(`haven.${command}`)
    for (const page of PAGES) expect(declared).toContain(`haven.show.${page}`)
  })

  it('has English and Korean text for every %key%', () => {
    const keys = JSON.stringify(pkg).match(/%[\w.]+%/g) ?? []
    for (const key of keys) {
      const name = key.slice(1, -1)
      expect(en, name).toHaveProperty([name])
      expect(ko, name).toHaveProperty([name])
    }
    expect(Object.keys(ko).sort()).toEqual(Object.keys(en).sort())
  })
})

describe('content security policy', () => {
  it('allows only nonce scripts and webview resources, and no network', () => {
    const csp = contentSecurityPolicy('vscode-resource:', 'abc')
    expect(csp).toContain("default-src 'none'")
    expect(csp).toContain("script-src 'nonce-abc' vscode-resource:")
    expect(csp).toContain("connect-src 'none'")
    expect(csp).not.toContain('unsafe-eval')
  })
})
