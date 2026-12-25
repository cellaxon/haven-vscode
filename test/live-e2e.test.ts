// 실제 wslc(기본 또는 지정 세션)에서 접두어(`haven-e2e-...`)로 격리된 리소스만 만들어 전체 쓰기·라이프사이클 기능을 검증한다.
// `HAVEN_LIVE_E2E=1`일 때만 돌며, 기존 컨테이너·이미지·볼륨·네트워크와 `%LOCALAPPDATA%\wslc\settings.yaml`은 건드리지 않는다.
// `prune*` 및 `terminateSession` 같은 세션 전역 파괴 명령은 기본 세션 보호를 위해 오프라인 CLI 계약 시험(`runner.test.ts`)으로 검증한다.

import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkWait, downContainer, downSteps, imageKey, LABEL_PROJECT, loadCompose, upSteps, type Existing } from '../src/extension/compose'
import { maskPersonal, personalFromEnv } from '../src/extension/diag'
import { DockerCli, MultiBackend } from '../src/extension/engines'
import { findClashes, listLocal } from '../src/extension/local-files'
import { checkUpdate, fetchHttp } from '../src/extension/registry'
import { Store, type Alert } from '../src/extension/store'
import { canRetry, TransferLog } from '../src/extension/transfers'
import { Wslc } from '../src/extension/wslc/backend'
import { buildArgs, networkArgs, runArgs, volumeArgs } from '../src/extension/wslc/forms'
import { parseLabels, toContainer, toContainerDetail, toNetwork, toVolume } from '../src/extension/wslc/parse'
import { locateWslc, Runner } from '../src/extension/wslc/runner'
import { SettingsText, settingsPath } from '../src/extension/wslc/settings-file'
import { checkLoadFile, tarKind } from '../src/extension/wslc/tar-peek'
import { defaultSessionName } from '../src/extension/wslc/validate'
import { qualify } from '../src/shared/engine-keys'

const live = process.env.HAVEN_LIVE_E2E === '1'
const customSession = process.env.HAVEN_LIVE_SESSION?.trim() || ''
const dockerDistro = process.env.HAVEN_LIVE_DOCKER?.trim() || ''
const str = (v: unknown) => (typeof v === 'string' ? v : '')

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      server.close(() => resolve(port))
    })
  })
}

async function waitUntil(check: () => boolean | Promise<boolean>, timeoutMs: number, label: string, stepMs = 300): Promise<void> {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    if (await check()) return
    await new Promise((r) => setTimeout(r, stepMs))
  }
  throw new Error(`timed out waiting for ${label}`)
}

// `e2euser` / `e2epass` 용 bcrypt htpasswd (registry:2 용)
const TEST_HTPASSWD = 'e2euser:$2b$12$1Duew0.ZE7dhVvI4SqxNfOoZFl0/5CRpuzjFG7MrPcpP3Ty8bY7oG\n'

describe.skipIf(!live)('live wslc full E2E (prefix-scoped)', () => {
  const prefix = `haven-e2e-${process.pid}-${Date.now().toString(36).slice(-4)}`
  const commandLogs: string[] = []
  const wslc = new Wslc(new Runner(locateWslc(undefined), customSession ? ['--session', customSession] : [], (line) => commandLogs.push(line)))

  let tmpDir = ''
  const preExistingImages = new Set<string>()
  const createdImageRefs = new Set<string>()
  const createdVolumes = new Set<string>()
  const createdNetworks = new Set<string>()
  const openStores: Store[] = []

  const dockerCreatedImages = new Set<string>()
  const dockerCreatedVolumes = new Set<string>()
  const dockerCreatedNetworks = new Set<string>()
  let dockerCli: DockerCli | undefined

  async function currentImageRefs(backend: { listImages(): Promise<Record<string, unknown>[]> }): Promise<Set<string>> {
    return new Set(
      (await backend.listImages())
        .map((r) => {
          const repo = str(r.Repository)
          const tag = str(r.Tag)
          return repo && repo !== '<none>' && tag && tag !== '<none>' ? `${repo}:${tag}` : ''
        })
        .filter(Boolean),
    )
  }

  async function ensureImage(backend: Wslc, ref: string, existing: Set<string>, tracked: Set<string>): Promise<void> {
    if (existing.has(ref)) return
    const nowRefs = await currentImageRefs(backend)
    if (nowRefs.has(ref)) return
    await backend.pull(ref, () => undefined).done
    tracked.add(ref)
  }

  beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'haven-e2e-'))
    for (const ref of await currentImageRefs(wslc)) preExistingImages.add(ref)
    await ensureImage(wslc, 'alpine:3.20', preExistingImages, createdImageRefs)
  }, 180_000)

  afterAll(async () => {
    for (const s of openStores) s.dispose()

    // 1. 접두어로 만든 모든 wslc 컨테이너 정리
    try {
      const rows = await wslc.listContainers()
      for (const row of rows) {
        const c = toContainer(row, [])
        if (c.name.startsWith(prefix)) {
          await wslc.remove(c.id, { force: true, volumes: true }).catch(() => undefined)
        }
      }
    } catch {
      // ignore cleanup list failure
    }

    // 2. 추적한 볼륨 및 접두어 볼륨 삭제
    try {
      const vols = (await wslc.listVolumes()).map((r) => str(r.Name))
      for (const v of new Set([...createdVolumes, ...vols.filter((n) => n.startsWith(prefix))])) {
        await wslc.removeVolume(v).catch(() => undefined)
      }
    } catch {
      // ignore
    }

    // 3. 추적한 네트워크 및 접두어 네트워크 삭제
    try {
      const nets = (await wslc.listNetworks()).map((r) => str(r.Name))
      for (const n of new Set([...createdNetworks, ...nets.filter((x) => x.startsWith(prefix))])) {
        await wslc.removeNetwork(n).catch(() => undefined)
      }
    } catch {
      // ignore
    }

    // 4. 테스트로 만들거나 새로 받은 이미지만 삭제 (기존 이미지는 절대 지우지 않는다)
    try {
      const imgs = await currentImageRefs(wslc)
      for (const ref of new Set([...createdImageRefs, ...[...imgs].filter((r) => r.startsWith(prefix) || (r.startsWith('localhost:') && r.includes(prefix)))])) {
        if (!preExistingImages.has(ref)) {
          await wslc.removeImage(ref, true).catch(() => undefined)
        }
      }
    } catch {
      // ignore
    }

    // 5. Docker Engine 테스트 자원 정리
    if (dockerCli) {
      try {
        for (const row of await dockerCli.listContainers()) {
          const c = toContainer(row, [])
          if (c.name.startsWith(prefix)) await dockerCli.remove(c.id, { force: true, volumes: true }).catch(() => undefined)
        }
        for (const v of (await dockerCli.listVolumes()).map((r) => str(r.Name))) {
          if (v.startsWith(prefix) || dockerCreatedVolumes.has(v)) await dockerCli.removeVolume(v).catch(() => undefined)
        }
        for (const n of (await dockerCli.listNetworks()).map((r) => str(r.Name))) {
          if (n.startsWith(prefix) || dockerCreatedNetworks.has(n)) await dockerCli.removeNetwork(n).catch(() => undefined)
        }
        for (const ref of dockerCreatedImages) {
          await dockerCli.removeImage(ref, true).catch(() => undefined)
        }
      } catch {
        // ignore
      }
    }

    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }, 180_000)

  it('T1: saves, inspects tar headers, cleans .partial on failure, and loads an image archive', async () => {
    const savedTag = `${prefix}-saved:v1`
    createdImageRefs.add(savedTag)
    await wslc.tagImage('alpine:3.20', savedTag)

    const savedTar = join(tmpDir, 'saved.tar')
    await wslc.saveImage(savedTag, savedTar)
    expect(existsSync(savedTar)).toBe(true)
    expect(existsSync(`${savedTar}.partial`)).toBe(false)
    expect(tarKind(savedTar)).toBe('imageArchive')

    // 이미지 tar를 importImage에 넘기면 tar-peek이 거부해야 한다.
    await expect(wslc.importImage(savedTar, `${prefix}-should-fail:1`)).rejects.toMatchObject({ kind: 'invalid' })

    // 없는 이미지를 저장하려 할 때 0바이트 파일이나 .partial을 남기지 않는다.
    const failTar = join(tmpDir, 'fail-save.tar')
    await expect(wslc.saveImage(`${prefix}-nonexistent:999`, failTar)).rejects.toThrow()
    expect(existsSync(failTar)).toBe(false)
    expect(existsSync(`${failTar}.partial`)).toBe(false)

    // 태그만 지웠다가 다시 불러온다.
    await wslc.removeImage(savedTag, false)
    expect((await currentImageRefs(wslc)).has(savedTag)).toBe(false)

    const loadOut = await wslc.loadImage(savedTar)
    expect(loadOut).toBeTruthy()
    expect((await currentImageRefs(wslc)).has(savedTag)).toBe(true)
  }, 180_000)

  it('T2: builds multi-stage Dockerfile with masked build-arg, tags, pulls (and cancels), and checks update', async () => {
    const buildDir = join(tmpDir, 'build')
    mkdirSync(buildDir, { recursive: true })
    const dockerfile = join(buildDir, 'Dockerfile.e2e')
    writeFileSync(
      dockerfile,
      [
        'FROM alpine:3.20 AS base',
        'ARG GREETING=hi',
        'RUN echo "$GREETING" > /greeting.txt',
        'FROM base AS final',
        `LABEL haven.e2e=${prefix}`,
      ].join('\n'),
    )
    const built1 = `${prefix}-built:1`
    const built2 = `${prefix}-built:v2`
    createdImageRefs.add(built1)
    createdImageRefs.add(built2)

    const buildLines: string[] = []
    await wslc
      .build(
        buildArgs({
          context: buildDir,
          dockerfile,
          tag: built1,
          buildArgs: 'GREETING=hello-secret-arg',
          target: 'final',
          noCache: true,
        }),
        (line) => {
          if (line) buildLines.push(line)
        },
      )
      .done
    expect(buildLines.length).toBeGreaterThan(0)
    expect((await currentImageRefs(wslc)).has(built1)).toBe(true)
    expect(commandLogs.join('\n')).not.toContain('hello-secret-arg')

    await wslc.tagImage(built1, built2)
    const [inspected] = await wslc.inspect('image', built2)
    expect(inspected).toBeDefined()

    // 공개 초소형 이미지 pull + checkUpdate + pull 취소
    const pullLines: string[] = []
    if (!preExistingImages.has('hello-world:latest')) createdImageRefs.add('hello-world:latest')
    await wslc.pull('hello-world:latest', (l) => l && pullLines.push(l)).done
    expect(pullLines.length).toBeGreaterThan(0)
    const [hwRaw] = await wslc.inspect('image', 'hello-world:latest')
    const digests = Array.isArray(hwRaw?.RepoDigests) ? hwRaw.RepoDigests.filter((d): d is string => typeof d === 'string') : []
    const upd = await checkUpdate(fetchHttp, 'hello-world:latest', digests)
    expect(['upToDate', 'newVersion']).toContain(upd.status)

    const cancelHandle = wslc.pull('alpine:3.20', () => undefined)
    cancelHandle.dispose()
    await expect(cancelHandle.done).resolves.toBeUndefined()
  }, 240_000)

  it('T3: creates and inspects volumes (guest + vhd attempt) and networks', async () => {
    const volGuest = `${prefix}-vol`
    const volVhd = `${prefix}-vhd`
    const net1 = `${prefix}-net`
    const net2 = `${prefix}-net2`
    createdVolumes.add(volGuest)
    createdVolumes.add(volVhd)
    createdNetworks.add(net1)
    createdNetworks.add(net2)

    await wslc.createVolume(volumeArgs({ name: volGuest, driver: 'guest' }))
    const vols = (await wslc.listVolumes()).map((r) => toVolume(r, [], []))
    expect(vols.some((v) => v.name === volGuest && v.driver === 'guest')).toBe(true)
    const [vRaw] = await wslc.inspect('volume', volGuest)
    expect(vRaw).toBeDefined()

    await wslc.createVolume(volumeArgs({ name: volVhd, driver: 'vhd', size: '1GB' }))
    const vhdVolumes = (await wslc.listVolumes()).map((r) => str(r.Name))
    expect(vhdVolumes).toContain(volVhd)
    await wslc.removeVolume(volVhd)

    await wslc.createNetwork(networkArgs({ name: net1, subnet: '172.31.220.0/24', gateway: '172.31.220.1', internal: true }))
    await wslc.createNetwork(networkArgs({ name: net2 }))
    const nets = (await wslc.listNetworks()).map((r) => toNetwork(r, [], []))
    expect(nets.some((n) => n.name === net1 && n.internal)).toBe(true)
    expect(nets.some((n) => n.name === net2 && !n.internal)).toBe(true)
    const [nRaw] = await wslc.inspect('network', net1)
    expect(nRaw).toBeDefined()
  }, 120_000)

  it('T4: exercises advanced runArgs, Store live events, inspect masking, logs, stats, network connect/disconnect, lifecycle, and crash/unhealthy alerts', async () => {
    const store = new Store(wslc, { groupKeys: ['com.docker.compose.project'], refreshMs: 60_000 })
    openStores.push(store)
    const alerts: Alert[] = []
    store.onAlert((a) => alerts.push(a))

    await store.start()
    expect(store.connection.status).toBe('ready')
    expect(store.live).toBe(true)

    const bindDir = join(tmpDir, 'bind')
    mkdirSync(bindDir, { recursive: true })
    writeFileSync(join(bindDir, 'host.txt'), 'from-windows-bind\n', 'utf8')
    const envFile = join(tmpDir, 'test.env')
    writeFileSync(envFile, 'FROM_FILE=file-secret\n', 'utf8')

    const appVol = `${prefix}-app-vol`
    const appNet = `${prefix}-app-net`
    const appNet2 = `${prefix}-app-net2`
    createdVolumes.add(appVol)
    createdNetworks.add(appNet)
    createdNetworks.add(appNet2)
    await wslc.createVolume(volumeArgs({ name: appVol, driver: 'guest' }))
    await wslc.createNetwork(networkArgs({ name: appNet }))
    await wslc.createNetwork(networkArgs({ name: appNet2 }))

    const port = await freePort()
    const appName = `${prefix}-app`
    const appArgs = runArgs({
      image: 'alpine:3.20',
      name: appName,
      ports: `127.0.0.1:${port}:80`,
      volumes: `${appVol}:/data\n${bindDir}:/hostbind:ro`,
      env: 'SECRET_TOKEN=topsecret',
      restart: 'no',
      command: 'sh -c "echo out-line; echo err-line >&2; sleep 180"',
      advanced: {
        network: appNet,
        networkAlias: 'svc',
        memory: '128m',
        cpus: '0.5',
        workdir: '/data',
        hostname: 'haven-host',
        envFile,
        labels: `com.docker.compose.project=${prefix}-proj\nhaven.role=app`,
        healthCmd: 'test -f /hostbind/host.txt',
        healthInterval: '1s',
      },
    })
    const appId = await wslc.run(appArgs)
    expect(appId).toMatch(/^[0-9a-f]{12,}$/)
    expect(commandLogs.join('\n')).not.toContain('topsecret')

    // 60초 폴링 대신 실시간 wslc events로 store에 반영되는지 확인한다.
    await waitUntil(() => !!store.container(appName)?.running, 15_000, 'store live event for app container')
    expect(store.container(appName)?.group).toBe(`${prefix}-proj`)
    expect(store.activity.length).toBeGreaterThan(0)

    const [rawInspect] = await wslc.inspect('container', appId)
    expect(rawInspect).toBeDefined()
    const masked = toContainerDetail(rawInspect!, false)
    const revealed = toContainerDetail(rawInspect!, true)
    expect(masked.env).toContain('SECRET_TOKEN=***')
    expect(revealed.env).toContain('SECRET_TOKEN=topsecret')
    expect(revealed.env).toContain('FROM_FILE=file-secret')
    expect(revealed.memoryLimit).toBe(128 * 1024 * 1024)
    expect(revealed.cpus).toBe(0.5)

    // 로그 (단발 + follow)
    const logLines: { stderr: boolean; text: string; timestamp?: string }[] = []
    await wslc.logs(appId, 20, false, (l) => logLines.push(l)).done
    expect(logLines.some((l) => !l.stderr && l.text.includes('out-line') && !!l.timestamp)).toBe(true)
    expect(logLines.some((l) => l.stderr && l.text.includes('err-line'))).toBe(true)

    const followLines: string[] = []
    const followHandle = wslc.logs(appId, 5, true, (l) => followLines.push(l.text))
    await waitUntil(() => followLines.length >= 2, 10_000, 'follow logs')
    followHandle.dispose()
    await expect(followHandle.done).resolves.toBeUndefined()

    // 사용량 통계 (demandStats)
    store.demandStats('e2e', true)
    await waitUntil(() => store.stats.has(appId) && store.usage(appId).cpu.length >= 1, 15_000, 'container stats')
    store.demandStats('e2e', false)

    // 네트워크 연결 / 끊기
    await wslc.connectNetwork(appNet2, appId)
    await store.refresh(['containers'])
    expect(store.container(appId)?.networks).toContain(appNet2)
    await wslc.disconnectNetwork(appNet2, appId)
    await store.refresh(['containers'])
    expect(store.container(appId)?.networks).not.toContain(appNet2)

    // 라이프사이클 (restart / expected stop / start / expected kill -> 경고 없음)
    await wslc.restart(appId)
    store.expectExit(appId)
    await wslc.stop(appId)
    await store.refresh(['containers'])
    expect(store.container(appId)?.running).toBe(false)
    await wslc.start(appId)
    await store.refresh(['containers'])
    expect(store.container(appId)?.running).toBe(true)
    store.expectExit(appId)
    await wslc.kill(appId)
    await store.refresh(['containers'])
    expect(store.container(appId)?.running).toBe(false)
    expect(alerts.filter((a) => a.container.id === appId && a.kind === 'exited')).toEqual([])

    // 예기치 않은 비정상 종료 경고 (exit 7)
    const crashName = `${prefix}-crash`
    const crashId = await wslc.run(runArgs({ image: 'alpine:3.20', name: crashName, command: 'sh -c "sleep 3; exit 7"' }))
    await store.refresh(['containers'])
    expect(store.container(crashId)?.running).toBe(true)
    await waitUntil(() => alerts.some((a) => a.kind === 'exited' && a.container.id === crashId && a.code === 7), 20_000, 'unexpected exit alert')

    // unhealthy 상태 전환 경고
    const healthName = `${prefix}-health`
    const healthId = await wslc.run(
      runArgs({
        image: 'alpine:3.20',
        name: healthName,
        command: 'sh -c "touch /tmp/ok; sleep 5; rm -f /tmp/ok; sleep 60"',
        advanced: { healthCmd: 'test -f /tmp/ok', healthInterval: '1s', extra: '--health-retries 2' },
      }),
    )
    await store.refresh(['containers'])
    await waitUntil(() => alerts.some((a) => a.kind === 'unhealthy' && a.container.id === healthId), 30_000, 'unhealthy alert')

    await wslc.remove(appId, { force: true, volumes: true })
    await wslc.remove(crashId, { force: true, volumes: true })
    await wslc.remove(healthId, { force: true, volumes: true })
  }, 240_000)

  it('T5: exercises container file listing, bidirectional copy, clash detection, TransferLog, and export/import', async () => {
    const bindDir = join(tmpDir, 'files-bind')
    const upDir = join(tmpDir, 'up')
    const upNested = join(upDir, 'upload-dir')
    const dlDir = join(tmpDir, 'dl')
    mkdirSync(bindDir, { recursive: true })
    mkdirSync(upNested, { recursive: true })
    mkdirSync(dlDir, { recursive: true })
    writeFileSync(join(bindDir, 'bound.txt'), 'bound-ok\n', 'utf8')
    const upFile = join(upDir, 'upload.txt')
    writeFileSync(upFile, 'hello-transfer-payload\n', 'utf8')
    writeFileSync(join(upNested, 'nested.txt'), 'nested-payload\n', 'utf8')

    const cName = `${prefix}-files`
    const cId = await wslc.run(
      runArgs({
        image: 'alpine:3.20',
        name: cName,
        volumes: `${bindDir}:/hostbind:ro`,
        command: 'sh -c "sleep 120"',
      }),
    )

    const rootEntries = await wslc.listDir(cId, '/')
    expect(rootEntries.some((e) => e.name === 'etc' && e.isDir)).toBe(true)
    const bindEntries = await wslc.listDir(cId, '/hostbind')
    expect(bindEntries.some((e) => e.name === 'bound.txt' && !e.isDir)).toBe(true)

    await wslc.copyToContainer(cId, upFile, '/tmp')
    await wslc.copyToContainer(cId, upNested, '/tmp')
    const tmpEntries = await wslc.listDir(cId, '/tmp')
    expect(tmpEntries.some((e) => e.name === 'upload.txt')).toBe(true)
    expect(tmpEntries.some((e) => e.name === 'upload-dir' && e.isDir)).toBe(true)

    await wslc.copyFromContainer(cId, '/tmp/upload.txt', dlDir)
    expect(readFileSync(join(dlDir, 'upload.txt'), 'utf8')).toBe('hello-transfer-payload\n')

    // 이름 겹침 확인 (컨테이너 쪽 + Windows 대소문자 구분 없음)
    const clashesUp = findClashes([{ path: upFile, name: 'upload.txt', isDir: false, size: 23 }], tmpEntries, false)
    expect(clashesUp.map((r) => `${r.name}:${r.kind}`)).toEqual(['upload.txt:overwrite'])
    const localEntries = await listLocal(dlDir)
    const clashesWin = findClashes([{ path: '/tmp/UPLOAD.TXT', name: 'UPLOAD.TXT', isDir: false, size: 23 }], localEntries, true)
    expect(clashesWin.map((r) => `${r.name}:${r.kind}`)).toEqual(['UPLOAD.TXT:overwrite'])

    // TransferLog 실패 -> 재시도 -> 완료 흐름
    let savedTransfers: unknown
    const transfers = new TransferLog({ load: () => savedTransfers, save: (entries) => (savedTransfers = entries) })
    const tid = transfers.begin('files', 'down', cName, [{ from: '/tmp/upload.txt', to: join(dlDir, 'upload.txt') }], cId)
    transfers.update(tid, 0, 'failed', 'transient error')
    expect(canRetry(transfers.get(tid)!)).toBe(true)
    expect(transfers.restart(tid)).toEqual([0])
    await wslc.copyFromContainer(cId, '/tmp/upload.txt', dlDir)
    transfers.update(tid, 0, 'done')
    expect(canRetry(transfers.get(tid)!)).toBe(false)

    // 실행 중 내보내기 거부 확인 -> 중지 후 내보내기 -> tar-peek -> 가져오기
    const exportTar = join(tmpDir, 'fs-export.tar')
    await expect(wslc.exportContainer(cId, exportTar)).rejects.toThrow(/Stop it first|먼저 중지/)
    await wslc.stop(cId)
    await wslc.exportContainer(cId, exportTar)
    expect(existsSync(exportTar)).toBe(true)
    expect(existsSync(`${exportTar}.partial`)).toBe(false)
    expect(tarKind(exportTar)).toBe('filesystem')
    expect(() => checkLoadFile(exportTar)).toThrow()

    const importedTag = `${prefix}-imported:1`
    createdImageRefs.add(importedTag)
    await wslc.importImage(exportTar, importedTag)
    expect((await currentImageRefs(wslc)).has(importedTag)).toBe(true)

    await wslc.remove(cId, { force: true, volumes: true })
  }, 180_000)

  it('T6: runs full Compose project lifecycle with build, .env, volume, health wait, idempotency, and down', async () => {
    const composeDir = join(tmpDir, 'compose')
    mkdirSync(composeDir, { recursive: true })
    const project = `${prefix}-cmp`
    const cvol = `${prefix}-cvol`
    const fullCvol = `${project}_${cvol}`
    createdVolumes.add(fullCvol)
    createdImageRefs.add(`${project}-base:latest`)

    writeFileSync(join(composeDir, 'Dockerfile'), 'FROM alpine:3.20\nRUN echo built-by-compose > /built.txt\n', 'utf8')
    writeFileSync(join(composeDir, '.env'), 'APP_MSG=hello-compose\n', 'utf8')
    const composeFile = join(composeDir, 'compose.yaml')
    writeFileSync(
      composeFile,
      `name: ${project}
services:
  base:
    build: .
    entrypoint: ["sh", "-c", "sleep 120"]
    volumes:
      - ${cvol}:/vol
    healthcheck:
      test: ["CMD-SHELL", "test -f /built.txt"]
      interval: 1s
      retries: 3
  app:
    image: alpine:3.20
    entrypoint: ["sh", "-c", "echo $APP_MSG; sleep 120"]
    depends_on:
      base:
        condition: service_healthy
  opt:
    image: alpine:3.20
    profiles: ["extra"]
    command: ["sleep", "30"]
volumes:
  ${cvol}: {}
`,
      'utf8',
    )

    async function readExisting(): Promise<Existing> {
      const [containers, images, volumes, networks] = await Promise.all([wslc.listContainers(), wslc.listImages(), wslc.listVolumes(), wslc.listNetworks()])
      const e: Existing = {
        networks: new Set(networks.map((n) => str(n.Name))),
        volumes: new Set(volumes.map((v) => str(v.Name))),
        images: new Set(images.filter((i) => str(i.Repository) !== '<none>').map((i) => imageKey(`${str(i.Repository)}:${str(i.Tag)}`))),
        containers: new Map(),
      }
      for (const row of containers) {
        const c = toContainer(row, [])
        const l = parseLabels(str(row.Labels))
        e.containers.set(c.name, { running: c.running, networks: c.networks, ...(l[LABEL_PROJECT] ? { project: l[LABEL_PROJECT] } : {}), ...(l['com.docker.compose.service'] ? { service: l['com.docker.compose.service'] } : {}) })
      }
      return e
    }

    const plan = loadCompose(composeFile, {})
    expect(plan.warnings).toEqual([])
    expect(plan.services.map((s) => s.service)).toEqual(['base', 'app'])

    try {
      const steps = upSteps(plan, await readExisting())
      expect(steps.map((s) => s.kind)).toContain('build')
      expect(steps.map((s) => s.kind)).toContain('waitHealthy')
      for (const step of steps) {
        if (step.kind === 'skip') continue
        if (step.kind === 'build') {
          await wslc.build(step.args, () => undefined).done
        } else if (step.kind === 'waitHealthy' || step.kind === 'waitCompleted') {
          const started = Date.now()
          for (;;) {
            const list = (await wslc.listContainers()).map((r) => toContainer(r, []))
            const check = checkWait(list, step.args[0] ?? '', step.kind === 'waitHealthy' ? 'healthy' : 'completed', Date.now() - started)
            if (check.status === 'ready') break
            if (check.status === 'failed') throw new Error(check.message)
            await new Promise((r) => setTimeout(r, 800))
          }
        } else {
          await wslc.composeStep(step.args)
        }
      }
      const running = (await wslc.listContainers()).filter((r) => parseLabels(str(r.Labels))[LABEL_PROJECT] === project)
      expect(running).toHaveLength(2)
      expect(upSteps(plan, await readExisting()).filter((s) => s.kind !== 'skip' && s.kind !== 'waitHealthy')).toEqual([])
    } finally {
      const rows = (await wslc.listContainers()).filter((r) => parseLabels(str(r.Labels))[LABEL_PROJECT] === project)
      const nets = (await wslc.listNetworks()).filter((n) => parseLabels(str(n.Labels))[LABEL_PROJECT] === project).map((n) => str(n.Name))
      for (const step of downSteps(
        rows.map((r) => downContainer(toContainer(r, []), parseLabels(str(r.Labels)))),
        nets,
        true,
      )) {
        await wslc.composeStep(step.args)
      }
    }
    const left = (await wslc.listContainers()).filter((r) => parseLabels(str(r.Labels))[LABEL_PROJECT] === project)
    expect(left).toEqual([])
    // wslc Compose down(volumes=true)은 익명 볼륨만 지우므로 이름 있는 볼륨(fullCvol)은 남아 있어야 한다.
    const remainingVols = (await wslc.listVolumes()).map((v) => str(v.Name))
    expect(remainingVols).toContain(fullCvol)
  }, 240_000)

  it('T7: exercises local registry login (stdin password masking), push, and logout', async () => {
    await ensureImage(wslc, 'registry:2', preExistingImages, createdImageRefs)
    const authDir = join(tmpDir, 'auth')
    mkdirSync(authDir, { recursive: true })
    writeFileSync(join(authDir, 'htpasswd'), TEST_HTPASSWD, 'utf8')

    const regPort = await freePort()
    const regName = `${prefix}-reg`
    const regId = await wslc.run(
      runArgs({
        image: 'registry:2',
        name: regName,
        ports: `127.0.0.1:${regPort}:5000`,
        volumes: `${authDir}:/auth:ro`,
        env: ['REGISTRY_AUTH=htpasswd', 'REGISTRY_AUTH_HTPASSWD_REALM=Registry Realm', 'REGISTRY_AUTH_HTPASSWD_PATH=/auth/htpasswd'].join('\n'),
      }),
    )

    try {
      await waitUntil(async () => {
        try {
          const res = await fetch(`http://127.0.0.1:${regPort}/v2/`)
          return res.status === 401
        } catch {
          return false
        }
      }, 20_000, 'local registry:2 /v2/ 401')

      const server = `localhost:${regPort}`
      const pushedRef = `${server}/${prefix}-regtest:1`
      createdImageRefs.add(pushedRef)

      try {
        const loginOut = await wslc.registryLogin(server, 'e2euser', 'e2epass')
        expect(loginOut).toBeTruthy()
        expect(commandLogs.join('\n')).not.toContain('e2epass')

        await wslc.tagImage('alpine:3.20', pushedRef)
        const pushLines: string[] = []
        await wslc.push(pushedRef, (l) => l && pushLines.push(l)).done
        expect(pushLines.length).toBeGreaterThan(0)
      } finally {
        await wslc.registryLogout(server).catch(() => undefined)
      }
    } finally {
      await wslc.remove(regId, { force: true, volumes: true }).catch(() => undefined)
    }
  }, 180_000)

  it('T8: reads session disk, roundtrips a copy of settings.yaml with .bak, and masks personal info in real logs', async () => {
    const store = new Store(wslc, { groupKeys: [], refreshMs: 60_000 })
    openStores.push(store)
    const session = customSession || defaultSessionName()
    await store.loadDisk(session)
    expect(store.diskError).toBeUndefined()
    expect(store.disk?.fileSize).toBeGreaterThan(0)
    expect(store.disk?.guest?.size).toBeGreaterThan(0)

    const realSettings = settingsPath()
    const copySettings = join(tmpDir, 'settings.yaml')
    if (realSettings && existsSync(realSettings)) copyFileSync(realSettings, copySettings)
    else writeFileSync(copySettings, 'session:\n  # idleTimeout: 30\n', 'utf8')

    const parsed = await SettingsText.read(copySettings)
    parsed.set('idleTimeout', '600')
    await parsed.write(copySettings)
    expect(existsSync(`${copySettings}.bak`)).toBe(true)
    expect((await SettingsText.read(copySettings)).get('idleTimeout')).toBe('600')
    parsed.set('idleTimeout', undefined)
    await parsed.write(copySettings)
    expect((await SettingsText.read(copySettings)).get('idleTimeout')).toBeUndefined()

    const info = await wslc.info()
    const rawReport = `${JSON.stringify(info)}\n${commandLogs.join('\n')}`
    const personal = personalFromEnv()
    const masked = maskPersonal(rawReport, personal)
    if (personal.profile && personal.profile.length > 3) {
      expect(masked).not.toContain(personal.profile)
    }
    if (personal.computer && personal.computer.length >= 3) {
      expect(masked).not.toContain(personal.computer)
    }
  }, 60_000)

  it.skipIf(!dockerDistro)('T9: exercises WSL distribution Docker Engine write operations & MultiBackend routing', async () => {
    const docker = new DockerCli(dockerDistro)
    dockerCli = docker
    const status = await docker.probe()
    expect(status.status).toBe('ready')

    // Docker Engine에서는 prune* 명령이 거부되어야 한다.
    await expect(docker.pruneContainers()).rejects.toMatchObject({ kind: 'invalid' })
    await expect(docker.pruneImages()).rejects.toMatchObject({ kind: 'invalid' })
    await expect(docker.pruneVolumes()).rejects.toMatchObject({ kind: 'invalid' })
    await expect(docker.pruneNetworks()).rejects.toMatchObject({ kind: 'invalid' })

    const existingDockerImgs = await currentImageRefs(docker)
    let baseImg = ['alpine:3.20', 'debian:bookworm-slim'].find((r) => existingDockerImgs.has(r))
    if (!baseImg) {
      await docker.pull('alpine:3.20', () => undefined).done
      baseImg = 'alpine:3.20'
      dockerCreatedImages.add('alpine:3.20')
    }

    const multi = new MultiBackend(wslc)
    multi.setDockers([docker])

    const dkVol = `${prefix}-dk-vol`
    const dkNet = `${prefix}-dk-net`
    dockerCreatedVolumes.add(dkVol)
    dockerCreatedNetworks.add(dkNet)
    await docker.createVolume(['volume', 'create', dkVol])
    await docker.createNetwork(['network', 'create', dkNet])

    const dkBind = join(tmpDir, 'dk-bind')
    const dkDl = join(tmpDir, 'dk-dl')
    mkdirSync(dkBind, { recursive: true })
    mkdirSync(dkDl, { recursive: true })
    writeFileSync(join(dkBind, 'hello.txt'), 'docker-bind-ok\n', 'utf8')
    const dkUp = join(tmpDir, 'dk-up.txt')
    writeFileSync(dkUp, 'docker-copy-ok\n', 'utf8')

    const dkName = `${prefix}-dk-app`
    const rawId = await docker.run([
      'run',
      '--detach',
      '--name',
      dkName,
      '--network',
      dkNet,
      '--volume',
      `${dkVol}:/data`,
      '--volume',
      `${dkBind}:/hostbind:ro`,
      baseImg,
      'sh',
      '-c',
      'echo dk-stdout; sleep 120',
    ])
    const qId = qualify(dockerDistro, rawId)
    try {
      const merged = (await multi.listContainers()).map((r) => toContainer(r, ['com.docker.compose.project']))
      expect(merged.some((c) => c.engine === dockerDistro && c.name === dkName)).toBe(true)

      await waitUntil(async () => {
        const logs: string[] = []
        await multi.logs(qId, 10, false, (l) => logs.push(l.text)).done
        return logs.some((t) => t.includes('dk-stdout'))
      }, 10_000, 'docker container stdout log')

      const bindList = await multi.listDir(qId, '/hostbind')
      expect(bindList.some((e) => e.name === 'hello.txt')).toBe(true)

      await multi.copyToContainer(qId, dkUp, '/tmp')
      await multi.copyFromContainer(qId, '/tmp/dk-up.txt', dkDl)
      expect(readFileSync(join(dkDl, 'dk-up.txt'), 'utf8')).toBe('docker-copy-ok\n')

      await multi.stop(qId)
      await multi.remove(qId, { force: true, volumes: true })
    } finally {
      await docker.remove(rawId, { force: true, volumes: true }).catch(() => undefined)
    }

    // 배포판 docker compose up / down 확인 (볼륨 보존 down(false) vs 이름 있는 볼륨까지 지우는 down(true))
    const dkComposeDir = join(tmpDir, 'dk-compose')
    mkdirSync(dkComposeDir, { recursive: true })
    const dkComposeFile = join(dkComposeDir, 'compose.yaml')
    const dkProj = `${prefix}-dkcmp`
    const dkCmpVol = `${prefix}-dkcmp-vol`
    dockerCreatedVolumes.add(dkCmpVol)
    writeFileSync(
      dkComposeFile,
      `services:
  worker:
    image: ${baseImg}
    entrypoint: ["sh", "-c", "sleep 60"]
    volumes:
      - data:/data
volumes:
  data:
    name: ${dkCmpVol}
`,
      'utf8',
    )
    try {
      await docker.composeUp(dkProj, dkComposeFile, [], false, () => undefined).done
      const list = (await docker.listContainers()).map((r) => toContainer(r, ['com.docker.compose.project']))
      expect(list.some((c) => c.group === dkProj && c.running)).toBe(true)

      await docker.composeDown(dkProj, false)
      const volsAfterKeep = (await docker.listVolumes()).map((r) => str(r.Name))
      expect(volsAfterKeep).toContain(dkCmpVol)

      await docker.composeUp(dkProj, dkComposeFile, [], false, () => undefined).done
      await docker.composeDown(dkProj, true)
      const volsAfterPurge = (await docker.listVolumes()).map((r) => str(r.Name))
      expect(volsAfterPurge).not.toContain(dkCmpVol)
    } finally {
      await docker.composeDown(dkProj, true).catch(() => undefined)
    }

    await docker.removeVolume(dkVol)
    await docker.removeNetwork(dkNet)
  }, 240_000)
})
