// 격리된 VS Code Extension Host 안에서 전체 명령·사이드바·상세 패널·터미널·설정 핫리로드를 검증한다.
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')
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
  const containerName = process.env.HAVEN_E2E_CONTAINER || `haven-vs-e2e-${process.pid}`
  const workspaceDir = process.env.HAVEN_E2E_WORKSPACE || ''
  const wslcExe = process.env.HAVEN_E2E_WSLC || 'wslc.exe'
  const wslcEnv = { ...process.env, WSL_UTF8: '1' }

  const extension = vscode.extensions.getExtension('cellaxon.haven-vscode')
  assert.ok(extension, 'extension is installed')
  const api = extension.isActive ? extension.exports : await extension.activate()
  assert.ok(extension.isActive, 'extension activated')

  const all = await vscode.commands.getCommands(true)
  const declared = extension.packageJSON.contributes.commands.map((c) => c.command)
  for (const command of declared) assert.ok(all.includes(command), `${command} is registered`)

  await waitFor(() => api.connection().status !== 'checking', 30_000, 'wslc connection check')
  assert.equal(api.connection().status, 'ready', 'wslc should connect cleanly')

  await vscode.commands.executeCommand('haven.sidebar.focus')
  await waitFor(() => api.sidebarReady(), 30_000, 'sidebar webview ready')

  // 모든 사이드바 페이지 명령 순회
  for (const page of ['containers', 'images', 'volumes', 'networks', 'ports', 'activity', 'usage', 'system']) {
    await vscode.commands.executeCommand(`haven.show.${page}`)
  }

  // 모달 대화 상자 없이 폼을 여는 명령들
  await vscode.commands.executeCommand('haven.runContainer')
  await vscode.commands.executeCommand('haven.pullImage')
  await vscode.commands.executeCommand('haven.createVolume')
  await vscode.commands.executeCommand('haven.createNetwork')
  if (workspaceDir) {
    await vscode.commands.executeCommand('haven.buildImage', vscode.Uri.file(join(workspaceDir, 'Dockerfile')))
    await vscode.commands.executeCommand('haven.composeUp', vscode.Uri.file(join(workspaceDir, 'compose.yaml')))
  }
  await vscode.commands.executeCommand('haven.show.containers')

  let containerId = ''
  let detailReady = false
  let terminalOpened = false
  let hotReloaded = false

  try {
    containerId = execFileSync(wslcExe, ['run', '-d', '--name', containerName, 'alpine:3.20', 'sh', '-c', 'echo hi-vscode; sleep 180'], {
      encoding: 'utf8',
      env: wslcEnv,
    })
      .trim()
      .split(/\r?\n/)
      .pop()
    assert.ok(containerId && /^[0-9a-f]{12,}$/.test(containerId), `expected container id, got ${containerId}`)

    await waitFor(() => api.containerIds().includes(containerId), 20_000, 'live container added to store')

    // 상세 패널 + 탭 명령
    await vscode.commands.executeCommand('haven.openContainer', containerId)
    await waitFor(() => api.openDetailCount() === 1, 10_000, 'detail panel opened')
    await waitFor(() => api.readyDetailCount() === 1, 30_000, 'detail webview ready')
    detailReady = true

    await vscode.commands.executeCommand('haven.showContainerLogs', containerId)
    await vscode.commands.executeCommand('haven.browseFiles', containerId)

    // 통합 터미널 열기 확인
    await vscode.commands.executeCommand('haven.openTerminal', containerId)
    await waitFor(() => vscode.window.terminals.some((t) => t.name.includes(`Haven: ${containerName}`)), 10_000, 'container terminal created')
    terminalOpened = true
    for (const t of vscode.window.terminals) {
      if (t.name.includes(`Haven: ${containerName}`)) t.dispose()
    }

    // 기타 비파괴 명령
    await vscode.commands.executeCommand('haven.showLog')
    await vscode.commands.executeCommand('haven.refresh')
    await vscode.commands.executeCommand('haven.openSettings')

    // 설정 변경(haven.wslcPath) 핫리로드 검증 (격리된 user-data-dir에만 기록된다)
    const cfg = vscode.workspace.getConfiguration('haven')
    const missingWslc = join(workspaceDir || process.cwd(), '__missing__', 'wslc.exe')
    await cfg.update('wslcPath', missingWslc, vscode.ConfigurationTarget.Global)
    await waitFor(() => api.connection().status === 'missing', 15_000, 'missing wslc after invalid haven.wslcPath')
    await cfg.update('wslcPath', undefined, vscode.ConfigurationTarget.Global)
    await waitFor(() => api.connection().status === 'ready', 20_000, 'restored ready connection after clearing haven.wslcPath')
    await waitFor(() => api.containerIds().includes(containerId), 15_000, 'containers reloaded after config restore')
    hotReloaded = true

    execFileSync(wslcExe, ['remove', '--force', '--volumes', containerName], { stdio: 'ignore', env: wslcEnv })
    await waitFor(() => !api.containerIds().includes(containerId), 15_000, 'container removed from store')
    containerId = ''
  } finally {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors')
    if (containerId) {
      try {
        execFileSync(wslcExe, ['remove', '--force', '--volumes', containerName], { stdio: 'ignore', env: wslcEnv })
      } catch {
        // ignore
      }
    }
  }

  const evidence = {
    connection: api.connection(),
    registeredCommands: declared.length,
    sidebarReady: api.sidebarReady(),
    detailReady,
    terminalOpened,
    hotReloaded,
    containerCountAtEnd: api.containerCount(),
  }
  if (process.env.HAVEN_E2E_OUTPUT) writeFileSync(process.env.HAVEN_E2E_OUTPUT, JSON.stringify(evidence, null, 2))
  console.log('[haven vscode e2e]', JSON.stringify(evidence))
}
