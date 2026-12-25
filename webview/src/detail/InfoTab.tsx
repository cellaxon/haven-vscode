import { useState } from 'react'
import { ChevronDown, ChevronRight, Copy, ExternalLink } from 'lucide-react'
import type { DetailState } from '../../../src/shared/protocol'
import { fill, tr } from '../../../src/shared/i18n'
import { formatBytes, formatTimestamp, shortId } from '../../../src/shared/format'
import { IconButton, Spinner } from '../ui/components'
import { send } from '../ui/host'

function CopyBox(props: { text: string; label?: string }) {
  return (
    <div className="code-box">
      <span>{props.text || '—'}</span>
      {props.text && <IconButton icon={Copy} label={props.label ?? tr('복사', 'Copy')} onClick={() => send({ type: 'copy', text: props.text })} />}
    </div>
  )
}

function Collapsible(props: { title: string; count: number; children: React.ReactNode; initiallyOpen?: boolean }) {
  const [open, setOpen] = useState(props.initiallyOpen ?? false)
  return (
    <div className="card">
      <button type="button" className="card-title toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
        {props.title}
        <span className="muted">({props.count})</span>
      </button>
      {open && props.children}
    </div>
  )
}

/** 정보 탭(Haven Desktop 상세 패널의 Info 카드들). */
export function InfoTab(props: { state: DetailState }) {
  const { detail, summary, error } = props.state
  if (!detail) return error ? <div className="notice">{error}</div> : <Spinner label={tr('상세를 읽는 중…', 'Loading details…')} />

  const health = detail.health
  const unhealthy = health?.status === 'unhealthy'
  const healthBadge = health?.status
    ? unhealthy
      ? health.failingStreak > 0
        ? fill(tr('비정상 (연속 {n}번 실패)', 'Unhealthy ({n} failures in a row)'), { n: health.failingStreak })
        : tr('비정상', 'Unhealthy')
      : health.status === 'healthy'
        ? tr('정상', 'Healthy')
        : health.status === 'starting'
          ? tr('검사 시작 중', 'Starting')
          : health.status
    : undefined
  const labels = Object.entries(detail.labels).filter(([k]) => k !== 'com.microsoft.wsl.container.metadata')

  return (
    <div className="cards">
      {error && <div className="notice">{error}</div>}
      <div className="card">
        <dl className="kv">
          <dt>{tr('상태', 'State')}</dt>
          <dd>
            {summary?.status ?? detail.state}
            {!detail.running && detail.exitCode !== 0 && <span className="text-error"> · {fill(tr('종료 코드 {c}', 'exit code {c}'), { c: detail.exitCode })}</span>}
          </dd>
          <dt>{tr('이미지', 'Image')}</dt>
          <dd>
            <CopyBox text={detail.image} />
          </dd>
          <dt>{tr('만든 시각', 'Created')}</dt>
          <dd>{formatTimestamp(detail.created)}</dd>
          {formatTimestamp(detail.startedAt) && (
            <>
              <dt>{tr('시작', 'Started')}</dt>
              <dd>{formatTimestamp(detail.startedAt)}</dd>
            </>
          )}
          {!detail.running && formatTimestamp(detail.finishedAt) && (
            <>
              <dt>{tr('끝남', 'Finished')}</dt>
              <dd>{formatTimestamp(detail.finishedAt)}</dd>
            </>
          )}
          {summary?.group && (
            <>
              <dt>{tr('프로젝트', 'Project')}</dt>
              <dd>{summary.group}</dd>
            </>
          )}
        </dl>
      </div>

      {health && (
        <div className="card">
          <div className="card-title">
            {tr('상태 검사', 'Health check')}
            <span className="spacer" />
            {healthBadge && <span className={`badge ${unhealthy ? 'error' : health.status === 'healthy' ? 'ok' : ''}`}>{healthBadge}</span>}
          </div>
          {health.test && <CopyBox text={health.test} />}
          {(health.interval || health.retries) && (
            <p className="muted small">
              {[
                health.interval ? fill(tr('{i}마다', 'every {i}'), { i: health.interval }) : '',
                health.retries ? fill(tr('{n}번 실패하면 비정상', 'unhealthy after {n} failures'), { n: health.retries }) : '',
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          )}
          {health.log.length > 0 && (
            <ul className="health-log">
              {[...health.log].reverse().map((l, i) => (
                <li key={i} className={l.exitCode !== 0 ? 'text-error' : 'muted'}>
                  {formatTimestamp(l.start)} · {l.exitCode === 0 ? tr('통과', 'passed') : fill(tr('실패 (코드 {c})', 'failed (code {c})'), { c: l.exitCode })}
                  {l.exitCode !== 0 && l.output ? ` · ${l.output}` : ''}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="card">
        <div className="card-title">{tr('명령', 'Command')}</div>
        <CopyBox text={[detail.entrypoint, detail.command].filter(Boolean).join(' ')} />
        <dl className="kv top-gap">
          <dt>{tr('작업 폴더', 'Working dir')}</dt>
          <dd className="mono">{detail.workingDir || '/'}</dd>
          {detail.user && (
            <>
              <dt>{tr('사용자', 'User')}</dt>
              <dd className="mono">{detail.user}</dd>
            </>
          )}
          <dt>{tr('재시작 정책', 'Restart policy')}</dt>
          <dd>{detail.restartPolicy}</dd>
          {detail.restartCount !== undefined && (
            <>
              <dt>{tr('자동 재시작 횟수', 'Automatic restarts')}</dt>
              <dd>{detail.restartCount}</dd>
            </>
          )}
          {detail.memoryLimit !== undefined && (
            <>
              <dt>{tr('메모리 한도', 'Memory limit')}</dt>
              <dd>{formatBytes(detail.memoryLimit)}</dd>
            </>
          )}
          {detail.cpus !== undefined && (
            <>
              <dt>CPU</dt>
              <dd>{detail.cpus}</dd>
            </>
          )}
        </dl>
      </div>

      <div className="card">
        <div className="card-title">{tr('포트', 'Ports')}</div>
        {detail.endpoints.length === 0 ? (
          <p className="muted">{tr('게시한 포트가 없습니다.', 'No published ports.')}</p>
        ) : (
          <ul className="plain">
            {detail.endpoints.map((e) => (
              <li key={`${e.address}-${e.target}`} className="line">
                <span className="mono">{e.address}</span>
                <span className="muted">→ {e.target}</span>
                <span className="spacer" />
                <IconButton icon={ExternalLink} label={tr('브라우저로 열기', 'Open in browser')} disabled={!e.url || !detail.running} onClick={() => e.url && send({ type: 'openUrl', url: e.url })} />
                <IconButton icon={Copy} label={tr('주소 복사', 'Copy address')} onClick={() => send({ type: 'copy', text: e.address })} />
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="card">
        <div className="card-title">{tr('마운트', 'Mounts')}</div>
        {detail.mounts.length === 0 ? (
          <p className="muted">{tr('마운트가 없습니다.', 'No mounts.')}</p>
        ) : (
          <ul className="plain">
            {detail.mounts.map((m) => (
              <li key={`${m.source}-${m.destination}`} className="line wrap">
                <span className="badge">{m.kind}</span>
                <span className="mono ellipsis" title={m.source}>
                  {m.source}
                </span>
                <span className="muted">→</span>
                <span className="mono">{m.destination}</span>
                {m.readOnly && <span className="badge">{tr('읽기 전용', 'read-only')}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="card">
        <div className="card-title">{tr('네트워크', 'Networks')}</div>
        {detail.networks.length === 0 ? (
          <p className="muted">—</p>
        ) : (
          <dl className="kv">
            {detail.networks.map((n) => (
              <div key={n.name} className="contents">
                <dt>{n.name}</dt>
                <dd className="mono">
                  {n.ipAddress || '—'}
                  {n.gateway && <span className="muted"> · gw {n.gateway}</span>}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </div>

      {detail.env.length > 0 && (
        <Collapsible title={tr('환경 변수', 'Environment')} count={detail.env.length}>
          <ul className="plain mono small">
            {detail.env.map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
          {detail.env.every((e) => e.endsWith('=***')) && (
            <p className="muted small">{tr('값은 가렸습니다. 설정 haven.details.revealEnvironment로 보이게 할 수 있습니다.', 'Values are hidden. Turn on haven.details.revealEnvironment to show them.')}</p>
          )}
        </Collapsible>
      )}

      {labels.length > 0 && (
        <Collapsible title={tr('라벨', 'Labels')} count={labels.length}>
          <dl className="kv small">
            {labels.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="mono">{k}</dt>
                <dd className="mono">{v}</dd>
              </div>
            ))}
          </dl>
        </Collapsible>
      )}

      <p className="muted small">ID {shortId(detail.id)}</p>
    </div>
  )
}
