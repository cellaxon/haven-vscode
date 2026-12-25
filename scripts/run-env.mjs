// 크로스 플랫폼 환경 변수 실행 도우미(PowerShell·cmd·POSIX 공용, 외부 패키지 없음).
// 쓰는 법: node scripts/run-env.mjs KEY=VALUE ... -- <command> [args...]
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

const args = process.argv.slice(2)
const sep = args.indexOf('--')
if (sep < 0 || sep === args.length - 1) {
  console.error('Usage: node scripts/run-env.mjs KEY=VALUE ... -- <command> [args...]')
  process.exit(2)
}

const env = { ...process.env }
for (const pair of args.slice(0, sep)) {
  const eq = pair.indexOf('=')
  if (eq <= 0) {
    console.error(`Invalid KEY=VALUE entry: ${pair}`)
    process.exit(2)
  }
  env[pair.slice(0, eq)] = pair.slice(eq + 1)
}

const [cmd, ...rest] = args.slice(sep + 1)
const root = resolve(import.meta.dirname, '..')
const vitestEntry = resolve(root, 'node_modules', 'vitest', 'vitest.mjs')

const resolvedCmd =
  cmd === 'vitest' && existsSync(vitestEntry)
    ? process.execPath
    : cmd === 'node'
      ? process.execPath
      : cmd
const resolvedArgs = cmd === 'vitest' && existsSync(vitestEntry) ? [vitestEntry, ...rest] : rest
const result = spawnSync(resolvedCmd, resolvedArgs, { stdio: 'inherit', env, shell: false })

if (result.error) {
  console.error(result.error.message)
  process.exit(1)
}
process.exit(result.status ?? (result.signal ? 1 : 0))
