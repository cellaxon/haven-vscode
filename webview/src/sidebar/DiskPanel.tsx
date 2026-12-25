import { useEffect, useRef, useState } from 'react'
import { FolderCog, HardDrive, Info, RefreshCw, RotateCcw, Save } from 'lucide-react'
import { WSLC_SETTING_KEYS, type WslcSettingKey } from '../../../src/shared/model'
import type { SidebarState } from '../../../src/shared/protocol'
import { fill, tr } from '../../../src/shared/i18n'
import { formatBytes } from '../../../src/shared/format'
import { Button, IconButton, Spinner } from '../ui/components'
import { send, useHostMessages } from '../ui/host'
import { ErrorNotice } from './common'

const LABELS: Record<WslcSettingKey, () => string> = {
  cpuCount: () => tr('CPU 수', 'CPUs'),
  memorySize: () => tr('메모리 한도', 'Memory limit'),
  maxStorageSize: () => tr('디스크 한도', 'Disk limit'),
  idleTimeout: () => tr('유휴 종료(초)', 'Idle timeout (s)'),
}

// wslc 기본값 설명(wslc_settings.rs default_text).
const DEFAULTS: Record<WslcSettingKey, () => string> = {
  cpuCount: () => tr('모든 프로세서', 'All processors'),
  memorySize: () => tr('메모리의 50%', '50% of memory'),
  maxStorageSize: () => '1TB',
  idleTimeout: () => '30',
}

let nextToken = 1_000_000

/**
 * 사용량 화면의 디스크·세션 부분(Haven Desktop usage_view.rs). 세션 디스크가 Windows 드라이브에서 차지하는
 * 크기, 세션 안 사용량, 되찾을 수 있는 대략의 크기, 그리고 wslc 설정 파일의 세션 자원 설정.
 */
export function DiskPanel(props: { state: SidebarState }) {
  const { disk, wslcSettings, diskError } = props.state
  const [values, setValues] = useState<Record<WslcSettingKey, string>>({ cpuCount: '', memorySize: '', maxStorageSize: '', idleTimeout: '' })
  const [dirty, setDirty] = useState(false)
  const [pending, setPending] = useState<number | undefined>()
  const [error, setError] = useState<{ field?: string; message: string } | undefined>()
  const loadedFrom = useRef<string | undefined>(undefined)

  // 이 화면을 열 때마다 새로 읽는다(세션 안 사용량은 세션을 깨우므로 그때만).
  useEffect(() => send({ type: 'system', action: 'loadDisk' }), [])

  // 파일 값으로 칸을 채운다. 사용자가 고치는 중이면 덮지 않는다.
  useEffect(() => {
    if (!wslcSettings || dirty) return
    const key = JSON.stringify(wslcSettings.values)
    if (loadedFrom.current === key) return
    loadedFrom.current = key
    setValues({
      cpuCount: wslcSettings.values.cpuCount ?? '',
      memorySize: wslcSettings.values.memorySize ?? '',
      maxStorageSize: wslcSettings.values.maxStorageSize ?? '',
      idleTimeout: wslcSettings.values.idleTimeout ?? '',
    })
  }, [wslcSettings, dirty])

  useHostMessages((message) => {
    if (message.type !== 'formResult' || message.token !== pending) return
    setPending(undefined)
    if (message.ok) {
      setDirty(false)
      setError(undefined)
      loadedFrom.current = undefined
    } else setError({ ...(message.field ? { field: message.field } : {}), message: message.message ?? tr('실패했습니다.', 'Failed.') })
  })

  const save = () => {
    const token = nextToken++
    setPending(token)
    send({ type: 'submit', token, form: { kind: 'wslcSettings', ...values } })
  }

  if (!disk && !diskError) return <Spinner label={tr('디스크를 재는 중…', 'Measuring the disk…')} />

  const guest = disk?.guest
  const usedRatio = guest && guest.size > 0 ? Math.min(100, (guest.used / guest.size) * 100) : 0

  return (
    <>
      <div className="toolbar">
        <strong className="spacer">{disk?.session ? fill(tr('세션 {name}', 'Session {name}'), { name: disk.session }) : tr('세션 디스크', 'Session disk')}</strong>
        <IconButton icon={RefreshCw} label={tr('다시 재기', 'Measure again')} onClick={() => send({ type: 'system', action: 'loadDisk' })} />
      </div>
      <ErrorNotice message={diskError} />
      {disk && (
        <>
          <div className="totals">
            <div className="total" title={disk.vhdxPath}>
              <HardDrive size={15} aria-hidden />
              <div>
                <div className="muted small">{tr('Windows에서 차지', 'On the Windows drive')}</div>
                <strong>{disk.fileSize !== undefined ? formatBytes(disk.fileSize) : '–'}</strong>
              </div>
            </div>
            <div className="total" title={tr('세션 안에서 지운 만큼은 Windows 쪽 파일이 줄지 않습니다.', "Space freed inside the session isn't returned to Windows.")}>
              <RotateCcw size={15} aria-hidden />
              <div>
                <div className="muted small">{tr('확보 가능(추정)', 'Reclaimable (est.)')}</div>
                <strong>{disk.reclaimable !== undefined ? formatBytes(disk.reclaimable) : '–'}</strong>
              </div>
            </div>
          </div>
          <div className="card">
            {guest ? (
              <>
                <div className="meter wide" title={`${formatBytes(guest.used)} / ${formatBytes(guest.size)}`}>
                  <span className="meter-label">{tr('세션 안', 'Inside')}</span>
                  <span className="meter-bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={usedRatio} aria-label={tr('세션 안 사용량', 'Usage inside the session')}>
                    <span style={{ width: `${usedRatio}%` }} />
                  </span>
                  <span className="meter-value">{formatBytes(guest.used)}</span>
                </div>
                <p className="muted small">
                  {fill(tr('한도 {size} 중 {free} 남음', '{free} free of the {size} limit'), { size: formatBytes(guest.size), free: formatBytes(guest.available) })}
                </p>
              </>
            ) : (
              <p className="muted small">{disk.guestError ?? tr('세션 안 사용량을 읽지 못했습니다.', "Couldn't read usage inside the session.")}</p>
            )}
            {disk.driveFree !== undefined && disk.driveTotal !== undefined && (
              <p className="muted small">{fill(tr('드라이브 남은 공간: {free} / {total}', 'Drive free space: {free} of {total}'), { free: formatBytes(disk.driveFree), total: formatBytes(disk.driveTotal) })}</p>
            )}
            <p className="muted small hint-line">
              <Info size={12} aria-hidden />
              {tr('wslc에는 아직 디스크를 줄이는 명령이 없습니다. 손으로 하려면 세션을 멈추고 관리자 권한이 필요합니다.', "wslc has no command to compact the disk yet. Doing it by hand needs the session stopped and administrator rights.")}
            </p>
          </div>
        </>
      )}

      {wslcSettings && (
        <>
          <div className="section-title">{tr('세션 자원(wslc 설정 파일)', 'Session resources (wslc settings file)')}</div>
          <form
            className="card form-body tight"
            onSubmit={(e) => {
              e.preventDefault()
              save()
            }}
          >
            {wslcSettings.flowStyle && (
              <div className="notice">{tr('session 항목이 한 줄 형식이라 여기서 수정할 수 없습니다. 파일을 직접 수정하세요.', "The session entry is on one line (flow style), so it can't be edited here. Edit the file directly.")}</div>
            )}
            {WSLC_SETTING_KEYS.map((key) => (
              <div key={key} className="field">
                <label htmlFor={`ws-${key}`}>{LABELS[key]()}</label>
                <input
                  id={`ws-${key}`}
                  className={`input mono${error?.field === key ? ' invalid' : ''}`}
                  value={values[key]}
                  placeholder={`${tr('기본', 'default')}: ${DEFAULTS[key]()}`}
                  disabled={wslcSettings.flowStyle}
                  onChange={(e) => {
                    setDirty(true)
                    setValues((v) => ({ ...v, [key]: e.target.value }))
                  }}
                  spellCheck={false}
                />
                {error?.field === key && <div className="field-error">{error.message}</div>}
              </div>
            ))}
            {wslcSettings.storagePath && (
              <p className="muted small">
                {tr('저장 위치', 'Storage location')}: <span className="mono">{wslcSettings.storagePath}</span> {tr('(여기서는 바꾸지 않습니다)', "(can't be changed here)")}
              </p>
            )}
            {error && !error.field && <div className="notice">{error.message}</div>}
            {wslcSettings.changedSinceStart && (
              <div className="notice info">{tr('바꾼 설정은 세션을 다시 시작해야 적용됩니다. 시스템 화면에서 세션을 종료하면 다음 명령을 실행할 때 새로 시작됩니다.', 'Changes apply when the session restarts. End the session on the System page; it starts again with the next command.')}</div>
            )}
            <div className="sheet-actions">
              <Button small icon={FolderCog} onClick={() => send({ type: 'system', action: 'openSettingsFile' })}>
                {tr('파일 열기', 'Open file')}
              </Button>
              <Button small type="submit" variant="primary" icon={Save} disabled={!dirty || pending !== undefined || wslcSettings.flowStyle} onClick={() => undefined}>
                {tr('저장', 'Save')}
              </Button>
            </div>
            <p className="muted small">{tr('변경한 키만 수정하고 주석은 그대로 유지합니다. 처음 수정할 때 원본을 .bak으로 백업합니다.', 'Only the changed keys are edited and comments are kept. The original is kept as .bak the first time.')}</p>
          </form>
        </>
      )}
    </>
  )
}
