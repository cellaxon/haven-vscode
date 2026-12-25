// VS Code 안에서 도는 연기 시험(Extension Host). 상태를 바꾸는 명령은 부르지 않는다.
// - 확장이 켜지고 명령이 모두 등록되는가
// - wslc에 연결되는가(없으면 안내 상태가 되는가)
// - React 사이드바가 webview CSP 아래에서 실제로 떠서 ready를 보내는가
// - 컨테이너가 있으면 상세 패널이 열리는가
const assert = require('node:assert/strict')
const { writeFileSync } = require('node:fs')
const vscode = require('vscode')

async function waitFor(check, timeoutMs, label) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    if (await check()) return
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`timed out: ${label}`)
}

exports.run = async function run() {
  const extension = vscode.extensions.getExtension('cellaxon.haven-vscode')
  assert.ok(extension, 'extension is installed')
  await vscode.commands.executeCommand('haven.show.containers')
  const api = extension.isActive ? extension.exports : await extension.activate()
  assert.ok(extension.isActive, 'extension activated')

  const all = await vscode.commands.getCommands(true)
  const declared = extension.packageJSON.contributes.commands.map((c) => c.command)
  for (const command of declared) assert.ok(all.includes(command), `${command} is registered`)

  await waitFor(() => api.connection().status !== 'checking', 30_000, 'wslc check')
  const connection = api.connection()

  await vscode.commands.executeCommand('haven.sidebar.focus')
  await waitFor(() => api.sidebarReady(), 30_000, 'sidebar webview ready')

  let detail = 'skipped'
  if (connection.status === 'ready') {
    // 개수로는 '0개'와 '아직 읽지 않음'을 가를 수 없어, 첫 목록 조회가 끝났는지를 기다린다.
    await waitFor(() => api.containersLoaded(), 30_000, 'first container list')
    if (api.containerCount() > 0) {
      await vscode.commands.executeCommand('haven.show.usage')
      await vscode.commands.executeCommand('haven.show.containers')
      const id = api.containerIds()[0]
      if (id) {
        await vscode.commands.executeCommand('haven.openContainer', id)
        await waitFor(() => api.openDetailCount() === 1, 10_000, 'detail panel')
        await waitFor(() => api.readyDetailCount() === 1, 30_000, 'detail webview ready')
        detail = 'ready'
      }
    }
  }

  const evidence = { connection, containers: api.containerCount(), sidebarReady: api.sidebarReady(), detail }
  if (process.env.HAVEN_SMOKE_OUTPUT) writeFileSync(process.env.HAVEN_SMOKE_OUTPUT, JSON.stringify(evidence, null, 2))
  console.log('[haven smoke]', JSON.stringify(evidence))
}
