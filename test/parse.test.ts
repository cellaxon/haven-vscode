import { describe, expect, it } from 'vitest'
import {
  parseJsonDocument,
  parseJsonLines,
  parseLabels,
  parseListing,
  parseLogLine,
  parsePorts,
  parseSize,
  stripAnsi,
  toContainer,
  toContainerDetail,
  toImage,
  toNetwork,
  toStats,
  toVolume,
} from '../src/extension/wslc/parse'
import { formatBytes } from '../src/shared/format'
import { WslcError } from '../src/extension/wslc/errors'
import { IMAGES_OUTPUT, INSPECT_OUTPUT, LIST_OUTPUT, NETWORKS_OUTPUT, STATS_OUTPUT, VOLUMES_OUTPUT } from './fixtures'

const KEYS = ['com.docker.compose.project']

describe('parseJsonLines', () => {
  it('skips blank lines', () => {
    expect(parseJsonLines('\n\n')).toEqual([])
  })
  it('reports a parse error rather than a partial list', () => {
    expect(() => parseJsonLines('{"a":1}\n오류: 세션 없음')).toThrow(WslcError)
    // 오류 문구에 줄 내용(라벨 값 등)을 넣지 않는다.
    expect(() => parseJsonLines('{"Labels":"PASSWORD=hunter2"')).toThrow(/^(?!.*hunter2)/)
  })
})

describe('parseLabels', () => {
  it('keeps JSON values with commas together', () => {
    const labels = parseLabels('a=1,meta={"V1":{"x":[1,2],"s":"a,b"}},b=')
    expect(labels).toEqual({ a: '1', meta: '{"V1":{"x":[1,2],"s":"a,b"}}', b: '' })
  })
})

describe('parsePorts', () => {
  it('reads wslc list output', () => {
    const e = parsePorts('127.0.0.1:18080->80/tcp, 127.0.0.1:18443->443/tcp')
    expect(e.map((x) => x.address)).toEqual(['127.0.0.1:18080', '127.0.0.1:18443'])
    expect(e[0]?.url).toBe('http://127.0.0.1:18080')
    expect(e[1]?.url).toBe('https://127.0.0.1:18443')
    expect(e[0]?.target).toBe('80/tcp')
  })
  it('merges any-address twins and drops unpublished ports', () => {
    const e = parsePorts('0.0.0.0:8080->80/tcp, [::]:8080->80/tcp, 5432/tcp')
    expect(e).toHaveLength(1)
    expect(e[0]?.address).toBe('localhost:8080')
  })
  it('rejects host names in the address slot', () => {
    expect(parsePorts('evil.example:80->80/tcp')).toEqual([])
  })
  it('expands small ranges and keeps udp without url', () => {
    const e = parsePorts('127.0.0.1:7000-7001->7000-7001/udp')
    expect(e.map((x) => x.address)).toEqual(['127.0.0.1:7000', '127.0.0.1:7001'])
    expect(e[0]?.url).toBeUndefined()
  })
})

describe('list models', () => {
  const containers = parseJsonLines(LIST_OUTPUT).map((r) => toContainer(r, KEYS))
  it('reads containers', () => {
    const [db, batch] = containers
    expect(db).toMatchObject({ name: 'shop-db-1', running: true, health: 'healthy', group: 'shop', volumes: ['shop-db-data'] })
    expect(db?.endpoints[0]?.address).toBe('127.0.0.1:5432')
    // 멈춘 컨테이너는 지난 상태 검사 결과를 보이지 않는다.
    expect(batch).toMatchObject({ stopped: true, running: false, exitCode: 255 })
    expect(batch?.health).toBeUndefined()
    expect(batch?.group).toBeUndefined()
  })
  it('reads images', () => {
    const [pg, dangling] = parseJsonLines(IMAGES_OUTPUT).map(toImage)
    expect(pg).toMatchObject({ reference: 'postgres:16-alpine', containers: 1, dangling: false, sizeBytes: 294_000_000 })
    expect(dangling).toMatchObject({ reference: 'bbbbbbbbbbbb', dangling: true })
  })
  it('reads volumes and networks with users', () => {
    const [volume] = parseJsonLines(VOLUMES_OUTPUT).map((r) => toVolume(r, containers, KEYS))
    expect(volume).toMatchObject({ name: 'shop-db-data', usedBy: ['shop-db-1'], group: 'shop', anonymous: false })
    const [bridge, net] = parseJsonLines(NETWORKS_OUTPUT).map((r) => toNetwork(r, containers, KEYS))
    expect(bridge).toMatchObject({ builtin: true, usedBy: ['example-job'] })
    expect(net).toMatchObject({ builtin: false, internal: true, usedBy: ['shop-db-1'] })
  })
  it('reads stats', () => {
    const [s] = parseJsonLines(STATS_OUTPUT).map((r) => toStats(r, 1))
    expect(s).toMatchObject({ cpu: 2.43, memPercent: 2.58, pids: '16' })
    expect(s?.memBytes).toBe(Math.round(204.9 * 1024 * 1024))
  })
})

describe('detail', () => {
  it('masks env and reads health', () => {
    const [raw] = parseJsonDocument(INSPECT_OUTPUT)
    const d = toContainerDetail(raw!, false)
    expect(d.name).toBe('shop-db-1')
    expect(d.image).toBe('postgres:16-alpine')
    expect(d.env).toEqual(['POSTGRES_PASSWORD=***', 'PATH=***'])
    expect(d.health).toMatchObject({ status: 'healthy', test: 'pg_isready -U "$POSTGRES_USER"', interval: '10s', retries: 10 })
    expect(d.endpoints[0]?.address).toBe('127.0.0.1:5432')
    expect(d.mounts[0]).toMatchObject({ kind: 'bind', readOnly: true })
    expect(d.mounts[1]).toMatchObject({ source: 'shop-db-data', readOnly: false })
    expect(d.cpus).toBe(1.5)
    expect(d.restartPolicy).toBe('no')
    expect(toContainerDetail(raw!, true).env[0]).toBe('POSTGRES_PASSWORD=secret')
  })
  it('reads the retry limit and restart count (wslc 3.1.0)', () => {
    const d = toContainerDetail({ RestartCount: 3, HostConfig: { RestartPolicy: { Name: 'on-failure', MaximumRetryCount: 5 } } }, false)
    expect(d).toMatchObject({ restartPolicy: 'on-failure:5', restartCount: 3 })
    const none = toContainerDetail({ RestartCount: 0, HostConfig: { RestartPolicy: { Name: 'unless-stopped', MaximumRetryCount: 0 } } }, false)
    expect(none.restartPolicy).toBe('unless-stopped')
    expect(none.restartCount).toBeUndefined()
  })
})

describe('logs', () => {
  it('splits the timestamp and strips ANSI', () => {
    expect(parseLogLine(false, '2026-11-16T07:16:03.694791000Z \u001b[32mready\u001b[0m')).toEqual({
      stderr: false,
      timestamp: '2026-11-16T07:16:03.694791000Z',
      text: 'ready',
    })
    expect(parseLogLine(true, 'no time here')).toEqual({ stderr: true, text: 'no time here' })
    expect(stripAnsi('a\tb\u001b]0;title\u0007c')).toBe('a\tbc')
  })
})

describe('files', () => {
  it('reads the listing with links, folders first', () => {
    const out = [
      'regular file|10|1700000000|-rw-r--r--|b.txt',
      'directory|4096|1700000000|drwxr-xr-x|etc',
      'symbolic link|7|1700000000|lrwxrwxrwx|lib',
      'regular empty file|0|1700000000|-rw-r--r--|a|b',
      '@L\td\t/usr/lib\tlib',
    ].join('\n')
    const entries = parseListing(out)
    expect(entries.map((e) => e.name)).toEqual(['etc', 'lib', 'a|b', 'b.txt'])
    expect(entries[1]).toMatchObject({ kind: 'link', isDir: true, linkTarget: '/usr/lib' })
    expect(entries[3]).toMatchObject({ kind: 'file', size: 10, modified: 1_700_000_000_000 })
  })
})

describe('sizes', () => {
  it('parses and formats', () => {
    expect(parseSize('1.5GiB')).toBe(1.5 * 1024 ** 3)
    expect(parseSize('12kB')).toBe(12_000)
    expect(parseSize('N/A')).toBeUndefined()
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1024 * 1024 * 1000)).toBe('1 GiB')
    expect(formatBytes(1536)).toBe('1.5 KiB')
  })
})
