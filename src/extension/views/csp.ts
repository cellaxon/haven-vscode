// webview 콘텐츠 보안 정책. VS Code API에 의존하지 않게 따로 두어 시험한다.

export function contentSecurityPolicy(cspSource: string, nonce: string): string {
  return [
    "default-src 'none'",
    `img-src ${cspSource} data:`,
    `font-src ${cspSource}`,
    `style-src ${cspSource} 'unsafe-inline'`,
    // 진입 번들이 공용 청크를 import하므로 webview 자원 경로도 허용한다(그 경로는 dist/webview뿐이다).
    `script-src 'nonce-${nonce}' ${cspSource}`,
    "connect-src 'none'",
    "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join('; ')
}
