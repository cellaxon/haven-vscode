import { describe, expect, it } from 'vitest'
import { buildArgs, FormError, networkArgs, runArgs, splitCommand, volumeArgs } from '../src/extension/wslc/forms'
import {
  checkContainerPath,
  checkImageRef,
  checkObjectId,
  checkShell,
  normalizeContainerPath,
  parentContainerPath,
} from '../src/extension/wslc/validate'
import { describeArgs } from '../src/extension/wslc/runner'

describe('validation', () => {
  it('rejects option-like values', () => {
    expect(() => checkObjectId('--force')).toThrow()
    expect(() => checkObjectId('')).toThrow()
    expect(checkObjectId('web_1.a-b')).toBe('web_1.a-b')
    expect(() => checkImageRef('-x')).toThrow()
    expect(() => checkImageRef('a b')).toThrow()
    expect(checkImageRef(' nginx:1.27 ')).toBe('nginx:1.27')
    expect(() => checkShell('bash')).toThrow()
    expect(() => checkShell('/bin/sh -c')).toThrow()
    expect(() => checkContainerPath('etc')).toThrow()
    expect(() => checkContainerPath('/etc\nx')).toThrow()
  })
  it('normalizes container paths', () => {
    expect(normalizeContainerPath('/a/./b/../c//')).toBe('/a/c')
    expect(normalizeContainerPath('/..')).toBe('/')
    expect(parentContainerPath('/a/b')).toBe('/a')
    expect(parentContainerPath('/a')).toBe('/')
  })
})

describe('run form', () => {
  it('builds args in a safe order', () => {
    expect(
      runArgs({
        image: 'nginx:1.27',
        name: 'web',
        ports: '8080:80\n127.0.0.1:8443:443/tcp',
        volumes: 'C:\\site:/usr/share/nginx/html:ro\nlogs:/var/log/nginx',
        env: 'TZ=Asia/Seoul\nDEBUG',
        restart: 'always',
        command: 'nginx -g "daemon off;"',
      }),
    ).toEqual([
      'run', '--detach', '--name', 'web',
      '--publish', '8080:80', '--publish', '127.0.0.1:8443:443/tcp',
      '--volume', 'C:\\site:/usr/share/nginx/html:ro', '--volume', 'logs:/var/log/nginx',
      '--env', 'TZ=Asia/Seoul', '--env', 'DEBUG',
      '--restart', 'always',
      'nginx:1.27', 'nginx', '-g', 'daemon off;',
    ])
  })
  it('reports the field', () => {
    expect(() => runArgs({ image: 'nginx', ports: '80' })).toThrow(FormError)
    expect(() => runArgs({ image: 'nginx', name: '-x' })).toThrow(FormError)
    expect(() => runArgs({ image: '' })).toThrow(FormError)
    expect(() => runArgs({ image: 'nginx', volumes: 'nocolon' })).toThrow(FormError)
    expect(() => runArgs({ image: 'nginx', removeOnExit: true, restart: 'always' })).toThrow(FormError)
  })
  it('splits commands like a shell', () => {
    expect(splitCommand(`sh -c 'echo "hi there"' ""`)).toEqual(['sh', '-c', 'echo "hi there"', ''])
    expect(() => splitCommand('echo "x')).toThrow(FormError)
    // Haven Desktop처럼 따옴표만 풀고 역슬래시는 그대로 둔다(Windows 경로).
    expect(splitCommand('type C:\\a\\b')).toEqual(['type', 'C:\\a\\b'])
    expect(() => runArgs({ image: 'nginx', env: 'A.B=1' })).toThrow(FormError)
  })
})

describe('other forms', () => {
  it('build', () => {
    expect(buildArgs({ context: 'C:\\app', tag: 'app:dev', buildArgs: 'A=1', noCache: true })).toEqual([
      'build', '--progress', 'plain', '--tag', 'app:dev', '--build-arg', 'A=1', '--no-cache', 'C:\\app',
    ])
    expect(() => buildArgs({ context: 'x', buildArgs: '1A=2' })).toThrow(FormError)
  })
  it('volume', () => {
    expect(volumeArgs({ driver: 'guest', name: 'data' })).toEqual(['volume', 'create', '--driver', 'guest', 'data'])
    expect(volumeArgs({ driver: 'vhd', size: '10GB' })).toEqual(['volume', 'create', '--driver', 'vhd', '--opt', 'SizeBytes=10000000000'])
    expect(volumeArgs({ driver: 'vhd', size: '1G' })).toContain('SizeBytes=1000000000')
    expect(() => volumeArgs({ driver: 'vhd' })).toThrow(FormError)
  })
  it('network', () => {
    expect(networkArgs({ name: 'n1', subnet: '172.30.0.0/16', gateway: '172.30.0.1', internal: true })).toEqual([
      'network', 'create', '--subnet', '172.30.0.0/16', '--gateway', '172.30.0.1', '--internal', 'n1',
    ])
    expect(() => networkArgs({ name: 'bridge' })).toThrow(FormError)
    expect(() => networkArgs({ name: 'n', gateway: '1.2.3.4' })).toThrow(FormError)
  })
})

describe('command log', () => {
  it('masks env, build-arg and health-cmd values', () => {
    expect(describeArgs(['build', '--build-arg', 'TOKEN=y', '--label', 'a=b', '--tag', 'x', 'C:\\app'])).toBe('build --build-arg TOKEN=*** --label a=*** --tag x C:\\app')
  })
  it('logs only the verb and name for run (commands and health checks can hold secrets)', () => {
    expect(describeArgs(['run', '--detach', '--name', 'db', '--health-cmd', 'mysqladmin ping -psecret', 'mysql', 'sh', '-c', 'p=secret'])).toBe('run --name db (9 args)')
    expect(describeArgs(['--session', 's', 'run', '--detach', 'nginx'])).toBe('--session s run (2 args)')
    expect(describeArgs(['-d', 'Ubuntu', '--exec', 'docker', 'run', '-e', 'A=1', 'x'])).toBe('-d Ubuntu --exec docker run (3 args)')
    expect(describeArgs(['image', 'inspect', 'run'])).toBe('image inspect run')
  })
})

describe('run form advanced options', () => {
  it('adds options in the Haven Desktop order, before the image', () => {
    expect(
      runArgs({
        image: 'nginx',
        advanced: {
          network: 'shop-net',
          networkAlias: 'web',
          memory: '512MB',
          cpus: '1.5',
          workdir: '/app',
          user: '1000:1000',
          labels: 'tier=web',
          healthCmd: 'curl -f http://localhost/',
          healthInterval: '1m30s',
          gpus: true,
          interactive: true,
          extra: '--shm-size 1g --no-healthcheck',
        },
      }),
    ).toEqual([
      'run', '--detach',
      '--network', 'shop-net', '--network-alias', 'web', '--memory', '512m', '--cpus', '1.5', '--workdir', '/app', '--user', '1000:1000',
      '--health-cmd', 'curl -f http://localhost/', '--health-interval', '1m30s',
      '--label', 'tier=web', '--gpus', 'all', '--interactive', '--tty', '--shm-size', '1g', '--no-healthcheck',
      'nginx',
    ])
  })
  it('rejects unsafe or unknown values with the field name', () => {
    const field = (advanced: Record<string, string>) => {
      try {
        runArgs({ image: 'nginx', advanced })
      } catch (error) {
        return (error as FormError).field
      }
      return undefined
    }
    expect(field({ networkAlias: 'x' })).toBe('networkAlias')
    expect(field({ memory: '512' })).toBe('memory')
    expect(field({ cpus: '0' })).toBe('cpus')
    expect(field({ workdir: 'app' })).toBe('workdir')
    expect(field({ user: '--privileged' })).toBe('user')
    expect(field({ healthInterval: '30' })).toBe('healthInterval')
    expect(field({ labels: '=x' })).toBe('labels')
    expect(field({ extra: '--privileged' })).toBe('extra')
    expect(field({ extra: '--name x' })).toBe('extra')
    expect(field({ extra: '--shm-size' })).toBe('extra')
    expect(field({ extra: 'alpine' })).toBe('extra')
  })
})

describe('build form fields', () => {
  it('reports the context and dockerfile fields', () => {
    expect(() => buildArgs({ context: '' })).toThrow(expect.objectContaining({ field: 'context' }))
    expect(() => buildArgs({ context: 'C:\a', dockerfile: '-f' })).toThrow(expect.objectContaining({ field: 'dockerfile' }))
    expect(buildArgs({ context: 'C:\a', target: 'prod' })).toEqual(['build', '--progress', 'plain', '--target', 'prod', 'C:\a'])
  })
})
