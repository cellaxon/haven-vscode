import { useMemo, useState } from 'react'
import {
  Activity,
  CircleAlert,
  Unplug,
  CircleCheck,
  CirclePlay,
  CircleStop,
  Download,
  HardDrive,
  Layers,
  Network,
  Pencil,
  Plus,
  Tag,
  Trash2,
  type LucideIcon,
} from 'lucide-react'
import type { ActivityEntry } from '../../../src/shared/model'
import type { SidebarState } from '../../../src/shared/protocol'
import { fill, tr } from '../../../src/shared/i18n'
import { formatDateTime } from '../../../src/shared/format'
import { Button, Empty, SearchBox } from '../ui/components'
import { send } from '../ui/host'
import { TransfersList } from './TransfersList'

type Filter = 'all' | 'container' | 'image' | 'storage' | 'warning'

export function isWarning(e: ActivityEntry): boolean {
  return e.type === 'unhealthy' || e.type === 'outOfMemory' || (e.type === 'exited' && !e.stopped && e.code !== undefined && e.code !== 0)
}

/** 활동 한 줄의 문구(Haven Desktop activity_view.rs의 문장을 따른다). */
export function describe(e: ActivityEntry): { icon: LucideIcon; text: string; tone?: 'error' | 'running' } {
  const s = e.subject
  switch (e.type) {
    case 'created':
      return { icon: Plus, text: fill(tr('{s} 만들어짐', '{s} created'), { s }) }
    case 'started':
      return { icon: CirclePlay, text: fill(tr('{s} 시작됨', '{s} started'), { s }), tone: 'running' }
    case 'exited':
      if (e.stopped) return { icon: CircleStop, text: fill(tr('{s} 멈춤', '{s} stopped'), { s }) }
      if (e.code !== undefined && e.code !== 0) return { icon: CircleAlert, text: fill(tr('{s} 끝남 (종료 코드 {c})', '{s} exited (code {c})'), { s, c: e.code }), tone: 'error' }
      return { icon: CircleStop, text: fill(tr('{s} 끝남 (종료 코드 0)', '{s} exited (code 0)'), { s }) }
    case 'removed':
      return { icon: Trash2, text: fill(tr('{s} 삭제됨', '{s} removed'), { s }) }
    case 'renamed':
      return { icon: Pencil, text: fill(tr('{o} → {s} 이름 바뀜', '{o} renamed to {s}'), { s, o: e.oldName ?? '' }) }
    case 'outOfMemory':
      return { icon: CircleAlert, text: fill(tr('{s} 메모리 부족', '{s} ran out of memory'), { s }), tone: 'error' }
    case 'unhealthy':
      return { icon: CircleAlert, text: fill(tr('{s} 비정상(unhealthy)', '{s} turned unhealthy'), { s }), tone: 'error' }
    case 'healthy':
      return { icon: CircleCheck, text: fill(tr('{s} 정상(healthy)', '{s} is healthy'), { s }), tone: 'running' }
    case 'imagePulled':
      return { icon: Download, text: fill(tr('이미지 {s} 받음', 'Pulled image {s}'), { s }) }
    case 'imageRemoved':
      return { icon: Trash2, text: fill(tr('이미지 {s} 삭제됨', 'Removed image {s}'), { s }) }
    case 'imageTagged':
      return { icon: Tag, text: fill(tr('이미지 {s} 태그 붙음', 'Tagged image {s}'), { s }) }
    case 'imageUntagged':
      return { icon: Tag, text: fill(tr('이미지 {s} 태그 빠짐', 'Untagged image {s}'), { s }) }
    case 'imageLoaded':
      return { icon: Layers, text: fill(tr('이미지 {s} 불러옴', 'Loaded image {s}'), { s }) }
    case 'volumeCreated':
      return { icon: HardDrive, text: fill(tr('볼륨 {s} 만들어짐', 'Created volume {s}'), { s }) }
    case 'volumeRemoved':
      return { icon: HardDrive, text: fill(tr('볼륨 {s} 삭제됨', 'Removed volume {s}'), { s }) }
    case 'networkCreated':
      return { icon: Network, text: fill(tr('네트워크 {s} 만들어짐', 'Created network {s}'), { s }) }
    case 'networkRemoved':
      return { icon: Network, text: fill(tr('네트워크 {s} 삭제됨', 'Removed network {s}'), { s }) }
    case 'gap':
      return { icon: Unplug, text: tr('이벤트 연결이 끊겼습니다. 그동안의 일은 빠졌을 수 있습니다.', 'Event stream disconnected. Changes in the meantime may be missing.') }
  }
}

export function ActivityPage(props: { state: SidebarState; tab: 'events' | 'transfers'; onTab: (tab: 'events' | 'transfers') => void }) {
  const failedTransfers = props.state.transfers.filter((t) => t.items.some((i) => i.status === 'failed')).length
  const tabs = (
    <div className="segmented page-tabs" role="tablist">
      <button type="button" role="tab" aria-selected={props.tab === 'events'} onClick={() => props.onTab('events')}>
        {tr('활동', 'Activity')}
      </button>
      <button type="button" role="tab" aria-selected={props.tab === 'transfers'} onClick={() => props.onTab('transfers')}>
        {tr('파일 전송', 'File transfers')}
        {failedTransfers > 0 && <span className="badge error count">{failedTransfers}</span>}
      </button>
    </div>
  )
  if (props.tab === 'transfers') {
    return (
      <>
        {tabs}
        <TransfersList state={props.state} />
      </>
    )
  }
  return (
    <>
      {tabs}
      <EventsList state={props.state} />
    </>
  )
}

function EventsList(props: { state: SidebarState }) {
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const filters: { key: Filter; label: string }[] = [
    { key: 'all', label: tr('전체', 'All') },
    { key: 'container', label: tr('컨테이너', 'Containers') },
    { key: 'image', label: tr('이미지', 'Images') },
    { key: 'storage', label: tr('볼륨·네트워크', 'Volumes & networks') },
    { key: 'warning', label: tr('경고', 'Warnings') },
  ]
  const entries = useMemo(() => {
    const q = query.trim().toLowerCase()
    return props.state.activity.filter((e) => {
      if (filter === 'container' && e.category !== 'container') return false
      if (filter === 'image' && e.category !== 'image') return false
      if (filter === 'storage' && e.category !== 'volume' && e.category !== 'network') return false
      if (filter !== 'all' && filter !== 'warning' && e.type === 'gap') return false
      if (filter === 'warning' && !isWarning(e)) return false
      return !q || [e.subject, e.image ?? '', describe(e).text].some((s) => s.toLowerCase().includes(q))
    })
  }, [props.state.activity, filter, query])

  return (
    <>
      <div className="toolbar">
        <SearchBox value={query} onChange={setQuery} placeholder={tr('이름, 이미지로 찾기', 'Search by name, image')} />
      </div>
      <div className="chips" role="radiogroup" aria-label={tr('종류', 'Kind')}>
        {filters.map((f) => (
          <button key={f.key} type="button" role="radio" aria-checked={filter === f.key} className="chip" onClick={() => setFilter(f.key)}>
            {f.label}
          </button>
        ))}
      </div>
      {entries.length === 0 ? (
        <Empty icon={Activity}>
          {props.state.activity.length === 0
            ? tr('VS Code가 열려 있는 동안 컨테이너·이미지·볼륨·네트워크에 일어난 일이 여기 쌓입니다.', 'What happens to containers, images, volumes and networks while VS Code is open shows up here.')
            : tr('맞는 기록이 없습니다.', 'No entries match.')}
        </Empty>
      ) : (
        <ol className="activity" aria-label={tr('활동', 'Activity')}>
          {entries.map((e, i) => {
            const d = describe(e)
            return (
              <li key={`${e.time}-${i}`} className="activity-item">
                <d.icon size={14} className={d.tone === 'error' ? 'text-error' : d.tone === 'running' ? 'text-running' : 'muted'} aria-hidden />
                <div className="activity-main">
                  <div className="ellipsis" title={d.text}>
                    {d.text}
                    {e.count && e.count > 1 ? <span className="badge count">×{e.count}</span> : null}
                  </div>
                  <div className="muted small">
                    {formatDateTime(e.time)}
                    {e.image ? ` · ${e.image}` : ''}
                  </div>
                </div>
              </li>
            )
          })}
        </ol>
      )}
      {props.state.activity.length > 0 && (
        <div className="toolbar end">
          <Button small onClick={() => send({ type: 'command', command: 'clearActivity' })}>
            {tr('기록 지우기', 'Clear history')}
          </Button>
        </div>
      )}
    </>
  )
}
