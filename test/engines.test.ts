import { describe, expect, it } from 'vitest'
import { classifyFailure, DockerCli, isEngineKey, mountRootFrom, MultiBackend, parseDistroList, toLinuxPath, wslUncInside } from '../src/extension/engines'
import { displayKey, distroOf, qualify, splitKey } from '../src/shared/engine-keys'
import { toContainer, toImage, toNetwork } from '../src/extension/wslc/parse'
import { containerRow, FakeBackend } from './fake-backend'

describe('engine keys', () => {
  it('qualifies and splits', () => {
    const key = qualify('Ubuntu-24.04', 'web')
    expect(key).toBe('docker@Ubuntu-24.04::web')
    expect(splitKey(key)).toEqual(['Ubuntu-24.04', 'web'])
    expect(displayKey(key)).toBe('web')
    expect(distroOf('web')).toBeUndefined()
    expect(isEngineKey(key)).toBe(true)
    expect(isEngineKey('docker@-x::web')).toBe(false)
    expect(isEngineKey('docker@Ubuntu::--force')).toBe(false)
  })
})

describe('paths', () => {
  it('translates Windows paths for a distribution', () => {
    expect(mountRootFrom('/mnt/c/\n')).toBe('/mnt/')
    expect(mountRootFrom('/c/')).toBe('/')
    expect(toLinuxPath('/mnt/', 'C:\\a b\\x.tar')).toBe('/mnt/c/a b/x.tar')
    expect(toLinuxPath('/mnt/', 'D:\\')).toBe('/mnt/d')
    expect(toLinuxPath('/mnt/', 'relative\\x')).toBeUndefined()
    expect(wslUncInside('\\\\wsl.localhost\\Ubuntu\\home\\me', 'ubuntu')).toBe('/home/me')
    expect(wslUncInside('\\\\wsl$\\Debian\\x', 'Ubuntu')).toBeUndefined()
  })

  it('rewrites run, build and volume args', async () => {
    const cli = new DockerCli('Ubuntu')
    ;(cli as unknown as { mountRoot: string }).mountRoot = '/mnt/'
    expect(
      await cli.dockerize(['run', '--detach', '--volume', 'C:\\site:/usr/share/nginx/html:ro', '--volume', 'data:/data', '--env-file', 'C:\\x\\.env', '--name', 'web', 'nginx', 'sh', '-c', 'echo C:\\x']),
    ).toEqual(['run', '--detach', '--volume', '/mnt/c/site:/usr/share/nginx/html:ro', '--volume', 'data:/data', '--env-file', '/mnt/c/x/.env', '--name', 'web', 'nginx', 'sh', '-c', 'echo C:\\x'])
    // 예전 빌더는 --progress를 받지 않으므로 뺀다.
    expect(await cli.dockerize(['build', '--progress', 'plain', '--file', 'C:\\app\\Dockerfile', 'C:\\app'])).toEqual(['build', '--file', '/mnt/c/app/Dockerfile', '/mnt/c/app'])
    expect(await cli.dockerize(['volume', 'create', '--driver', 'guest', 'v1'])).toEqual(['volume', 'create', 'v1'])
    await expect(cli.dockerize(['volume', 'create', '--driver', 'vhd', '--opt', 'SizeBytes=1', 'v'])).rejects.toThrow()
  })
})

describe('distributions', () => {
  it('reads wsl --list output and classifies probe failures', () => {
    expect(parseDistroList('U\0b\0u\0n\0t\0u\0\r\nDebian\r\ndocker-desktop\r\n-bad\r\n')).toEqual(['Ubuntu', 'Debian'])
    expect(classifyFailure('<3>WSL ERROR: execvpe(docker) failed: No such file or directory')).toEqual({ status: 'notInstalled' })
    expect(classifyFailure('permission denied while trying to connect to the Docker daemon socket')).toEqual({ status: 'noPermission' })
    expect(classifyFailure('Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?')).toEqual({ status: 'daemonDown' })
  })
})

describe('MultiBackend', () => {
  class FakeDocker extends FakeBackend {
    readonly distro = 'Ubuntu'
  }
  it('merges lists with qualified keys and routes actions by prefix', async () => {
    const wslc = new FakeBackend()
    wslc.containers = [containerRow('web', 'running')]
    const docker = new FakeDocker()
    docker.containers = [containerRow('web', 'running', { Labels: 'com.docker.compose.project=shop', Status: 'Up 1 minute (unhealthy)', Networks: 'bridge' })]
    docker.images = [{ ID: 'abc123abc123', Repository: 'nginx', Tag: '1', Size: '1MB', Containers: 'N/A' }]
    const multi = new MultiBackend(wslc)
    multi.setDockers([docker as unknown as DockerCli])
    const containers = (await multi.listContainers()).map((r) => toContainer(r, ['com.docker.compose.project']))
    expect(containers.map((c) => [c.name, c.engine ?? 'wslc'])).toEqual([
      ['web', 'wslc'],
      ['web', 'Ubuntu'],
    ])
    const dockerWeb = containers[1]!
    expect(dockerWeb.id.startsWith('docker@Ubuntu::')).toBe(true)
    expect(dockerWeb.group).toBe('shop · Ubuntu')
    expect(dockerWeb.health).toBe('unhealthy')
    expect(dockerWeb.networks).toEqual(['docker@Ubuntu::bridge'])
    const [image] = (await multi.listImages()).map(toImage).filter((i) => i.engine)
    expect(image?.reference).toBe('docker@Ubuntu::nginx:1')
    await multi.stop(dockerWeb.id)
    await multi.stop(containers[0]!.id)
    expect(docker.calls).toEqual([`stop ${displayKey(dockerWeb.id)}`])
    expect(wslc.calls).toEqual([`stop ${containers[0]!.id}`])
    expect(() => multi.engine('Debian')).toThrow()
    const networks = [{ ID: '1', Name: 'docker@Ubuntu::bridge', Driver: 'bridge', Engine: 'Ubuntu' }].map((r) => toNetwork(r, containers, []))
    expect(networks[0]?.builtin).toBe(true)
  })

  it('keeps showing wslc when a Docker engine fails', async () => {
    const wslc = new FakeBackend()
    wslc.containers = [containerRow('web', 'running')]
    const broken = new FakeDocker()
    broken.listContainers = async () => {
      throw new Error('daemon down')
    }
    const multi = new MultiBackend(wslc)
    multi.setDockers([broken as unknown as DockerCli])
    expect(await multi.listContainers()).toHaveLength(1)
  })
})
