// 컨테이너 안 경로(POSIX) 도우미. 확장과 webview가 함께 쓴다.

/** `"/a/b" + "c"` → `/a/b/c` */
export function joinContainerPath(dir: string, name: string): string {
  return dir.endsWith('/') ? `${dir}${name}` : `${dir}/${name}`
}

export function parentContainerPath(path: string): string {
  const trimmed = path.replace(/\/+$/, '')
  const ix = trimmed.lastIndexOf('/')
  return ix <= 0 ? '/' : trimmed.slice(0, ix)
}

/** `.`·`..`을 풀고 중복 `/`를 없앤다. 절대 경로가 아니면 그대로. */
export function normalizeContainerPath(path: string): string {
  if (!path.startsWith('/')) {
    return path
  }
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  return `/${parts.join('/')}`
}

/** 커널이 만든 가상 파일 시스템(올리기를 막는다). */
export function isVirtualPath(path: string): boolean {
  return ['/proc', '/sys', '/dev'].some((p) => path === p || path.startsWith(`${p}/`))
}
