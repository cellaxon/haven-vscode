// VS Code(설치된 것)로 연기 시험을 돌린다. 쓰는 법: npm run build && npm run test:smoke
import { spawnSync } from 'node:child_process'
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

await runTests({
  vscodeExecutablePath: findCode(),
  extensionDevelopmentPath: root,
  extensionTestsPath: resolve(root, 'test', 'integration', 'index.cjs'),
  extensionTestsEnv: { HAVEN_SMOKE_OUTPUT: resolve(root, 'dist', 'smoke.json') },
  launchArgs: ['--disable-extensions', '--skip-welcome', '--skip-release-notes'],
})
