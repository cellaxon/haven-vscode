// wslc 버전에 따라 쓸 수 있는 기능. 확장과 webview가 같은 규칙을 쓴다.

import type { RestartPolicy } from './protocol'

/** `on-failure[:N]`·`unless-stopped`를 받는 첫 wslc 버전(그 전에는 no와 always만 받고 나머지는 오류). */
export const ALL_RESTART_POLICIES_SINCE = '3.1.0'

/** `3.1.0.0` ≥ `3.1.0`처럼 숫자로 비교한다. 버전을 읽지 못하면 false(없는 기능을 쓰지 않게). */
export function versionAtLeast(version: string | undefined, minimum: string): boolean {
  if (!version || !/^\d+(\.\d+)*$/.test(version)) return false
  const a = version.split('.').map(Number)
  const b = minimum.split('.').map(Number)
  for (let i = 0; i < b.length; i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0)
    if (diff !== 0) return diff > 0
  }
  return true
}

/** wslc가 이 재시작 정책을 받는가. Docker 엔진은 모두 받으므로 묻지 않는다. */
export function wslcSupportsRestart(policy: RestartPolicy, wslcVersion: string | undefined): boolean {
  return policy === 'no' || policy === 'always' || versionAtLeast(wslcVersion, ALL_RESTART_POLICIES_SINCE)
}
