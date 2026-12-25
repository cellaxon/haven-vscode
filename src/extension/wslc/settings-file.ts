// wslc 사용자 설정 파일(`%LOCALAPPDATA%\wslc\settings.yaml`)을 읽고 고친다(wslc-core wslc_settings.rs 이식).
// 공식 문서: https://learn.microsoft.com/windows/wsl/wsl-container-settings
//
// 사용자가 손으로 고친 파일이므로 통째로 다시 쓰지 않는다. 주석·빈 줄·모르는 키를 그대로 두고,
// 바꾸려는 키의 줄만 고친다. `wslc settings`가 만드는 틀은 모든 키가 주석(`# cpuCount: default`)으로
// 들어 있으므로, 그 줄이 있으면 주석을 풀어 값을 넣는다. 값이 `default`이거나 키가 없으면 wslc 기본값이다.
// `session.*` 설정은 세션이 시작될 때 읽히므로 바꾼 뒤 세션을 다시 시작해야 적용된다.

import { copyFile, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tr } from '../../shared/i18n'

export const SESSION_KEYS = ['cpuCount', 'memorySize', 'maxStorageSize', 'idleTimeout'] as const
export type SessionKey = (typeof SESSION_KEYS)[number]

export function settingsPath(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'wslc', 'settings.yaml') : undefined
}

export function keyLabel(key: SessionKey | 'storagePath'): string {
  switch (key) {
    case 'cpuCount':
      return tr('CPU 수', 'CPUs')
    case 'memorySize':
      return tr('메모리 한도', 'Memory limit')
    case 'maxStorageSize':
      return tr('디스크 한도', 'Disk limit')
    case 'idleTimeout':
      return tr('유휴 종료(초)', 'Idle timeout (s)')
    case 'storagePath':
      return tr('저장 위치', 'Storage location')
  }
}

/** wslc 크기 값(`500GB`, `8g`, `1048576`)을 바이트로. 단위는 1024배수, 단위가 없으면 바이트, 최소 1MB. */
export function parseWslcSize(text: string): number {
  const m = /^\s*(\d+)\s*([A-Za-z]*)\s*$/.exec(text)
  if (!m?.[1]) throw new Error(tr(`크기 형식이 아닙니다: ${JSON.stringify(text)} (예: 500GB)`, `Not a valid size: ${JSON.stringify(text)} (example: 500GB)`))
  const shifts: Record<string, number> = { '': 0, B: 0, K: 10, KB: 10, M: 20, MB: 20, G: 30, GB: 30, T: 40, TB: 40, P: 50, PB: 50 }
  const shift = shifts[(m[2] ?? '').toUpperCase()]
  if (shift === undefined) throw new Error(tr(`알 수 없는 단위: ${JSON.stringify(m[2])} (B, KB, MB, GB, TB, PB)`, `Unknown unit: ${JSON.stringify(m[2])} (B, KB, MB, GB, TB, PB)`))
  const bytes = Number(m[1]) * 2 ** shift
  if (!Number.isSafeInteger(bytes)) throw new Error(tr(`값이 너무 큽니다: ${JSON.stringify(text)}`, `Value is too large: ${JSON.stringify(text)}`))
  if (bytes < 2 ** 20) throw new Error(tr('1MB 이상이어야 합니다.', 'Must be at least 1MB.'))
  return bytes
}

/** 값을 검사하고 파일에 쓸 꼴로 바꾼다. 빈 값과 `default`는 undefined(기본값). */
export function normalizeSetting(key: SessionKey, value: string): string | undefined {
  const v = value.trim()
  if (!v || v.toLowerCase() === 'default') return undefined
  if (key === 'cpuCount' || key === 'idleTimeout') {
    if (!/^\d+$/.test(v) || Number(v) < 1 || Number(v) > 2 ** 32 - 1) throw new Error(tr(`${keyLabel(key)}: 1 이상의 정수를 넣으세요.`, `${keyLabel(key)}: Enter a whole number of 1 or more.`))
    return String(Number(v))
  }
  try {
    parseWslcSize(v)
  } catch (error) {
    throw new Error(`${keyLabel(key)}: ${(error as Error).message}`)
  }
  return v
}

/** `session:` 블록의 (머리 줄, 끝(다음 최상위 줄 또는 파일 끝)). */
function sessionBlock(lines: readonly string[]): [number, number] | undefined {
  const start = lines.findIndex((l) => {
    const t = l.trimEnd()
    return t === 'session:' || (t.startsWith('session:') && t.slice(8).trimStart().startsWith('#'))
  })
  if (start < 0) return undefined
  const rel = lines.slice(start + 1).findIndex((l) => {
    const indented = l.startsWith(' ') || l.startsWith('\t')
    return !indented && l.trim() !== '' && !l.trimStart().startsWith('#')
  })
  return [start, rel < 0 ? lines.length : start + 1 + rel]
}

/** 들여쓴 `key: value` 줄(주석 아님)의 키와 값. 값 뒤 주석은 뗀다. */
function keyValue(line: string): [string, string] | undefined {
  const body = line.trimStart()
  if (body.startsWith('#') || body.length === line.length) return undefined
  const colon = body.indexOf(':')
  if (colon < 0) return undefined
  let value = body.slice(colon + 1)
  const hash = value.indexOf(' #')
  if (hash >= 0) value = value.slice(0, hash)
  return [body.slice(0, colon).trim(), value.trim()]
}

/** `# key: ...` 꼴의 주석 줄이면 그 키. */
function commentedKey(line: string): string | undefined {
  const rest = line.trimStart()
  if (!rest.startsWith('#')) return undefined
  const body = rest.slice(1).trimStart()
  const colon = body.indexOf(':')
  if (colon < 0) return undefined
  const key = body.slice(0, colon).trim()
  return /^[A-Za-z0-9]+$/.test(key) ? key : undefined
}

function unquote(value: string): string {
  const v = value.trim()
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1)
  return v
}

export class SettingsText {
  text: string
  /** 파일이 UTF-8 BOM으로 시작했는가(쓸 때 되돌린다). 그대로 두면 첫 줄의 `session:`을 못 찾아 블록이 둘이 된다. */
  private bom: boolean

  constructor(text = '') {
    this.bom = text.startsWith('\uFEFF')
    this.text = this.bom ? text.slice(1) : text
  }

  /** 없으면 빈 파일로 본다. */
  static async read(path: string): Promise<SettingsText> {
    try {
      return new SettingsText(await readFile(path, 'utf8'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new SettingsText()
      throw error
    }
  }

  /** `session: { cpuCount: 4 }`처럼 한 줄(flow) 형식인가. 그러면 고치지 않는다. */
  get flowStyle(): boolean {
    return this.text.split(/\r?\n/).some((l) => {
      if (!l.startsWith('session:')) return false
      const rest = l.slice(8).trim()
      return rest !== '' && !rest.startsWith('#')
    })
  }

  /** `session:` 아래 키의 값. 주석 처리됐거나 `default`면 undefined. */
  get(key: SessionKey | 'storagePath'): string | undefined {
    const lines = this.text.split(/\r?\n/)
    const block = sessionBlock(lines)
    if (!block) return undefined
    for (const line of lines.slice(block[0] + 1, block[1])) {
      const kv = keyValue(line)
      if (kv && kv[0] === key) {
        const v = unquote(kv[1])
        return v && v.toLowerCase() !== 'default' ? v : undefined
      }
    }
    return undefined
  }

  /**
   * 키의 값을 바꾼다. undefined면 기본값으로 돌린다(줄을 주석 처리). 다른 줄은 손대지 않는다.
   * 한 줄 형식 파일은 고치지 않는다: 블록을 하나 더 붙이면 같은 키가 두 번 나와 wslc가 설정 전체를 기본값으로 처리한다.
   */
  set(key: SessionKey, value: string | undefined): void {
    if (this.flowStyle) {
      throw new Error(
        tr(
          '설정 파일의 session 항목이 한 줄 형식이라 고칠 수 없습니다. 설정 파일을 직접 열어 고치세요.',
          "The session entry in the settings file is on one line (flow style), so it can't be edited here. Open the settings file and edit it directly.",
        ),
      )
    }
    const newline = this.text.includes('\r\n') ? '\r\n' : '\n'
    const hadTrailing = this.text === '' || this.text.endsWith('\n')
    const lines = this.text === '' ? [] : this.text.replace(/\r?\n$/, '').split(/\r?\n/)
    let block = sessionBlock(lines)
    if (!block) {
      if (value === undefined) return
      if (lines.length > 0 && lines[lines.length - 1]?.trim() !== '') lines.push('')
      lines.push('session:')
      block = [lines.length - 1, lines.length]
    }
    const [start, end] = block
    const indent =
      lines
        .slice(start + 1, end)
        .map((l) => {
          const body = l.trimStart()
          return body ? l.slice(0, l.length - body.length) : ''
        })
        .find((i) => i !== '') ?? '  '
    let active = -1
    let commented = -1
    for (let i = start + 1; i < end; i++) {
      const line = lines[i] ?? ''
      if (active < 0 && keyValue(line)?.[0] === key) active = i
      if (commented < 0 && commentedKey(line) === key) commented = i
    }
    if (value !== undefined) {
      const at = active >= 0 ? active : commented
      if (at >= 0) lines[at] = `${indent}${key}: ${value}`
      else lines.splice(start + 1, 0, `${indent}${key}: ${value}`)
    } else if (active >= 0) {
      lines[active] = `${indent}# ${key}: default`
    }
    this.text = lines.join(newline) + (hadTrailing ? newline : '')
  }

  /** 다른 프로그램이 반쯤 쓴 파일을 읽지 않도록 임시 파일에 쓰고 바꿔 넣는다. 처음 고칠 때는 원본을 `.bak`으로 남긴다. */
  async write(path: string): Promise<void> {
    await mkdir(dirname(path), { recursive: true })
    const backup = `${path}.bak`
    const exists = await stat(path).then(() => true, () => false)
    const hasBackup = await stat(backup).then(() => true, () => false)
    if (exists && !hasBackup) await copyFile(path, backup)
    const tmp = `${path}.tmp`
    await writeFile(tmp, (this.bom ? '\uFEFF' : '') + this.text, 'utf8')
    await rename(tmp, path)
  }
}
