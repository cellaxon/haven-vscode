import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDownToLine, Copy, Eraser, Save } from 'lucide-react'
import type { LogLine } from '../../../src/shared/model'
import { fill, tr } from '../../../src/shared/i18n'
import { formatTimestamp } from '../../../src/shared/format'
import { IconButton, SearchBox, Switch } from '../ui/components'
import { send, useHostMessages } from '../ui/host'

/** 화면에 남길 최대 줄 수. 넘으면 오래된 줄부터 버린다(확장이 아니라 화면 메모리 보호). */
const MAX_LINES = 20_000
const TAILS = [100, 500, 2000, 10000] as const

/** 로그 탭(Haven Desktop container_logs.rs): 따라가기, 거르기, 복사·저장. */
export function LogsTab(props: { name: string; active: boolean }) {
  const [lines, setLines] = useState<LogLine[]>([])
  const [follow, setFollow] = useState(true)
  // 0: 고르지 않음(확장 설정 `haven.logs.tail`을 따른다). 확장이 그 값을 알려 준다.
  const [tail, setTail] = useState<number>(0)
  const [defaultTail, setDefaultTail] = useState<number | undefined>()
  const [filter, setFilter] = useState('')
  const [timestamps, setTimestamps] = useState(true)
  const [wrap, setWrap] = useState(true)
  const [ended, setEnded] = useState<string | undefined>()
  const [stick, setStick] = useState(true)
  const started = useRef(false)
  const box = useRef<HTMLDivElement>(null)

  useHostMessages((message) => {
    if (message.type !== 'logs') return
    if (message.reset) setEnded(undefined)
    if (message.defaultTail !== undefined) setDefaultTail(message.defaultTail)
    if (message.ended !== undefined) setEnded(message.ended || tr('로그를 다 읽었습니다.', 'Reached the end of the log.'))
    setLines((old) => {
      const next = message.reset ? message.lines : old.concat(message.lines)
      return next.length > MAX_LINES ? next.slice(next.length - MAX_LINES) : next
    })
  })

  // 처음 보일 때 한 번, 그 뒤에는 따라가기·줄 수를 바꿀 때만 다시 받는다(탭을 오가도 그대로).
  const [activated, setActivated] = useState(props.active)
  useEffect(() => {
    if (props.active) setActivated(true)
  }, [props.active])
  useEffect(() => {
    if (!activated) return
    started.current = true
    send({ type: 'logs', follow, tail })
  }, [activated, follow, tail])

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return q ? lines.filter((l) => l.text.toLowerCase().includes(q)) : lines
  }, [lines, filter])

  useLayoutEffect(() => {
    if (stick && box.current) box.current.scrollTop = box.current.scrollHeight
  }, [shown, stick, props.active])

  const text = () => shown.map((l) => (timestamps && l.timestamp ? `${l.timestamp} ${l.text}` : l.text)).join('\n')

  return (
    <div className="logs">
      <div className="toolbar wrap">
        <SearchBox value={filter} onChange={setFilter} placeholder={tr('로그 필터', 'Filter logs')} />
        <Switch checked={follow} onChange={setFollow}>
          {tr('따라가기', 'Follow')}
        </Switch>
        <label className="inline">
          <span className="muted">{tr('줄', 'Lines')}</span>
          <select
            className="select narrow"
            value={tail}
            title={tr('처음에 가져올 줄 수. 기본값은 설정 haven.logs.tail', 'Lines to load first. The default comes from the haven.logs.tail setting')}
            onChange={(e) => setTail(Number(e.target.value))}
          >
            <option value={0}>
              {defaultTail === undefined ? tr('기본값', 'Default') : fill(tr('기본값({n})', 'Default ({n})'), { n: defaultTail })}
            </option>
            {TAILS.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <Switch checked={timestamps} onChange={setTimestamps}>
          {tr('시각', 'Time')}
        </Switch>
        <Switch checked={wrap} onChange={setWrap}>
          {tr('줄 바꿈', 'Wrap')}
        </Switch>
        <span className="spacer" />
        <IconButton icon={Copy} label={tr('보이는 로그 복사', 'Copy shown logs')} disabled={shown.length === 0} onClick={() => send({ type: 'copy', text: text() })} />
        <IconButton icon={Save} label={tr('파일로 저장…', 'Save to file…')} disabled={shown.length === 0} onClick={() => send({ type: 'saveLogs', text: text() })} />
        <IconButton icon={Eraser} label={tr('화면 지우기', 'Clear view')} onClick={() => setLines([])} />
      </div>
      <div
        ref={box}
        className={`log-view${wrap ? ' wrap' : ''}`}
        role="log"
        aria-live="off"
        aria-label={fill(tr('{name} 로그', '{name} logs'), { name: props.name })}
        tabIndex={0}
        onScroll={(e) => {
          const el = e.currentTarget
          setStick(el.scrollHeight - el.scrollTop - el.clientHeight < 24)
        }}
      >
        {shown.length === 0 ? (
          <div className="muted log-empty">{lines.length === 0 ? (ended ?? tr('로그를 기다리는 중…', 'Waiting for logs…')) : tr('맞는 줄이 없습니다.', 'No lines match.')}</div>
        ) : (
          shown.map((l, i) => (
            <div key={i} className={`log-line${l.stderr ? ' stderr' : ''}`}>
              {timestamps && l.timestamp && <span className="log-time">{formatTimestamp(l.timestamp)}</span>}
              <span className="log-text">{l.text}</span>
            </div>
          ))
        )}
      </div>
      <div className="log-status muted small">
        <span>{fill(tr('{n}줄', '{n} lines'), { n: shown.length })}</span>
        {lines.length >= MAX_LINES && <span>· {fill(tr('최근 {n}줄만 보입니다', 'showing the last {n} lines'), { n: MAX_LINES })}</span>}
        {ended && lines.length > 0 && <span>· {ended}</span>}
        <span className="spacer" />
        {!stick && (
          <button type="button" className="link" onClick={() => setStick(true)}>
            <ArrowDownToLine size={12} aria-hidden /> {tr('맨 아래로', 'Jump to bottom')}
          </button>
        )}
      </div>
    </div>
  )
}
