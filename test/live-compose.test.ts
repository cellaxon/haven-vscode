// 실제 wslc로 Compose를 올리고 내린다(상태를 바꾸므로 HAVEN_LIVE_COMPOSE=1일 때만).
// 이미 받아 둔 이미지(HAVEN_LIVE_IMAGE, 기본 postgres:16-alpine)를 써서 받기 없이, 쓰고 버리는 프로젝트를 만든 뒤 모두 지운다.
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkWait, downContainer, downSteps, imageKey, LABEL_PROJECT, loadCompose, upSteps, type Existing } from '../src/extension/compose'
import { Wslc } from '../src/extension/wslc/backend'
import { parseLabels, toContainer } from '../src/extension/wslc/parse'
import { locateWslc, Runner } from '../src/extension/wslc/runner'

const live = process.env.HAVEN_LIVE_COMPOSE === '1'
const image = process.env.HAVEN_LIVE_IMAGE ?? 'postgres:16-alpine'
const str = (v: unknown) => (typeof v === 'string' ? v : '')

describe.skipIf(!live)('live compose (creates and removes a throwaway project)', () => {
  const wslc = new Wslc(new Runner(locateWslc(undefined)))
  const project = `haven-smoke-${process.pid}`

  async function existing(): Promise<Existing> {
    const [containers, images, volumes, networks] = await Promise.all([wslc.listContainers(), wslc.listImages(), wslc.listVolumes(), wslc.listNetworks()])
    const e: Existing = {
      networks: new Set(networks.map((n) => str(n.Name))),
      volumes: new Set(volumes.map((v) => str(v.Name))),
      images: new Set(images.map((i) => imageKey(`${str(i.Repository)}:${str(i.Tag)}`))),
      containers: new Map(),
    }
    for (const row of containers) {
      const c = toContainer(row, [])
      const l = parseLabels(str(row.Labels))
      e.containers.set(c.name, { running: c.running, networks: c.networks, ...(l[LABEL_PROJECT] ? { project: l[LABEL_PROJECT] } : {}), ...(l['com.docker.compose.service'] ? { service: l['com.docker.compose.service'] } : {}) })
    }
    return e
  }

  it('brings a project up with a health wait and down again', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'haven-compose-live-'))
    const file = join(dir, 'compose.yaml')
    writeFileSync(
      file,
      `name: ${project}
services:
  base:
    image: ${image}
    entrypoint: ["sleep", "120"]
    healthcheck:
      test: ["CMD-SHELL", "true"]
      interval: 1s
      retries: 3
  app:
    image: ${image}
    entrypoint: ["sleep", "120"]
    depends_on:
      base:
        condition: service_healthy
`,
    )
    const plan = loadCompose(file, {})
    expect(plan.warnings).toEqual([])
    const steps = upSteps(plan, await existing())
    expect(steps.map((s) => s.kind)).toEqual(['createNetwork', 'run', 'waitHealthy', 'run'])
    try {
      for (const step of steps) {
        if (step.kind === 'waitHealthy') {
          const started = Date.now()
          for (;;) {
            const list = (await wslc.listContainers()).map((r) => toContainer(r, []))
            const check = checkWait(list, step.args[0] ?? '', 'healthy', Date.now() - started)
            if (check.status === 'ready') break
            expect(check.status).toBe('notYet')
            await new Promise((r) => setTimeout(r, 1000))
          }
        } else {
          await wslc.composeStep(step.args)
        }
      }
      const rows = (await wslc.listContainers()).filter((r) => parseLabels(str(r.Labels))[LABEL_PROJECT] === project)
      const mine = rows.map((r) => toContainer(r, [LABEL_PROJECT]))
      expect(mine.map((c) => c.name).sort()).toEqual([`${project}-app-1`, `${project}-base-1`])
      expect(mine.every((c) => c.running && c.group === project)).toBe(true)
      // 다시 올리면 모두 건너뛴다(이미 실행 중).
      expect(upSteps(plan, await existing()).filter((s) => s.kind !== 'skip' && s.kind !== 'waitHealthy')).toEqual([])
    } finally {
      const rows = (await wslc.listContainers()).filter((r) => parseLabels(str(r.Labels))[LABEL_PROJECT] === project)
      const nets = (await wslc.listNetworks()).filter((n) => parseLabels(str(n.Labels))[LABEL_PROJECT] === project).map((n) => str(n.Name))
      const down = downSteps(
        rows.map((r) => downContainer(toContainer(r, []), parseLabels(str(r.Labels)))),
        nets,
        true,
      )
      expect(down.map((s) => s.args[0])[0]).toBe('stop')
      for (const step of down) await wslc.composeStep(step.args)
    }
    const left = (await wslc.listContainers()).filter((r) => parseLabels(str(r.Labels))[LABEL_PROJECT] === project)
    expect(left).toEqual([])
    expect((await wslc.listNetworks()).some((n) => str(n.Name) === `${project}_default`)).toBe(false)
  }, 240_000)
})
