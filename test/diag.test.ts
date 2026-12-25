// diag.rs 시험의 표본을 그대로 옮겼다.
import { describe, expect, it } from 'vitest'
import { maskPersonal, personalFromEnv, type Personal } from '../src/extension/diag'

const p: Personal = { profile: 'C:\\Users\\Kim Lee', user: 'kimlee', computer: 'KIM-DESKTOP', domain: 'CONTOSO' }

describe('maskPersonal', () => {
  it('masks the profile in all path forms, only at a path end', () => {
    expect(maskPersonal('C:\\Users\\Kim Lee\\x c:/users/kim lee/y {"p":"C:\\\\Users\\\\Kim Lee\\\\z"}', p)).toBe(
      '%USERPROFILE%\\x %USERPROFILE%/y {"p":"%USERPROFILE%\\\\z"}',
    )
    expect(maskPersonal('C:\\Users\\Kim Leeson\\x', p)).toBe('C:\\Users\\<user>\\x')
  })
  it('masks names as words and other users folders', () => {
    expect(maskPersonal('cp D:\\Users\\park\\b /home/kimlee/c on KIM-DESKTOP as CONTOSO\\x', p)).toBe(
      'cp D:\\Users\\<user>\\b /home/<user>/c on <computer> as <domain>\\x',
    )
    expect(maskPersonal('kimleex and xkimlee stay', p)).toBe('kimleex and xkimlee stay')
  })
  it('keeps common folders and common or short names', () => {
    expect(maskPersonal('C:\\Users\\Public\\x', p)).toBe('C:\\Users\\Public\\x')
    const common: Personal = { user: 'admin', computer: 'PC' }
    expect(maskPersonal('admin on PC', common)).toBe('admin on PC')
  })
  it('masks OneDrive organization folders', () => {
    expect(maskPersonal('%USERPROFILE%\\OneDrive - Contoso Ltd\\docs', p)).toBe('%USERPROFILE%\\OneDrive - <organization>\\docs')
  })
  it('reads the environment and drops a domain equal to the computer', () => {
    expect(personalFromEnv({ USERNAME: 'a', COMPUTERNAME: 'PC1', USERDOMAIN: 'pc1' })).toEqual({ user: 'a', computer: 'PC1' })
  })
})
