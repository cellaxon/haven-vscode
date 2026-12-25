// Docker 엔진 객체의 키(Haven Desktop engine.rs). wslc 객체는 접두어가 없고, WSL 배포판 Docker Engine의
// 객체는 `docker@<배포판>::<키>`다. 확장과 webview가 함께 쓴다.

const PREFIX = 'docker@'
const SEP = '::'

export function qualify(distro: string, key: string): string {
  return key ? `${PREFIX}${distro}${SEP}${key}` : ''
}

/** 접두어가 붙은 키면 [배포판, 원래 키]. */
export function splitKey(key: string): [string, string] | undefined {
  if (!key.startsWith(PREFIX)) return undefined
  const rest = key.slice(PREFIX.length)
  const at = rest.indexOf(SEP)
  return at < 0 ? undefined : [rest.slice(0, at), rest.slice(at + SEP.length)]
}

/** 화면에 보일 이름(접두어를 뗀 것). */
export function displayKey(key: string): string {
  return splitKey(key)?.[1] ?? key
}

export function distroOf(key: string): string | undefined {
  return splitKey(key)?.[0]
}
