import { useMemo, useState } from 'react'
import { Copy, ExternalLink, Globe } from 'lucide-react'
import type { SidebarState } from '../../../src/shared/protocol'
import { tr } from '../../../src/shared/i18n'
import { Empty, IconButton, SearchBox } from '../ui/components'
import { send } from '../ui/host'

/** 실행 중인 컨테이너가 게시한 포트(Haven Desktop의 Ports 화면). */
export function PortsPage(props: { state: SidebarState }) {
  const [query, setQuery] = useState('')
  const rows = useMemo(() => {
    const all = props.state.containers
      .filter((c) => c.running)
      .flatMap((c) => c.endpoints.map((e) => ({ container: c, endpoint: e })))
      .sort((a, b) => a.endpoint.hostPort - b.endpoint.hostPort)
    const q = query.trim().toLowerCase()
    return q ? all.filter((r) => [r.container.name, r.endpoint.address, r.endpoint.target].some((s) => s.toLowerCase().includes(q))) : all
  }, [props.state.containers, query])

  return (
    <>
      <div className="toolbar">
        <SearchBox value={query} onChange={setQuery} placeholder={tr('포트, 컨테이너로 찾기', 'Search by port, container')} />
      </div>
      {rows.length === 0 ? (
        <Empty icon={Globe}>
          {query ? tr('찾는 포트가 없습니다.', 'No ports match.') : tr('실행 중인 컨테이너가 게시한 포트가 없습니다.', 'No running container publishes a port.')}
        </Empty>
      ) : (
        <div className="list" role="list">
          {rows.map(({ container, endpoint }) => (
            <div
              key={`${container.id}-${endpoint.address}-${endpoint.target}`}
              className="row"
              role="listitem"
              tabIndex={0}
              onClick={() => send({ type: 'container', action: 'details', id: container.id })}
              onKeyDown={(e) => {
                if (e.target === e.currentTarget && e.key === 'Enter' && endpoint.url) send({ type: 'openUrl', url: endpoint.url })
              }}
            >
              <div className="row-main">
                <div className="row-line">
                  <span className="mono ellipsis">{endpoint.address}</span>
                  <span className="muted">→</span>
                  <span className="mono muted">{endpoint.target}</span>
                </div>
                <div className="row-line sub">
                  <span className="dot running" aria-hidden />
                  <span className="ellipsis">{container.name}</span>
                </div>
              </div>
              <span className="row-actions">
                <IconButton
                  icon={ExternalLink}
                  label={endpoint.url ? `${tr('브라우저로 열기', 'Open in browser')} (${endpoint.url})` : tr('TCP 한 포트만 열 수 있습니다', 'Only a single TCP port can be opened')}
                  disabled={!endpoint.url}
                  onClick={() => endpoint.url && send({ type: 'openUrl', url: endpoint.url })}
                />
                <IconButton icon={Copy} label={tr('주소 복사', 'Copy address')} onClick={() => send({ type: 'copy', text: endpoint.address })} />
              </span>
            </div>
          ))}
        </div>
      )}
    </>
  )
}
