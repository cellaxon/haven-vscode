import { CircleAlert, LoaderCircle, PackageX, Settings } from 'lucide-react'
import type { Connection } from '../../../src/shared/model'
import { fill, tr } from '../../../src/shared/i18n'
import { Button } from '../ui/components'
import { send } from '../ui/host'

/** wslc가 없거나 낮은 버전일 때의 안내(Haven Desktop의 설치 안내 화면). */
export function Setup(props: { connection: Connection }) {
  const c = props.connection
  if (c.status === 'checking') {
    return (
      <div className="setup" role="status">
        <LoaderCircle size={28} className="spin" aria-hidden />
        <p>{tr('wslc를 확인하는 중…', 'Checking wslc…')}</p>
      </div>
    )
  }
  const title =
    c.status === 'missing'
      ? tr('wslc를 찾을 수 없습니다', "Can't find wslc")
      : c.status === 'outdated'
        ? tr('wslc 버전이 낮습니다', 'wslc is too old')
        : tr('wslc에 연결하지 못했습니다', "Couldn't connect to wslc")
  const body =
    c.status === 'missing'
      ? tr(
          'Haven은 WSL에 포함된 wslc 명령으로 컨테이너를 관리합니다. WSL을 최신으로 올리거나, wslc가 다른 곳에 있으면 설정에서 경로를 지정하세요.',
          'Haven manages containers with the wslc command that ships with WSL. Update WSL, or set the path in Settings if wslc is somewhere else.',
        )
      : c.status === 'outdated'
        ? fill(tr('{version}을(를) 찾았지만 {minimum} 이상이 필요합니다. PowerShell에서 wsl --update를 실행하세요.', 'Found {version}, but {minimum} or later is needed. Run wsl --update in PowerShell.'), {
            version: c.version,
            minimum: c.minimum,
          })
        : c.status === 'error'
          ? c.message
          : ''
  return (
    <div className="setup">
      {c.status === 'error' ? <CircleAlert size={32} className="text-error" aria-hidden /> : <PackageX size={32} aria-hidden />}
      <h2>{title}</h2>
      <p className="muted">{body}</p>
      <div className="setup-actions">
        <Button variant="primary" onClick={() => send({ type: 'command', command: 'refresh' })}>
          {tr('다시 확인', 'Check again')}
        </Button>
        <Button onClick={() => send({ type: 'command', command: 'setupGuide' })}>{tr('설치 안내', 'Setup guide')}</Button>
        <Button icon={Settings} onClick={() => send({ type: 'command', command: 'openSettings' })}>
          {tr('설정', 'Settings')}
        </Button>
      </div>
      <button type="button" className="link" onClick={() => send({ type: 'command', command: 'showLog' })}>
        {tr('진단 기록 보기', 'Show diagnostic log')}
      </button>
    </div>
  )
}
