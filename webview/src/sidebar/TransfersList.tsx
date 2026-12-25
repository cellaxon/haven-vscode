import { useMemo, useState } from 'react'
import { ArrowDownToLine, ArrowLeftRight, ArrowUpFromLine, Copy, FolderSearch, LoaderCircle, RotateCw } from 'lucide-react'
import type { TransferEntry } from '../../../src/shared/model'
import type { SidebarState } from '../../../src/shared/protocol'
import { fill, tr } from '../../../src/shared/i18n'
import { formatBytes, formatDateTime } from '../../../src/shared/format'
import { Button, Empty, IconButton, SearchBox } from '../ui/components'
import { send } from '../ui/host'

type Outcome = 'running' | 'done' | 'partial' | 'failed' | 'interrupted'

/** 전송 하나의 결과(Haven Desktop transfers.rs Outcome). */
function outcome(e: TransferEntry): Outcome {
  const s = e.items.map((i) => i.status)
  if (s.includes('running')) return 'running'
  const done = s.filter((x) => x === 'done').length
  if (done === s.length) return 'done'
  if (done > 0) return 'partial'
  return s.includes('failed') ? 'failed' : 'interrupted'
}

function title(e: TransferEntry): string {
  const t = e.target
  const n = e.items.length
  switch (e.kind) {
    case 'files':
      return e.direction === 'down'
        ? fill(tr('{t}에서 {n}개 받음', 'Copied {n} from {t}'), { t, n })
        : fill(tr('{t}(으)로 {n}개 올림', 'Copied {n} to {t}'), { t, n })
    case 'imageSave':
      return fill(tr('이미지 {t} 저장', 'Saved image {t}'), { t })
    case 'imageLoad':
      return fill(tr('이미지 불러오기 ({t})', 'Loaded image ({t})'), { t })
    case 'export':
      return fill(tr('{t} 파일 시스템 내보내기', 'Exported filesystem of {t}'), { t })
    case 'import':
      return fill(tr('{t}(으)로 파일 시스템 가져오기', 'Imported filesystem as {t}'), { t })
  }
}

function outcomeBadge(o: Outcome) {
  switch (o) {
    case 'running':
      return (
        <span className="badge">
          <LoaderCircle size={11} className="spin" aria-hidden /> {tr('진행 중', 'running')}
        </span>
      )
    case 'done':
      return <span className="badge ok">{tr('완료', 'done')}</span>
    case 'partial':
      return <span className="badge error">{tr('일부 실패', 'partly failed')}</span>
    case 'failed':
      return <span className="badge error">{tr('실패', 'failed')}</span>
    case 'interrupted':
      return <span className="badge">{tr('중단됨', 'interrupted')}</span>
  }
}

/** 파일 전송 기록(Haven Desktop의 File transfers 화면). 전체 경로·크기·결과, 탐색기에서 보기, 다시 하기. */
export function TransfersList(props: { state: SidebarState }) {
  const [query, setQuery] = useState('')
  const [failedOnly, setFailedOnly] = useState(false)
  const [open, setOpen] = useState<number | undefined>()
  const entries = useMemo(() => {
    const q = query.trim().toLowerCase()
    return props.state.transfers.filter((e) => {
      const o = outcome(e)
      if (failedOnly && o !== 'failed' && o !== 'partial' && o !== 'interrupted') return false
      return !q || [e.target, ...e.items.flatMap((i) => [i.from, i.to])].some((s) => s.toLowerCase().includes(q))
    })
  }, [props.state.transfers, query, failedOnly])

  return (
    <>
      <div className="toolbar">
        <SearchBox value={query} onChange={setQuery} placeholder={tr('경로, 컨테이너, 이미지로 찾기', 'Search by path, container, image')} />
      </div>
      <div className="chips" role="radiogroup" aria-label={tr('결과', 'Result')}>
        <button type="button" role="radio" aria-checked={!failedOnly} className="chip" onClick={() => setFailedOnly(false)}>
          {tr('전체', 'All')}
        </button>
        <button type="button" role="radio" aria-checked={failedOnly} className="chip" onClick={() => setFailedOnly(true)}>
          {tr('실패·중단', 'Failed & interrupted')}
        </button>
      </div>
      {entries.length === 0 ? (
        <Empty icon={ArrowLeftRight}>
          {props.state.transfers.length === 0
            ? tr('컨테이너 파일 받기·올리기, 이미지 저장·불러오기, 내보내기·가져오기가 여기 남습니다.', 'Container file copies, image save and load, and export and import are recorded here.')
            : tr('맞는 기록이 없습니다.', 'No entries match.')}
        </Empty>
      ) : (
        <ol className="activity" aria-label={tr('파일 전송', 'File transfers')}>
          {entries.map((e) => {
            const o = outcome(e)
            const Icon = e.direction === 'down' ? ArrowDownToLine : ArrowUpFromLine
            const expanded = open === e.id
            const size = e.items.reduce((n, i) => n + (i.size ?? 0), 0)
            const retry = o === 'failed' || o === 'partial' || o === 'interrupted'
            return (
              <li key={e.id} className="activity-item transfer">
                <Icon size={14} className={o === 'failed' || o === 'partial' ? 'text-error' : 'muted'} aria-hidden />
                <div className="activity-main">
                  <button type="button" className="transfer-head" aria-expanded={expanded} onClick={() => setOpen(expanded ? undefined : e.id)}>
                    <span className="ellipsis" title={title(e)}>
                      {title(e)}
                    </span>
                    {outcomeBadge(o)}
                  </button>
                  <div className="muted small">
                    {formatDateTime(e.started)}
                    {size > 0 ? ` · ${formatBytes(size)}` : ''}
                  </div>
                  {expanded && (
                    <ul className="transfer-items">
                      {e.items.map((i, n) => (
                        <li key={n} className={i.status === 'failed' ? 'text-error' : undefined}>
                          <div className="mono small path" title={i.from}>
                            {i.from}
                          </div>
                          {i.to && (
                            <div className="mono small path muted" title={i.to}>
                              → {i.to}
                            </div>
                          )}
                          {i.error && <div className="small">{i.error}</div>}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <span className="row-actions">
                  {retry && <IconButton icon={RotateCw} label={tr('실패한 것 다시 하기', 'Retry what failed')} onClick={() => send({ type: 'transfer', action: 'retry', id: e.id })} />}
                  <IconButton icon={FolderSearch} label={tr('탐색기에서 보기', 'Show in Explorer')} onClick={() => send({ type: 'transfer', action: 'reveal', id: e.id })} />
                  <IconButton
                    icon={Copy}
                    label={tr('경로 복사', 'Copy paths')}
                    onClick={() => send({ type: 'copy', text: e.items.map((i) => (i.to ? `${i.from} -> ${i.to}` : i.from)).join('\n') })}
                  />
                </span>
              </li>
            )
          })}
        </ol>
      )}
      {props.state.transfers.length > 0 && (
        <div className="toolbar end">
          <Button small onClick={() => send({ type: 'command', command: 'clearTransfers' })}>
            {tr('기록 지우기', 'Clear history')}
          </Button>
        </div>
      )}
    </>
  )
}
