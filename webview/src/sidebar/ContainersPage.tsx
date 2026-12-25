import { useMemo, useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  CircleStop,
  Container,
  FileText,
  Folder,
  Info,
  Plug,
  Play,
  RotateCw,
  Skull,
  Square,
  SquareTerminal,
  Trash2,
  Brush,
  Braces,
  Copy,
  X,
  Archive,
  Layers,
  ArrowDownToLine,
} from 'lucide-react'
import type { ContainerSummary } from '../../../src/shared/model'
import type { ContainerAction, GroupAction, SidebarState } from '../../../src/shared/protocol'
import { fill, tr } from '../../../src/shared/i18n'
import { Button, containerStateText, containerTone, EngineBadge, Empty, IconButton, MoreMenu, SearchBox, Spinner, StatusDot, Switch } from '../ui/components'
import { send } from '../ui/host'
import { ErrorNotice } from './common'

const NO_GROUP = '\u0000'

function act(action: ContainerAction, id: string) {
  send({ type: 'container', action, id })
}

function groupAct(action: GroupAction, ids: string[]) {
  if (ids.length > 0) send({ type: 'containers', action, ids })
}

export function ContainersPage(props: {
  state: SidebarState
  groupBy: boolean
  onGroupBy: (on: boolean) => void
  collapsed: string[]
  onCollapsed: (collapsed: string[]) => void
}) {
  const { state } = props
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return state.containers
    return state.containers.filter((c) =>
      [c.name, c.image, c.state, c.status, containerStateText(c), c.group ?? ''].some((v) => v.toLowerCase().includes(q)),
    )
  }, [state.containers, query])

  const groups = useMemo(() => {
    const map = new Map<string, ContainerSummary[]>()
    for (const c of filtered) {
      const key = props.groupBy ? (c.group ?? NO_GROUP) : NO_GROUP
      map.set(key, [...(map.get(key) ?? []), c])
    }
    return [...map.entries()].sort(([a], [b]) => (a === NO_GROUP ? 1 : b === NO_GROUP ? -1 : a.localeCompare(b)))
  }, [filtered, props.groupBy])

  // 사라진 컨테이너는 선택에서 뺀다.
  const liveSelected = useMemo(() => {
    const ids = new Set(state.containers.map((c) => c.id))
    return [...selected].filter((id) => ids.has(id))
  }, [selected, state.containers])

  const stopped = state.containers.filter((c) => c.stopped).length
  const toggle = (id: string, on: boolean) =>
    setSelected((s) => {
      const next = new Set(s)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })

  if (!state.loaded.containers) return <Spinner label={tr('컨테이너를 읽는 중…', 'Loading containers…')} />

  return (
    <>
      <div className="toolbar">
        <SearchBox value={query} onChange={setQuery} placeholder={tr('컨테이너 찾기(이름·이미지·상태·묶음)', 'Search containers (name, image, state, group)')} />
      </div>
      <div className="toolbar wrap">
        <Switch checked={props.groupBy} onChange={props.onGroupBy}>
          {tr('프로젝트로 묶기', 'Group by project')}
        </Switch>
        <span className="spacer" />
        <Button small icon={Layers} onClick={() => send({ type: 'compose', action: 'pick', profiles: [], rebuild: false, engine: '' })} title={tr('Compose 파일로 여러 컨테이너를 올립니다.', 'Bring up several containers from a Compose file.')}>
          Compose
        </Button>
        <Button small icon={Brush} disabled={stopped === 0} onClick={() => send({ type: 'command', command: 'pruneContainers' })}>
          {tr('멈춘 것 정리', 'Prune stopped')} ({stopped})
        </Button>
      </div>
      <ErrorNotice message={state.errors.containers} />

      {liveSelected.length > 0 && (
        <div className="bulk" role="toolbar" aria-label={tr('선택한 컨테이너', 'Selected containers')}>
          <span>{fill(tr('{n}개 선택', '{n} selected'), { n: liveSelected.length })}</span>
          <span className="spacer" />
          <IconButton icon={Play} label={tr('시작', 'Start')} onClick={() => groupAct('start', liveSelected)} />
          <IconButton icon={CircleStop} label={tr('중지', 'Stop')} onClick={() => groupAct('stop', liveSelected)} />
          <IconButton icon={RotateCw} label={tr('재시작', 'Restart')} onClick={() => groupAct('restart', liveSelected)} />
          <IconButton icon={Trash2} danger label={tr('삭제', 'Remove')} onClick={() => groupAct('remove', liveSelected)} />
          <IconButton icon={X} label={tr('선택 해제', 'Clear selection')} onClick={() => setSelected(new Set())} />
        </div>
      )}

      {state.containers.length === 0 ? (
        <Empty
          icon={Container}
          action={
            <Button variant="primary" icon={Play} onClick={() => send({ type: 'command', command: 'runContainer' })}>
              {tr('컨테이너 실행', 'Run a container')}
            </Button>
          }
        >
          {tr('컨테이너가 없습니다.', 'No containers yet.')}
        </Empty>
      ) : filtered.length === 0 ? (
        <Empty icon={Container}>{tr('찾는 컨테이너가 없습니다.', 'No containers match.')}</Empty>
      ) : (
        <div className={`list${selected.size > 0 ? ' selecting' : ''}`} role="list">
          {groups.map(([key, items]) => {
            const showHeader = props.groupBy
            const collapsed = showHeader && props.collapsed.includes(key)
            const ids = items.map((c) => c.id)
            const runningCount = items.filter((c) => c.running).length
            return (
              <div key={key} className="group" role="group" aria-label={key === NO_GROUP ? tr('묶음 없음', 'No group') : key}>
                {showHeader && (
                  <div className="group-header">
                    <button
                      type="button"
                      className="group-toggle"
                      aria-expanded={!collapsed}
                      onClick={() => props.onCollapsed(collapsed ? props.collapsed.filter((k) => k !== key) : [...props.collapsed, key])}
                    >
                      {collapsed ? <ChevronRight size={14} aria-hidden /> : <ChevronDown size={14} aria-hidden />}
                      <strong className="ellipsis">{key === NO_GROUP ? tr('묶음 없음', 'No group') : key}</strong>
                      <span className="muted">
                        {items.length} · {fill(tr('{n}개 실행 중', '{n} running'), { n: runningCount })}
                      </span>
                    </button>
                    <span className="row-actions">
                      {runningCount < items.length && <IconButton icon={Play} label={tr('모두 시작', 'Start all')} onClick={() => groupAct('start', ids)} />}
                      {runningCount > 0 && <IconButton icon={RotateCw} label={tr('모두 재시작', 'Restart all')} onClick={() => groupAct('restart', ids.filter((id) => items.find((c) => c.id === id)?.running))} />}
                      {runningCount > 0 && <IconButton icon={CircleStop} label={tr('모두 중지', 'Stop all')} onClick={() => groupAct('stop', ids)} />}
                      <MoreMenu
                        items={[
                          { label: tr('모두 선택', 'Select all'), onClick: () => setSelected((s) => new Set([...s, ...ids])) },
                          ...(key !== NO_GROUP
                            ? [{ label: tr('Compose 프로젝트 내리기…', 'Bring down Compose project…'), icon: ArrowDownToLine, danger: true, onClick: () => send({ type: 'composeDown', group: key }) }]
                            : []),
                          { label: tr('모두 삭제…', 'Remove all…'), icon: Trash2, danger: true, onClick: () => groupAct('remove', ids) },
                        ]}
                      />
                    </span>
                  </div>
                )}
                {!collapsed && items.map((c) => <ContainerRow key={c.id} container={c} busy={state.busy[c.id]} selected={selected.has(c.id)} onSelect={(on) => toggle(c.id, on)} showEngine={state.engines.length > 0} />)}
              </div>
            )
          })}
        </div>
      )}
    </>
  )
}

function ContainerRow(props: { container: ContainerSummary; busy?: string; selected: boolean; onSelect: (on: boolean) => void; showEngine: boolean }) {
  const c = props.container
  const tone = containerTone(c, props.busy)
  const stateText = containerStateText(c, props.busy)
  const busy = !!props.busy
  const canExec = c.running && !c.paused
  const endpoint = c.endpoints.find((e) => e.url)
  return (
    <div
      className={`row${props.selected ? ' selected' : ''}`}
      role="listitem"
      tabIndex={0}
      onClick={() => act('details', c.id)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return
        if (e.key === 'Enter') act('details', c.id)
        if (e.key === ' ') {
          e.preventDefault()
          props.onSelect(!props.selected)
        }
        if (e.key === 'Delete') act('remove', c.id)
      }}
      title={`${c.name}\n${c.image}\n${c.status}`}
    >
      <input
        type="checkbox"
        className="check"
        checked={props.selected}
        aria-label={fill(tr('{name} 선택', 'Select {name}'), { name: c.name })}
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => props.onSelect(e.target.checked)}
      />
      <div className="row-main">
        <div className="row-line">
          <span className="row-name ellipsis">{c.name}</span>
          <EngineBadge engine={c.engine} show={props.showEngine} />
        </div>
        <div className="row-line sub">
          <StatusDot tone={tone} pulse={busy} />
          <span className={`ellipsis ${tone === 'error' ? 'text-error' : tone === 'working' ? 'text-working' : ''}`}>{stateText}</span>
          {endpoint && (
            <button
              type="button"
              className="link mono ellipsis"
              title={fill(tr('{url} 열기', 'Open {url}'), { url: endpoint.url ?? '' })}
              onClick={(e) => {
                e.stopPropagation()
                if (endpoint.url) send({ type: 'openUrl', url: endpoint.url })
              }}
            >
              :{endpoint.hostPort}
            </button>
          )}
        </div>
      </div>
      <span className="row-actions">
        {c.running ? (
          <IconButton icon={Square} label={tr('중지', 'Stop')} busy={props.busy === 'stop'} disabled={busy} onClick={() => act('stop', c.id)} />
        ) : (
          <IconButton icon={Play} label={tr('시작', 'Start')} busy={props.busy === 'start'} disabled={busy} onClick={() => act('start', c.id)} />
        )}
        <IconButton icon={RotateCw} label={tr('재시작', 'Restart')} busy={props.busy === 'restart'} disabled={busy || !c.running} onClick={() => act('restart', c.id)} />
        <IconButton icon={Trash2} danger label={tr('삭제', 'Remove')} busy={props.busy === 'remove'} disabled={busy} onClick={() => act('remove', c.id)} />
        <MoreMenu
          items={[
            { label: tr('상세', 'Details'), icon: Info, onClick: () => act('details', c.id) },
            { label: tr('로그', 'Logs'), icon: FileText, onClick: () => act('logs', c.id) },
            { label: tr('터미널', 'Terminal'), icon: SquareTerminal, disabled: !canExec, onClick: () => act('terminal', c.id) },
            { label: tr('주 프로세스에 연결', 'Attach'), icon: Plug, disabled: !canExec, onClick: () => act('attach', c.id) },
            { label: tr('파일', 'Files'), icon: Folder, disabled: !canExec, onClick: () => act('files', c.id) },
            { separator: true, label: '', onClick: () => undefined },
            { label: tr('검사(JSON)', 'Inspect (JSON)'), icon: Braces, onClick: () => act('inspect', c.id) },
            { label: tr('ID 복사', 'Copy ID'), icon: Copy, onClick: () => act('copyId', c.id) },
            { label: tr('파일 시스템 내보내기…', 'Export filesystem…'), icon: Archive, disabled: c.running || busy, onClick: () => act('export', c.id) },
            { separator: true, label: '', onClick: () => undefined },
            { label: tr('강제 종료…', 'Kill…'), icon: Skull, disabled: !c.running || busy, onClick: () => act('kill', c.id) },
          ]}
        />
      </span>
    </div>
  )
}
