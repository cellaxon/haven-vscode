import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ActivityTracker, affects, pushActivity } from '../src/extension/activity'
import { versionAtLeast, wslcSupportsRestart } from '../src/shared/capabilities'
import type { ActivityEntry } from '../src/shared/model'
import { isSupported, parseVersion, Store, type Alert } from '../src/extension/store'
import { WslcError } from '../src/extension/wslc/errors'
import { containerRow, FakeBackend } from './fake-backend'

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

describe('version', () => {
  it('compares against 3.0.5', () => {
    expect(parseVersion('wslc 3.0.5.0')).toEqual([3, 0, 5, 0])
    expect(isSupported([3, 0, 5, 0])).toBe(true)
    expect(isSupported([3, 1, 0])).toBe(true)
    expect(isSupported([3, 0, 4, 9])).toBe(false)
    expect(parseVersion('unknown')).toBeUndefined()
  })
  it('knows which restart policies a wslc version takes', () => {
    expect(versionAtLeast('3.1.0.0', '3.1.0')).toBe(true)
    expect(versionAtLeast('3.10.0', '3.9.9')).toBe(true)
    expect(versionAtLeast(undefined, '3.1.0')).toBe(false)
    expect(wslcSupportsRestart('always', '3.0.5.0')).toBe(true)
    expect(wslcSupportsRestart('on-failure', '3.0.5.0')).toBe(false)
    expect(wslcSupportsRestart('unless-stopped', '3.1.0.0')).toBe(true)
  })
})

describe('Store', () => {
  let backend: FakeBackend
  let store: Store

  beforeEach(() => {
    vi.useFakeTimers()
    backend = new FakeBackend()
    store = new Store(backend, { groupKeys: ['com.docker.compose.project'], refreshMs: 5_000, now: () => 1_700_000_000_000 })
  })

  afterEach(() => {
    store.dispose()
    vi.useRealTimers()
  })

  it('reports a missing wslc', async () => {
    backend.versionError = WslcError.notInstalled()
    await store.start()
    expect(store.connection.status).toBe('missing')
    expect(backend.subscribed).toBe(false)
  })

  it('reports an outdated wslc', async () => {
    backend.versionText = 'wslc 3.0.4.0'
    await store.start()
    expect(store.connection).toMatchObject({ status: 'outdated', minimum: '3.0.5' })
  })

  it('loads lists, groups and subscribes to events', async () => {
    backend.containers = [
      containerRow('web', 'running', { Labels: 'com.docker.compose.project=shop', Networks: 'shop-net' }),
      containerRow('job', 'exited'),
    ]
    await store.start()
    expect(store.connection).toMatchObject({ status: 'ready', version: '3.0.5.0' })
    expect(store.containers.map((c) => c.name)).toEqual(['web', 'job'])
    expect(store.containers[0]?.group).toBe('shop')
    expect(store.live).toBe(true)
    expect(store.networks[0]?.usedBy).toEqual(['job'])
  })

  it('refreshes after a debounced event and records activity', async () => {
    await store.start()
    const before = backend.listCount
    const seen: string[] = []
    store.onActivity((e) => e && seen.push(e.type))
    backend.emit({ kind: 'container', action: 'create', attributes: { name: 'a' } })
    backend.emit({ kind: 'container', action: 'start', attributes: { name: 'a' } })
    backend.emit({ kind: 'container', action: 'exec_start: sh' })
    await vi.advanceTimersByTimeAsync(200)
    expect(backend.listCount).toBe(before + 1)
    expect(seen).toEqual(['created', 'started'])
    expect(store.activity).toHaveLength(2)
  })

  it('alerts once on unhealthy and on unexpected exits, but not on user stops', async () => {
    backend.containers = [
      containerRow('web', 'running', { HealthStatus: 'healthy' }),
      containerRow('job', 'running'),
      containerRow('db', 'running'),
    ]
    await store.start()
    const alerts: Alert[] = []
    store.onAlert((a) => alerts.push(a))
    backend.containers = [
      containerRow('web', 'running', { HealthStatus: 'unhealthy' }),
      containerRow('job', 'exited', { Status: 'Exited (1) 1 second ago' }),
      containerRow('db', 'exited', { Status: 'Exited (137) 1 second ago' }),
    ]
    store.expectExit(store.container('db')!.id)
    await store.refresh(['containers'])
    await store.refresh(['containers'])
    expect(alerts.map((a) => `${a.kind}:${a.container.name}`)).toEqual(['unhealthy:web', 'exited:job'])
  })

  it('reconnects events after the stream ends', async () => {
    await store.start()
    backend.dropEvents()
    await flush()
    expect(store.live).toBe(false)
    await vi.advanceTimersByTimeAsync(2_100)
    expect(store.live).toBe(true)
    expect(backend.subscribed).toBe(true)
  })

  it('reads stats only on demand and keeps a short history', async () => {
    backend.containers = [containerRow('web', 'running')]
    const id = (await backend.listContainers())[0]!.ID as string
    backend.statsRows = [{ ID: id, Name: 'web', CPUPerc: '5%', MemPerc: '1%', MemUsage: '10MiB / 1GiB', NetIO: '', BlockIO: '', PIDs: 3 }]
    await store.start()
    expect(store.stats.size).toBe(0)
    store.demandStats('sidebar', true)
    await vi.advanceTimersByTimeAsync(4_100)
    expect(store.stats.get(id)?.cpu).toBe(5)
    expect(store.usage(id).cpu.length).toBeGreaterThanOrEqual(2)
    store.demandStats('sidebar', false)
    const n = store.usage(id).cpu.length
    await vi.advanceTimersByTimeAsync(10_000)
    expect(store.usage(id).cpu.length).toBe(n)
  })

  it('does not wait on a stale read after a restart', async () => {
    await store.start()
    // 이전 세대의 이미지 읽기가 끝나지 않은 채 다시 시작한다(경로·세션 설정을 바꾼 경우).
    let release!: () => void
    const original = backend.listImages.bind(backend)
    backend.listImages = () => new Promise((r) => (release = () => r([])))
    void store.refresh(['images'])
    backend.listImages = original
    backend.images = [{ ID: 'abc123abc123', Repository: 'nginx', Tag: '1', Size: '1MB', Containers: '0' }]
    await store.replaceBackend(backend)
    expect(store.images.map((i) => i.reference)).toEqual(['nginx:1'])
    release()
    await flush()
    // 늦게 끝난 이전 읽기의 빈 결과가 새 목록을 덮지 않는다.
    expect(store.images).toHaveLength(1)
  })

  it('records a gap when events drop and saves on clear', async () => {
    await store.start()
    const seen: (string | undefined)[] = []
    store.onActivity((e) => seen.push(e?.type))
    backend.dropEvents()
    await flush()
    expect(store.activity.at(-1)?.type).toBe('gap')
    store.clearActivity()
    expect(seen).toEqual(['gap', undefined])
  })

  it('keeps list errors and clears them on success', async () => {
    await store.start()
    const original = backend.listImages.bind(backend)
    backend.listImages = async () => {
      throw new WslcError('exit', 'session gone')
    }
    await store.refresh(['images'])
    expect(store.errors.images).toBe('session gone')
    backend.listImages = original
    await store.refresh(['images'])
    expect(store.errors.images).toBeUndefined()
  })
})

describe('pushActivity', () => {
  const entry = (time: number, extra: Partial<ActivityEntry> = {}): ActivityEntry => ({ time, type: 'exited', category: 'container', subject: 'web', code: 1, ...extra })
  it('folds repeats within two minutes into a count', () => {
    const list: ActivityEntry[] = []
    pushActivity(list, entry(0), 500)
    pushActivity(list, entry(1000, { type: 'started', code: undefined }), 500)
    pushActivity(list, entry(60_000), 500)
    expect(list).toHaveLength(2)
    expect(list[0]?.count).toBe(2)
    pushActivity(list, entry(400_000), 500)
    expect(list).toHaveLength(3)
  })
  it('caps the history', () => {
    const list: ActivityEntry[] = []
    for (let i = 0; i < 10; i++) pushActivity(list, entry(i * 1_000_000, { subject: `c${i}` }), 5)
    expect(list.map((e) => e.subject)).toEqual(['c5', 'c6', 'c7', 'c8', 'c9'])
  })
})

describe('ActivityTracker', () => {
  it('reads image events (wslc 3.1.0) and shortens hash names', () => {
    const t = new ActivityTracker()
    const id = 'sha256:' + 'b'.repeat(64)
    const image = (action: string, name: string, actor = id) => t.record({ kind: 'image', action, id: actor, attributes: { name }, time: 1 }, 1)
    expect(image('tag', 'shop/api:v1')).toMatchObject({ type: 'imageTagged', category: 'image', subject: 'shop/api:v1' })
    expect(image('delete', id)).toMatchObject({ type: 'imageRemoved', subject: 'b'.repeat(12) })
    // 정리(prune)의 묶음 이벤트에는 ID가 없다. 기록하지 않지만 목록은 다시 읽는다.
    expect(image('prune', '', '')).toBeUndefined()
    expect(affects({ kind: 'image', action: 'prune', id: '', attributes: {}, time: 1 }).images).toBe(true)
  })
  it('marks kill-then-die as a user stop', () => {
    const t = new ActivityTracker()
    expect(t.record({ kind: 'container', action: 'kill', id: 'c1', attributes: {}, time: 100 }, 100)).toBeUndefined()
    const exited = t.record({ kind: 'container', action: 'die', id: 'c1', attributes: { name: 'web', exitCode: '137', image: 'nginx' }, time: 101 }, 101)
    expect(exited).toMatchObject({ type: 'exited', code: 137, stopped: true, subject: 'web', image: 'nginx', time: 101_000 })
    const crash = t.record({ kind: 'container', action: 'die', id: 'c2', attributes: { exitCode: '1', image: 'sha256:' + 'a'.repeat(64) }, time: 102 }, 102)
    expect(crash).toMatchObject({ code: 1, subject: 'c2' })
    expect(crash?.stopped).toBeUndefined()
    expect(crash?.image).toBeUndefined()
    expect(t.record({ kind: 'container', action: 'health_status: unhealthy', id: 'c1', attributes: { name: 'web' }, time: 1 }, 1)?.type).toBe('unhealthy')
    expect(t.record({ kind: 'network', action: 'connect', id: 'n', attributes: {}, time: 1 }, 1)).toBeUndefined()
  })
})
