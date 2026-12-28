// Compose 파일(docker-compose.yml)을 읽어 wslc 명령 계획으로 바꾼다(wslc-core compose.rs 이식).
//
// wslc에는 Compose가 없으므로 확장이 파일을 해석해 `network create`, `volume create`, `run`으로 푼다.
// 컨테이너에는 Docker Compose와 같은 라벨(`com.docker.compose.project` 등)을 붙여, 목록에서 프로젝트별로
// 묶이고 나중에 프로젝트 단위로 내릴 수 있게 한다.
//
// 확인한 wslc 동작(3.0.5): `--network-alias`로 같은 네트워크 안에서 서비스 이름으로 찾을 수 있고,
// `--env-file`과 Windows 경로 바인드(`-v F:\dir:/data`)를 받는다.
// 지원하지 않는 키는 무시하지 않고 경고로 알린다(무엇이 빠졌는지 사용자가 알도록).
// VS Code API에 의존하지 않는다.

import { existsSync, readFileSync } from 'node:fs'
import { win32 } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { ALL_RESTART_POLICIES_SINCE } from '../shared/capabilities'
import { fill, tr } from '../shared/i18n'
import type { ContainerSummary } from '../shared/model'
import { buildArgs, splitCommand, type BuildForm } from './wslc/forms'

export const LABEL_PROJECT = 'com.docker.compose.project'
export const LABEL_SERVICE = 'com.docker.compose.service'
export const LABEL_WORKING_DIR = 'com.docker.compose.project.working_dir'
export const LABEL_CONFIG_FILES = 'com.docker.compose.project.config_files'
export const LABEL_NETWORK = 'com.docker.compose.network'
export const LABEL_VOLUME = 'com.docker.compose.volume'
/** 이 서비스가 기대는 서비스들(JSON 배열). 내릴 때 기대는 쪽을 먼저 멈추는 데 쓴다. */
export const LABEL_DEPENDS_ON = 'com.docker.compose.depends_on'

export type Wait = 'healthy' | 'completed'

export interface NetworkPlan {
  name: string
  external: boolean
  createArgs: string[]
}

export interface VolumePlan {
  name: string
  external: boolean
  createArgs: string[]
}

export interface ServicePlan {
  service: string
  container: string
  image: string
  /** `run --detach …` 인자 전체 */
  runArgs: string[]
  /** 첫 네트워크 밖에 더 붙일 것: `network connect …` 인자 */
  connectArgs: string[][]
  dependsOn: string[]
  /** 시작하기 전에 기다릴 서비스와 조건 */
  waits: [string, Wait][]
  hasHealthcheck: boolean
  profiles: string[]
  ports: string[]
  networks: string[]
  /** Windows 쪽 바인드 원본(남이 준 파일이면 어떤 폴더가 열리는지 보여 준다) */
  binds: string[]
  /** Docker Engine에서 올릴 때의 바인드 원본. `/…`와 `~…`는 배포판의 경로라 적힌 그대로 둔다. */
  dockerBinds: string[]
  notes: string[]
  build?: BuildForm & { pull?: boolean }
  alwaysBuild: boolean
}

export interface ComposePlan {
  project: string
  file: string
  networks: NetworkPlan[]
  volumes: VolumePlan[]
  /** 시작 순서(`depends_on`을 따른 것) */
  services: ServicePlan[]
  /** wslc로 올릴 때 알릴 것(이 확장이 직접 실행하므로 모르는 키는 빠진다) */
  warnings: string[]
  /** Docker Engine으로 올릴 때 알릴 것(`docker compose`가 파일을 직접 읽으므로 모르는 키도 적용된다) */
  docker: DockerNotices
  /** 파일에 있는 프로필 → 그 프로필의 서비스들 */
  profiles: Record<string, string[]>
  activeProfiles: string[]
}

export interface DockerNotices {
  warnings: string[]
  /** 컨테이너의 권한이나 접근 범위를 넓히는 설정(`서비스 web: privileged: true`) */
  widening: string[]
}

export class ComposeError extends Error {}

export interface DownConfirmText {
  message: string
  detail: string
  keep: string
  withVolumes: string
}

/** Compose 프로젝트 내리기 확인 모달 문구를 만든다. Docker 엔진은 `--volumes`가 이름 있는 볼륨까지 지우므로 별도로 경고한다. */
export function downConfirmText(project: string, targetNames: readonly string[], dockerEngine: boolean): DownConfirmText {
  const keep = tr('내리기', 'Bring down')
  // Docker 엔진의 `docker compose down --volumes`는 Compose 파일에 적은 이름 있는 볼륨까지 지운다
  // (wslc는 앱이 단계를 실행하며 `remove --volumes`로 익명 볼륨만 지운다).
  const withVolumes = dockerEngine
    ? tr('내리고 볼륨도 지우기(이름 있는 볼륨 포함)', 'Bring down and remove volumes (including named volumes)')
    : tr('내리고 익명 볼륨도 지우기', 'Bring down and remove anonymous volumes')
  const volumeNote = dockerEngine
    ? tr(
        '볼륨도 지우기를 고르면 Compose 파일에 적은 이름 있는 볼륨과 익명 볼륨을 지웁니다(데이터가 지워집니다).',
        'Removing volumes also deletes the named volumes declared in the Compose file, along with anonymous ones (their data is deleted).',
      )
    : tr(
        '익명 볼륨도 지우기를 고르면 컨테이너가 만든 익명 볼륨만 지웁니다.',
        'Removing anonymous volumes only deletes the anonymous volumes the containers created.',
      )
  return {
    message: fill(tr('Compose 프로젝트 {p}을(를) 내릴까요?', 'Bring down Compose project {p}?'), { p: project }),
    detail: [
      tr(
        `컨테이너 ${targetNames.length}개를 멈추고 지운 뒤 프로젝트 네트워크를 지웁니다. 내리기만 하면 이름 있는 볼륨(데이터)은 남습니다.`,
        `Stops and removes ${targetNames.length} containers, then removes the project networks. Bringing down alone keeps named volumes (data).`,
      ),
      volumeNote,
      targetNames.join(', '),
    ].join('\n\n'),
    keep,
    withVolumes,
  }
}

type Value = unknown
type Mapping = Record<string, Value>

function isMap(v: Value): v is Mapping {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function asStr(v: Value): string | undefined {
  if (typeof v === 'string') return v
  if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') return String(v)
  return undefined
}

function asBool(v: Value): boolean | undefined {
  return typeof v === 'boolean' ? v : undefined
}

/** 글자 하나 또는 글자 목록. */
function stringList(v: Value): string[] {
  if (Array.isArray(v)) return v.map(asStr).filter((s): s is string => s !== undefined)
  const s = asStr(v)
  return s === undefined ? [] : [s]
}

/** `KEY=VALUE` 목록 또는 `KEY: VALUE` 맵을 `KEY=VALUE` 목록으로. 값이 비어 있으면(`KEY:`) `KEY`만. */
function keyValues(v: Value): string[] {
  if (isMap(v)) return Object.entries(v).map(([k, val]) => (val === null || val === undefined ? k : `${k}=${asStr(val) ?? ''}`))
  if (Array.isArray(v)) return v.map(asStr).filter((s): s is string => s !== undefined)
  return []
}

// ── .env와 변수 ───────────────────────────────────────────────────────

export function parseDotenv(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const raw of text.split(/\r?\n/)) {
    let l = raw.trim()
    if (!l || l.startsWith('#')) continue
    if (l.startsWith('export ')) l = l.slice(7)
    const eq = l.indexOf('=')
    if (eq < 0) continue
    let v = l.slice(eq + 1).trim()
    if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) v = v.slice(1, -1)
    else v = (v.split(' #')[0] ?? v).trim()
    out[l.slice(0, eq).trim()] = v
  }
  return out
}

export function readDotenv(path: string): Record<string, string> {
  try {
    return parseDotenv(readFileSync(path, 'utf8'))
  } catch {
    return {}
  }
}

/** `${VAR}`, `${VAR:-기본}`, `${VAR-기본}`, `${VAR:?오류}`, `$VAR`, `$$`(문자 `$`). 값이 없으면 빈 글자, 이름은 `missing`에. */
export function interpolate(text: string, vars: Record<string, string>, missing: string[]): string {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c !== '$') {
      out += c
      continue
    }
    const next = text[i + 1]
    if (next === '$') {
      out += '$'
      i++
    } else if (next === '{') {
      // 기본값 안의 변수(`${A:-${B}}`)도 있으므로 괄호 깊이를 센다.
      let depth = 0
      let inner = ''
      let closed = false
      let j = i + 2
      for (; j < text.length; j++) {
        const ch = text[j]
        if (ch === '{') depth++
        else if (ch === '}' && depth === 0) {
          closed = true
          break
        } else if (ch === '}') depth--
        inner += ch
      }
      if (!closed) throw new ComposeError(tr(`닫히지 않은 변수: \${${inner}`, `Unclosed variable: \${${inner}`))
      out += expand(inner, vars, missing)
      i = j
    } else if (next !== undefined && /[A-Za-z_]/.test(next)) {
      let j = i + 1
      let name = ''
      while (j < text.length && /[A-Za-z0-9_]/.test(text[j] ?? '')) name += text[j++]
      if (name in vars) out += vars[name]
      else missing.push(name)
      i = j - 1
    } else {
      out += '$'
    }
  }
  return out
}

function expand(inner: string, vars: Record<string, string>, missing: string[]): string {
  const ops = [':-', ':?', ':+', '-', '?', '+']
  let found: [number, string] | undefined
  for (const op of ops) {
    const ix = inner.indexOf(op)
    if (ix < 0) continue
    if (!found || ix < found[0] || (ix === found[0] && op.length > found[1].length)) found = [ix, op]
  }
  const name = found ? inner.slice(0, found[0]) : inner
  const op = found?.[1] ?? ''
  const arg = found ? inner.slice(found[0] + op.length) : ''
  const value = Object.hasOwn(vars, name) ? vars[name] : undefined
  const empty = value === undefined || value === ''
  const required = () => new ComposeError(tr(`필요한 변수 ${name}이(가) 없습니다: ${arg}`, `Required variable ${name} is missing: ${arg}`))
  switch (op) {
    case ':-':
      return empty ? interpolate(arg, vars, missing) : (value ?? '')
    case '-':
      return value === undefined ? interpolate(arg, vars, missing) : value
    case ':?':
      if (empty) throw required()
      return value ?? ''
    case '?':
      if (value === undefined) throw required()
      return value
    case ':+':
      return empty ? '' : interpolate(arg, vars, missing)
    case '+':
      return value === undefined ? '' : interpolate(arg, vars, missing)
    default:
      if (value === undefined) {
        missing.push(name)
        return ''
      }
      return value
  }
}

/** 트리 안의 모든 글자 값에 변수 치환을 한다(키는 그대로). */
function interpolateTree(value: Value, vars: Record<string, string>, missing: string[]): Value {
  if (typeof value === 'string') return interpolate(value, vars, missing)
  if (Array.isArray(value)) return value.map((v) => interpolateTree(v, vars, missing))
  if (isMap(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, interpolateTree(v, vars, missing)]))
  return value
}

/** 프로젝트 이름 규칙(Docker Compose와 같음): 소문자·숫자·`-`·`_`, 글자나 숫자로 시작. */
export function normalizeProjectName(raw: string): string {
  return raw
    .toLowerCase()
    .split('')
    .filter((c) => /[a-z0-9_-]/.test(c))
    .join('')
    .replace(/^[-_]+/, '')
}

// ── 경로 ──────────────────────────────────────────────────────────────

/** Compose 파일 폴더 기준으로 호스트 경로를 절대 경로로. `~`는 사용자 폴더. `/…`(Linux 경로)는 그대로. */
function resolveHostPath(dir: string, raw: string, env: NodeJS.ProcessEnv = process.env): string {
  if (raw.startsWith('/')) return raw
  if (raw.startsWith('~')) return win32.resolve(env.USERPROFILE ?? '', raw.slice(1).replace(/^[\\/]+/, ''))
  return win32.resolve(dir, raw)
}

function isDrivePath(s: string): boolean {
  return /^[A-Za-z]:/.test(s)
}

/** 호스트 경로로 보이는가(바인드 마운트). 아니면 이름 있는 볼륨. */
function looksLikeHostPath(src: string): boolean {
  return src.startsWith('.') || src.startsWith('/') || src.startsWith('~') || src.startsWith('\\') || isDrivePath(src)
}

/** 짧은 볼륨 표기(`src:dst[:mode]`)를 나눈다. Windows 드라이브 문자(`C:\…`)의 `:`는 나누지 않는다. */
function splitVolume(spec: string): string[] {
  const head = isDrivePath(spec) ? spec.slice(0, 2) : ''
  const parts = (isDrivePath(spec) ? spec.slice(2) : spec).split(':')
  parts[0] = `${head}${parts[0] ?? ''}`
  return parts
}

/** `child`가 `parent` 폴더 안인가(구성 요소 단위, 대소문자 무시). */
function within(child: string, parent: string): boolean {
  const rel = win32.relative(parent, child)
  return !rel.startsWith('..') && !win32.isAbsolute(rel)
}

function checkNotOption(what: string, value: string): void {
  if (value.startsWith('-')) throw new ComposeError(tr(`${what}이(가) -로 시작할 수 없습니다: ${value}`, `${what} can't start with -: ${value}`))
}

/** 셸 한 낱말로 감싼다(작은따옴표, 안의 작은따옴표는 `'\''`). */
function shellQuote(word: string): string {
  if (word && /^[A-Za-z0-9\-_./:=@%+,]+$/.test(word)) return word
  return `'${word.replace(/'/g, `'\\''`)}'`
}

/** 쉼표가 든 라벨 값은 JSON 따옴표로 감싼다(wslc 목록은 라벨을 쉼표로 잇는다). [labelValue]로 되돌린다. */
function encodeLabelValue(value: string): string {
  return value.includes(',') || value.startsWith('"') ? JSON.stringify(value) : value
}

export function labelValue(raw: string): string {
  if (!raw.startsWith('"')) return raw
  try {
    return JSON.parse(raw) as string
  } catch {
    return raw
  }
}

// ── 해석 ──────────────────────────────────────────────────────────────

interface Ctx {
  project: string
  dir: string
  volumeNames: Map<string, string>
  networkNames: Map<string, string>
  vars: Record<string, string>
  warnings: string[]
  docker: DockerNotices
  available: Set<string>
  allRestartPolicies: boolean
}

/** 쓰는 wslc가 무엇을 받는지. 적지 않으면 가장 낮은 지원 버전(3.0.5)으로 본다. */
export interface ComposeSupport {
  /** `on-failure[:N]`·`unless-stopped`(wslc 3.1.0부터) */
  allRestartPolicies?: boolean
}

function addOnce(list: string[], message: string): void {
  if (!list.includes(message)) list.push(message)
}

/** wslc로 올릴 때의 경고와 Docker Engine으로 올릴 때의 알림. Docker에서 사실이 아닌 경고는 `docker`를 비운다. */
function warn(ctx: Ctx, message: string, docker?: string): void {
  addOnce(ctx.warnings, message)
  if (docker) addOnce(ctx.docker.warnings, docker)
}

/** 미리 보기가 읽지 않지만 `docker compose`는 적용하는 키. */
function appliedByDocker(what: { ko: string; en: string }): string {
  return tr(`${what.ko}는 이 미리 보기에는 나오지 않지만 Docker Compose가 적용합니다.`, `${what.en} isn't shown in this preview, but Docker Compose applies it.`)
}

function widen(ctx: Ctx, service: string, setting: string): void {
  addOnce(ctx.docker.widening, tr(`서비스 ${service}: ${setting}`, `Service ${service}: ${setting}`))
}

/** 값이 무엇이든 권한이나 접근 범위를 넓히는 서비스 키. */
const WIDENING_KEYS = new Set(['cap_add', 'devices', 'device_cgroup_rules', 'gpus', 'volumes_from', 'extends', 'provider', 'use_api_socket', 'post_start', 'pre_stop', 'credential_spec'])
/** 호스트나 다른 컨테이너의 것을 함께 쓸 때만 넓히는 키. */
const NAMESPACE_KEYS = new Set(['network_mode', 'pid', 'ipc', 'uts', 'cgroup', 'userns_mode'])

/** 서비스나 build의 키 하나가 권한이나 접근 범위를 넓히면 화면에 보일 글, 아니면 undefined. */
function wideningSetting(key: string, value: Value): string | undefined {
  const text = stringList(value).join(', ').slice(0, 200)
  const shown = text ? `${key}: ${text}` : key
  if (value === null || value === undefined || value === false || text === 'false') return undefined
  if (Array.isArray(value) && value.length === 0) return undefined
  if (key === 'privileged' || WIDENING_KEYS.has(key)) return shown
  if (NAMESPACE_KEYS.has(key)) return text === 'host' || /^(container|service):/.test(text) ? shown : undefined
  if (key === 'security_opt') return stringList(value).some((o) => !o.startsWith('no-new-privileges')) ? shown : undefined
  if (key === 'deploy') {
    const resources = isMap(value) ? value.resources : undefined
    const reservations = isMap(resources) ? resources.reservations : undefined
    return isMap(reservations) && reservations.devices ? 'deploy.resources.reservations.devices' : undefined
  }
  return undefined
}

function wideningBuildSetting(key: string, value: Value): string | undefined {
  if (value === null || value === undefined || value === false || asStr(value) === 'false') return undefined
  if (key === 'network') return asStr(value) === 'host' ? 'build.network: host' : undefined
  if (!['privileged', 'entitlements', 'ssh', 'secrets'].includes(key)) return undefined
  const text = stringList(value).join(', ').slice(0, 200)
  return text ? `build.${key}: ${text}` : `build.${key}`
}

function bindSource(ctx: Ctx, service: string, raw: string, binds: string[], dockerBinds: string[]): string {
  const resolved = resolveHostPath(ctx.dir, raw)
  const inDistribution = raw.startsWith('/') || raw.startsWith('~')
  dockerBinds.push(inDistribution ? raw : resolved)
  if (inDistribution) widen(ctx, service, tr(`배포판의 ${raw}을(를) 컨테이너에 엽니다`, `opens the distribution's ${raw} to the container`))
  else if (isDrivePath(raw)) {
    addOnce(
      ctx.docker.warnings,
      tr(
        `서비스 ${service}: 배포판의 Docker Compose는 Windows 경로 ${raw}을(를) 그 폴더로 읽지 못합니다. 상대 경로나 /mnt/… 경로로 적어 주세요.`,
        `Service ${service}: Docker Compose in a distribution doesn't read the Windows path ${raw} as that folder. Use a relative path or a /mnt/… path.`,
      ),
    )
  }
  if (raw.startsWith('/')) {
    warn(ctx, tr(`서비스 ${service}의 바인드 원본 ${raw}은(는) Linux 경로라 Windows에 없을 수 있습니다.`, `Service ${service}: bind source ${raw} is a Linux path and may not exist on Windows.`))
  }
  binds.push(resolved)
  return resolved
}

/** Compose 파일을 읽는다. `env`는 변수 치환에 쓸 환경 변수. 같은 폴더의 `.env`도 읽고, 둘 다 있으면 `env`가 앞선다. */
export function loadCompose(file: string, env: Record<string, string>, profiles?: string[], support: ComposeSupport = {}): ComposePlan {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    throw new ComposeError(tr(`Compose 파일을 읽지 못했습니다: ${(error as Error).message}`, `Couldn't read the Compose file: ${(error as Error).message}`))
  }
  const dir = win32.dirname(file)
  const dotenv = readDotenv(win32.join(dir, '.env'))
  const vars = { ...dotenv, ...env }
  // `COMPOSE_PROFILES`(환경 또는 .env)에 적힌 프로필은 처음부터 켠다.
  const active =
    profiles ??
    (vars.COMPOSE_PROFILES ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  const plan = parseCompose(text, file, dir, vars, active, support)
  // `docker compose`는 --profile이 하나도 없으면 .env의 COMPOSE_PROFILES를 켠다. 화면에서 모두 꺼도 올라간다.
  const fromDotenv = (dotenv.COMPOSE_PROFILES ?? '').trim()
  if (plan.activeProfiles.length === 0 && fromDotenv) {
    plan.docker.widening.push(
      tr(
        `.env의 COMPOSE_PROFILES: ${fromDotenv} (여기서 모두 꺼도 이 프로필의 서비스가 함께 올라갑니다)`,
        `COMPOSE_PROFILES in .env: ${fromDotenv} (services in these profiles are brought up even if you turn them all off here)`,
      ),
    )
  }
  return plan
}

function dependencyNames(def: Mapping): [string, boolean][] {
  const deps = def.depends_on
  if (isMap(deps)) {
    return Object.entries(deps).map(([dep, cond]) => [dep, isMap(cond) && asBool(cond.required) === false ? false : true])
  }
  return stringList(deps).map((d) => [d, true])
}

export function parseCompose(
  text: string,
  file: string,
  dir: string,
  vars: Record<string, string>,
  active: readonly string[] = [],
  support: ComposeSupport = {},
): ComposePlan {
  let parsed: Value
  try {
    // `<<: *defaults` 병합 키를 푼다.
    parsed = parseYaml(text, { merge: true, maxAliasCount: 1000 })
  } catch (error) {
    throw new ComposeError(tr(`YAML 형식이 아닙니다: ${(error as Error).message}`, `Not valid YAML: ${(error as Error).message}`))
  }
  const missing: string[] = []
  const root = interpolateTree(parsed, vars, missing)
  if (!isMap(root)) throw new ComposeError(tr('Compose 파일의 맨 위가 맵이 아닙니다.', "The top of the Compose file isn't a map."))

  const warnings: string[] = []
  const docker: DockerNotices = { warnings: [], widening: [] }
  const both = (message: string) => {
    warnings.push(message)
    docker.warnings.push(message)
  }
  const missingNames = [...new Set(missing)].sort()
  if (missingNames.length > 0) {
    both(tr(`값이 없는 변수를 빈 글자로 바꿨습니다: ${missingNames.join(', ')}`, `These variables had no value and became empty: ${missingNames.join(', ')}`))
  }
  const rawProject = asStr(root.name) ?? (win32.basename(dir) || 'project')
  const project = normalizeProjectName(rawProject)
  if (!project) throw new ComposeError(tr(`프로젝트 이름으로 쓸 수 없습니다: ${rawProject}`, `Can't use this as a project name: ${rawProject}`))
  for (const key of ['secrets', 'configs', 'include']) {
    if (root[key] === undefined) continue
    warnings.push(tr(`최상위 '${key}'는 지원하지 않아 무시합니다.`, `Top-level '${key}' isn't supported and is ignored.`))
    if (key !== 'include') docker.warnings.push(appliedByDocker({ ko: `최상위 '${key}'`, en: `Top-level '${key}'` }))
    else {
      const items = Array.isArray(root.include) ? root.include : [root.include]
      const files = items.flatMap((i) => stringList(isMap(i) ? i.path : i)).join(', ')
      docker.widening.push(
        tr(
          `include: ${files} (이 파일의 서비스와 폴더는 이 미리 보기에 나오지 않지만 Docker Compose가 적용합니다)`,
          `include: ${files} (its services and folders aren't shown in this preview, but Docker Compose applies them)`,
        ),
      )
    }
  }
  const labelsBase = (key: string, value: string) => ['--label', `${LABEL_PROJECT}=${project}`, '--label', `${key}=${value}`]

  // ── 최상위 볼륨·네트워크 ──
  const topLevel = (section: Value, kind: 'volume' | 'network') => {
    const plans: { name: string; external: boolean; createArgs: string[] }[] = []
    const names = new Map<string, string>()
    let declaredDefault = false
    if (isMap(section)) {
      for (const [key, rawDef] of Object.entries(section)) {
        if (key === 'default') declaredDefault = true
        const def = isMap(rawDef) ? rawDef : undefined
        const ext = def?.external
        const external = ext !== undefined && ext !== null && (asBool(ext) ?? true)
        const name = asStr(def?.name) ?? (external ? key : `${project}_${key}`)
        let createArgs: string[] = []
        if (!external) {
          createArgs = [kind, 'create', ...labelsBase(kind === 'volume' ? LABEL_VOLUME : LABEL_NETWORK, key)]
          if (kind === 'network' && asBool(def?.internal) === true) createArgs.push('--internal')
          createArgs.push(name)
        }
        checkNotOption(`${kind} name`, name)
        // 볼륨이 배포판의 폴더나 장치를 가리킬 수 있다(`driver_opts: { type: none, o: bind, device: /srv }`).
        const device = isMap(def?.driver_opts) ? asStr(def.driver_opts.device) : undefined
        if (kind === 'volume' && device) docker.widening.push(tr(`볼륨 ${key}: driver_opts.device: ${device}`, `Volume ${key}: driver_opts.device: ${device}`))
        names.set(key, name)
        plans.push({ name, external, createArgs })
      }
    }
    return { plans, names, declaredDefault }
  }
  const vol = topLevel(root.volumes, 'volume')
  const net = topLevel(root.networks, 'network')
  const networks: NetworkPlan[] = net.plans
  if (!net.declaredDefault) net.names.set('default', `${project}_default`)

  // ── 서비스 ──
  if (!isMap(root.services)) throw new ComposeError(tr("'services'가 없습니다.", "There's no 'services' section."))
  const profiles: Record<string, string[]> = {}
  const defs: [string, Mapping, string[]][] = []
  for (const [name, def] of Object.entries(root.services)) {
    if (!isMap(def)) throw new ComposeError(tr(`서비스 ${name}의 설정이 맵이 아닙니다.`, `Service ${name} isn't a map.`))
    const serviceProfiles = stringList(def.profiles)
    for (const p of serviceProfiles) (profiles[p] ??= []).push(name)
    defs.push([name, def, serviceProfiles])
  }
  // 올릴 서비스: 프로필이 없거나 켠 프로필에 있는 것. 그것들이 (꼭) 기대는 서비스는 프로필이 꺼져 있어도 함께 올린다.
  const available = new Set(defs.filter(([, , p]) => p.length === 0 || p.some((x) => active.includes(x))).map(([n]) => n))
  for (;;) {
    const pulled: [string, string][] = []
    for (const [name, def] of defs) {
      if (!available.has(name)) continue
      for (const [dep, required] of dependencyNames(def)) {
        if (required && defs.some(([n]) => n === dep) && !available.has(dep)) pulled.push([dep, name])
      }
    }
    if (pulled.length === 0) break
    for (const [dep, by] of pulled) {
      if (available.has(dep)) continue
      available.add(dep)
      const p = defs.find(([n]) => n === dep)?.[2].join(', ') ?? ''
      both(tr(`${dep}은(는) 꺼진 프로필(${p})에 있지만 ${by}이(가) 기대고 있어 함께 올립니다.`, `${dep} is in a profile that's off (${p}), but ${by} depends on it, so it's brought up too.`))
    }
  }
  const ctx: Ctx = { project, dir, volumeNames: vol.names, networkNames: net.names, vars, warnings, docker, available, allRestartPolicies: support.allRestartPolicies === true }
  const services = new Map<string, ServicePlan>()
  let usesDefault = false
  for (const [name, def, serviceProfiles] of defs) {
    if (!available.has(name)) continue
    const [plan, defaultNet] = servicePlan(name, def, file, ctx)
    plan.profiles = serviceProfiles
    usesDefault ||= defaultNet
    services.set(name, plan)
  }
  if (services.size === 0) throw new ComposeError(tr('실행할 서비스가 없습니다.', 'There are no services to run.'))
  if (usesDefault && !net.declaredDefault) {
    const name = net.names.get('default') ?? `${project}_default`
    networks.unshift({ name, external: false, createArgs: ['network', 'create', ...labelsBase(LABEL_NETWORK, 'default'), name] })
  }
  const ordered = orderServices(services, both)
  return {
    project,
    file,
    networks,
    volumes: vol.plans,
    services: ordered,
    warnings,
    docker,
    profiles,
    activeProfiles: [...new Set(active.filter((p) => p in profiles))].sort(),
  }
}

/** 의존 순서로 늘어놓는다(같은 단계 안에서는 이름 순). 없는 서비스·순환은 오류. */
function orderServices(services: Map<string, ServicePlan>, both: (message: string) => void): ServicePlan[] {
  for (const plan of services.values()) {
    for (const [dep, wait] of plan.waits) {
      if (wait === 'healthy' && services.get(dep) && !services.get(dep)?.hasHealthcheck) {
        both(
          tr(
            `${plan.service}은(는) ${dep}이(가) 정상(healthy)이 되기를 기다리지만 ${dep}에 healthcheck가 없습니다. 이미지에도 없으면 기다리다 실패합니다.`,
            `${plan.service} waits for ${dep} to be healthy, but ${dep} has no healthcheck. If the image has none either, the wait fails.`,
          ),
        )
      }
    }
    for (const dep of plan.dependsOn) {
      if (!services.has(dep)) throw new ComposeError(tr(`${plan.service}이(가) 기대는 서비스 ${dep}이(가) 없습니다.`, `${plan.service} depends on ${dep}, which doesn't exist.`))
    }
  }
  const left = new Map([...services.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  const ordered: ServicePlan[] = []
  const done = new Set<string>()
  while (left.size > 0) {
    const ready = [...left.entries()].filter(([, p]) => p.dependsOn.every((d) => done.has(d))).map(([n]) => n)
    if (ready.length === 0) throw new ComposeError(tr(`depends_on이 순환합니다: ${[...left.keys()].join(', ')}`, `depends_on has a cycle: ${[...left.keys()].join(', ')}`))
    for (const name of ready) {
      const plan = left.get(name)
      left.delete(name)
      if (plan) {
        done.add(name)
        ordered.push(plan)
      }
    }
  }
  return ordered
}

function buildFormOf(name: string, value: Value, ctx: Ctx): BuildForm & { pull?: boolean } {
  const map = isMap(value) ? value : undefined
  const rawContext = (map ? asStr(map.context) : asStr(value)) ?? '.'
  if (rawContext.includes('://') || rawContext.startsWith('git@')) {
    throw new ComposeError(tr(`서비스 ${name}의 build 컨텍스트가 원격 주소입니다. 폴더만 지원합니다: ${rawContext}`, `Service ${name}: the build context is a remote address. Only folders are supported: ${rawContext}`))
  }
  const context = resolveHostPath(ctx.dir, rawContext)
  if (context.startsWith('/')) {
    throw new ComposeError(tr(`서비스 ${name}의 build 컨텍스트가 Linux 경로입니다. Windows 폴더를 적어 주세요: ${context}`, `Service ${name}: the build context is a Linux path. Use a Windows folder: ${context}`))
  }
  const form: BuildForm & { pull?: boolean } = { context }
  if (map) {
    const file = asStr(map.dockerfile)
    if (file) form.dockerfile = resolveHostPath(context, file)
    // 값이 없는 인자(`KEY:` 또는 `- KEY`)는 변수에서 채운다. 없으면 넘기지 않는다.
    const lines: string[] = []
    for (const entry of keyValues(map.args)) {
      if (entry.includes('=')) lines.push(entry)
      else if (entry in ctx.vars) lines.push(`${entry}=${ctx.vars[entry]}`)
    }
    form.buildArgs = lines.join('\n')
    const target = asStr(map.target)
    if (target) form.target = target
    // 변수로 채우면 글자 "true"가 된다.
    const yes = (key: string) => (asStr(map[key]) ?? '').toLowerCase() === 'true'
    form.noCache = yes('no_cache')
    form.pull = yes('pull')
    for (const key of ['dockerfile_inline', 'additional_contexts']) {
      if (map[key] !== undefined) throw new ComposeError(tr(`서비스 ${name}의 build '${key}'는 지원하지 않습니다.`, `Service ${name}: build '${key}' isn't supported.`))
    }
    for (const key of Object.keys(map)) {
      if (key.startsWith('x-') || ['context', 'dockerfile', 'args', 'target', 'no_cache', 'pull'].includes(key)) continue
      const widening = wideningBuildSetting(key, map[key])
      if (widening) widen(ctx, name, widening)
      warn(
        ctx,
        tr(`서비스 ${name}의 build '${key}'는 지원하지 않아 무시합니다.`, `Service ${name}: build '${key}' isn't supported and is ignored.`),
        widening ? undefined : appliedByDocker({ ko: `서비스 ${name}의 build '${key}'`, en: `Service ${name}: build '${key}'` }),
      )
    }
  }
  return form
}

/** 이미지 이름을 비교하기 좋게: Docker Hub 접두사(`docker.io/`, `library/`)를 떼고, 태그가 없으면 `:latest`. */
export function imageKey(reference: string): string {
  let name = reference
  for (const prefix of ['docker.io/', 'index.docker.io/', 'registry-1.docker.io/']) {
    if (name.startsWith(prefix)) {
      name = name.slice(prefix.length)
      break
    }
  }
  if (name.startsWith('library/')) name = name.slice(8)
  const last = name.split('/').pop() ?? name
  return last.includes(':') || last.includes('@') ? name : `${name}:latest`
}

/** `env_file`: 글자, 글자 목록, `{path, required}` 목록. [경로, 꼭 있어야 하는지]. */
function envFiles(v: Value): [string, boolean][] {
  if (Array.isArray(v)) {
    return v
      .map((item): [string, boolean] | undefined => {
        if (isMap(item)) {
          const p = asStr(item.path)
          return p === undefined ? undefined : [p, asBool(item.required) ?? true]
        }
        const p = asStr(item)
        return p === undefined ? undefined : [p, true]
      })
      .filter((x): x is [string, boolean] => !!x)
  }
  const p = asStr(v)
  return p === undefined ? [] : [[p, true]]
}

/** 명령: 글자면 셸처럼 나누고(따옴표 존중), 목록이면 그대로. */
function commandList(v: Value): string[] {
  if (Array.isArray(v)) return v.map(asStr).filter((s): s is string => s !== undefined)
  const s = asStr(v)
  if (s === undefined) return []
  try {
    return splitCommand(s)
  } catch {
    return [s]
  }
}

function volumeName(src: string, ctx: Ctx): string {
  const real = ctx.volumeNames.get(src)
  if (!real) throw new ComposeError(tr(`볼륨 ${src}이(가) 최상위 volumes에 없습니다.`, `Volume ${src} isn't under top-level volumes.`))
  return real
}

/** `1m30s`, `10s`, `500ms`, `1h`를 초로(올림). 숫자만 있으면 초. */
export function parseDurationSecs(text: string): number | undefined {
  const t = text.trim()
  if (/^\d+$/.test(t)) return Number(t)
  if (!t) return undefined
  let total = 0
  const re = /(\d+(?:\.\d+)?)(h|ms|m|s|us|µs)/gy
  let consumed = 0
  for (let m = re.exec(t); m; m = re.exec(t)) {
    const value = Number(m[1])
    const unit = m[2]
    // 단위마다 ms를 버림한 뒤 더한다(Rust와 같은 계산).
    total += Math.floor(unit === 'h' ? value * 3_600_000 : unit === 'm' ? value * 60_000 : unit === 's' ? value * 1000 : unit === 'ms' ? value : value / 1000)
    consumed = re.lastIndex
  }
  if (consumed !== t.length) return undefined
  return Math.ceil(total / 1000)
}

const SUPPORTED_KEYS = new Set([
  'image', 'build', 'container_name', 'labels', 'depends_on', 'env_file', 'environment', 'ports', 'volumes', 'tmpfs',
  'network_mode', 'networks', 'restart', 'working_dir', 'user', 'hostname', 'domainname', 'mem_limit', 'cpus', 'shm_size',
  'stop_signal', 'pull_policy', 'stop_grace_period', 'cap_add', 'cap_drop', 'dns', 'dns_search', 'dns_opt', 'tty',
  'stdin_open', 'ulimits', 'healthcheck', 'entrypoint', 'command', 'profiles', 'expose',
])

/** 서비스 하나의 `run` 인자. 두 번째 값은 기본 네트워크를 쓰는지. */
function servicePlan(name: string, def: Mapping, file: string, ctx: Ctx): [ServicePlan, boolean] {
  const project = ctx.project
  let build = def.build !== undefined ? buildFormOf(name, def.build, ctx) : undefined
  const image = asStr(def.image) ?? (build ? `${project}-${name.toLowerCase()}` : undefined)
  if (!image) throw new ComposeError(tr(`서비스 ${name}에 image가 없습니다.`, `Service ${name} has no image.`))
  if (build) build = { ...build, tag: image }
  const buildNotes: string[] = []
  if (build) {
    if (!within(build.context, ctx.dir)) buildNotes.push(tr(`빌드 폴더가 Compose 파일 폴더 밖입니다: ${build.context}`, `The build folder is outside the Compose file's folder: ${build.context}`))
    if (build.dockerfile && !within(build.dockerfile, build.context)) buildNotes.push(tr(`Dockerfile이 빌드 폴더 밖입니다: ${build.dockerfile}`, `The Dockerfile is outside the build folder: ${build.dockerfile}`))
  }
  const container = asStr(def.container_name) ?? `${project}-${name}-1`
  checkNotOption('image', image)
  checkNotOption('container_name', container)
  const binds: string[] = []
  const dockerBinds: string[] = []
  const notes: string[] = []
  const args = ['run', '--detach', '--name', container]
  const push = (flag: string, value: string) => args.push(flag, value)

  // 라벨: Compose 표준 + 사용자 것.
  push('--label', `${LABEL_PROJECT}=${project}`)
  push('--label', `${LABEL_SERVICE}=${name}`)
  push('--label', `${LABEL_WORKING_DIR}=${encodeLabelValue(ctx.dir)}`)
  push('--label', `${LABEL_CONFIG_FILES}=${encodeLabelValue(file)}`)
  push('--label', 'com.docker.compose.container-number=1')
  const waits: [string, Wait][] = []
  const dependsOn: string[] = []
  for (const [dep, required] of dependencyNames(def)) {
    if (!required && !ctx.available.has(dep)) continue
    const cond = isMap(def.depends_on) && isMap(def.depends_on[dep]) ? (asStr((def.depends_on[dep] as Mapping).condition) ?? '') : ''
    if (cond === 'service_healthy') waits.push([dep, 'healthy'])
    else if (cond === 'service_completed_successfully') waits.push([dep, 'completed'])
    else if (cond !== '' && cond !== 'service_started') {
      warn(
        ctx,
        tr(`서비스 ${name}: depends_on의 condition '${cond}'을(를) 몰라 시작 순서만 지킵니다.`, `Service ${name}: unknown depends_on condition '${cond}'; only the start order is kept.`),
        tr(`서비스 ${name}: depends_on의 condition '${cond}'을(를) 모릅니다. Docker Compose가 거부할 수 있습니다.`, `Service ${name}: unknown depends_on condition '${cond}'. Docker Compose may reject it.`),
      )
    }
    dependsOn.push(dep)
  }
  // JSON 배열로 남긴다. 쉼표로 이으면 목록의 라벨 구분과 섞여 첫 것만 읽힌다.
  if (dependsOn.length > 0) push('--label', `${LABEL_DEPENDS_ON}=${JSON.stringify(dependsOn)}`)
  for (const label of keyValues(def.labels)) push('--label', label)

  // 환경 변수.
  for (const [path, required] of envFiles(def.env_file)) {
    const resolved = resolveHostPath(ctx.dir, path)
    if (!existsSync(resolved)) {
      if (required) throw new ComposeError(tr(`서비스 ${name}의 env_file이 없습니다: ${resolved}`, `Service ${name}: env_file not found: ${resolved}`))
      continue
    }
    push('--env-file', resolved)
  }
  for (const env of keyValues(def.environment)) {
    if (env.includes('=')) push('--env', env)
    // 값 없는 항목(`KEY`)은 .env·환경에서 채우고, 없으면 뺀다.
    else if (env in ctx.vars) push('--env', `${env}=${ctx.vars[env]}`)
  }

  // 포트.
  const ports: string[] = []
  if (Array.isArray(def.ports)) {
    for (const item of def.ports) {
      let spec: string
      if (isMap(item)) {
        spec = ''
        if (asStr(item.host_ip)) spec += `${asStr(item.host_ip)}:`
        if (asStr(item.published)) spec += `${asStr(item.published)}:`
        spec += asStr(item.target) ?? ''
        if (asStr(item.protocol)) spec += `/${asStr(item.protocol)}`
      } else {
        spec = asStr(item) ?? ''
      }
      if (spec) {
        ports.push(spec)
        push('--publish', spec)
      }
    }
  }

  // 볼륨.
  if (Array.isArray(def.volumes)) {
    for (const item of def.volumes) {
      if (isMap(item)) {
        const kind = asStr(item.type) ?? 'volume'
        const target = asStr(item.target) ?? ''
        const source = asStr(item.source)
        const suffix = asBool(item.read_only) === true ? ':ro' : ''
        if (kind === 'bind') {
          if (!source) throw new ComposeError(tr(`서비스 ${name}의 bind 볼륨에 source가 없습니다.`, `Service ${name}: a bind volume has no source.`))
          push('--volume', `${bindSource(ctx, name, source, binds, dockerBinds)}:${target}${suffix}`)
        } else if (kind === 'tmpfs') push('--tmpfs', target)
        else if (source) push('--volume', `${volumeName(source, ctx)}:${target}${suffix}`)
        else push('--volume', target)
      } else {
        const spec = asStr(item)
        if (spec === undefined) continue
        const parts = splitVolume(spec)
        if (parts.length === 1) push('--volume', parts[0] ?? '')
        else if (parts.length > 1) {
          const src = parts[0] ?? ''
          const rest = parts.slice(1).join(':')
          if (looksLikeHostPath(src)) push('--volume', `${bindSource(ctx, name, src, binds, dockerBinds)}:${rest}`)
          else push('--volume', `${volumeName(src, ctx)}:${rest}`)
        }
      }
    }
  }
  for (const t of stringList(def.tmpfs)) push('--tmpfs', t)

  // 네트워크.
  const connectArgs: string[][] = []
  const networksJoined: string[] = []
  let usesDefault = false
  const networkMode = asStr(def.network_mode)
  if (networkMode === 'host' || networkMode === 'none' || networkMode === 'bridge') {
    if (networkMode === 'host') notes.push(tr('호스트 네트워크', 'host network'))
    push('--network', networkMode)
  } else if (networkMode !== undefined) {
    warn(
      ctx,
      tr(`서비스 ${name}의 network_mode '${networkMode}'는 지원하지 않아 기본 네트워크에 붙입니다.`, `Service ${name}: network_mode '${networkMode}' isn't supported; the default network is used.`),
      wideningSetting('network_mode', networkMode) ? undefined : appliedByDocker({ ko: `서비스 ${name}의 network_mode '${networkMode}'`, en: `Service ${name}: network_mode '${networkMode}'` }),
    )
    usesDefault = true
  }
  if (networkMode === undefined || usesDefault) {
    let joins: [string, string[]][] = []
    if (Array.isArray(def.networks)) joins = def.networks.map(asStr).filter((n): n is string => !!n).map((n) => [n, []])
    else if (isMap(def.networks)) joins = Object.entries(def.networks).map(([k, v]) => [k, isMap(v) ? stringList(v.aliases) : []])
    if (joins.length === 0) joins.push(['default', []])
    joins.forEach(([key, aliases], i) => {
      const real = ctx.networkNames.get(key)
      if (!real) throw new ComposeError(tr(`서비스 ${name}이(가) 쓰는 네트워크 ${key}이(가) 최상위 networks에 없습니다.`, `Service ${name} uses network ${key}, which isn't under top-level networks.`))
      if (key === 'default') usesDefault = true
      // 서비스 이름으로 찾을 수 있게 별칭을 늘 붙인다(Compose와 같다).
      const all = [name, ...aliases]
      for (const alias of all) checkNotOption('alias', alias)
      networksJoined.push(real)
      if (i === 0) {
        push('--network', real)
        for (const alias of all) push('--network-alias', alias)
      } else {
        connectArgs.push(['network', 'connect', ...all.flatMap((a) => ['--network-alias', a]), real, container])
      }
    })
  }

  // 그 밖의 실행 설정. wslc 3.1.0 전에는 재시작 정책으로 no와 always만 받는다.
  const restart = asStr(def.restart)
  if (restart !== undefined && restart !== 'no' && restart !== '"no"') {
    const newer = restart === 'unless-stopped' || /^on-failure(:\d+)?$/.test(restart)
    if (restart === 'always' || (newer && ctx.allRestartPolicies)) push('--restart', restart)
    else if (restart === 'unless-stopped') {
      warn(ctx, tr(`서비스 ${name}의 restart: unless-stopped는 wslc ${ALL_RESTART_POLICIES_SINCE}부터 지원하므로 always로 씁니다.`, `Service ${name}: restart: unless-stopped needs wslc ${ALL_RESTART_POLICIES_SINCE} or later, so always is used.`))
      push('--restart', 'always')
    } else if (newer) {
      warn(ctx, tr(`서비스 ${name}의 restart: ${restart}는 wslc ${ALL_RESTART_POLICIES_SINCE}부터 지원하므로 무시합니다.`, `Service ${name}: restart: ${restart} needs wslc ${ALL_RESTART_POLICIES_SINCE} or later; ignored.`))
    } else {
      warn(
        ctx,
        tr(`서비스 ${name}의 restart '${restart}'는 재시작 정책이 아니어서 무시합니다.`, `Service ${name}: restart '${restart}' isn't a restart policy; ignored.`),
        tr(`서비스 ${name}의 restart '${restart}'는 재시작 정책이 아닙니다. Docker Compose가 거부할 수 있습니다.`, `Service ${name}: restart '${restart}' isn't a restart policy. Docker Compose may reject it.`),
      )
    }
  }
  for (const [key, flag] of [
    ['working_dir', '--workdir'],
    ['user', '--user'],
    ['hostname', '--hostname'],
    ['domainname', '--domainname'],
    ['mem_limit', '--memory'],
    ['cpus', '--cpus'],
    ['shm_size', '--shm-size'],
    ['stop_signal', '--stop-signal'],
  ] as const) {
    const v = asStr(def[key])
    if (v !== undefined) push(flag, v)
  }
  let alwaysBuild = false
  const pullPolicy = asStr(def.pull_policy)
  if (pullPolicy !== undefined) {
    if (pullPolicy === 'always' || pullPolicy === 'missing' || pullPolicy === 'never') push('--pull', pullPolicy)
    else if (pullPolicy === 'if_not_present') push('--pull', 'missing')
    else if (pullPolicy === 'build' && build) alwaysBuild = true
    else {
      warn(
        ctx,
        tr(`서비스 ${name}의 pull_policy '${pullPolicy}'는 지원하지 않아 무시합니다.`, `Service ${name}: pull_policy '${pullPolicy}' isn't supported and is ignored.`),
        appliedByDocker({ ko: `서비스 ${name}의 pull_policy '${pullPolicy}'`, en: `Service ${name}: pull_policy '${pullPolicy}'` }),
      )
    }
  }
  const grace = asStr(def.stop_grace_period)
  if (grace !== undefined) {
    const secs = parseDurationSecs(grace)
    if (secs !== undefined) push('--stop-timeout', String(secs))
    else {
      warn(
        ctx,
        tr(`서비스 ${name}의 stop_grace_period '${grace}'를 읽지 못해 무시합니다.`, `Service ${name}: couldn't read stop_grace_period '${grace}'; ignored.`),
        tr(`서비스 ${name}의 stop_grace_period '${grace}'를 읽지 못했습니다. Docker Compose가 거부할 수 있습니다.`, `Service ${name}: couldn't read stop_grace_period '${grace}'. Docker Compose may reject it.`),
      )
    }
  }
  for (const [key, flag] of [
    ['cap_add', '--cap-add'],
    ['cap_drop', '--cap-drop'],
    ['dns', '--dns'],
    ['dns_search', '--dns-search'],
    ['dns_opt', '--dns-option'],
  ] as const) {
    for (const v of stringList(def[key])) {
      if (key === 'cap_add') notes.push(`cap_add ${v}`)
      push(flag, v)
    }
  }
  if (asBool(def.tty) === true) args.push('--tty')
  if (asBool(def.stdin_open) === true) args.push('--interactive')
  if (isMap(def.ulimits)) {
    for (const [k, v] of Object.entries(def.ulimits)) {
      const value = isMap(v) ? `${asStr(v.soft) ?? ''}:${asStr(v.hard) ?? ''}` : (asStr(v) ?? '')
      push('--ulimit', `${k}=${value}`)
    }
  }

  // 상태 검사.
  let hasHealthcheck = false
  if (isMap(def.healthcheck)) {
    const hc = def.healthcheck
    const test = stringList(hc.test)
    if (asBool(hc.disable) === true || test[0] === 'NONE') args.push('--no-healthcheck')
    else {
      // --health-cmd는 셸 문자열이다. CMD 꼴은 낱말마다 따옴표로 감싸 뜻을 지킨다.
      const cmd = test[0] === 'CMD-SHELL' ? test.slice(1).join(' ') : test[0] === 'CMD' ? test.slice(1).map(shellQuote).join(' ') : test.join(' ')
      if (cmd) {
        hasHealthcheck = true
        push('--health-cmd', cmd)
      }
      for (const [key, flag] of [
        ['interval', '--health-interval'],
        ['timeout', '--health-timeout'],
        ['retries', '--health-retries'],
        ['start_period', '--health-start-period'],
      ] as const) {
        const v = asStr(hc[key])
        if (v !== undefined) push(flag, v)
      }
    }
  }

  for (const key of Object.keys(def)) {
    if (key.startsWith('x-')) continue
    const widening = wideningSetting(key, def[key])
    if (widening) widen(ctx, name, widening)
    if (SUPPORTED_KEYS.has(key)) continue
    warn(
      ctx,
      tr(`서비스 ${name}의 '${key}'는 지원하지 않아 무시합니다.`, `Service ${name}: '${key}' isn't supported and is ignored.`),
      widening ? undefined : appliedByDocker({ ko: `서비스 ${name}의 '${key}'`, en: `Service ${name}: '${key}'` }),
    )
  }
  // 진입점과 명령. wslc의 --entrypoint는 실행 파일 하나만 받으므로 나머지는 명령 앞에 붙인다.
  const entrypoint = commandList(def.entrypoint)
  let command = commandList(def.command)
  // `entrypoint: ""`나 `[]`는 이미지의 진입점을 지운다는 뜻(Compose와 같다).
  if (def.entrypoint !== undefined && entrypoint.length === 0) push('--entrypoint', '')
  if (entrypoint.length > 0) {
    push('--entrypoint', entrypoint[0] ?? '')
    command = [...entrypoint.slice(1), ...command]
  }
  args.push(image, ...command)
  notes.push(...buildNotes)
  const plan: ServicePlan = {
    service: name,
    container,
    image,
    runArgs: args,
    connectArgs,
    dependsOn,
    waits,
    hasHealthcheck,
    profiles: [],
    ports,
    networks: networksJoined,
    binds,
    dockerBinds,
    notes,
    alwaysBuild,
  }
  if (build) plan.build = build
  return [plan, usesDefault]
}

// ── 실행 ──────────────────────────────────────────────────────────────

export interface ExistingContainer {
  running: boolean
  project?: string
  service?: string
  networks: string[]
}

/** 실행 전에 알아 둔 지금 상태. */
export interface Existing {
  networks: Set<string>
  volumes: Set<string>
  /** `imageKey`로 맞춘 이름 */
  images: Set<string>
  containers: Map<string, ExistingContainer>
}

export type StepKind =
  | 'build'
  | 'createNetwork'
  | 'createVolume'
  | 'run'
  | 'start'
  | 'skip'
  | 'connect'
  | 'waitHealthy'
  | 'waitCompleted'
  | 'restart'
  | 'stop'
  | 'remove'
  | 'removeNetwork'

export interface Step {
  kind: StepKind
  /** 무엇에 대한 단계인지(네트워크·볼륨·서비스 이름) */
  target: string
  /** 실행할 wslc 인자. skip이면 비어 있고, 기다리기면 [컨테이너, 기다릴 초] */
  args: string[]
}

/** 계획과 지금 상태로 실행할 단계를 만든다. 외부 네트워크·볼륨이 없으면 오류. `rebuild`는 `up --build`. */
export function upSteps(plan: ComposePlan, existing: Existing, rebuild = false): Step[] {
  const steps: Step[] = []
  // 빌드가 먼저다(Compose처럼 무엇을 시작하기 전에). 같은 이미지는 한 번만.
  const rebuilt = new Set<string>()
  const builtImages = new Set<string>()
  for (const svc of plan.services) {
    if (!svc.build) continue
    const key = imageKey(svc.image)
    const missing = !existing.images.has(key)
    const forced = rebuild || svc.alwaysBuild
    if (!(missing || forced)) continue
    if (forced) rebuilt.add(svc.service)
    if (builtImages.has(key)) continue
    builtImages.add(key)
    let args: string[]
    try {
      args = buildArgs(svc.build)
      if (svc.build.pull) args.splice(args.length - 1, 0, '--pull')
    } catch (error) {
      throw new ComposeError(tr(`서비스 ${svc.service}의 build를 쓸 수 없습니다: ${(error as Error).message}`, `Service ${svc.service}: can't use build: ${(error as Error).message}`))
    }
    steps.push({ kind: 'build', target: svc.service, args })
  }
  for (const net of plan.networks) {
    if (existing.networks.has(net.name)) continue
    if (net.external) throw new ComposeError(tr(`외부 네트워크 ${net.name}이(가) 없습니다. 먼저 만들어 주세요.`, `External network ${net.name} doesn't exist. Create it first.`))
    steps.push({ kind: 'createNetwork', target: net.name, args: net.createArgs })
  }
  for (const vol of plan.volumes) {
    if (existing.volumes.has(vol.name)) continue
    if (vol.external) throw new ComposeError(tr(`외부 볼륨 ${vol.name}이(가) 없습니다. 먼저 만들어 주세요.`, `External volume ${vol.name} doesn't exist. Create it first.`))
    steps.push({ kind: 'createVolume', target: vol.name, args: vol.createArgs })
  }
  const waited = new Set<string>()
  for (const svc of plan.services) {
    for (const [dep, wait] of svc.waits) {
      const depPlan = plan.services.find((s) => s.service === dep)
      if (!depPlan || waited.has(`${dep}|${wait}`)) continue
      waited.add(`${dep}|${wait}`)
      steps.push({ kind: wait === 'healthy' ? 'waitHealthy' : 'waitCompleted', target: dep, args: [depPlan.container, String(waitTimeoutSecs(depPlan.runArgs))] })
    }
    let found = existing.containers.get(svc.container)
    // 다시 빌드한 서비스는 있던 컨테이너를 지우고 새 이미지로 만든다(이 프로젝트의 것일 때만).
    const recreate = rebuilt.has(svc.service) && !!found && found.project === plan.project && found.service === svc.service
    if (recreate) {
      if (found?.running) steps.push({ kind: 'stop', target: svc.service, args: ['stop', svc.container] })
      steps.push({ kind: 'remove', target: svc.service, args: ['remove', svc.container] })
      found = undefined
    }
    let connected: string[] = []
    if (found) {
      // 같은 이름이 다른 프로젝트(또는 Compose 밖)의 것이면 건드리지 않고 멈춘다.
      if (found.project !== plan.project || found.service !== svc.service) {
        throw new ComposeError(
          tr(
            `같은 이름의 컨테이너 ${svc.container}이(가) 이미 있지만 이 프로젝트의 ${svc.service} 서비스가 아닙니다. 그 컨테이너를 지우거나 container_name을 바꿔 주세요.`,
            `A container named ${svc.container} already exists but isn't this project's ${svc.service} service. Remove it or change container_name.`,
          ),
        )
      }
      steps.push(found.running ? { kind: 'skip', target: svc.service, args: [] } : { kind: 'start', target: svc.service, args: ['start', svc.container] })
      connected = found.networks
    } else {
      steps.push({ kind: 'run', target: svc.service, args: svc.runArgs })
    }
    // 두 번째부터의 네트워크는 붙어 있지 않을 때만 연결한다.
    for (const c of svc.connectArgs) {
      const network = c[c.length - 2]
      if (network === undefined || connected.includes(network)) continue
      steps.push({ kind: 'connect', target: svc.service, args: c })
    }
  }
  return steps
}

export interface DownContainer {
  name: string
  running: boolean
  service: string
  dependsOn: string[]
}

/** 목록의 컨테이너에서 만든다(Compose 라벨을 읽는다). */
export function downContainer(c: ContainerSummary, labels: Record<string, string>): DownContainer {
  const raw = labels[LABEL_DEPENDS_ON]
  let dependsOn: string[] = []
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown
      dependsOn = Array.isArray(parsed) ? parsed.map(String) : []
    } catch {
      dependsOn = raw.split(',').map((s) => s.trim()).filter(Boolean)
    }
  }
  return { name: c.name, running: c.running, service: labels[LABEL_SERVICE] ?? '', dependsOn }
}

/**
 * 프로젝트를 내리는 단계: 다른 서비스가 기대는 것은 나중에 멈추고 지운 뒤 프로젝트 네트워크를 지운다.
 * 이름 있는 볼륨(데이터)은 남긴다. `removeAnonymousVolumes`면 익명 볼륨도 지운다(`remove --volumes`).
 */
export function downSteps(containers: readonly DownContainer[], networks: readonly string[], removeAnonymousVolumes: boolean): Step[] {
  let left = [...containers]
  const ordered: DownContainer[] = []
  while (left.length > 0) {
    const needed = new Set(left.flatMap((c) => c.dependsOn))
    const free = left.filter((c) => !c.service || !needed.has(c.service))
    const rest = left.filter((c) => !free.includes(c))
    if (free.length === 0) {
      ordered.push(...rest)
      break
    }
    ordered.push(...free)
    left = rest
  }
  const steps: Step[] = []
  for (const c of ordered) {
    if (c.running) steps.push({ kind: 'stop', target: c.name, args: ['stop', c.name] })
    steps.push({ kind: 'remove', target: c.name, args: ['remove', ...(removeAnonymousVolumes ? ['--volumes'] : []), c.name] })
  }
  for (const net of networks) steps.push({ kind: 'removeNetwork', target: net, args: ['network', 'remove', net] })
  return steps
}

/** 묶음을 다시 시작하는 단계: 기대는 서비스부터(내리기의 반대 순서) 하나씩 `restart`. */
export function restartSteps(containers: readonly DownContainer[]): Step[] {
  return downSteps(containers, [], false)
    .filter((s) => s.kind === 'remove')
    .map((s) => ({ kind: 'restart' as const, target: s.target, args: ['restart', s.target] }))
    .reverse()
}

export type WaitCheck = { status: 'ready' } | { status: 'notYet'; state: string } | { status: 'failed'; message: string }

/** 상태 검사 결과가 이만큼(ms) 비어 있으면 검사가 없다고 본다(wslc는 검사가 있으면 바로 starting을 알린다). */
export const NO_HEALTH_GRACE_MS = 10_000

/** 컨테이너 목록으로 기다리기 조건을 한 번 확인한다. 한도는 부르는 쪽이 본다. */
export function checkWait(list: readonly ContainerSummary[], container: string, wait: Wait, elapsedMs: number): WaitCheck {
  const c = list.find((x) => x.name === container)
  if (!c) return { status: 'failed', message: tr(`${container} 컨테이너가 없습니다.`, `Container ${container} doesn't exist.`) }
  if (wait === 'healthy') {
    if (c.health === 'healthy') return { status: 'ready' }
    if (c.health === 'unhealthy') return { status: 'failed', message: tr(`${container}이(가) 비정상(unhealthy)이 되었습니다.`, `${container} became unhealthy.`) }
    if (!c.running) return { status: 'failed', message: tr(`${container}이(가) 정상(healthy)이 되기 전에 멈췄습니다.`, `${container} stopped before it became healthy.`) }
    if (c.health === undefined && elapsedMs >= NO_HEALTH_GRACE_MS) {
      return { status: 'failed', message: tr(`${container}에 상태 검사가 없어 정상(healthy)이 될 수 없습니다.`, `${container} has no health check, so it can't become healthy.`) }
    }
    return { status: 'notYet', state: c.health ?? c.state }
  }
  if (c.running || c.state.toLowerCase() === 'created') return { status: 'notYet', state: c.state }
  const code = exitCode(c.status)
  if (code === 0) return { status: 'ready' }
  if (code !== undefined) return { status: 'failed', message: tr(`${container}이(가) 코드 ${code}로 끝났습니다.`, `${container} exited with code ${code}.`) }
  return { status: 'failed', message: tr(`${container}의 종료 코드를 알 수 없습니다(${c.status}).`, `Couldn't read the exit code of ${container} (${c.status}).`) }
}

/** 기다리기 한도(초): start_period + (interval + timeout) × (retries + 1) + 30초, 적어도 5분. */
export function waitTimeoutSecs(runArgs: readonly string[]): number {
  const raw = (flag: string) => {
    const i = runArgs.indexOf(flag)
    return i >= 0 ? runArgs[i + 1] : undefined
  }
  const value = (flag: string) => {
    const v = raw(flag)
    return v === undefined ? undefined : parseDurationSecs(v)
  }
  const interval = value('--health-interval') ?? 30
  const timeout = value('--health-timeout') ?? 30
  const start = value('--health-start-period') ?? 0
  const retriesText = raw('--health-retries')?.trim()
  const retries = retriesText && /^\d+$/.test(retriesText) ? Number(retriesText) : 3
  return Math.max(300, start + (interval + timeout) * (retries + 1) + 30)
}

/** `Exited (0) 2 seconds ago` → 0. */
export function exitCode(status: string): number | undefined {
  const m = /\(\s*(-?\d+)\s*\)/.exec(status)
  return m?.[1] !== undefined ? Number(m[1]) : undefined
}

/** 단계 인자로 허용하는 wslc 명령. 실행기는 이것만 실행한다. */
export function allowedStep(args: readonly string[]): boolean {
  const [a, b] = args
  if (a === 'run' || a === 'start' || a === 'stop' || a === 'remove' || a === 'restart') return true
  if (a === 'network' && (b === 'create' || b === 'connect' || b === 'remove')) return true
  return a === 'volume' && b === 'create'
}
