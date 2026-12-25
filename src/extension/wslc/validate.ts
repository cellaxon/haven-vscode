// 인자로 넘길 값 검사(wslc-core의 check_* 이식).
// 목록에서 받은 값만 넘기지만 webview는 신뢰 경계 밖이고, `-`로 시작하는 값이 `--force` 같은
// 옵션으로 읽히는 일을 막아야 하므로 실행 직전에 한 번 더 거른다.

import { tr } from '../../shared/i18n'
import { WslcError } from './errors'

const OBJECT_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/

/** 컨테이너·볼륨·네트워크 ID나 이름. */
export function checkObjectId(id: string): string {
  if (!OBJECT_ID.test(id)) {
    throw new WslcError('invalid', tr(`잘못된 개체 ID: ${JSON.stringify(id)}`, `Invalid object ID: ${JSON.stringify(id)}`))
  }
  return id
}

export function isObjectId(id: string): boolean {
  return OBJECT_ID.test(id)
}

/** 이미지 참조(`repo:tag`, `registry/repo@sha256:…`, ID). 비었거나 옵션처럼 보이거나 공백이 있으면 거부. */
export function checkImageRef(reference: string): string {
  const image = reference.trim()
  if (image.length === 0) {
    throw new WslcError('invalid', tr('이미지를 입력하세요.', 'Enter an image.'))
  }
  if (image.startsWith('-') || /\s/.test(image) || /[\u0000-\u001f]/.test(image)) {
    throw new WslcError('invalid', tr(`이미지 이름 형식이 아닙니다: ${image}`, `Not a valid image name: ${image}`))
  }
  return image
}

/** 컨테이너 안의 셸 절대 경로. 공백·따옴표 없이. */
export function checkShell(shell: string): string {
  if (!/^\/[A-Za-z0-9/_.-]+$/.test(shell)) {
    throw new WslcError(
      'invalid',
      tr(`셸 경로 형식이 아닙니다: ${JSON.stringify(shell)} (예: /bin/sh)`, `Not a valid shell path: ${JSON.stringify(shell)} (example: /bin/sh)`),
    )
  }
  return shell
}

/** 컨테이너 안 경로: 절대 경로이고 제어 문자가 없어야 한다. */
export function checkContainerPath(path: string): string {
  if (!path.startsWith('/') || /[\u0000-\u001f\u007f]/.test(path)) {
    throw new WslcError('invalid', tr(`컨테이너 경로 형식이 아닙니다: ${path}`, `Not a valid container path: ${path}`))
  }
  return path
}

/** 호스트 경로: 옵션처럼 보이거나 제어 문자가 있으면 거부. */
export function checkHostPath(path: string): string {
  if (path.length === 0 || path.startsWith('-') || /[\u0000-\u001f]/.test(path)) {
    throw new WslcError('invalid', tr(`파일 경로 형식이 아닙니다: ${path}`, `Not a valid file path: ${path}`))
  }
  return path
}

/**
 * 세션 이름. 기본 세션은 `wslc-cli-<Windows 사용자 이름>`이라 한글·공백이 들어갈 수 있으므로
 * 개체 ID보다 넓게 받는다. 셸을 거치지 않으므로 옵션처럼 보이거나 제어 문자가 있는 것만 막는다.
 */
export function checkSessionName(name: string): string {
  if (!name.trim() || name.startsWith('-') || /[\u0000-\u001f\u007f]/.test(name)) {
    throw new WslcError('invalid', tr(`세션 이름으로 쓸 수 없습니다: ${JSON.stringify(name)}`, `Not a valid session name: ${JSON.stringify(name)}`))
  }
  return name
}

/** 이 사용자의 wslc 기본 세션 이름(`wslc-cli-<사용자 이름>`). */
export function defaultSessionName(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.USERNAME ? `wslc-cli-${env.USERNAME}` : undefined
}

/** 레지스트리 서버 이름(`ghcr.io`, `localhost:5000`). */
export function checkServer(server: string): string {
  const value = server.trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]*(:\d{1,5})?(\/[A-Za-z0-9._/-]*)?$/.test(value)) {
    throw new WslcError('invalid', tr(`레지스트리 주소 형식이 아닙니다: ${value}`, `Not a valid registry address: ${value}`))
  }
  return value
}

export { joinContainerPath, normalizeContainerPath, parentContainerPath } from '../../shared/paths'
