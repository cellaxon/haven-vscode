// 양식 값을 검사해 wslc 인자로 바꾼다(wslc-core run_spec.rs·build_spec.rs·resources.rs 이식).
// 잘못된 값은 `FormError`(어느 칸이 왜)로 알린다. 인자는 언제나 배열로 만들고 셸을 거치지 않는다.

import { tr } from '../../shared/i18n'
import type { RestartPolicy } from '../../shared/protocol'
import { BUILTIN_NETWORKS, parseSize } from './parse'
import { checkHostPath, checkImageRef, isObjectId } from './validate'

/** 양식 칸 이름(화면이 이 값으로 어느 칸인지 찾는다. 문구가 아니므로 언어와 상관없다). */
export type FormField =
  | 'image'
  | 'name'
  | 'ports'
  | 'volumes'
  | 'env'
  | 'command'
  | 'restart'
  | 'tag'
  | 'buildArgs'
  | 'target'
  | 'size'
  | 'subnet'
  | 'gateway'
  | 'reference'
  | 'context'
  | 'dockerfile'
  | 'network'
  | 'networkAlias'
  | 'memory'
  | 'cpus'
  | 'workdir'
  | 'user'
  | 'entrypoint'
  | 'hostname'
  | 'envFile'
  | 'labels'
  | 'healthCmd'
  | 'healthInterval'
  | 'extra'

export class FormError extends Error {
  readonly field: FormField

  constructor(field: FormField, message: string) {
    super(message)
    this.name = 'FormError'
    this.field = field
  }
}

function lines(text: string): string[] {
  return text
    .split(/[\r\n,]+/)
    .map((l) => l.trim())
    .filter(Boolean)
}

function checkName(field: FormField, name: string): string {
  if (!isObjectId(name)) {
    throw new FormError(
      field,
      tr('영문자·숫자로 시작하고 영문자·숫자·_ . -만 쓸 수 있습니다.', 'Must start with a letter or digit and use only letters, digits, _ . -'),
    )
  }
  return name
}

/** 셸처럼 따옴표를 풀어 낱말로 나눈다(`nginx -g "daemon off;"` → 3개). */
export function splitCommand(text: string): string[] {
  const out: string[] = []
  let current = ''
  let quote: '"' | "'" | undefined
  let has = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? ''
    if (quote) {
      if (ch === quote) quote = undefined
      else current += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
      has = true
    } else if (/\s/.test(ch)) {
      if (has || current) out.push(current)
      current = ''
      has = false
    } else {
      current += ch
      has = true
    }
  }
  if (quote) {
    throw new FormError('command', tr('따옴표가 닫히지 않았습니다.', 'A quote is not closed.'))
  }
  if (has || current) out.push(current)
  return out
}

function checkPort(text: string): string {
  const bad = () =>
    new FormError(
      'ports',
      tr(`'${text}'은(는) 호스트:컨테이너 형식이 아닙니다. 예: 8080:80`, `'${text}' isn't in host:container form. Example: 8080:80`),
    )
  const slash = text.lastIndexOf('/')
  const body = slash < 0 ? text : text.slice(0, slash)
  const proto = slash < 0 ? undefined : text.slice(slash + 1)
  if (proto !== undefined && proto !== 'tcp' && proto !== 'udp') throw bad()
  const parts = body.split(':')
  const port = (s: string | undefined) => s !== undefined && /^\d{1,5}(-\d{1,5})?$/.test(s) && s.split('-').every((p) => Number(p) >= 1 && Number(p) <= 65535)
  if (parts.length === 2) {
    if (!port(parts[0]) || !port(parts[1])) throw bad()
  } else if (parts.length === 3) {
    if (!/^[0-9.]+$/.test(parts[0] ?? '') || !port(parts[1]) || !port(parts[2])) throw bad()
  } else {
    throw bad()
  }
  return text
}

function checkVolume(text: string): string {
  // `C:\site:/usr/share/nginx/html:ro`처럼 드라이브 문자에도 `:`가 있다. 컨테이너 경로(`:/`)로 나눈다.
  const ix = text.indexOf(':/', text.length > 2 && text[1] === ':' ? 2 : 0)
  if (ix <= 0) {
    throw new FormError(
      'volumes',
      tr(`'${text}'은(는) 원본:컨테이너경로 형식이 아닙니다. 예: data:/var/lib/data`, `'${text}' isn't in source:/container/path form. Example: data:/var/lib/data`),
    )
  }
  const rest = text.slice(ix + 1)
  const mode = rest.split(':')[1]
  if (mode !== undefined && mode !== 'ro' && mode !== 'rw') {
    throw new FormError('volumes', tr(`알 수 없는 모드: ${mode}`, `Unknown mode: ${mode}`))
  }
  if (text.startsWith('-')) throw new FormError('volumes', tr(`'${text}'은(는) 쓸 수 없습니다.`, `'${text}' can't be used.`))
  return text
}

function checkEnv(text: string): string {
  const key = text.split('=')[0] ?? ''
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
    throw new FormError('env', tr(`'${key}'은(는) 변수 이름으로 쓸 수 없습니다.`, `'${key}' can't be used as a variable name.`))
  }
  return text
}


export interface RunForm {
  image: string
  name?: string
  /** 줄이나 쉼표로 나눈 `8080:80` */
  ports?: string
  volumes?: string
  env?: string
  restart?: RestartPolicy
  removeOnExit?: boolean
  command?: string
  advanced?: AdvancedForm
}

/** 실행 양식의 고급 옵션(run_spec.rs AdvancedForm). 빈 칸은 쓰지 않는다. */
export interface AdvancedForm {
  network?: string
  networkAlias?: string
  memory?: string
  cpus?: string
  workdir?: string
  user?: string
  entrypoint?: string
  hostname?: string
  envFile?: string
  labels?: string
  healthCmd?: string
  healthInterval?: string
  gpus?: boolean
  interactive?: boolean
  /** 칸이 없는 wslc run 옵션. 알려진 옵션만 받는다. */
  extra?: string
}

function optional(text: string | undefined): string | undefined {
  const value = text?.trim()
  return value ? value : undefined
}

/** 옵션 값이 다음 옵션으로 읽히지 않게(`-`로 시작), 한 낱말인지 본다. */
function word(field: FormField, text: string | undefined): string | undefined {
  const value = optional(text)
  if (value === undefined) return undefined
  if (value.startsWith('-') || /\s/.test(value)) {
    throw new FormError(field, tr(`'${value}'은(는) 쓸 수 없는 값입니다(공백이나 맨 앞의 -).`, `'${value}' can't be used (spaces or a leading -).`))
  }
  return value
}

/** `512m`, `1.5g`, `1GB`. 단위(k·m·g)를 꼭 붙인다: 단위 없는 수는 바이트라 너무 작다. */
export function checkMemory(text: string | undefined): string | undefined {
  const value = optional(text)
  if (value === undefined) return undefined
  let lower = value.toLowerCase().replace(/ /g, '')
  if (/[kmg]b$/.test(lower)) lower = lower.slice(0, -1)
  if (!/^\d+(\.\d+)?[kmg]$/.test(lower) || !(Number(lower.slice(0, -1)) > 0)) {
    throw new FormError('memory', tr(`'${value}'은(는) 크기 형식이 아닙니다. 예: 512m, 2g`, `'${value}' isn't a size. Example: 512m, 2g`))
  }
  return lower
}

function checkCpus(text: string | undefined): string | undefined {
  const value = optional(text)
  if (value === undefined) return undefined
  const n = Number(value)
  if (!(Number.isFinite(n) && n > 0)) {
    throw new FormError('cpus', tr(`'${value}'은(는) 0보다 큰 수가 아닙니다. 예: 0.5, 2`, `'${value}' isn't a number above 0. Example: 0.5, 2`))
  }
  return value
}

/** `30s`, `1m30s`, `500ms`. */
function checkDuration(field: FormField, text: string | undefined): string | undefined {
  const value = optional(text)
  if (value === undefined) return undefined
  if (!/^(\d+(\.\d+)?(ms|s|m|h))+$/.test(value)) {
    throw new FormError(field, tr(`'${value}'은(는) 시간 형식이 아닙니다. 예: 30s, 1m30s`, `'${value}' isn't a duration. Example: 30s, 1m30s`))
  }
  return value
}

function checkLabel(entry: string): string {
  const key = (entry.split('=')[0] ?? '').trim()
  if (!key || key.startsWith('-') || /\s/.test(key)) {
    throw new FormError('labels', tr(`'${entry}'은(는) 이름=값 형식이 아닙니다.`, `'${entry}' isn't in name=value form.`))
  }
  return entry
}

/** 값을 받는 `wslc run` 옵션(3.0.5 도움말). 이 뒤의 낱말은 값이다. */
const VALUE_OPTIONS = new Set([
  '--cap-add', '--cap-drop', '--cidfile', '--cpus', '--dns', '--dns-option', '--dns-search', '--domainname',
  '--entrypoint', '-e', '--env', '--env-file', '--gpus', '--health-cmd', '--health-interval', '--health-retries',
  '--health-start-period', '--health-timeout', '-h', '--hostname', '--ip', '-l', '--label', '-m', '--memory',
  '--mount', '--name', '--network', '--network-alias', '-p', '--publish', '--pull', '--restart', '--shm-size',
  '--stop-signal', '--stop-timeout', '--tmpfs', '--ulimit', '-u', '--user', '-v', '--volume', '-w', '--workdir',
])
/** 값 없이 켜는 옵션. */
const FLAG_OPTIONS = new Set(['-d', '--detach', '-i', '--interactive', '--no-healthcheck', '-P', '--publish-all', '--rm', '-t', '--tty'])

/** 양식에 칸이 있는 옵션 → 그 칸 이름. 추가 옵션에 적으면 그 칸을 쓰라고 한다. */
function fieldFor(option: string): string | undefined {
  const map: Record<string, () => string> = {
    '-d': () => tr('(항상 백그라운드로 실행합니다)', '(always runs in the background)'),
    '--detach': () => tr('(항상 백그라운드로 실행합니다)', '(always runs in the background)'),
    '--name': () => tr('이름', 'Name'),
    '--rm': () => tr('끝나면 지우기', 'Remove when it exits'),
    '--restart': () => tr('재시작 정책', 'Restart policy'),
    '-p': () => tr('포트', 'Ports'),
    '--publish': () => tr('포트', 'Ports'),
    '-v': () => tr('볼륨', 'Volumes'),
    '--volume': () => tr('볼륨', 'Volumes'),
    '-e': () => tr('환경 변수', 'Environment'),
    '--env': () => tr('환경 변수', 'Environment'),
    '--network': () => tr('네트워크', 'Network'),
    '--network-alias': () => tr('네트워크 별칭', 'Network alias'),
    '-m': () => tr('메모리 제한', 'Memory limit'),
    '--memory': () => tr('메모리 제한', 'Memory limit'),
    '--cpus': () => tr('CPU 수', 'CPUs'),
    '-w': () => tr('작업 폴더', 'Working folder'),
    '--workdir': () => tr('작업 폴더', 'Working folder'),
    '-u': () => tr('사용자', 'User'),
    '--user': () => tr('사용자', 'User'),
    '--entrypoint': () => tr('진입점', 'Entrypoint'),
    '-h': () => tr('호스트 이름', 'Host name'),
    '--hostname': () => tr('호스트 이름', 'Host name'),
    '--env-file': () => tr('env 파일', 'Env file'),
    '-l': () => tr('라벨', 'Labels'),
    '--label': () => tr('라벨', 'Labels'),
    '--health-cmd': () => tr('상태 검사 명령', 'Health check command'),
    '--health-interval': () => tr('상태 검사 간격', 'Health check interval'),
    '--gpus': () => tr('GPU 모두 쓰기', 'Use all GPUs'),
    '-i': () => tr('입력과 터미널 열어 두기', 'Keep input and a terminal open'),
    '--interactive': () => tr('입력과 터미널 열어 두기', 'Keep input and a terminal open'),
    '-t': () => tr('입력과 터미널 열어 두기', 'Keep input and a terminal open'),
    '--tty': () => tr('입력과 터미널 열어 두기', 'Keep input and a terminal open'),
  }
  return map[option]?.()
}

/**
 * 추가 옵션 낱말들을 검사한다. 값을 받는 옵션 뒤에는 값이 꼭 있어야 하고(없으면 이미지가 값으로
 * 먹힌다), 옵션이 아닌 맨 낱말은 받지 않는다(이미지로 읽힌다). 모르는 옵션은 값을 받는지 알 수 없어 거부한다.
 */
export function checkExtra(tokens: readonly string[]): void {
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] ?? ''
    const eq = token.indexOf('=')
    const inline = eq > 0 && token.startsWith('--')
    const name = inline ? token.slice(0, eq) : token
    if (!name.startsWith('-')) {
      throw new FormError('extra', tr(`'${token}'은(는) 옵션이 아닙니다. 이미지와 명령은 다른 칸에 적습니다.`, `'${token}' isn't an option. The image and command have their own fields.`))
    }
    const own = fieldFor(name)
    if (own) throw new FormError('extra', tr(`${name}은(는) '${own}' 칸을 쓰세요.`, `Use the '${own}' field for ${name}.`))
    if (VALUE_OPTIONS.has(name)) {
      if (!inline) {
        const value = tokens[i + 1]
        if (value === undefined || value.startsWith('-')) {
          throw new FormError('extra', tr(`${name} 뒤에 값이 없습니다.`, `${name} needs a value after it.`))
        }
        i++
      }
    } else if (!FLAG_OPTIONS.has(name) || inline) {
      throw new FormError('extra', tr(`${name}은(는) 모르는 옵션입니다(wslc run --help 참고).`, `${name} isn't a known option (see wslc run --help).`))
    }
  }
}

/** 고급 옵션을 검사해 인자로. 순서는 run_spec.rs push_args와 같다. */
export function advancedArgs(form: AdvancedForm): string[] {
  const network = word('network', form.network)
  const networkAlias = word('networkAlias', form.networkAlias)
  if (networkAlias && !network) throw new FormError('networkAlias', tr('별칭은 네트워크를 고를 때만 쓸 수 있습니다.', 'An alias needs a network.'))
  const workdir = optional(form.workdir)
  if (workdir && !workdir.startsWith('/')) {
    throw new FormError('workdir', tr('컨테이너 안의 경로라 /로 시작해야 합니다.', "It's a path inside the container, so it starts with /."))
  }
  const envFile = optional(form.envFile)
  if (envFile?.startsWith('-')) throw new FormError('envFile', tr('파일 경로가 아닙니다.', 'Not a file path.'))
  let extra: string[]
  try {
    extra = splitCommand(form.extra ?? '')
  } catch (error) {
    throw new FormError('extra', (error as Error).message)
  }
  checkExtra(extra)
  const healthCmd = optional(form.healthCmd)
  if (healthCmd?.startsWith('-')) {
    throw new FormError('healthCmd', tr('-로 시작할 수 없습니다(옵션으로 읽힙니다).', "It can't start with - (it would be read as an option)."))
  }
  const pairs: [string, string | undefined][] = [
    ['--network', network],
    ['--network-alias', networkAlias],
    ['--memory', checkMemory(form.memory)],
    ['--cpus', checkCpus(form.cpus)],
    ['--workdir', workdir],
    ['--user', word('user', form.user)],
    ['--entrypoint', word('entrypoint', form.entrypoint)],
    ['--hostname', word('hostname', form.hostname)],
    ['--env-file', envFile],
    ['--health-cmd', healthCmd],
    ['--health-interval', checkDuration('healthInterval', form.healthInterval)],
  ]
  const args: string[] = []
  for (const [flag, value] of pairs) if (value !== undefined) args.push(flag, value)
  for (const label of (form.labels ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) args.push('--label', checkLabel(label))
  if (form.gpus) args.push('--gpus', 'all')
  if (form.interactive) args.push('--interactive', '--tty')
  args.push(...extra)
  return args
}

export function runArgs(form: RunForm): string[] {
  let image: string
  try {
    image = checkImageRef(form.image)
  } catch (error) {
    throw new FormError('image', (error as Error).message)
  }
  const args = ['run', '--detach']
  const name = form.name?.trim()
  if (name) args.push('--name', checkName('name', name))
  for (const port of lines(form.ports ?? '')) args.push('--publish', checkPort(port))
  for (const volume of (form.volumes ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) args.push('--volume', checkVolume(volume))
  for (const env of (form.env ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) args.push('--env', checkEnv(env))
  if (form.restart && form.restart !== 'no') args.push('--restart', form.restart)
  if (form.removeOnExit) {
    if (form.restart && form.restart !== 'no') {
      throw new FormError('restart', tr('끝나면 지우기와 재시작 정책은 함께 쓸 수 없습니다.', "Remove on exit can't be combined with a restart policy."))
    }
    args.push('--rm')
  }
  if (form.advanced) args.push(...advancedArgs(form.advanced))
  args.push(image)
  args.push(...splitCommand(form.command ?? ''))
  return args
}

function fieldPath(field: FormField, path: string): string {
  try {
    return checkHostPath(path)
  } catch (error) {
    throw new FormError(field, (error as Error).message)
  }
}

export interface BuildForm {
  context: string
  dockerfile?: string
  tag?: string
  buildArgs?: string
  target?: string
  noCache?: boolean
}

export function buildArgs(form: BuildForm): string[] {
  const args = ['build', '--progress', 'plain']
  const tag = form.tag?.trim()
  if (tag) {
    try {
      args.push('--tag', checkImageRef(tag))
    } catch (error) {
      throw new FormError('tag', (error as Error).message)
    }
  }
  if (form.dockerfile?.trim()) args.push('--file', fieldPath('dockerfile', form.dockerfile.trim()))
  for (const line of (form.buildArgs ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
    const key = line.split('=')[0] ?? ''
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      throw new FormError('buildArgs', tr(`'${key}'은(는) 인자 이름으로 쓸 수 없습니다.`, `'${key}' can't be used as an argument name.`))
    }
    args.push('--build-arg', line)
  }
  const target = form.target?.trim()
  if (target) {
    if (target.startsWith('-') || /\s/.test(target)) {
      throw new FormError('target', tr(`'${target}'은(는) 단계 이름으로 쓸 수 없습니다.`, `'${target}' can't be used as a stage name.`))
    }
    args.push('--target', target)
  }
  if (form.noCache) args.push('--no-cache')
  if (!form.context.trim()) throw new FormError('context', tr('빌드 컨텍스트 폴더를 고르세요.', 'Choose a build context folder.'))
  args.push(fieldPath('context', form.context.trim()))
  return args
}

export type VolumeDriver = 'guest' | 'vhd'

export function volumeArgs(form: { name?: string; driver: VolumeDriver; size?: string }): string[] {
  const args = ['volume', 'create', '--driver', form.driver]
  const name = form.name?.trim() ?? ''
  if (name) checkName('name', name)
  if (form.driver === 'vhd') {
    const size = form.size?.trim() ?? ''
    if (!size) throw new FormError('size', tr('vhd 볼륨은 크기가 필요합니다 (예: 10GB)', 'A vhd volume needs a size (e.g. 10GB)'))
    const bytes = parseSize(size.replace(/^(\d+(?:\.\d+)?)\s*([KMGT])$/i, '$1$2B'))
    if (bytes === undefined || bytes <= 0) throw new FormError('size', tr(`크기 형식이 아닙니다: ${size}`, `Not a valid size: ${size}`))
    args.push('--opt', `SizeBytes=${bytes}`)
  }
  if (name) args.push(name)
  return args
}

function validCidr(text: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(text)
  return !!m && m.slice(1, 5).every((p) => Number(p) <= 255) && Number(m[5]) <= 32
}

function validIp(text: string): boolean {
  const parts = text.split('.')
  return parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)
}

export function networkArgs(form: { name: string; subnet?: string; gateway?: string; internal?: boolean }): string[] {
  const name = form.name.trim()
  if (!name) throw new FormError('name', tr('이름을 입력하세요.', 'Enter a name.'))
  checkName('name', name)
  if ((BUILTIN_NETWORKS as readonly string[]).includes(name)) {
    throw new FormError('name', tr('기본 네트워크 이름은 쓸 수 없습니다.', "Can't use a built-in network name."))
  }
  const args = ['network', 'create']
  const subnet = form.subnet?.trim() ?? ''
  const gateway = form.gateway?.trim() ?? ''
  if (subnet) {
    if (!validCidr(subnet)) {
      throw new FormError('subnet', tr(`'${subnet}'은(는) CIDR 형식이 아닙니다. 예: 172.30.0.0/16`, `'${subnet}' isn't in CIDR form. Example: 172.30.0.0/16`))
    }
    args.push('--subnet', subnet)
  }
  if (gateway) {
    if (!subnet) throw new FormError('gateway', tr('게이트웨이를 쓰려면 서브넷도 정하세요.', 'Set a subnet to use a gateway.'))
    if (!validIp(gateway)) throw new FormError('gateway', tr(`IP 주소 형식이 아닙니다: ${gateway}`, `Not an IP address: ${gateway}`))
    args.push('--gateway', gateway)
  }
  if (form.internal) args.push('--internal')
  args.push(name)
  return args
}
