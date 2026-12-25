// VS Code webview API 연결. `acquireVsCodeApi`는 한 번만 부를 수 있으므로 여기서만 부른다.

import { useEffect, useRef } from 'react'
import type { HostMessage, Request } from '../../../src/shared/protocol'
import { setLocale, type Locale } from '../../../src/shared/i18n'
import type { Palette } from '../../../src/shared/model'

interface VsCodeApi {
  postMessage(message: unknown): void
  getState(): unknown
  setState(state: unknown): void
}

declare global {
  function acquireVsCodeApi(): VsCodeApi
  interface Window {
    __HAVEN_INITIAL__?: unknown
  }
}

// 브라우저에서 화면만 열어 볼 때(개발)도 멈추지 않게 한다.
const api: VsCodeApi =
  typeof acquireVsCodeApi === 'function'
    ? acquireVsCodeApi()
    : { postMessage: (m) => console.debug('[haven] →', m), getState: () => undefined, setState: () => undefined }

export function send(request: Request): void {
  api.postMessage(request)
}

export function initial<T>(): T | undefined {
  return window.__HAVEN_INITIAL__ as T | undefined
}

/** 화면 상태(고른 탭, 접은 묶음 등)를 webview를 다시 그려도 남게 저장한다. */
export function loadViewState<T extends object>(fallback: T): T {
  const saved = api.getState()
  return saved && typeof saved === 'object' ? { ...fallback, ...(saved as Partial<T>) } : fallback
}

export function saveViewState(state: object): void {
  api.setState(state)
}

/** 저장한 화면 상태의 일부만 바꾼다(여러 부분이 같은 저장소를 나눠 쓸 때). */
export function updateViewState(partial: object): void {
  const saved = api.getState()
  api.setState({ ...(saved && typeof saved === 'object' ? saved : {}), ...partial })
}

/** 확장이 보낸 메시지를 받는다. 화면의 뿌리(App)만 `announce`로 준비됐음을 알린다(한 번만). */
export function useHostMessages(handler: (message: HostMessage) => void, announce = false): void {
  const ref = useRef(handler)
  ref.current = handler
  useEffect(() => {
    const listener = (event: MessageEvent) => {
      const data = event.data as HostMessage | undefined
      if (data && typeof data === 'object' && typeof data.type === 'string') ref.current(data)
    }
    window.addEventListener('message', listener)
    if (announce) send({ type: 'ready' })
    return () => window.removeEventListener('message', listener)
  }, [announce])
}

/** 언어와 팔레트를 문서에 반영한다. 언어는 렌더 전에 정해야 하므로 렌더 중에 불러도 된다. */
export function applySettings(settings: { locale: Locale; palette: Palette }): void {
  setLocale(settings.locale)
  document.documentElement.lang = settings.locale
  document.body.dataset.palette = settings.palette
}
