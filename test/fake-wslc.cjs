// 시험용 가짜 wslc. 첫 인자로 동작을 고른다.
const [mode, ...rest] = process.argv.slice(2)
switch (mode) {
  case 'echo-args':
    process.stdout.write(JSON.stringify(rest))
    break
  case 'echo-stdin': {
    let data = ''
    process.stdin.on('data', (c) => (data += c))
    process.stdin.on('end', () => process.stdout.write(`stdin:${data}|args:${JSON.stringify(rest)}`))
    break
  }
  case 'fail':
    process.stderr.write('오류: 세션이 없습니다\n')
    process.exit(3)
    break
  case 'hang':
    setTimeout(() => undefined, 60_000)
    break
  case 'lines':
    process.stdout.write('one\ntwo\n')
    process.stderr.write('warn\n')
    process.stdout.write('three')
    break
  case 'lines-fail':
    process.stdout.write('partial\n')
    process.stderr.write('pull access denied\n')
    process.exit(1)
    break
  case 'write-output': {
    // `save --output <path> <ref>`처럼 --output 뒤 경로에 쓴다. 끝에 fail이 있으면 0바이트를 남기고 실패한다.
    const out = rest[rest.indexOf('--output') + 1]
    const fail = rest.includes('fail')
    require('node:fs').writeFileSync(out, fail ? '' : 'tar-bytes')
    if (fail) {
      process.stderr.write('WSLC_E_CONTAINER_IS_RUNNING\n')
      process.exit(1)
    }
    break
  }
  default:
    process.exit(64)
}
