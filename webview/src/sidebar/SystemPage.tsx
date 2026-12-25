import { useEffect } from 'react'
import { CircleAlert, CircleCheck, FileText, FolderCog, LoaderCircle, Power, RefreshCw, ScrollText, Server, Settings, ShieldCheck } from 'lucide-react'
import type { SidebarState } from '../../../src/shared/protocol'
import { tr } from '../../../src/shared/i18n'
import { Button, IconButton, Spinner } from '../ui/components'
import { send } from '../ui/host'
import { ErrorNotice } from './common'

/** 시스템 화면(Haven Desktop 설정 화면의 버전·세션·진단 기록 부분). 설정 값은 VS Code 설정에 있다. */
export function SystemPage(props: { state: SidebarState }) {
  const { system, systemError } = props.state
  // 열 때마다 새로 읽는다(세션은 다른 프로그램이 만들고 끝낼 수 있다).
  useEffect(() => send({ type: 'system', action: 'load' }), [])

  return (
    <>
      <div className="toolbar">
        <strong className="spacer">{tr('wslc와 세션', 'wslc and sessions')}</strong>
        <IconButton icon={RefreshCw} label={tr('다시 읽기', 'Reload')} onClick={() => send({ type: 'system', action: 'load' })} />
      </div>
      <ErrorNotice message={systemError} />
      {!system ? (
        !systemError && <Spinner label={tr('읽는 중…', 'Loading…')} />
      ) : (
        <>
          <div className="card">
            <dl className="kv small">
              <dt>wslc</dt>
              <dd className="mono">{system.wslcVersion}</dd>
              <dt>{tr('세션 관리자', 'Session manager')}</dt>
              <dd className="mono">{system.sessionManagerVersion}</dd>
              <dt>{tr('커널', 'Kernel')}</dt>
              <dd className="mono">{system.kernelVersion}</dd>
              <dt>Windows</dt>
              <dd className="mono">{system.windowsVersion}</dd>
              <dt>{tr('실행 파일', 'Program')}</dt>
              <dd className="mono">{system.program}</dd>
              <dt>{tr('확장', 'Extension')}</dt>
              <dd className="mono">{system.extensionVersion}</dd>
            </dl>
            {system.settingsFile && (
              <div className="card-actions">
                <span className="mono muted ellipsis small" title={system.settingsFile}>
                  {system.settingsFile}
                </span>
                <Button small icon={FolderCog} onClick={() => send({ type: 'system', action: 'openSettingsFile' })}>
                  {tr('wslc 설정 파일', 'wslc settings file')}
                </Button>
              </div>
            )}
          </div>

          <div className="section-title">{tr('세션', 'Sessions')}</div>
          <div className="list" role="list">
            {system.sessions.length === 0 ? (
              <div className="row muted">{tr('실행 중인 세션이 없습니다.', 'No sessions are running.')}</div>
            ) : (
              system.sessions.map((s) => (
                <div key={s.id} className="row" role="listitem">
                  <div className="row-main">
                    <div className="row-line">
                      <span className="row-name ellipsis">{s.name}</span>
                      {s.current && <span className="badge ok">{tr('사용 중', 'in use')}</span>}
                    </div>
                    <div className="row-line sub muted">
                      ID {s.id} · PID {s.creatorPid}
                    </div>
                  </div>
                  <span className="row-actions">
                    <button type="button" className="btn danger small" onClick={() => send({ type: 'endSession', name: s.name })}>
                      <Power size={13} aria-hidden />
                      {tr('종료', 'End')}
                    </button>
                  </span>
                </div>
              ))
            )}
          </div>
        </>
      )}

      <div className="section-title">{tr('WSL 배포판의 Docker Engine', 'Docker Engine in WSL distributions')}</div>
      <div className="card">
        {props.state.engines.length === 0 ? (
          <p className="muted small">
            {tr(
              'Docker Engine(docker-ce)을 설치한 배포판을 켜면 그 컨테이너·이미지·볼륨·네트워크가 wslc 것과 함께 보입니다. Docker Desktop은 지원하지 않습니다.',
              "Turn on a distribution with Docker Engine (docker-ce) to see its containers, images, volumes and networks together with wslc's. Docker Desktop isn't supported.",
            )}
          </p>
        ) : (
          <ul className="plain engines">
            {props.state.engines.map((e) => (
              <li key={e.distro} className="line">
                {e.ready ? (
                  <CircleCheck size={14} className="text-running" aria-hidden />
                ) : e.message.endsWith('…') ? (
                  <LoaderCircle size={14} className="spin" aria-hidden />
                ) : (
                  <CircleAlert size={14} className="text-error" aria-hidden />
                )}
                <div className="engine-text">
                  <strong>{e.distro}</strong>
                  <div className="muted small">{e.message}</div>
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="card-actions">
          <span className="muted small spacer">{tr('정리(prune)는 wslc만 합니다.', 'Prune only touches wslc.')}</span>
          <Button small icon={Server} onClick={() => send({ type: 'command', command: 'manageEngines' })}>
            {tr('배포판 고르기', 'Choose distributions')}
          </Button>
        </div>
      </div>

      <div className="section-title">{tr('진단', 'Diagnostics')}</div>
      <div className="card stack">
        <Button small icon={ScrollText} onClick={() => send({ type: 'command', command: 'showLog' })}>
          {tr('진단 기록 보기', 'Show diagnostic log')}
        </Button>
        <Button small icon={ShieldCheck} onClick={() => send({ type: 'system', action: 'report' })} title={tr('사용자 폴더·이름·컴퓨터 이름을 가린 사본을 엽니다.', 'Opens a copy with your user folder, user name and computer name masked.')}>
          {tr('보낼 사본 만들기', 'Make a copy to send')}
        </Button>
        <Button small icon={Settings} onClick={() => send({ type: 'command', command: 'openSettings' })}>
          {tr('Haven 설정', 'Haven settings')}
        </Button>
        <Button small icon={FileText} onClick={() => send({ type: 'command', command: 'setupGuide' })}>
          {tr('설치 안내', 'Setup guide')}
        </Button>
      </div>
    </>
  )
}
