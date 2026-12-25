import { useEffect, useState } from 'react'
import { Archive, Braces, CircleStop, Copy, FileText, Folder, Gauge, Info, Play, Plug, RotateCw, Skull, SquareTerminal, Trash2 } from 'lucide-react'
import type { ContainerAction, DetailState, DetailTab } from '../../../src/shared/protocol'
import { DETAIL_TABS } from '../../../src/shared/protocol'
import { tr } from '../../../src/shared/i18n'
import { shortId } from '../../../src/shared/format'
import { applySettings, initial, loadViewState, send, updateViewState, useHostMessages } from '../ui/host'
import { Button, containerStateText, containerTone, IconButton, MoreMenu, StatusDot } from '../ui/components'
import { InfoTab } from './InfoTab'
import { LogsTab } from './LogsTab'
import { UsageTab } from './UsageTab'
import { FilesTab } from './FilesTab'

interface Initial {
  state: DetailState
  tab: DetailTab
}

export function App() {
  const start = initial<Initial>()
  const [state, setState] = useState<DetailState>(() => start?.state ?? { id: '', name: '', settings: { locale: 'en', palette: 'vscode', groupLabels: [], groupByDefault: true } })
  const [tab, setTab] = useState<DetailTab>(() => loadViewState({ tab: start?.tab ?? 'info' }).tab)
  // 한 번 연 탭은 그대로 두어(숨김) 로그·파일 위치가 탭을 오가도 남게 한다.
  const [opened, setOpened] = useState<Set<DetailTab>>(() => new Set([tab]))

  applySettings(state.settings)

  useHostMessages((message) => {
    if (message.type === 'detail') setState(message.state)
    if (message.type === 'focusTab') select(message.tab)
  }, true)

  const select = (next: DetailTab) => {
    setTab(next)
    setOpened((o) => (o.has(next) ? o : new Set([...o, next])))
  }

  useEffect(() => {
    updateViewState({ tab })
    send({ type: 'tab', tab })
  }, [tab])

  const c = state.summary
  const act = (action: ContainerAction) => send({ type: 'container', action, id: state.id })
  const busy = state.busy
  const running = c?.running ?? state.detail?.running ?? false
  const canExec = running && !(c?.paused ?? state.detail?.paused ?? false)
  const tone = c ? containerTone(c, busy) : 'idle'

  const tabs: { key: DetailTab; label: string; icon: typeof Info }[] = [
    { key: 'info', label: tr('정보', 'Info'), icon: Info },
    { key: 'logs', label: tr('로그', 'Logs'), icon: FileText },
    { key: 'usage', label: tr('사용량', 'Usage'), icon: Gauge },
    { key: 'files', label: tr('파일', 'Files'), icon: Folder },
  ]

  return (
    <div className="detail">
      <header className="detail-header">
        <div className="title-line">
          <h1 className="ellipsis" title={state.name}>
            {state.name}
          </h1>
          <span className="spacer" />
          {c && running ? (
            <IconButton icon={CircleStop} outlined label={tr('중지', 'Stop')} busy={busy === 'stop'} disabled={!!busy} onClick={() => act('stop')} />
          ) : (
            <IconButton icon={Play} outlined label={tr('시작', 'Start')} busy={busy === 'start'} disabled={!!busy || !c} onClick={() => act('start')} />
          )}
          <IconButton icon={RotateCw} outlined label={tr('재시작', 'Restart')} busy={busy === 'restart'} disabled={!!busy || !running} onClick={() => act('restart')} />
          <MoreMenu
            items={[
              { label: tr('검사(JSON)', 'Inspect (JSON)'), icon: Braces, onClick: () => act('inspect') },
              { label: tr('ID 복사', 'Copy ID'), icon: Copy, onClick: () => act('copyId') },
              { label: tr('파일 시스템 내보내기…', 'Export filesystem…'), icon: Archive, disabled: running || !!busy || !c, onClick: () => act('export') },
              { separator: true, label: '', onClick: () => undefined },
              { label: tr('강제 종료…', 'Kill…'), icon: Skull, disabled: !running || !!busy, onClick: () => act('kill') },
              { label: tr('삭제…', 'Remove…'), icon: Trash2, danger: true, disabled: !!busy || !c, onClick: () => act('remove') },
            ]}
          />
        </div>
        <div className="status-line">
          {c ? (
            <>
              <StatusDot tone={tone} pulse={!!busy} />
              <span className={tone === 'error' ? 'text-error' : tone === 'working' ? 'text-working' : ''}>{containerStateText(c, busy)}</span>
            </>
          ) : (
            <span className="muted">{state.error ?? tr('읽는 중…', 'Loading…')}</span>
          )}
          <span className="mono muted" title={state.id}>
            {shortId(state.id)}
          </span>
          <IconButton icon={Copy} label={tr('ID 복사', 'Copy ID')} onClick={() => act('copyId')} />
        </div>
        <div className="tool-line">
          <Button small icon={SquareTerminal} disabled={!canExec} onClick={() => act('terminal')} title={tr('컨테이너 안에서 셸을 엽니다(VS Code 터미널).', 'Open a shell in the container (VS Code terminal).')}>
            {tr('터미널', 'Terminal')}
          </Button>
          <Button small icon={Plug} disabled={!canExec} onClick={() => act('attach')} title={tr('주 프로세스의 입출력에 연결합니다. 창을 닫아도 컨테이너는 계속 돕니다.', "Attach to the main process. Closing the terminal doesn't stop the container.")}>
            {tr('콘솔', 'Console')}
          </Button>
        </div>
        <div className="segmented tabs" role="tablist" aria-label={tr('상세', 'Details')}>
          {tabs.map((t, i) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              id={`tab-${t.key}`}
              aria-controls={`panel-${t.key}`}
              aria-selected={tab === t.key}
              tabIndex={tab === t.key ? 0 : -1}
              onClick={() => select(t.key)}
              onKeyDown={(e) => {
                if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
                const next = DETAIL_TABS[(i + (e.key === 'ArrowRight' ? 1 : DETAIL_TABS.length - 1)) % DETAIL_TABS.length]
                if (next) {
                  select(next)
                  document.getElementById(`tab-${next}`)?.focus()
                }
              }}
            >
              <t.icon size={14} aria-hidden />
              {t.label}
            </button>
          ))}
        </div>
      </header>
      {[...opened].map((key) => (
        <section key={key} id={`panel-${key}`} role="tabpanel" aria-labelledby={`tab-${key}`} className="detail-body" hidden={tab !== key}>
          {key === 'info' && <InfoTab state={state} />}
          {key === 'logs' && <LogsTab name={state.name} active={tab === 'logs'} />}
          {key === 'usage' && <UsageTab running={running} />}
          {key === 'files' && <FilesTab canExec={canExec} active={tab === 'files'} name={state.name} />}
        </section>
      ))}
    </div>
  )
}
