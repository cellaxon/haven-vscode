// compose.rs의 시험을 옮겼다(같은 표본, 같은 기대값).
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  allowedStep,
  checkWait,
  downConfirmText,
  downContainer,
  downSteps,
  exitCode,
  imageKey,
  interpolate,
  labelValue,
  loadCompose,
  parseCompose,
  parseDotenv,
  parseDurationSecs,
  restartSteps,
  upSteps,
  waitTimeoutSecs,
  LABEL_CONFIG_FILES,
  LABEL_DEPENDS_ON,
  LABEL_PROJECT,
  LABEL_SERVICE,
  type DownContainer,
  type Existing,
  type ExistingContainer,
  type Step,
} from '../src/extension/compose'
import { parseLabels } from '../src/extension/wslc/parse'
import { setLocale } from '../src/shared/i18n'
import type { ContainerSummary } from '../src/shared/model'

const FILE = String.raw`F:\work\shop\compose.yaml`
const DIR = String.raw`F:\work\shop`
const plan = (text: string, profiles: string[] = []) => parseCompose(text, FILE, DIR, { TAG: '16', PASS: 's3cret', FROM_ENV: 'v' }, profiles)
const bad = (text: string) => {
  try {
    parseCompose(text, String.raw`F:\x\c.yml`, String.raw`F:\x`, {})
  } catch (error) {
    return (error as Error).message
  }
  throw new Error('expected an error')
}
const pair = (args: string[], a: string, b: string) => args.some((x, i) => x === a && args[i + 1] === b)
const empty = (): Existing => ({ networks: new Set(), volumes: new Set(), images: new Set(), containers: new Map() })
const kinds = (steps: Step[]) => steps.filter((s) => s.kind !== 'createNetwork').map((s) => `${s.kind} ${s.target}`)

const SAMPLE = `
x-common: &common
  restart: unless-stopped
  labels:
    team: web

services:
  web:
    <<: *common
    image: nginx:\${TAG:-latest}
    ports: ["8080:80", "127.0.0.1:8443:443/tcp"]
    volumes:
      - ./site:/usr/share/nginx/html:ro
      - logs:/var/log/nginx
    depends_on:
      db:
        condition: service_healthy
    networks: [front, back]
    environment:
      MODE: prod
      EMPTY:
  db:
    image: postgres:\${TAG}-alpine
    environment:
      - POSTGRES_PASSWORD=\${PASS}
    volumes:
      - data:/var/lib/postgresql/data
    networks:
      back:
        aliases: [database]
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U postgres"]
      interval: 5s
      retries: 5
    command: postgres -c 'max_connections=50'

volumes:
  data:
  logs:
    name: shop-logs

networks:
  front:
  back:
    internal: true
`

describe('compose parsing', () => {
  it('loads the documented examples without warnings', () => {
    const dir = resolve(import.meta.dirname, 'fixtures', 'compose-examples')
    for (const file of ['postgres.yaml', 'web-db.yaml', 'redis.yaml']) {
      const p = loadCompose(join(dir, file), { POSTGRES_PASSWORD: 'example' })
      expect(p.warnings, file).toEqual([])
      expect(p.services.length, file).toBeGreaterThan(0)
    }
    expect(loadCompose(join(dir, 'web-db.yaml'), { POSTGRES_PASSWORD: 'example' }, ['tools']).services).toHaveLength(3)
  })

  it('passes every restart policy on to wslc 3.1.0 and falls back before it', () => {
    const text = (policy: string) => `services:\n  a:\n    image: x\n    restart: ${policy}\n`
    const run = (policy: string, allRestartPolicies: boolean) => {
      const p = parseCompose(text(policy), FILE, DIR, {}, [], { allRestartPolicies })
      const args = p.services[0]!.runArgs
      const i = args.indexOf('--restart')
      return { value: i < 0 ? undefined : args[i + 1], warnings: p.warnings.length }
    }
    for (const policy of ['always', 'unless-stopped', 'on-failure', 'on-failure:5']) {
      expect(run(policy, true), policy).toEqual({ value: policy, warnings: 0 })
    }
    expect(run('unless-stopped', false)).toEqual({ value: 'always', warnings: 1 })
    expect(run('on-failure:5', false)).toEqual({ value: undefined, warnings: 1 })
    expect(run('on-failure:x', true)).toEqual({ value: undefined, warnings: 1 })
    expect(run('"no"', true)).toEqual({ value: undefined, warnings: 0 })
  })

  it('plans services in dependency order with Compose labels', () => {
    const p = plan(SAMPLE)
    expect(p.project).toBe('shop')
    expect(p.services.map((s) => s.service)).toEqual(['db', 'web'])
    const web = p.services[1]!
    expect(web.container).toBe('shop-web-1')
    expect(web.image).toBe('nginx:16')
    const a = web.runArgs
    expect(pair(a, '--label', 'com.docker.compose.project=shop')).toBe(true)
    expect(pair(a, '--label', 'com.docker.compose.service=web')).toBe(true)
    expect(pair(a, '--label', 'team=web')).toBe(true)
    expect(pair(a, '--restart', 'always')).toBe(true)
    expect(p.warnings.some((w) => w.includes('unless-stopped'))).toBe(true)
    expect(pair(a, '--publish', '127.0.0.1:8443:443/tcp')).toBe(true)
    expect(pair(a, '--volume', String.raw`F:\work\shop\site:/usr/share/nginx/html:ro`)).toBe(true)
    expect(pair(a, '--volume', 'shop-logs:/var/log/nginx')).toBe(true)
    expect(pair(a, '--env', 'MODE=prod')).toBe(true)
    expect(a.some((x) => x.startsWith('EMPTY'))).toBe(false)
    expect(pair(a, '--network', 'shop_front')).toBe(true)
    expect(pair(a, '--network-alias', 'web')).toBe(true)
    expect(web.connectArgs).toEqual([['network', 'connect', '--network-alias', 'web', 'shop_back', 'shop-web-1']])
    expect(a.at(-1)).toBe('nginx:16')
  })

  it('plans db details, networks and volumes', () => {
    const p = plan(SAMPLE)
    const a = p.services[0]!.runArgs
    expect(pair(a, '--env', 'POSTGRES_PASSWORD=s3cret')).toBe(true)
    expect(pair(a, '--volume', 'shop_data:/var/lib/postgresql/data')).toBe(true)
    expect(pair(a, '--network-alias', 'database')).toBe(true)
    expect(pair(a, '--health-cmd', 'pg_isready -U postgres')).toBe(true)
    expect(pair(a, '--health-interval', '5s')).toBe(true)
    expect(a.slice(a.indexOf('postgres:16-alpine'))).toEqual(['postgres:16-alpine', 'postgres', '-c', 'max_connections=50'])
    expect(p.networks.map((n) => n.name)).toEqual(['shop_front', 'shop_back'])
    expect(p.networks[1]?.createArgs).toContain('--internal')
    expect(p.volumes.map((v) => v.name)).toEqual(['shop_data', 'shop-logs'])
    expect(pair(p.volumes[0]!.createArgs, '--label', 'com.docker.compose.project=shop')).toBe(true)
  })

  it('adds the default network and warns about unsupported keys', () => {
    const p = plan('name: My App\nservices:\n  a:\n    image: busybox\n    privileged: true\n    build: .\n  b:\n    image: busybox\n    profiles: [debug]\n')
    expect(p.project).toBe('myapp')
    expect(p.networks[0]?.name).toBe('myapp_default')
    expect(p.services).toHaveLength(1)
    expect(p.warnings.some((w) => w.includes('privileged'))).toBe(true)
    expect(p.warnings.some((w) => w.includes('build'))).toBe(false)
  })

  it('explains errors', () => {
    expect(bad('services:\n  a:\n    command: x\n')).toContain('image')
    expect(bad('services:\n  a:\n    build: https://github.com/x/y.git\n')).toContain('build')
    expect(bad('services:\n  a:\n    image: x\n    depends_on: [b]\n')).toContain('b')
    expect(bad('services:\n  a:\n    image: x\n    depends_on: [b]\n  b:\n    image: x\n    depends_on: [a]\n')).toContain('depends_on')
    expect(bad('services:\n  a:\n    image: x\n    volumes: [nope:/d]\n')).toContain('nope')
    expect(bad('services: [')).toContain('YAML')
    expect(bad('services:\n  a:\n    image: ${REQ:?set it}\n')).toContain('REQ')
    expect(bad('services:\n  a:\n    image: "--privileged"\n')).toContain('-')
    bad('services:\n  a:\n    build:\n      dockerfile_inline: FROM x\n')
    bad('services:\n  a:\n    build: /srv/app\n')
  })

  it('interpolates like Compose', () => {
    const v = { A: '1', E: '' }
    const m: string[] = []
    expect(interpolate('x$A-${A}', v, m)).toBe('x1-1')
    expect(interpolate('${E:-d}|${E-d}|${N-d}', v, m)).toBe('d||d')
    expect(interpolate('${A:+set}|${N:+set}', v, m)).toBe('set|')
    expect(interpolate('$$HOME ${N}', v, m)).toBe('$HOME ')
    expect(m).toEqual(['N'])
    expect(interpolate('${A:-${B}}x', { B: 'b' }, [])).toBe('bx')
  })

  it('reads .env, durations and image keys', () => {
    const env = parseDotenv('# c\nA=1\nexport B="two words"\nC=\'x\' \nD=v # note\n')
    expect(env).toEqual({ A: '1', B: 'two words', C: 'x', D: 'v' })
    expect(parseDurationSecs('1m30s')).toBe(90)
    expect(parseDurationSecs('500ms')).toBe(1)
    expect(parseDurationSecs('10')).toBe(10)
    expect(parseDurationSecs('abc')).toBeUndefined()
    expect(imageKey('nginx')).toBe('nginx:latest')
    expect(imageKey('nginx:1.27')).toBe('nginx:1.27')
    expect(imageKey('localhost:5000/app')).toBe('localhost:5000/app:latest')
    expect(imageKey('app@sha256:abc')).toBe('app@sha256:abc')
    expect(imageKey('docker.io/library/nginx')).toBe('nginx:latest')
    expect(imageKey('docker.io/me/app:2')).toBe('me/app:2')
  })

  it('applies the review fixes for translation', () => {
    const p = plan(
      'services:\n  a:\n    image: busybox\n    entrypoint: ""\n    environment: [FROM_ENV, NOT_SET]\n    healthcheck:\n      test: ["CMD", "sh", "-c", "curl -f http://x || exit 1"]\n    read_only: true\n    volumes: [/var/run/docker.sock:/var/run/docker.sock]\n    depends_on: [b, c]\n  b:\n    image: busybox\n  c:\n    image: busybox\n',
    )
    const a = p.services.find((s) => s.service === 'a')!.runArgs
    expect(pair(a, '--entrypoint', '')).toBe(true)
    expect(pair(a, '--env', 'FROM_ENV=v')).toBe(true)
    expect(a.some((x) => x.startsWith('NOT_SET'))).toBe(false)
    expect(pair(a, '--health-cmd', "sh -c 'curl -f http://x || exit 1'")).toBe(true)
    expect(pair(a, '--volume', '/var/run/docker.sock:/var/run/docker.sock')).toBe(true)
    expect(pair(a, '--label', 'com.docker.compose.depends_on=["b","c"]')).toBe(true)
    expect(p.warnings.some((w) => w.includes('read_only'))).toBe(true)
    expect(p.warnings.some((w) => w.includes('docker.sock'))).toBe(true)
    // 라벨로 남긴 의존 목록을 다시 읽는다(목록 출력은 라벨을 쉼표로 잇는다).
    const labels = parseLabels(`${LABEL_SERVICE}=a,${LABEL_DEPENDS_ON}=["b","c"],${LABEL_PROJECT}=shop`)
    expect(downContainer({ name: 'shop-a-1', running: false } as ContainerSummary, labels).dependsOn).toEqual(['b', 'c'])
    // 쉼표가 든 경로는 감싸 두었다가 되돌린다.
    const withComma = parseCompose('services:\n  a:\n    image: x\n', String.raw`F:\a,b\compose.yaml`, String.raw`F:\a,b`, {})
    const label = withComma.services[0]!.runArgs.find((x) => x.startsWith(`${LABEL_CONFIG_FILES}=`))!
    const parsed = parseLabels(`${label},x=y`)
    expect(labelValue(parsed[LABEL_CONFIG_FILES] ?? '')).toBe(String.raw`F:\a,b\compose.yaml`)
  })

  it('handles build sections', () => {
    const p = plan(
      'name: shop\nservices:\n  web:\n    build: ./web\n  api:\n    image: shop/api:2\n    build:\n      context: api\n      dockerfile: docker/Dockerfile.prod\n      target: prod\n      args:\n        VERSION: "2"\n        PASS:\n        MISSING:\n      ssh: [default]\n',
    )
    const web = p.services.find((s) => s.service === 'web')!
    expect(web.image).toBe('shop-web')
    expect(web.build).toMatchObject({ context: String.raw`F:\work\shop\web`, tag: 'shop-web' })
    const api = p.services.find((s) => s.service === 'api')!
    expect(api.build).toMatchObject({ tag: 'shop/api:2', dockerfile: String.raw`F:\work\shop\api\docker\Dockerfile.prod`, target: 'prod', buildArgs: 'VERSION=2\nPASS=s3cret' })
    expect(p.warnings.some((w) => w.includes('ssh'))).toBe(true)
    const outside = plan('services:\n  a:\n    build:\n      context: ../other\n      dockerfile: ../../secret/Dockerfile\n')
    expect(outside.services[0]!.notes.some((n) => n.includes('Compose'))).toBe(true)
    expect(outside.services[0]!.notes.some((n) => n.includes('Dockerfile'))).toBe(true)
  })

  it('lists profiles and turns them on, pulling in required dependencies', () => {
    const text = 'services:\n  web:\n    image: x\n  debug:\n    image: x\n    profiles: [tools]\n  admin:\n    image: x\n    profiles: [tools, ops]\n'
    const off = plan(text)
    expect(off.services.map((s) => s.service)).toEqual(['web'])
    expect(off.profiles).toEqual({ tools: ['debug', 'admin'], ops: ['admin'] })
    const on = plan(text, ['ops', 'nope'])
    expect(on.services.map((s) => s.service)).toEqual(['admin', 'web'])
    expect(on.activeProfiles).toEqual(['ops'])
    expect(on.services.find((s) => s.service === 'admin')?.profiles).toEqual(['tools', 'ops'])
    const pulled = plan('services:\n  web:\n    image: x\n    depends_on: [debug]\n  debug:\n    image: x\n    profiles: [tools]\n')
    expect(pulled.services.map((s) => s.service)).toEqual(['debug', 'web'])
    expect(pulled.warnings.some((w) => w.includes('tools'))).toBe(true)
    expect(pulled.activeProfiles).toEqual([])
    const optional = plan('services:\n  web:\n    image: x\n    depends_on:\n      debug:\n        condition: service_healthy\n        required: false\n      gone:\n        required: false\n  debug:\n    image: x\n    profiles: [tools]\n')
    expect(optional.services).toHaveLength(1)
    expect(optional.services[0]).toMatchObject({ dependsOn: [], waits: [] })
  })

  it('warns about unknown conditions and missing healthchecks', () => {
    const p = plan('services:\n  web:\n    image: x\n    depends_on:\n      db:\n        condition: service_healty\n  db:\n    image: x\n')
    expect(p.warnings.some((w) => w.includes('service_healty'))).toBe(true)
    expect(p.services.find((s) => s.service === 'web')).toMatchObject({ dependsOn: ['db'], waits: [] })
    const noHc = plan('services:\n  web:\n    image: x\n    depends_on:\n      db:\n        condition: service_healthy\n  db:\n    image: x\n')
    expect(noHc.warnings.some((w) => w.includes('healthcheck'))).toBe(true)
  })

  it('turns profiles on from COMPOSE_PROFILES in .env', () => {
    const dir = mkdtempSync(join(tmpdir(), 'haven-compose-'))
    writeFileSync(join(dir, 'compose.yaml'), 'services:\n  web:\n    image: x\n  debug:\n    image: x\n    profiles: [tools]\n')
    writeFileSync(join(dir, '.env'), 'COMPOSE_PROFILES=tools\n')
    const p = loadCompose(join(dir, 'compose.yaml'), {})
    expect(p.activeProfiles).toEqual(['tools'])
    expect(p.services).toHaveLength(2)
  })
})

describe('compose steps', () => {
  const mine = (service: string, running: boolean, networks: string[]): ExistingContainer => ({ running, project: 'shop', service, networks })

  it('reuses what exists', () => {
    const p = plan(SAMPLE)
    const existing = empty()
    existing.networks.add('shop_front')
    existing.volumes.add('shop_data')
    existing.containers.set('shop-db-1', mine('db', true, ['shop_back']))
    let steps = upSteps(p, existing)
    expect(steps.map((s) => `${s.kind} ${s.target}`)).toEqual(['createNetwork shop_back', 'createVolume shop-logs', 'skip db', 'waitHealthy db', 'run web', 'connect web'])
    expect(steps.every((s) => s.args.length === 0 || s.kind === 'waitHealthy' || s.kind === 'waitCompleted' || allowedStep(s.args))).toBe(true)
    existing.containers.set('shop-web-1', mine('web', false, ['shop_front']))
    steps = upSteps(p, existing)
    expect(steps.slice(-2).reverse().map((s) => s.args.join(' '))).toEqual(['network connect --network-alias web shop_back shop-web-1', 'start shop-web-1'])
    existing.containers.set('shop-web-1', mine('web', true, ['shop_front', 'shop_back']))
    expect(upSteps(p, existing).at(-1)?.kind).toBe('skip')
    existing.containers.set('shop-db-1', { ...mine('db', true, []), project: 'elsewhere' })
    expect(() => upSteps(p, existing)).toThrow(/shop-db-1/)
  })

  it('requires external resources', () => {
    const p = parseCompose('services:\n  a:\n    image: x\n    networks: [ext]\nnetworks:\n  ext:\n    external: true\n', String.raw`F:\p\c.yml`, String.raw`F:\p`, {})
    expect(() => upSteps(p, empty())).toThrow()
    const e = empty()
    e.networks.add('ext')
    expect(() => upSteps(p, e)).not.toThrow()
  })

  it('builds first and only when needed', () => {
    const p = plan('name: shop\nservices:\n  web:\n    build: .\n  worker:\n    image: shop-web\n    build: .\n  db:\n    image: postgres\n')
    let steps = upSteps(p, empty())
    expect(kinds(steps)[0]).toBe('build web')
    expect(steps.filter((s) => s.kind === 'build')).toHaveLength(1)
    expect(steps[0]?.args[0]).toBe('build')
    const e = empty()
    e.networks.add('shop_default')
    e.images.add(imageKey('shop-web'))
    e.containers.set('shop-web-1', mine('web', true, ['shop_default']))
    steps = upSteps(p, e)
    expect(steps.some((s) => s.kind === 'build')).toBe(false)
    expect(kinds(steps)).toContain('skip web')
    const k = kinds(upSteps(p, e, true))
    expect(k[0]).toBe('build web')
    expect(k.indexOf('stop web')).toBeLessThan(k.indexOf('remove web'))
    expect(k.indexOf('remove web')).toBeLessThan(k.indexOf('run web'))
    expect(k).not.toContain('remove db')
  })

  it('follows pull_policy and rebuilds stopped containers without stopping', () => {
    const p = plan('name: shop\nservices:\n  web:\n    build: .\n    pull_policy: build\n  db:\n    image: postgres\n    pull_policy: if_not_present\n')
    const web = p.services.find((s) => s.service === 'web')!
    expect(web.alwaysBuild).toBe(true)
    expect(web.runArgs).not.toContain('--pull')
    const db = p.services.find((s) => s.service === 'db')!
    expect(db.runArgs[db.runArgs.indexOf('--pull') + 1]).toBe('missing')
    const e = empty()
    e.images.add(imageKey('shop-web'))
    expect(upSteps(p, e)[0]?.kind).toBe('build')
    const single = plan('name: shop\nservices:\n  web:\n    build: .\n')
    const stopped = empty()
    stopped.containers.set('shop-web-1', mine('web', false, []))
    const steps = upSteps(single, stopped, true)
    expect(steps.some((s) => s.kind === 'stop')).toBe(false)
    expect(steps.some((s) => s.kind === 'remove')).toBe(true)
    stopped.containers.set('shop-web-1', { ...mine('web', false, []), project: 'other' })
    expect(() => upSteps(single, stopped, true)).toThrow()
  })

  it('adds wait steps for health and completion conditions', () => {
    const p = plan(
      'name: shop\nservices:\n  web:\n    image: x\n    depends_on:\n      db:\n        condition: service_healthy\n      init:\n        condition: service_completed_successfully\n      cache:\n        condition: service_started\n  api:\n    image: x\n    depends_on:\n      db:\n        condition: service_healthy\n  db:\n    image: postgres\n    healthcheck:\n      test: ["CMD", "pg_isready"]\n  init:\n    image: x\n  cache:\n    image: redis\n',
    )
    expect(p.services.find((s) => s.service === 'web')?.waits).toEqual([
      ['db', 'healthy'],
      ['init', 'completed'],
    ])
    const steps = upSteps(p, empty())
    const k = kinds(steps)
    const waitDb = k.indexOf('waitHealthy db')
    expect(k.filter((x) => x === 'waitHealthy db')).toHaveLength(1)
    expect(k.indexOf('run db')).toBeLessThan(waitDb)
    expect(waitDb).toBeLessThan(Math.min(k.indexOf('run web'), k.indexOf('run api')))
    expect(k).toContain('waitCompleted init')
    expect(steps.find((s) => s.kind === 'waitHealthy')?.args[0]).toBe('shop-db-1')
  })

  it('brings projects down dependents first and restarts dependencies first', () => {
    const c = (name: string, service: string, running: boolean, dependsOn: string[]): DownContainer => ({ name, service, running, dependsOn })
    const steps = downSteps([c('p-db-1', 'db', true, []), c('p-web-1', 'web', false, ['db'])], ['p_default'], false)
    expect(steps.map((s) => s.args.join(' '))).toEqual(['remove p-web-1', 'stop p-db-1', 'remove p-db-1', 'network remove p_default'])
    expect(steps.every((s) => allowedStep(s.args))).toBe(true)
    expect(downSteps([c('x', '', false, [])], [], true)[0]?.args).toEqual(['remove', '--volumes', 'x'])
    expect(allowedStep(['exec', 'x'])).toBe(false)
    expect(allowedStep(['volume', 'remove'])).toBe(false)
    const restart = restartSteps([c('p-web-1', 'web', true, ['db']), c('p-db-1', 'db', true, [])])
    expect(restart.map((s) => s.args.join(' '))).toEqual(['restart p-db-1', 'restart p-web-1'])
  })

  it('says Docker Compose applies the keys the preview leaves out', () => {
    const p = plan('secrets:\n  s:\n    file: ./s\nconfigs: {}\nservices:\n  a:\n    image: x\n    read_only: true\n    pull_policy: daily\n    restart: unless-stopped\n    security_opt: [no-new-privileges:true]\n    build:\n      context: .\n      cache_from: [y]\n')
    for (const key of ['secrets', 'configs', 'read_only', 'daily', 'cache_from', 'security_opt']) {
      expect(p.warnings.filter((w) => w.includes(key) && w.includes('is ignored')), key).toHaveLength(1)
      expect(p.docker.warnings.filter((w) => w.includes(key) && w.includes('Docker Compose applies it')), key).toHaveLength(1)
    }
    expect(p.docker.warnings.some((w) => w.includes('ignored'))).toBe(false)
    // wslc 버전 때문에 바꿔 쓰는 재시작 정책은 Docker Compose에는 해당하지 않는다.
    expect(p.warnings.some((w) => w.includes('unless-stopped'))).toBe(true)
    expect(p.docker.warnings.some((w) => w.includes('unless-stopped'))).toBe(false)
    expect(p.docker.widening).toEqual([])
  })

  it('names the settings that widen privileges or access under Docker Engine', () => {
    const p = plan(
      'include:\n  - extra.yaml\n  - path: [b.yaml, c.yaml]\nvolumes:\n  root:\n    driver_opts: { type: none, o: bind, device: /srv }\nservices:\n  a:\n    image: x\n    privileged: true\n    cap_add: [SYS_ADMIN, NET_ADMIN]\n    devices: ["/dev/kvm:/dev/kvm"]\n    pid: host\n    ipc: host\n    network_mode: host\n    security_opt: [seccomp:unconfined]\n    extends: { file: base.yaml, service: base }\n    volumes: [/etc:/host, "~/keys:/keys", ./data:/data]\n    deploy:\n      resources:\n        reservations:\n          devices: [{ capabilities: [gpu] }]\n    build:\n      context: .\n      network: host\n  b:\n    image: x\n    network_mode: service:a\n    privileged: false\n    ipc: private\n    cap_add: []\n',
    )
    const text = p.docker.widening.join('\n')
    expect(text).toContain('include: extra.yaml, b.yaml, c.yaml')
    expect(text).toContain('Volume root: driver_opts.device: /srv')
    for (const s of ['privileged: true', 'cap_add: SYS_ADMIN, NET_ADMIN', 'devices: /dev/kvm:/dev/kvm', 'pid: host', 'ipc: host', 'network_mode: host', 'security_opt: seccomp:unconfined', 'extends', 'deploy.resources.reservations.devices', 'build.network: host', "opens the distribution's /etc to the container", "opens the distribution's ~/keys to the container"]) {
      expect(p.docker.widening, s).toContain(`Service a: ${s}`)
    }
    expect(p.docker.widening.filter((w) => w.startsWith('Service b:'))).toEqual(['Service b: network_mode: service:a'])
    // 넓히는 설정은 위에 따로 보이므로 보통 알림에는 겹쳐 적지 않는다.
    expect(p.docker.warnings.some((w) => w.includes("Service a: 'privileged'"))).toBe(false)
    // 배포판의 경로는 Windows 폴더로 바꾸지 않고 적힌 그대로 보인다.
    expect(p.services.find((s) => s.service === 'a')?.dockerBinds).toEqual(['/etc', '~/keys', String.raw`F:\work\shop\data`])
  })

  it('writes the Docker Compose notices in Korean too', () => {
    try {
      setLocale('ko')
      const p = plan('include: x.yaml\nservices:\n  a:\n    image: x\n    read_only: true\n    privileged: true\n')
      expect(p.warnings.some((w) => w.includes("'read_only'는 지원하지 않아 무시합니다"))).toBe(true)
      expect(p.docker.warnings).toEqual(["서비스 a의 'read_only'는 이 미리 보기에는 나오지 않지만 Docker Compose가 적용합니다."])
      expect(p.docker.widening).toEqual(['include: x.yaml (이 파일의 서비스와 폴더는 이 미리 보기에 나오지 않지만 Docker Compose가 적용합니다)', '서비스 a: privileged: true'])
    } finally {
      setLocale('en')
    }
  })

  it('warns that .env profiles stay on under Docker Compose when all are turned off', () => {
    const dir = mkdtempSync(join(tmpdir(), 'haven-compose-'))
    writeFileSync(join(dir, '.env'), 'COMPOSE_PROFILES=tools\n')
    writeFileSync(join(dir, 'compose.yaml'), 'services:\n  a:\n    image: x\n  t:\n    image: x\n    profiles: [tools]\n  o:\n    image: x\n    profiles: [ops]\n')
    const widening = (profiles?: string[]) => loadCompose(join(dir, 'compose.yaml'), {}, profiles).docker.widening
    expect(widening()).toEqual([])
    expect(widening(['ops'])).toEqual([])
    expect(widening([])).toHaveLength(1)
    expect(widening([])[0]).toContain('tools')
  })

  it('computes wait timeouts, exit codes and wait checks', () => {
    expect(waitTimeoutSecs([])).toBe(300)
    expect(waitTimeoutSecs(['--health-interval', '1m', '--health-timeout', '10s', '--health-retries', '5', '--health-start-period', '2m'])).toBe(120 + 70 * 6 + 30)
    expect(exitCode('Exited (0) 2 seconds ago')).toBe(0)
    expect(exitCode('Exited (137) About a minute ago')).toBe(137)
    expect(exitCode('Up 3 minutes')).toBeUndefined()
    const c = (over: Partial<ContainerSummary>) => ({ name: 'db', state: 'running', status: 'Up', running: true, ...over }) as ContainerSummary
    expect(checkWait([c({ health: 'healthy' })], 'db', 'healthy', 0)).toEqual({ status: 'ready' })
    expect(checkWait([c({ health: 'starting' })], 'db', 'healthy', 0).status).toBe('notYet')
    expect(checkWait([c({})], 'db', 'healthy', 20_000).status).toBe('failed')
    expect(checkWait([c({ running: false, state: 'exited', status: 'Exited (0) now' })], 'db', 'completed', 0)).toEqual({ status: 'ready' })
    expect(checkWait([c({ running: false, state: 'exited', status: 'Exited (2) now' })], 'db', 'completed', 0).status).toBe('failed')
    expect(checkWait([], 'db', 'completed', 0).status).toBe('failed')
  })

  it('distinguishes wslc anonymous-only vs Docker named volume warnings in downConfirmText', () => {
    try {
      setLocale('en')
      const wslcEn = downConfirmText('shop', ['shop_web', 'shop_db'], false)
      expect(wslcEn.message).toBe('Bring down Compose project shop?')
      expect(wslcEn.keep).toBe('Bring down')
      expect(wslcEn.withVolumes).toBe('Bring down and remove anonymous volumes')
      expect(wslcEn.detail).toContain('Stops and removes 2 containers')
      expect(wslcEn.detail).toContain('only deletes the anonymous volumes')
      expect(wslcEn.detail).toContain('shop_web, shop_db')

      const dockerEn = downConfirmText('shop', ['shop_web'], true)
      expect(dockerEn.withVolumes).toBe('Bring down and remove volumes (including named volumes)')
      expect(dockerEn.detail).toContain('Stops and removes 1 containers')
      expect(dockerEn.detail).toContain('named volumes declared in the Compose file')
      expect(dockerEn.detail).toContain('(their data is deleted)')

      setLocale('ko')
      const wslcKo = downConfirmText('shop', ['shop_web'], false)
      expect(wslcKo.message).toBe('Compose 프로젝트 shop을(를) 내릴까요?')
      expect(wslcKo.keep).toBe('내리기')
      expect(wslcKo.withVolumes).toBe('내리고 익명 볼륨도 지우기')
      expect(wslcKo.detail).toContain('컨테이너 1개를 멈추고 지운 뒤')
      expect(wslcKo.detail).toContain('익명 볼륨만 지웁니다')

      const dockerKo = downConfirmText('shop', ['shop_web', 'shop_db'], true)
      expect(dockerKo.withVolumes).toBe('내리고 볼륨도 지우기(이름 있는 볼륨 포함)')
      expect(dockerKo.detail).toContain('이름 있는 볼륨과 익명 볼륨을 지웁니다(데이터가 지워집니다)')
      expect(dockerKo.detail).toContain('shop_web, shop_db')
    } finally {
      setLocale('en')
    }
  })
})
