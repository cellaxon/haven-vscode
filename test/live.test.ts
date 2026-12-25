// 실제 wslc로 읽기 전용 명령만 돌려 형식이 맞는지 본다. `HAVEN_LIVE=1 npm test`로만 돈다.
// 상태를 바꾸는 명령(시작·삭제 등)은 부르지 않는다.

import { describe, expect, it } from 'vitest'
import { Wslc } from '../src/extension/wslc/backend'
import { toContainer, toImage, toNetwork, toStats, toVolume } from '../src/extension/wslc/parse'
import { locateWslc, Runner } from '../src/extension/wslc/runner'
import { checkUpdate, fetchHttp } from '../src/extension/registry'
import { Store } from '../src/extension/store'
import { DockerCli, MultiBackend } from '../src/extension/engines'
import { defaultSessionName } from '../src/extension/wslc/validate'

const live = process.env.HAVEN_LIVE === '1'

describe.skipIf(!live)('live wslc (read-only)', () => {
  const wslc = new Wslc(new Runner(locateWslc(undefined)))

  it('reports a version', async () => {
    expect(await wslc.version()).toMatch(/\d+\.\d+\.\d+/)
  })

  it('lists every resource kind', async () => {
    const containers = (await wslc.listContainers()).map((r) => toContainer(r, ['com.docker.compose.project']))
    for (const c of containers) expect(c.id).toMatch(/^[0-9a-f]{12,}$/)
    for (const i of (await wslc.listImages()).map(toImage)) expect(i.id).not.toBe('')
    for (const v of (await wslc.listVolumes()).map((r) => toVolume(r, containers, []))) expect(v.name).not.toBe('')
    const networks = (await wslc.listNetworks()).map((r) => toNetwork(r, containers, []))
    expect(networks.some((n) => n.builtin)).toBe(true)
    for (const s of (await wslc.stats()).map((r) => toStats(r, Date.now()))) expect(s.id).not.toBe('')
  }, 60_000)

  it('streams logs and lists files of a running container', async () => {
    const running = (await wslc.listContainers()).map((r) => toContainer(r, [])).find((c) => c.running && !c.paused)
    if (!running) return
    const lines: string[] = []
    const handle = wslc.logs(running.id, 5, false, (line) => lines.push(line.text))
    await handle.done
    expect(lines.length).toBeLessThanOrEqual(5)
    const entries = await wslc.listDir(running.id, '/')
    expect(entries.some((e) => e.name === 'etc' && e.isDir)).toBe(true)
  }, 60_000)

  it('checks a pulled public image against its registry', async () => {
    const image = (await wslc.listImages()).map(toImage).find((i) => !i.dangling && !i.repository.includes('/'))
    if (!image) return
    const [raw] = await wslc.inspect('image', image.reference)
    const digests = (raw?.RepoDigests as string[] | undefined) ?? []
    const result = await checkUpdate(fetchHttp, image.reference, digests)
    expect(['upToDate', 'newVersion', 'notFromRegistry']).toContain(result.status)
    console.log(`[live] ${image.reference}: ${result.status}`)
  }, 60_000)

  it('measures the session disk and reads the wslc settings file', async () => {
    const store = new Store(wslc, { groupKeys: [], refreshMs: 60_000 })
    await store.loadDisk(defaultSessionName())
    expect(store.diskError).toBeUndefined()
    expect(store.disk?.guest?.size).toBeGreaterThan(0)
    expect(store.disk?.fileSize).toBeGreaterThan(0)
    console.log(`[live] vhdx ${store.disk?.fileSize} used ${store.disk?.guest?.used} reclaimable ${store.disk?.reclaimable}`, store.wslcSettings?.values)
    store.dispose()
  }, 60_000)

  // HAVEN_LIVE_DOCKER=<배포판>일 때만: 그 배포판의 Docker Engine을 wslc와 묶어 읽는다.
  it.skipIf(!process.env.HAVEN_LIVE_DOCKER)('merges a WSL distribution Docker Engine', async () => {
    const docker = new DockerCli(process.env.HAVEN_LIVE_DOCKER ?? '')
    const status = await docker.probe()
    expect(status.status).toBe('ready')
    const multi = new MultiBackend(wslc)
    multi.setDockers([docker])
    const containers = (await multi.listContainers()).map((r) => toContainer(r, ['com.docker.compose.project']))
    const images = (await multi.listImages()).map(toImage)
    const networks = (await multi.listNetworks()).map((r) => toNetwork(r, containers, []))
    expect(networks.some((n) => n.engine && n.builtin)).toBe(true)
    expect(await docker.linuxPath('C:\Windows')).toMatch(/\/c\/Windows$/)
    console.log(`[live] docker ${JSON.stringify(status)}: ${containers.filter((c) => c.engine).length} containers, ${images.filter((i) => i.engine).length} images`)
  }, 120_000)

  it('reads session info', async () => {
    const info = await wslc.info()
    expect(info.version).not.toBe('')
  })
})
