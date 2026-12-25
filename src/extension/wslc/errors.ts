import { tr } from '../../shared/i18n'

/**
 * 화면은 `kind`로 안내 방식을 고르고 문구는 `message`를 그대로 쓴다.
 * - `notInstalled`: 실행 파일을 찾지 못함(설치 안내)
 * - `exit`: CLI가 0이 아닌 코드로 끝남. 문구는 CLI 출력 그대로(현지화되어 있으므로 해석하지 않는다)
 * - `timeout`·`cancelled`: 시간 초과·사용자 취소
 * - `parse`: 출력 형식이 예상과 다름(wslc 버전 변화)
 * - `invalid`: 실행 전에 인자 검사에서 거부
 */
export type WslcErrorKind = 'notInstalled' | 'spawn' | 'exit' | 'timeout' | 'cancelled' | 'parse' | 'invalid'

export class WslcError extends Error {
  readonly kind: WslcErrorKind
  readonly code: number | undefined

  constructor(kind: WslcErrorKind, message: string, code?: number) {
    super(message)
    this.name = 'WslcError'
    this.kind = kind
    this.code = code
  }

  static notInstalled(): WslcError {
    return new WslcError(
      'notInstalled',
      tr(
        'wslc를 찾을 수 없습니다. WSL 컨테이너 기능이 포함된 WSL이 설치되어 있는지 확인하세요.',
        "Can't find wslc. Make sure WSL with the WSL container feature is installed.",
      ),
    )
  }

  static timeout(seconds: number): WslcError {
    return new WslcError(
      'timeout',
      tr(`wslc 명령이 ${seconds}초 안에 끝나지 않아 중단했습니다.`, `The wslc command didn't finish within ${seconds} s and was stopped.`),
    )
  }

  static cancelled(): WslcError {
    return new WslcError('cancelled', tr('취소했습니다.', 'Cancelled.'))
  }

  static parse(detail: string): WslcError {
    return new WslcError(
      'parse',
      tr(
        `wslc 출력 형식이 예상과 다릅니다(지원하지 않는 버전일 수 있습니다): ${detail}`,
        `Unexpected wslc output (the version may be unsupported): ${detail}`,
      ),
    )
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}
