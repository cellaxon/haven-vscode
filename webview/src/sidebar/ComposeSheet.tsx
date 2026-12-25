import { useState } from 'react'
import { CircleAlert, FileText, FolderOpen, Hammer, HardDrive, Layers, LoaderCircle, Network } from 'lucide-react'
import type { ComposePlanView } from '../../../src/shared/model'
import { fill, tr } from '../../../src/shared/i18n'
import { Button, Spinner } from '../ui/components'
import { send } from '../ui/host'

/**
 * Compose 미리 보기와 올리기(Haven Desktop compose_view.rs). 무엇을 만들고 어떤 Windows 폴더가 컨테이너에
 * 열리는지, 지원하지 않아 빠지는 것(경고)을 올리기 전에 보인다. 프로필을 켜면 계획을 다시 읽는다.
 */
/** 확장이 보낸 Compose 계획. 시트가 뜨기 전에 올 수 있으므로 늘 떠 있는 App이 들고 있다. */
export interface ComposeState {
  plan?: ComposePlanView
  error?: string
  running: boolean
}

export function ComposeSheet(props: { engine: string; compose: ComposeState; onClose: () => void }) {
  const { plan, error, running } = props.compose
  const [rebuild, setRebuild] = useState(false)

  const profiles = plan ? Object.keys(plan.profiles).sort() : []
  const toggleProfile = (name: string, on: boolean) => {
    if (!plan) return
    const next = on ? [...plan.activeProfiles, name] : plan.activeProfiles.filter((p) => p !== name)
    send({ type: 'compose', action: 'replan', profiles: next, rebuild, engine: props.engine })
  }
  const hasBuild = plan?.services.some((s) => s.build) ?? false

  return (
    <div className="form-body compose">
      {error && (
        <div className="notice" role="alert">
          <CircleAlert size={15} aria-hidden />
          <span>{error}</span>
        </div>
      )}
      {!plan && !error && <Spinner label={tr('Compose 파일을 읽는 중…', 'Reading the Compose file…')} />}
      {plan && (
        <>
          <div className="compose-head">
            <Layers size={16} aria-hidden />
            <div className="ellipsis">
              <strong>{plan.project}</strong>
              <div className="muted small ellipsis mono" title={plan.file}>
                {plan.file}
              </div>
            </div>
          </div>
          {plan.warnings.length > 0 && (
            <div className="compose-warnings" role="status">
              <div className="text-working small strong">{fill(tr('알아 둘 것 ({n})', 'Before you start ({n})'), { n: plan.warnings.length })}</div>
              <ul className="plain small">
                {plan.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </div>
          )}
          {profiles.length > 0 && (
            <div className="field">
              <label>{tr('프로필', 'Profiles')}</label>
              <div className="chips">
                {profiles.map((p) => (
                  <label key={p} className="chip-check">
                    <input type="checkbox" className="check" checked={plan.activeProfiles.includes(p)} disabled={running} onChange={(e) => toggleProfile(p, e.target.checked)} />
                    {p}
                    <span className="muted small">({plan.profiles[p]?.length ?? 0})</span>
                  </label>
                ))}
              </div>
            </div>
          )}
          <div className="field">
            <label>{fill(tr('서비스 {n}개 (시작 순서)', '{n} services (start order)'), { n: plan.services.length })}</label>
            <ul className="compose-services">
              {plan.services.map((s) => (
                <li key={s.service}>
                  <div className="row-line">
                    <strong className="ellipsis">{s.service}</strong>
                    {s.build && (
                      <span className="badge" title={tr('이미지를 빌드합니다', 'The image is built')}>
                        <Hammer size={10} aria-hidden /> build
                      </span>
                    )}
                    {s.profiles.length > 0 && <span className="badge">{s.profiles.join(', ')}</span>}
                  </div>
                  <div className="muted small mono ellipsis" title={s.image}>
                    {s.image}
                  </div>
                  {s.ports.length > 0 && <div className="small">{fill(tr('포트: {p}', 'Ports: {p}'), { p: s.ports.join(', ') })}</div>}
                  {s.dependsOn.length > 0 && <div className="small muted">{fill(tr('기댐: {d}', 'Depends on: {d}'), { d: s.dependsOn.join(', ') })}</div>}
                  {s.binds.map((b) => (
                    <div key={b} className="small bind" title={tr('이 Windows 폴더가 컨테이너에 열립니다', 'This Windows folder is opened to the container')}>
                      <FolderOpen size={11} aria-hidden /> <span className="mono">{b}</span>
                    </div>
                  ))}
                  {s.notes.map((n) => (
                    <div key={n} className="small text-working">
                      ⚠ {n}
                    </div>
                  ))}
                </li>
              ))}
            </ul>
          </div>
          {(plan.networks.length > 0 || plan.volumes.length > 0) && (
            <div className="small muted compose-resources">
              {plan.networks.map((n) => (
                <span key={n.name}>
                  <Network size={11} aria-hidden /> {n.name}
                  {n.external ? ` (${tr('외부', 'external')})` : ''}
                </span>
              ))}
              {plan.volumes.map((v) => (
                <span key={v.name}>
                  <HardDrive size={11} aria-hidden /> {v.name}
                  {v.external ? ` (${tr('외부', 'external')})` : ''}
                </span>
              ))}
            </div>
          )}
          {hasBuild && (
            <label className="switch">
              <input type="checkbox" role="switch" checked={rebuild} onChange={(e) => setRebuild(e.target.checked)} />
              {tr('이미지가 있어도 다시 빌드 (--build)', 'Rebuild even if the image exists (--build)')}
            </label>
          )}
          {props.engine && <p className="muted small">{fill(tr('{e} 배포판의 docker compose로 올립니다.', "Brought up with the {e} distribution's docker compose."), { e: props.engine })}</p>}
        </>
      )}
      <div className="sheet-actions">
        <Button icon={FileText} onClick={() => send({ type: 'compose', action: 'pick', profiles: [], rebuild: false, engine: props.engine })}>
          {tr('다른 파일', 'Other file')}
        </Button>
        <Button onClick={props.onClose}>{tr('닫기', 'Close')}</Button>
        <Button
          variant="primary"
          icon={running ? LoaderCircle : Layers}
          disabled={!plan || running}
          onClick={() => plan && send({ type: 'compose', action: 'up', profiles: plan.activeProfiles, rebuild, engine: props.engine })}
        >
          {running ? tr('올리는 중…', 'Bringing up…') : tr('올리기', 'Bring up')}
        </Button>
      </div>
    </div>
  )
}
