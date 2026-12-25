// 남에게 보낼 진단 기록 사본에서 개인 정보를 가린다(wslc-core diag.rs mask_personal 이식).
// 사용자 폴더 → %USERPROFILE%, 사용자·컴퓨터·도메인 이름 → <user>·<computer>·<domain>,
// 다른 사용자의 폴더(\Users\누구, /home/누구) → <user>, OneDrive 회사 폴더 이름 → <organization>.
// VS Code API에 의존하지 않는다.

export interface Personal {
  profile?: string
  user?: string
  computer?: string
  domain?: string
}

export function personalFromEnv(env: NodeJS.ProcessEnv = process.env): Personal {
  const v = (k: string) => (env[k]?.trim() ? env[k] : undefined)
  const computer = v('COMPUTERNAME')
  const domain = v('USERDOMAIN')
  const p: Personal = {}
  const profile = v('USERPROFILE')
  const user = v('USERNAME')
  if (profile) p.profile = profile
  if (user) p.user = user
  if (computer) p.computer = computer
  if (domain && (!computer || computer.toLowerCase() !== domain.toLowerCase())) p.domain = domain
  return p
}

// 가리는 동안은 글자가 없는 자리표를 쓴다. 다음 단계의 이름 찾기가 바꿔 넣은 말(`<user>`의 "user")에
// 다시 걸리지 않게. 끝에 보이는 말로 바꾼다.
const USER = ''
const COMPUTER = ''
const DOMAIN = ''
const PROFILE = ''
const ORG = ''

const COMMON = ['user', 'users', 'admin', 'administrator', 'owner', 'guest', 'docker', 'root', 'default', 'home', 'public', 'system']

/** 낱말로 가려도 되는 이름인가: 세 글자 이상이고 흔한 이름이 아니다. */
function maskableWord(name: string): boolean {
  return [...name].length >= 3 && !COMMON.includes(name.toLowerCase())
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 경로 끝에서만(다음 글자가 경로 구분자·따옴표·공백·끝): kim ≠ kimberly. */
function replacePath(text: string, needle: string, withText: string): string {
  return text.replace(new RegExp(`${escapeRegExp(needle)}(?=$|[\\\\/"'\\s,;:)\\]⏎])`, 'gi'), withText)
}

/** 낱말로만(앞뒤가 영숫자·`_`·`-`가 아님). */
function replaceWord(text: string, needle: string, withText: string): string {
  return text.replace(new RegExp(`(?<![\\p{L}\\p{N}_-])${escapeRegExp(needle)}(?![\\p{L}\\p{N}_-])`, 'giu'), withText)
}

const KEEP_FOLDERS = ['public', 'default', 'all users', 'defaultuser0', 'default user']

/** `marker` 바로 뒤의 경로 한 칸을 `<user>`로. 백슬래시 경로에서는 "Lee Park"처럼 빈칸 뒤 글자가 이어지면 이름이 이어진다. */
function maskAfter(text: string, marker: string): string {
  const backslash = marker.startsWith('\\')
  let out = ''
  let rest = text
  for (;;) {
    // toLowerCase()의 위치는 원문과 어긋날 수 있다(소문자가 더 긴 글자). 원문에서 대소문자를 가리지 않고 찾는다.
    const at = rest.search(new RegExp(escapeRegExp(marker), 'i'))
    if (at < 0) break
    const start = at + marker.length
    out += rest.slice(0, start)
    const tail = rest.slice(start)
    let end = tail.length
    for (let i = 0; i < tail.length; i++) {
      const c = tail[i] ?? ''
      const next = tail[i + 1] ?? ''
      const stop = /[\\/"'\n\r⏎,;:\])]/.test(c) || (c === ' ' && (!backslash || !/[\p{L}\p{N}]/u.test(next)))
      if (stop) {
        end = i
        break
      }
    }
    const segment = tail.slice(0, end).trimEnd()
    const keep = segment === '' || /^[-]/.test(segment) || KEEP_FOLDERS.includes(segment.toLowerCase())
    out += keep ? segment : USER
    rest = tail.slice(segment.length)
  }
  return out + rest
}

function maskOneDrive(text: string): string {
  return text.replace(/(OneDrive - )([^\\/"'\n\r⏎]+)/gi, (_, head: string) => `${head}${ORG}`)
}

export function maskPersonal(text: string, personal: Personal): string {
  let out = text
  const profile = personal.profile?.replace(/[\\/]+$/, '')
  if (profile && profile.length > 3) {
    // 백슬래시, 슬래시, JSON처럼 두 겹 백슬래시.
    for (const form of [profile, profile.replace(/\\/g, '/'), profile.replace(/\\/g, '\\\\')]) {
      out = replacePath(out, form, PROFILE)
    }
  }
  const names = (
    [
      [personal.computer, COMPUTER],
      [personal.domain, DOMAIN],
      [personal.user, USER],
    ] as [string | undefined, string][]
  )
    .filter((pair): pair is [string, string] => !!pair[0] && maskableWord(pair[0].trim()))
    .map(([name, withText]) => [name.trim(), withText] as const)
    // 긴 것부터(사용자 이름이 컴퓨터 이름의 일부인 경우: User / USER-PC).
    .sort((a, b) => b[0].length - a[0].length)
  for (const [name, withText] of names) out = replaceWord(out, name, withText)
  for (const marker of ['\\users\\', '\\\\users\\\\', '/users/', '/home/', '\\home\\']) out = maskAfter(out, marker)
  out = maskOneDrive(out)
  return out
    .replaceAll(USER, '<user>')
    .replaceAll(COMPUTER, '<computer>')
    .replaceAll(DOMAIN, '<domain>')
    .replaceAll(PROFILE, '%USERPROFILE%')
    .replaceAll(ORG, '<organization>')
}

/** 사본 머리에 적을 "무엇을 가렸는지". */
export function maskSummary(p: Personal): string {
  const state = (name: string | undefined) => (!name ? 'not set' : maskableWord(name) ? 'masked' : 'masked in paths only (too short or too common)')
  return `user folder: ${p.profile ? 'masked' : 'not set'}; user name: ${state(p.user)}; computer name: ${state(p.computer)}; domain: ${state(p.domain)}. Paths outside the user folder, container, image and registry names are kept.`
}
