// 격리된 VS Code 프로필·작업 폴더와 접두어 컨테이너로 확장 E2E 시험을 돌린다.
// 쓰는 법: npm run build && npm run test:e2e:vscode
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { runTests } from '@vscode/test-electron'

const root = resolve(import.meta.dirname, '..')

function findCode() {
  if (process.env.VSCODE_EXECUTABLE_PATH) return resolve(process.env.VSCODE_EXECUTABLE_PATH)
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    return join(process.env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code', 'Code.exe')
  }
  const found = spawnSync('which', ['code'], { encoding: 'utf8' })
  return found.stdout.trim()
}

function findWslc() {
  for (const key of ['HAVEN_DESKTOP_WSLC', 'WSLC_DESKTOP_WSLC']) {
    const val = process.env[key]?.trim()
    if (val && existsSync(val)) return val
  }
  if (process.platform === 'win32' && process.env.ProgramFiles) {
    const candidate = join(process.env.ProgramFiles, 'WSL', 'wslc.exe')
    if (existsSync(candidate)) return candidate
  }
  return process.platform === 'win32' ? 'wslc.exe' : 'wslc'
}

function hasAlpine320(output) {
  const trimmed = output.trim()
  if (!trimmed) return false
  const rows = trimmed.startsWith('[')
    ? JSON.parse(trimmed)
    : trimmed
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => JSON.parse(line))
  return rows.some((row) => row?.Repository === 'alpine' && row?.Tag === '3.20')
}

if (
  !existsSync(resolve(root, 'dist', 'extension.cjs')) ||
  !existsSync(resolve(root, 'dist', 'webview', 'sidebar.js')) ||
  !existsSync(resolve(root, 'dist', 'webview', 'detail.js'))
) {
  throw new Error('Build output is missing. Run "npm run build" first.')
}

const wslcExe = findWslc()
const wslcEnv = { ...process.env, WSL_UTF8: '1' }
const workDir = mkdtempSync(join(tmpdir(), 'haven-vscode-e2e-'))
const userDataDir = join(workDir, 'user-data')
const userSettingsDir = join(userDataDir, 'User')
const extDir = join(workDir, 'extensions')
const workspaceDir = join(workDir, 'workspace')
mkdirSync(userSettingsDir, { recursive: true })
mkdirSync(extDir, { recursive: true })
mkdirSync(workspaceDir, { recursive: true })

writeFileSync(
  join(userSettingsDir, 'settings.json'),
  JSON.stringify(
    {
      'security.workspace.trust.enabled': false,
      'telemetry.telemetryLevel': 'off',
      'update.mode': 'none',
      'workbench.startupEditor': 'none',
      'haven.language': 'ko',
      'haven.appearance.palette': 'haven',
      'haven.refreshInterval': 2,
    },
    null,
    2,
  ),
  'utf8',
)

writeFileSync(join(workspaceDir, 'Dockerfile'), 'FROM alpine:3.20\nCMD ["sleep", "60"]\n', 'utf8')
writeFileSync(
  join(workspaceDir, 'compose.yaml'),
  'name: haven-vs-e2e-cmp\nservices:\n  svc:\n    image: alpine:3.20\n    command: ["sleep", "60"]\n',
  'utf8',
)

const containerName = `haven-vs-e2e-${process.pid}`
let pulledAlpine = false
try {
  const existing = execFileSync(wslcExe, ['images', '--format', 'json'], { encoding: 'utf8', env: wslcEnv })
  if (!hasAlpine320(existing)) {
    execFileSync(wslcExe, ['pull', 'alpine:3.20'], { stdio: 'inherit', env: wslcEnv })
    pulledAlpine = true
  }
} catch {
  // 연결 실패 테스트 시나리오 등이 아니므로 진행 중 오류는 e2e.cjs에서 본다.
}

try {
  await runTests({
    vscodeExecutablePath: findCode(),
    extensionDevelopmentPath: root,
    extensionTestsPath: resolve(root, 'test', 'integration', 'e2e.cjs'),
    extensionTestsEnv: {
      HAVEN_E2E_CONTAINER: containerName,
      HAVEN_E2E_WORKSPACE: workspaceDir,
      HAVEN_E2E_WSLC: wslcExe,
      HAVEN_E2E_OUTPUT: resolve(root, 'dist', 'e2e-vscode.json'),
    },
    launchArgs: [workspaceDir, '--user-data-dir', userDataDir, '--extensions-dir', extDir, '--disable-extensions', '--skip-welcome', '--skip-release-notes'],
  })
} finally {
  try {
    execFileSync(wslcExe, ['remove', '--force', '--volumes', containerName], { stdio: 'ignore', env: wslcEnv })
  } catch {
    // already removed
  }
  if (pulledAlpine) {
    try {
      execFileSync(wslcExe, ['rmi', 'alpine:3.20'], { stdio: 'ignore', env: wslcEnv })
    } catch {
      // ignore
    }
  }
  try {
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Windows에서 종료 직후 파일 잠금이 남으면 무시한다.
  }
}
