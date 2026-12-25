import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { normalizeSetting, parseWslcSize, SettingsText } from '../src/extension/wslc/settings-file'

/** `wslc settings`가 만드는 틀(wslc 3.0.5, wslc_settings.rs 시험과 같음). */
const TEMPLATE = `# wslc user settings
# https://aka.ms/wslc-settings
session:
  # Number of virtual CPUs allocated to the session (e.g. 4 default: all available CPUs)
  # cpuCount: default
  # Memory limit for the session (e.g. 2GB default: half of available memory)
  # memorySize: default
  # Maximum disk image size (e.g. 500GB default: 1TB)
  # maxStorageSize: default
  # Seconds an idle session VM stays running before it is torn down (default: 30)
  # idleTimeout: default
# Credential storage backend: "wincred" or "file" (default: wincred)
# credentialStore: wincred
`

describe('wslc settings file', () => {
  it('uncomments the template line and keeps everything else', () => {
    const s = new SettingsText(TEMPLATE)
    expect(s.get('cpuCount')).toBeUndefined()
    s.set('cpuCount', '4')
    expect(s.text).toBe(TEMPLATE.replace('  # cpuCount: default', '  cpuCount: 4'))
    expect(s.get('cpuCount')).toBe('4')
    s.set('cpuCount', undefined)
    expect(s.text).toBe(TEMPLATE.replace('  # cpuCount: default', '  # cpuCount: default'))
  })

  it('edits an existing value, keeps CRLF and adds a block when missing', () => {
    const crlf = 'session:\r\n  maxStorageSize: 100GB # mine\r\n  memorySize: 8GB\r\n'
    const s = new SettingsText(crlf)
    expect(s.get('maxStorageSize')).toBe('100GB')
    s.set('memorySize', '4GB')
    expect(s.text).toBe('session:\r\n  maxStorageSize: 100GB # mine\r\n  memorySize: 4GB\r\n')
    const empty = new SettingsText('# only a comment\n')
    empty.set('idleTimeout', '60')
    expect(empty.text).toBe('# only a comment\n\nsession:\n  idleTimeout: 60\n')
    const none = new SettingsText('')
    none.set('cpuCount', undefined)
    expect(none.text).toBe('')
  })

  it('refuses flow-style session blocks', () => {
    const s = new SettingsText('session: { cpuCount: 4 }\n')
    expect(s.flowStyle).toBe(true)
    expect(() => s.set('cpuCount', '2')).toThrow()
  })

  it('validates values like wslc', () => {
    expect(parseWslcSize('500GB')).toBe(500 * 2 ** 30)
    expect(parseWslcSize('8g')).toBe(8 * 2 ** 30)
    expect(() => parseWslcSize('512')).toThrow()
    expect(() => parseWslcSize('5XB')).toThrow()
    expect(normalizeSetting('cpuCount', ' 004 ')).toBe('4')
    expect(normalizeSetting('memorySize', 'default')).toBeUndefined()
    expect(() => normalizeSetting('idleTimeout', '0')).toThrow()
    expect(() => normalizeSetting('maxStorageSize', '10')).toThrow()
  })

  it('writes through a temp file and keeps one .bak of the original', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'haven-settings-'))
    const path = join(dir, 'settings.yaml')
    writeFileSync(path, TEMPLATE)
    const s = await SettingsText.read(path)
    s.set('memorySize', '4GB')
    await s.write(path)
    s.set('memorySize', '6GB')
    await s.write(path)
    expect(readFileSync(path, 'utf8')).toContain('  memorySize: 6GB')
    expect(readFileSync(`${path}.bak`, 'utf8')).toBe(TEMPLATE)
    expect(existsSync(`${path}.tmp`)).toBe(false)
    expect((await SettingsText.read(join(dir, 'missing.yaml'))).text).toBe('')
  })
})
