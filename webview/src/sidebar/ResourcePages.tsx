import { useMemo, useState } from 'react'
import { Braces, Brush, Cable, Copy, HardDrive, Network, Plus, Trash2, Unplug } from 'lucide-react'
import type { SidebarState } from '../../../src/shared/protocol'
import { fill, tr } from '../../../src/shared/i18n'
import { Button, EngineBadge, Empty, IconButton, MoreMenu, SearchBox, Spinner } from '../ui/components'
import { displayKey } from '../../../src/shared/engine-keys'
import { send } from '../ui/host'
import { ErrorNotice, SimpleRow } from './common'

function usedByText(users: string[]): string {
  if (users.length === 0) return tr('쓰는 컨테이너 없음', 'Not in use')
  return fill(tr('사용: {names}', 'Used by {names}'), { names: users.join(', ') })
}

export function VolumesPage(props: { state: SidebarState; onCreate: () => void }) {
  const { state } = props
  const [query, setQuery] = useState('')
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? state.volumes.filter((v) => [v.name, v.driver, v.group ?? '', ...v.usedBy].some((s) => s.toLowerCase().includes(q))) : state.volumes
  }, [state.volumes, query])
  const unused = state.volumes.filter((v) => v.usedBy.length === 0).length

  if (!state.loaded.volumes) return <Spinner label={tr('볼륨을 읽는 중…', 'Loading volumes…')} />

  return (
    <>
      <div className="toolbar">
        <SearchBox value={query} onChange={setQuery} placeholder={tr('이름, 드라이버, 컨테이너로 찾기', 'Search by name, driver, container')} />
        <Button variant="primary" small icon={Plus} onClick={props.onCreate}>
          {tr('만들기', 'Create')}
        </Button>
      </div>
      <div className="toolbar wrap">
        <span className="muted">{fill(tr('{n}개 · 쓰지 않는 것 {u}개', '{n} volumes · {u} unused'), { n: state.volumes.length, u: unused })}</span>
        <span className="spacer" />
        <Button small icon={Brush} disabled={unused === 0} onClick={() => send({ type: 'command', command: 'pruneVolumes' })}>
          {tr('정리', 'Prune')}
        </Button>
      </div>
      <ErrorNotice message={state.errors.volumes} />
      {state.volumes.length === 0 ? (
        <Empty icon={HardDrive}>{tr('볼륨이 없습니다.', 'No volumes yet.')}</Empty>
      ) : filtered.length === 0 ? (
        <Empty icon={HardDrive}>{tr('찾는 볼륨이 없습니다.', 'No volumes match.')}</Empty>
      ) : (
        <div className="list" role="list">
          {filtered.map((v) => (
            <SimpleRow
              key={v.name}
              title={displayKey(v.name)}
              tooltip={`${displayKey(v.name)}\n${v.mountpoint}`}
              badges={
                <>
                  <EngineBadge engine={v.engine} show={state.engines.length > 0} />
                  <span className="badge">{v.driver}</span>
                  {v.anonymous && <span className="badge">{tr('이름 없음', 'anonymous')}</span>}
                </>
              }
              sub={<span className="muted ellipsis">{usedByText(v.usedBy)}</span>}
              actions={
                <>
                  <IconButton icon={Braces} label={tr('검사(JSON)', 'Inspect (JSON)')} onClick={() => send({ type: 'volume', action: 'inspect', name: v.name })} />
                  <IconButton
                    icon={Trash2}
                    danger
                    disabled={v.usedBy.length > 0}
                    label={v.usedBy.length > 0 ? tr('쓰고 있는 볼륨은 지울 수 없습니다', "Volumes in use can't be removed") : tr('삭제', 'Remove')}
                    onClick={() => send({ type: 'volume', action: 'remove', name: v.name })}
                  />
                  <MoreMenu items={[{ label: tr('이름 복사', 'Copy name'), icon: Copy, onClick: () => send({ type: 'volume', action: 'copy', name: v.name }) }]} />
                </>
              }
              onOpen={() => send({ type: 'volume', action: 'inspect', name: v.name })}
            />
          ))}
        </div>
      )}
    </>
  )
}

export function NetworksPage(props: { state: SidebarState; onCreate: () => void }) {
  const { state } = props
  const [query, setQuery] = useState('')
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? state.networks.filter((n) => [n.name, n.driver, n.id, ...n.usedBy].some((s) => s.toLowerCase().includes(q))) : state.networks
  }, [state.networks, query])
  const unused = state.networks.filter((n) => !n.builtin && n.usedBy.length === 0).length

  if (!state.loaded.networks) return <Spinner label={tr('네트워크를 읽는 중…', 'Loading networks…')} />

  return (
    <>
      <div className="toolbar">
        <SearchBox value={query} onChange={setQuery} placeholder={tr('이름, 드라이버, 컨테이너로 찾기', 'Search by name, driver, container')} />
        <Button variant="primary" small icon={Plus} onClick={props.onCreate}>
          {tr('만들기', 'Create')}
        </Button>
      </div>
      <div className="toolbar wrap">
        <span className="muted">{fill(tr('{n}개 · 쓰지 않는 것 {u}개', '{n} networks · {u} unused'), { n: state.networks.length, u: unused })}</span>
        <span className="spacer" />
        <Button small icon={Brush} disabled={unused === 0} onClick={() => send({ type: 'command', command: 'pruneNetworks' })}>
          {tr('정리', 'Prune')}
        </Button>
      </div>
      <ErrorNotice message={state.errors.networks} />
      {filtered.length === 0 ? (
        <Empty icon={Network}>{tr('찾는 네트워크가 없습니다.', 'No networks match.')}</Empty>
      ) : (
        <div className="list" role="list">
          {filtered.map((n) => (
            <SimpleRow
              key={n.id || n.name}
              title={displayKey(n.name)}
              tooltip={`${displayKey(n.name)}\n${displayKey(n.id)}\n${n.createdAt}`}
              badges={
                <>
                  <EngineBadge engine={n.engine} show={state.engines.length > 0} />
                  <span className="badge">{n.driver}</span>
                  {n.builtin && <span className="badge">{tr('기본', 'built-in')}</span>}
                  {n.internal && <span className="badge">{tr('내부', 'internal')}</span>}
                </>
              }
              sub={<span className="muted ellipsis">{usedByText(n.usedBy)}</span>}
              actions={
                <>
                  <IconButton icon={Cable} label={tr('컨테이너 연결…', 'Connect a container…')} disabled={n.name === 'host' || n.name === 'none'} onClick={() => send({ type: 'network', action: 'connect', name: n.name })} />
                  <IconButton
                    icon={Trash2}
                    danger
                    disabled={n.builtin || n.usedBy.length > 0}
                    label={n.builtin ? tr('기본 네트워크는 지울 수 없습니다', "Built-in networks can't be removed") : n.usedBy.length > 0 ? tr('연결된 컨테이너가 있습니다', 'Containers are connected') : tr('삭제', 'Remove')}
                    onClick={() => send({ type: 'network', action: 'remove', name: n.name })}
                  />
                  <MoreMenu
                    items={[
                      { label: tr('컨테이너 끊기…', 'Disconnect a container…'), icon: Unplug, disabled: n.usedBy.length === 0, onClick: () => send({ type: 'network', action: 'disconnect', name: n.name }) },
                      { label: tr('검사(JSON)', 'Inspect (JSON)'), icon: Braces, onClick: () => send({ type: 'network', action: 'inspect', name: n.name }) },
                      { label: tr('이름 복사', 'Copy name'), icon: Copy, onClick: () => send({ type: 'network', action: 'copy', name: n.name }) },
                    ]}
                  />
                </>
              }
              onOpen={() => send({ type: 'network', action: 'inspect', name: n.name })}
            />
          ))}
        </div>
      )}
    </>
  )
}
