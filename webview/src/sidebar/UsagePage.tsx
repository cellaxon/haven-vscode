import { useMemo } from 'react'
import { ChartPie, Cpu, MemoryStick } from 'lucide-react'
import type { SidebarState } from '../../../src/shared/protocol'
import { tr } from '../../../src/shared/i18n'
import { formatBytes } from '../../../src/shared/format'
import { Empty, Spinner } from '../ui/components'
import { send } from '../ui/host'
import { ErrorNotice } from './common'
import { DiskPanel } from './DiskPanel'

/** 실행 중인 컨테이너의 CPU·메모리(이 화면이 보일 때만 2초마다 읽는다). */
export function UsagePage(props: { state: SidebarState; tab: 'containers' | 'disk'; onTab: (tab: 'containers' | 'disk') => void }) {
  const tabs = (
    <div className="segmented page-tabs" role="tablist">
      <button type="button" role="tab" aria-selected={props.tab === 'containers'} onClick={() => props.onTab('containers')}>
        {tr('컨테이너', 'Containers')}
      </button>
      <button type="button" role="tab" aria-selected={props.tab === 'disk'} onClick={() => props.onTab('disk')}>
        {tr('디스크·세션', 'Disk & session')}
      </button>
    </div>
  )
  return (
    <>
      {tabs}
      {props.tab === 'disk' ? <DiskPanel state={props.state} /> : <ContainerUsage state={props.state} />}
    </>
  )
}

function ContainerUsage(props: { state: SidebarState }) {
  const { state } = props
  const running = state.containers.filter((c) => c.running)
  const rows = useMemo(() => {
    const byId = new Map(state.stats.map((s) => [s.id, s]))
    return running
      .map((c) => ({ container: c, stats: byId.get(c.id) }))
      // 이름 순으로 둔다. 사용률 순이면 2초마다 줄이 뛰어 읽기 어렵다.
      .sort((a, b) => a.container.name.localeCompare(b.container.name))
  }, [running, state.stats])
  const cpu = state.stats.reduce((n, s) => n + (s.cpu ?? 0), 0)
  const mem = state.stats.reduce((n, s) => n + (s.memBytes ?? 0), 0)

  if (running.length === 0) return <Empty icon={ChartPie}>{tr('실행 중인 컨테이너가 없습니다.', 'No containers are running.')}</Empty>
  if (state.stats.length === 0 && !state.errors.stats) return <Spinner label={tr('사용량을 읽는 중…', 'Reading usage…')} />

  return (
    <>
      <ErrorNotice message={state.errors.stats} />
      <div className="totals">
        <div className="total">
          <Cpu size={15} aria-hidden />
          <div>
            <div className="muted small">CPU</div>
            <strong>{cpu.toFixed(1)}%</strong>
          </div>
        </div>
        <div className="total">
          <MemoryStick size={15} aria-hidden />
          <div>
            <div className="muted small">{tr('메모리', 'Memory')}</div>
            <strong>{formatBytes(mem)}</strong>
          </div>
        </div>
      </div>
      <div className="list" role="list">
        {rows.map(({ container, stats }) => {
          const cpuValue = Math.min(100, stats?.cpu ?? 0)
          const memValue = Math.min(100, stats?.memPercent ?? 0)
          return (
            <div
              key={container.id}
              className="row usage-row"
              role="listitem"
              tabIndex={0}
              onClick={() => send({ type: 'container', action: 'details', id: container.id })}
              onKeyDown={(e) => {
                if (e.key === 'Enter') send({ type: 'container', action: 'details', id: container.id })
              }}
            >
              <div className="row-main">
                <div className="row-line">
                  <span className="row-name ellipsis">{container.name}</span>
                </div>
                <div className="meter" title={`CPU ${stats?.cpu?.toFixed(2) ?? '–'}%`}>
                  <span className="meter-label">CPU</span>
                  <span className="meter-bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={cpuValue} aria-label="CPU">
                    <span style={{ width: `${cpuValue}%` }} />
                  </span>
                  <span className="meter-value">{stats?.cpu !== undefined ? `${stats.cpu.toFixed(1)}%` : '–'}</span>
                </div>
                <div className="meter" title={stats?.memUsage ?? ''}>
                  <span className="meter-label">{tr('메모리', 'Mem')}</span>
                  <span className="meter-bar mem" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={memValue} aria-label={tr('메모리', 'Memory')}>
                    <span style={{ width: `${memValue}%` }} />
                  </span>
                  <span className="meter-value">{stats?.memBytes !== undefined ? formatBytes(stats.memBytes) : '–'}</span>
                </div>
              </div>
            </div>
          )
        })}
      </div>
    </>
  )
}
