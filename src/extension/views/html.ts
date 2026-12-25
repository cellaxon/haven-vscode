// webview HTML. 스크립트는 nonce가 붙은 번들 하나만, 스타일은 번들 CSS와 webview 자원 경로만 허용한다.
// 외부 연결(connect-src)은 막는다: webview는 확장과 메시지로만 이야기한다.

import { randomBytes } from 'node:crypto'
import * as vscode from 'vscode'
import { contentSecurityPolicy } from './csp'

export type Entry = 'sidebar' | 'detail'

export function webviewOptions(extensionUri: vscode.Uri): vscode.WebviewOptions {
  return {
    enableScripts: true,
    enableCommandUris: false,
    localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'dist', 'webview')],
  }
}

export function renderHtml(webview: vscode.Webview, extensionUri: vscode.Uri, entry: Entry, title: string, initial: unknown): string {
  const nonce = randomBytes(16).toString('base64')
  const root = vscode.Uri.joinPath(extensionUri, 'dist', 'webview')
  const script = webview.asWebviewUri(vscode.Uri.joinPath(root, `${entry}.js`))
  const shared = webview.asWebviewUri(vscode.Uri.joinPath(root, 'shared.css'))
  const style = webview.asWebviewUri(vscode.Uri.joinPath(root, `${entry}.css`))
  // 첫 화면을 바로 그리도록 시작 상태를 넣는다. `<`를 이스케이프해 `</script>`로 끊기지 않게 한다.
  const state = JSON.stringify(initial).replace(/</g, '\\u003c')
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy(webview.cspSource, nonce)}" />
    <link rel="stylesheet" href="${shared.toString()}" />
    <link rel="stylesheet" href="${style.toString()}" />
    <title>${escapeHtml(title)}</title>
  </head>
  <body data-haven-surface="${entry}">
    <div id="root"></div>
    <script nonce="${nonce}">window.__HAVEN_INITIAL__ = ${state};</script>
    <script type="module" nonce="${nonce}" src="${script.toString()}"></script>
  </body>
</html>`
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
}
