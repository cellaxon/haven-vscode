import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Box,
  CornerLeftUp,
  Download,
  ExternalLink,
  File,
  Folder,
  HardDrive,
  Link,
  Monitor,
  RefreshCw,
  Upload,
  type LucideIcon,
} from 'lucide-react'
import type { ClashRow, FileEntry, PathCrumb } from '../../../src/shared/model'
import type { CopySourceMessage } from '../../../src/shared/protocol'
import { fill, tr } from '../../../src/shared/i18n'
import { formatBytes, formatDateTime } from '../../../src/shared/format'
import { isVirtualPath, joinContainerPath } from '../../../src/shared/paths'
import { Button, Empty, IconButton, Spinner } from '../ui/components'
import { loadViewState, send, updateViewState, useHostMessages } from '../ui/host'

type Side = 'local' | 'container'
const DRAG_TYPE = 'application/x-haven-files'

interface PaneState {
  path: string
  crumbs: PathCrumb[]
  parent?: string
  entries: FileEntry[]
  loading: boolean
  error?: string
}

const EMPTY_PANE: PaneState = { path: '', crumbs: [], entries: [], loading: true }

function windowsJoin(dir: string, name: string): string {
  return /[\\/]$/.test(dir) ? `${dir}${name}` : `${dir}\\${name}`
}

/**
 * 파일 창(Haven Desktop file_transfer.rs). 왼쪽 Windows 폴더, 오른쪽 컨테이너 폴더. 여러 개를 고르고(Ctrl/Shift)
 * 가운데 단추나 끌어 놓기로 옮긴다. 같은 이름이 있으면 비교표에서 덮어쓸 것을 고른다.
 */
export function FilesTab(props: { canExec: boolean; active: boolean; name: string }) {
  const [local, setLocal] = useState<PaneState>(EMPTY_PANE)
  const [remote, setRemote] = useState<PaneState>({ ...EMPTY_PANE, path: loadViewState({ filesPath: '/' }).filesPath })
  const [selLocal, setSelLocal] = useState<string[]>([])
  const [selRemote, setSelRemote] = useState<string[]>([])
  const [clash, setClash] = useState<{ token: number; rows: ClashRow[]; total: number; direction: 'up' | 'down' } | undefined>()
  const [copying, setCopying] = useState<number | undefined>()
  const seqLocal = useRef(0)
  const seqRemote = useRef(0)
  const tokens = useRef(1)

  const listLocal = (path: string) => {
    setSelLocal([])
    send({ type: 'listLocal', path, seq: ++seqLocal.current })
  }
  const listRemote = (path: string) => {
    setSelRemote([])
    send({ type: 'listDir', path, seq: ++seqRemote.current })
  }

  useHostMessages((message) => {
    if (message.type === 'files' && message.seq === seqRemote.current) {
      setRemote((old) => ({
        path: message.path,
        crumbs: message.crumbs,
        ...(message.parent !== undefined ? { parent: message.parent } : {}),
        entries: message.loading ? old.entries : message.entries,
        loading: !!message.loading,
        ...(message.error ? { error: message.error } : {}),
      }))
    }
    if (message.type === 'localFiles' && message.seq === seqLocal.current) {
      setLocal((old) => ({
        path: message.path,
        crumbs: message.crumbs,
        ...(message.parent !== undefined ? { parent: message.parent } : {}),
        entries: message.loading ? old.entries : message.entries,
        loading: !!message.loading,
        ...(message.error ? { error: message.error } : {}),
      }))
    }
    // 비교표는 확장이 원본을 들고 있다(탐색기에서 끌어 온 것도 같다). 화면은 고른 결과만 돌려준다.
    if (message.type === 'clashes') setClash({ token: message.token, rows: message.rows, total: message.total, direction: message.direction })
    if (message.type === 'copyDone') setCopying((c) => (c === message.token ? undefined : c))
  })

  // 처음 보일 때와 실행 상태가 바뀔 때 읽는다(경로는 탐색으로 바뀐다).
  useEffect(() => {
    if (!props.active || !props.canExec) return
    listRemote(remote.path || '/')
    if (local.crumbs.length === 0) listLocal('')
  }, [props.active, props.canExec])

  useEffect(() => {
    if (remote.path) updateViewState({ filesPath: remote.path })
  }, [remote.path])

  const startCopy = (direction: 'up' | 'down', sources: CopySourceMessage[], toDir: string) => {
    if (sources.length === 0) return
    const token = tokens.current++
    setCopying(token)
    send({ type: 'copyFiles', token, direction, sources, toDir })
  }

  const sourcesOf = (side: Side, names: string[]): CopySourceMessage[] => {
    const pane = side === 'local' ? local : remote
    return pane.entries
      .filter((e) => names.includes(e.name))
      .map((e) => ({
        path: side === 'local' ? windowsJoin(pane.path, e.name) : joinContainerPath(pane.path, e.name),
        name: e.name,
        isDir: e.isDir,
        ...(e.kind === 'file' ? { size: e.size } : {}),
        ...(e.modified ? { modified: e.modified } : {}),
      }))
  }

  const toContainer = (names = selLocal) => startCopy('up', sourcesOf('local', names), remote.path)
  const toWindows = (names = selRemote) => startCopy('down', sourcesOf('container', names), local.path)

  if (!props.canExec) {
    return <Empty icon={Folder}>{tr('파일은 컨테이너가 실행 중일 때만 볼 수 있습니다(안에서 셸과 stat을 씁니다).', 'Files can be browsed only while the container is running (uses a shell and stat inside it).')}</Empty>
  }

  const localReady = local.path !== '' && !local.loading
  const remoteWritable = !isVirtualPath(remote.path)
  const busy = copying !== undefined

  return (
    <div className="file-window">
      <FilePane
        side="local"
        title={tr('Windows', 'Windows')}
        icon={Monitor}
        pane={local}
        selected={selLocal}
        onSelect={setSelLocal}
        onNavigate={listLocal}
        onOpenFile={() => undefined}
        onDropFiles={(payload) => payload.side === 'container' && toWindows(payload.names)}
        dropEnabled={local.path !== ''}
      />
      <div className="transfer-buttons" role="group" aria-label={tr('옮기기', 'Copy')}>
        <IconButton
          icon={ArrowRight}
          outlined
          busy={busy}
          label={fill(tr('고른 {n}개를 컨테이너로', 'Copy {n} selected to the container'), { n: selLocal.length })}
          disabled={selLocal.length === 0 || !remoteWritable || busy || !local.path}
          onClick={() => toContainer()}
        />
        <IconButton
          icon={ArrowLeft}
          outlined
          busy={busy}
          label={fill(tr('고른 {n}개를 Windows로', 'Copy {n} selected to Windows'), { n: selRemote.length })}
          disabled={selRemote.length === 0 || !localReady || busy}
          onClick={() => toWindows()}
        />
      </div>
      <FilePane
        side="container"
        title={fill(tr('컨테이너: {name}', 'Container: {name}'), { name: props.name })}
        icon={Box}
        pane={remote}
        selected={selRemote}
        onSelect={setSelRemote}
        onNavigate={listRemote}
        onOpenFile={(e) => send({ type: 'openFile', path: joinContainerPath(remote.path, e.name) })}
        onDropFiles={(payload) => payload.side === 'local' && remoteWritable && toContainer(payload.names)}
        onDropUris={(uris) => {
          if (!remoteWritable) return
          const token = tokens.current++
          setCopying(token)
          send({ type: 'dropUris', token, uris, toDir: remote.path })
        }}
        dropEnabled={remoteWritable}
        tools={
          <>
            <IconButton icon={Upload} outlined label={tr('이 폴더로 올리기…', 'Upload into this folder…')} disabled={!remoteWritable} onClick={() => send({ type: 'upload', dir: remote.path })} />
            <IconButton
              icon={Download}
              outlined
              label={tr('고른 것을 다른 폴더로 받기…', 'Download selected to another folder…')}
              disabled={selRemote.length !== 1}
              onClick={() => selRemote[0] && send({ type: 'download', path: joinContainerPath(remote.path, selRemote[0]) })}
            />
          </>
        }
      />
      <p className="muted small hint file-hint">
        {tr(
          '두 번 누르거나 Enter로 열기 · Backspace로 위 폴더 · Ctrl/Shift로 여러 개 · 끌어 건너편에 놓거나 가운데 단추 · VS Code 탐색기에서 Shift를 누른 채 끌어 놓기',
          'Double-click or Enter to open · Backspace for the folder above · Ctrl/Shift to select several · Drag across or use the middle buttons · Shift-drag from the VS Code Explorer',
        )}
      </p>
      {clash && (
        <ClashDialog
          rows={clash.rows}
          total={clash.total}
          direction={clash.direction}
          onCancel={() => {
            send({ type: 'resolveClash', token: clash.token })
            setClash(undefined)
          }}
          onConfirm={(skip) => {
            send({ type: 'resolveClash', token: clash.token, skip })
            setClash(undefined)
          }}
        />
      )}
    </div>
  )
}

interface DragPayload {
  side: Side
  names: string[]
}

function FilePane(props: {
  side: Side
  title: string
  icon: LucideIcon
  pane: PaneState
  selected: string[]
  onSelect: (names: string[]) => void
  onNavigate: (path: string) => void
  onOpenFile: (entry: FileEntry) => void
  onDropFiles: (payload: DragPayload) => void
  onDropUris?: (uris: string[]) => void
  dropEnabled: boolean
  tools?: ReactNode
}) {
  const { pane, selected } = props
  const [anchor, setAnchor] = useState<string | undefined>()
  const [over, setOver] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  const names = useMemo(() => pane.entries.map((e) => e.name), [pane.entries])

  const activate = (e: FileEntry) => {
    if (e.isDir) props.onNavigate(props.side === 'local' ? windowsJoin(pane.path, e.name) : joinContainerPath(pane.path, e.name))
    else if (e.kind === 'file') props.onOpenFile(e)
  }

  const click = (ev: MouseEvent, name: string) => {
    if (ev.shiftKey && anchor) {
      const a = names.indexOf(anchor)
      const b = names.indexOf(name)
      props.onSelect(names.slice(Math.min(a, b), Math.max(a, b) + 1))
    } else if (ev.ctrlKey || ev.metaKey) {
      props.onSelect(selected.includes(name) ? selected.filter((n) => n !== name) : [...selected, name])
      setAnchor(name)
    } else {
      props.onSelect([name])
      setAnchor(name)
    }
  }

  const key = (ev: KeyboardEvent) => {
    const current = anchor ? names.indexOf(anchor) : -1
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault()
      const next = names[Math.max(0, Math.min(names.length - 1, current + (ev.key === 'ArrowDown' ? 1 : -1)))]
      if (!next) return
      props.onSelect(ev.shiftKey && anchor ? [...new Set([...selected, next])] : [next])
      setAnchor(next)
      listRef.current?.querySelector(`[data-name="${CSS.escape(next)}"]`)?.scrollIntoView({ block: 'nearest' })
    } else if (ev.key === 'Enter') {
      const entry = pane.entries.find((e) => e.name === anchor)
      if (entry) activate(entry)
    } else if (ev.key === 'Backspace' && pane.parent !== undefined) {
      ev.preventDefault()
      props.onNavigate(pane.parent)
    } else if (ev.key === 'a' && (ev.ctrlKey || ev.metaKey)) {
      ev.preventDefault()
      props.onSelect(names)
    }
  }

  const dragStart = (ev: DragEvent, name: string) => {
    const picked = selected.includes(name) ? selected : [name]
    if (!selected.includes(name)) props.onSelect([name])
    ev.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ side: props.side, names: picked } satisfies DragPayload))
    ev.dataTransfer.effectAllowed = 'copy'
  }

  const drop = (ev: DragEvent) => {
    ev.preventDefault()
    setOver(false)
    if (!props.dropEnabled) return
    const own = ev.dataTransfer.getData(DRAG_TYPE)
    if (own) {
      try {
        const payload = JSON.parse(own) as DragPayload
        if (payload.side !== props.side) props.onDropFiles(payload)
      } catch {
        // 모르는 끌기는 무시한다.
      }
      return
    }
    // VS Code 탐색기(Shift를 누른 채 끌기)는 URI 목록을 준다.
    const uriList = ev.dataTransfer.getData('application/vnd.code.uri-list') || ev.dataTransfer.getData('text/uri-list')
    if (uriList && props.onDropUris) {
      const uris = uriList.split(/\r?\n/).map((u) => u.trim()).filter((u) => u && !u.startsWith('#'))
      if (uris.length > 0) props.onDropUris(uris)
    }
  }

  const Icon = props.icon
  return (
    <section
      className={`file-pane${over ? ' drop-target' : ''}`}
      aria-label={props.title}
      onDragOver={(ev) => {
        if (!props.dropEnabled) return
        ev.preventDefault()
        ev.dataTransfer.dropEffect = 'copy'
        setOver(true)
      }}
      onDragLeave={(ev) => {
        if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) setOver(false)
      }}
      onDrop={drop}
    >
      <div className="pane-title">
        <Icon size={14} aria-hidden />
        <strong className="ellipsis">{props.title}</strong>
      </div>
      <div className="toolbar">
        <IconButton icon={CornerLeftUp} outlined label={tr('위 폴더', 'Parent folder')} disabled={pane.parent === undefined} onClick={() => pane.parent !== undefined && props.onNavigate(pane.parent)} />
        <nav className="crumbs" aria-label={tr('경로', 'Path')}>
          {pane.crumbs.map((c, i) => (
            <span key={`${c.path}-${i}`} className="crumb">
              {i > 0 && <span className="muted crumb-sep">›</span>}
              <button type="button" className={i === pane.crumbs.length - 1 ? 'current' : ''} onClick={() => props.onNavigate(c.path)}>
                {c.label}
              </button>
            </span>
          ))}
        </nav>
        <IconButton icon={RefreshCw} outlined label={tr('새로 고침', 'Refresh')} onClick={() => props.onNavigate(pane.path)} />
        {props.tools}
      </div>
      {pane.error && <div className="notice mono">{pane.error}</div>}
      {pane.loading && pane.entries.length === 0 ? (
        <Spinner />
      ) : (
        <div className="file-table" role="grid" aria-multiselectable="true" aria-label={pane.path || props.title} tabIndex={0} onKeyDown={key} ref={listRef} aria-busy={pane.loading}>
          <div className="file-row head" role="row">
            <span role="columnheader">{tr('이름', 'Name')}</span>
            <span role="columnheader" className="num">
              {tr('크기', 'Size')}
            </span>
            <span role="columnheader">{tr('수정', 'Modified')}</span>
          </div>
          {pane.entries.length === 0 && !pane.error ? (
            <div className="muted file-empty">{tr('빈 폴더입니다.', 'Empty folder.')}</div>
          ) : (
            pane.entries.map((e) => {
              const isSel = selected.includes(e.name)
              const EntryIcon = pane.path === '' && props.side === 'local' ? HardDrive : e.kind === 'link' ? Link : e.isDir ? Folder : File
              return (
                <div
                  key={e.name}
                  data-name={e.name}
                  role="row"
                  aria-selected={isSel}
                  className={`file-row${isSel ? ' selected' : ''}`}
                  draggable={pane.path !== ''}
                  onDragStart={(ev) => dragStart(ev, e.name)}
                  onClick={(ev) => click(ev, e.name)}
                  onDoubleClick={() => activate(e)}
                  title={e.linkTarget ? `${e.name} → ${e.linkTarget}` : e.name}
                >
                  <span role="gridcell" className="file-name">
                    <EntryIcon size={14} aria-hidden className={e.isDir ? 'folder' : 'muted'} />
                    <span className="ellipsis">{e.name}</span>
                  </span>
                  <span role="gridcell" className="num muted">
                    {e.kind === 'file' ? formatBytes(e.size) : ''}
                  </span>
                  <span role="gridcell" className="muted">
                    {e.modified ? formatDateTime(e.modified).slice(0, 16) : ''}
                  </span>
                </div>
              )
            })
          )}
        </div>
      )}
      {props.side === 'container' && selected.length === 1 && pane.entries.find((e) => e.name === selected[0])?.kind === 'file' && (
        <button type="button" className="link small open-file" onClick={() => props.onOpenFile(pane.entries.find((e) => e.name === selected[0]) as FileEntry)}>
          <ExternalLink size={12} aria-hidden /> {tr('편집기에서 열기(사본)', 'Open in editor (copy)')}
        </button>
      )}
    </section>
  )
}

/** 같은 이름이 겹칠 때 고르는 표(Haven Desktop clash_dialog.rs). 왼쪽 Windows, 오른쪽 컨테이너, 더 새것의 시각을 강조한다. */
function ClashDialog(props: { rows: ClashRow[]; total: number; direction: 'up' | 'down'; onCancel: () => void; onConfirm: (skip: string[]) => void }) {
  const choosable = props.rows.filter((r) => r.kind !== 'conflict')
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(choosable.map((r) => r.name)))
  const others = props.total - props.rows.length
  const send = props.total - props.rows.length + chosen.size
  // 표의 칸 순서는 창과 같다: 왼쪽 Windows, 오른쪽 컨테이너.
  const sides = (r: ClashRow) => (props.direction === 'up' ? { windows: r.source, container: r.target } : { windows: r.target, container: r.source })
  const time = (ms?: number) => (ms ? formatDateTime(ms).slice(0, 16) : '–')
  const size = (s: { isDir: boolean; size?: number }) => (s.isDir ? tr('폴더', 'folder') : s.size !== undefined ? formatBytes(s.size) : '–')

  useEffect(() => {
    const key = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && props.onCancel()
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])

  return (
    <div className="overlay" role="presentation">
      <div className="sheet wide" role="dialog" aria-modal="true" aria-label={tr('같은 이름이 있습니다', 'Some names already exist')}>
        <h2>{fill(tr('같은 이름이 {n}개 있습니다', '{n} names already exist'), { n: props.rows.length })}</h2>
        <p className="muted small">
          {props.direction === 'up' ? tr('컨테이너에 같은 이름이 있습니다.', 'The container already has these names.') : tr('Windows 폴더에 같은 이름이 있습니다.', 'The Windows folder already has these names.')}{' '}
          {tr('파일은 덮어쓰고 폴더는 합칩니다. 고르지 않은 것은 보내지 않습니다.', 'Files are overwritten and folders are merged. Unchecked items are not copied.')}
          {others > 0 && ` ${fill(tr('겹치지 않는 {n}개는 그대로 보냅니다.', 'The other {n} are copied as usual.'), { n: others })}`}
        </p>
        <div className="clash-table" role="table">
          <div className="clash-row head" role="row">
            <span role="columnheader">
              <input
                type="checkbox"
                className="check"
                aria-label={tr('모두 고르기', 'Select all')}
                checked={chosen.size === choosable.length && choosable.length > 0}
                onChange={(e) => setChosen(new Set(e.target.checked ? choosable.map((r) => r.name) : []))}
              />
            </span>
            <span role="columnheader">{tr('이름', 'Name')}</span>
            <span role="columnheader">Windows</span>
            <span role="columnheader">{tr('컨테이너', 'Container')}</span>
          </div>
          {props.rows.map((r) => {
            const s = sides(r)
            const newerWin = (s.windows.modified ?? 0) > (s.container.modified ?? 0)
            const newerCon = (s.container.modified ?? 0) > (s.windows.modified ?? 0)
            return (
              <div key={r.name} className={`clash-row${r.kind === 'conflict' ? ' disabled' : ''}`} role="row">
                <span role="cell">
                  <input
                    type="checkbox"
                    className="check"
                    disabled={r.kind === 'conflict'}
                    checked={chosen.has(r.name)}
                    aria-label={r.name}
                    onChange={(e) =>
                      setChosen((old) => {
                        const next = new Set(old)
                        if (e.target.checked) next.add(r.name)
                        else next.delete(r.name)
                        return next
                      })
                    }
                  />
                </span>
                <span role="cell" className="ellipsis" title={r.name}>
                  {r.name}
                  <span className="muted small">
                    {' '}
                    · {r.kind === 'merge' ? tr('합침', 'merge') : r.kind === 'overwrite' ? tr('덮어씀', 'overwrite') : tr('종류가 달라 건너뜀', 'different kinds, skipped')}
                  </span>
                </span>
                <span role="cell" className={`small${newerWin ? ' newer' : ''}`}>
                  {size(s.windows)} · {time(s.windows.modified)}
                </span>
                <span role="cell" className={`small${newerCon ? ' newer' : ''}`}>
                  {size(s.container)} · {time(s.container.modified)}
                </span>
              </div>
            )
          })}
        </div>
        <div className="sheet-actions">
          <Button onClick={props.onCancel}>{tr('취소', 'Cancel')}</Button>
          <Button variant="primary" disabled={send === 0} onClick={() => props.onConfirm(props.rows.map((r) => r.name).filter((n) => !chosen.has(n)))}>
            {fill(tr('{n}개 보내기', 'Copy {n}'), { n: send })}
          </Button>
        </div>
      </div>
    </div>
  )
}
