import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { LoaderCircle, MoreHorizontal, Search, type LucideIcon } from 'lucide-react'
import type { ContainerSummary } from '../../../src/shared/model'
import { tr } from '../../../src/shared/i18n'

export const ICON = 15

export function IconButton(props: {
  icon: LucideIcon
  label: string
  onClick: () => void
  disabled?: boolean
  danger?: boolean
  outlined?: boolean
  busy?: boolean
}) {
  const Icon = props.busy ? LoaderCircle : props.icon
  return (
    <button
      type="button"
      className={`icon-btn${props.danger ? ' danger' : ''}${props.outlined ? ' outlined' : ''}`}
      title={props.label}
      aria-label={props.label}
      disabled={props.disabled || props.busy}
      onClick={(e) => {
        e.stopPropagation()
        props.onClick()
      }}
    >
      <Icon size={ICON} className={props.busy ? 'spin' : undefined} aria-hidden />
    </button>
  )
}

export function Button(props: {
  icon?: LucideIcon
  children: ReactNode
  onClick: () => void
  variant?: 'primary' | 'danger'
  small?: boolean
  disabled?: boolean
  title?: string
  type?: 'button' | 'submit'
}) {
  const Icon = props.icon
  return (
    <button
      type={props.type ?? 'button'}
      className={`btn${props.variant ? ` ${props.variant}` : ''}${props.small ? ' small' : ''}`}
      disabled={props.disabled}
      title={props.title}
      onClick={props.onClick}
    >
      {Icon && <Icon size={ICON} aria-hidden />}
      {props.children}
    </button>
  )
}

export function SearchBox(props: { value: string; onChange: (value: string) => void; placeholder: string }) {
  return (
    <label className="search">
      <Search size={14} aria-hidden />
      <span className="sr-only">{props.placeholder}</span>
      <input
        className="input"
        type="search"
        value={props.value}
        placeholder={props.placeholder}
        onChange={(e) => props.onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') props.onChange('')
        }}
      />
    </label>
  )
}

export function Switch(props: { checked: boolean; onChange: (checked: boolean) => void; children: ReactNode }) {
  return (
    <label className="switch">
      <input type="checkbox" role="switch" checked={props.checked} onChange={(e) => props.onChange(e.target.checked)} />
      {props.children}
    </label>
  )
}

export function Empty(props: { icon: LucideIcon; children: ReactNode; action?: ReactNode }) {
  const Icon = props.icon
  return (
    <div className="empty">
      <Icon size={28} aria-hidden />
      <div>{props.children}</div>
      {props.action}
    </div>
  )
}

export function Spinner(props: { label?: string }) {
  return (
    <div className="empty" role="status">
      <LoaderCircle size={22} className="spin" aria-hidden />
      {props.label && <div>{props.label}</div>}
    </div>
  )
}

// ── 컨테이너 상태 ───────────────────────────────────────────────────

export type Tone = 'running' | 'working' | 'error' | 'idle'

/** Haven Desktop과 같은 상태 색: 실행 = 청록, 작업 중·시작 중 = 노랑, 비정상·오류 = 빨강, 멈춤 = 회색. */
export function containerTone(c: ContainerSummary, busy?: string): Tone {
  if (busy) return 'working'
  if (c.health === 'unhealthy') return 'error'
  if (c.paused || c.health === 'starting' || c.state === 'restarting') return 'working'
  if (c.running) return 'running'
  if (c.stopped && c.exitCode !== undefined && c.exitCode !== 0 && c.exitCode !== 137 && c.exitCode !== 143) return 'error'
  return 'idle'
}

export function busyLabel(action: string): string {
  switch (action) {
    case 'start':
      return tr('시작하는 중…', 'Starting…')
    case 'stop':
      return tr('멈추는 중…', 'Stopping…')
    case 'restart':
      return tr('다시 시작하는 중…', 'Restarting…')
    case 'kill':
      return tr('강제 종료하는 중…', 'Killing…')
    case 'remove':
      return tr('지우는 중…', 'Removing…')
    default:
      return tr('작업 중…', 'Working…')
  }
}

/** `Running · Healthy`, `Exited (1)`, `Paused` 같은 짧은 상태 글. */
export function containerStateText(c: ContainerSummary, busy?: string): string {
  if (busy) return busyLabel(busy)
  if (c.paused) return tr('일시 중지됨', 'Paused')
  if (c.running) {
    const health =
      c.health === 'healthy'
        ? tr('정상', 'Healthy')
        : c.health === 'unhealthy'
          ? tr('비정상', 'Unhealthy')
          : c.health === 'starting'
            ? tr('검사 시작 중', 'Starting')
            : ''
    return health ? `${tr('실행 중', 'Running')} · ${health}` : tr('실행 중', 'Running')
  }
  if (c.state === 'created') return tr('만들어짐', 'Created')
  if (c.state === 'restarting') return tr('다시 시작하는 중', 'Restarting')
  if (c.stopped) {
    return c.exitCode !== undefined && c.exitCode !== 0
      ? `${tr('멈춤', 'Stopped')} (${c.exitCode})`
      : tr('멈춤', 'Stopped')
  }
  return c.state || c.status
}

export function StatusDot(props: { tone: Tone; pulse?: boolean }) {
  return <span className={`dot ${props.tone === 'idle' ? '' : props.tone}${props.pulse ? ' pulse' : ''}`} aria-hidden />
}

// ── 메뉴 ─────────────────────────────────────────────────────────────

export interface MenuItem {
  label: string
  icon?: LucideIcon
  onClick: () => void
  danger?: boolean
  disabled?: boolean
  separator?: boolean
}

/** "더 보기" 단추와 그 아래 뜨는 메뉴. 바깥을 누르거나 Esc로 닫는다. 화살표로 옮겨 다닌다. */
export function MoreMenu(props: { items: MenuItem[]; label?: string }) {
  const [anchor, setAnchor] = useState<DOMRect | undefined>()
  const menuRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 })

  useLayoutEffect(() => {
    if (!anchor || !menuRef.current) return
    const menu = menuRef.current.getBoundingClientRect()
    const left = Math.max(4, Math.min(anchor.right - menu.width, window.innerWidth - menu.width - 4))
    const below = anchor.bottom + 2
    const top = below + menu.height > window.innerHeight - 4 ? Math.max(4, anchor.top - menu.height - 2) : below
    setPos({ left, top })
    menuRef.current.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
  }, [anchor])

  useEffect(() => {
    if (!anchor) return
    const close = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) return
      setAnchor(undefined)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAnchor(undefined)
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('blur', close)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('blur', close)
      window.removeEventListener('keydown', key)
    }
  }, [anchor])

  const move = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const buttons = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
    const ix = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const next = buttons[(ix + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]
    next?.focus()
  }

  return (
    <>
      <button
        type="button"
        className="icon-btn"
        title={props.label ?? tr('더 보기', 'More actions')}
        aria-label={props.label ?? tr('더 보기', 'More actions')}
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        onClick={(e) => {
          e.stopPropagation()
          setAnchor(anchor ? undefined : e.currentTarget.getBoundingClientRect())
        }}
      >
        <MoreHorizontal size={ICON} aria-hidden />
      </button>
      {anchor && (
        <div ref={menuRef} className="menu" role="menu" style={pos} onKeyDown={move} onClick={(e) => e.stopPropagation()}>
          {props.items.map((item, i) =>
            item.separator ? (
              <hr key={i} />
            ) : (
              <button
                key={i}
                type="button"
                role="menuitem"
                className={item.danger ? 'danger' : undefined}
                disabled={item.disabled}
                onClick={() => {
                  setAnchor(undefined)
                  item.onClick()
                }}
              >
                {item.icon && <item.icon size={14} aria-hidden />}
                {item.label}
              </button>
            ),
          )}
        </div>
      )}
    </>
  )
}

// ── 작은 그래프 ─────────────────────────────────────────────────────

/** 최근 값의 막대 그래프(사용량). `max`를 주지 않으면 값의 최대에 맞춘다. */
/** 막대 그래프. `max`가 있으면 그 값이 위끝이다(넘는 값은 위끝에 닿는다). `caption`은 위끝 값 표시. */
export function Sparkline(props: { values: number[]; max?: number; height?: number; label: string; tone?: 'primary' | 'running'; caption?: string }) {
  const height = props.height ?? 28
  const count = 60
  const values = props.values.slice(-count)
  const max = props.max ?? Math.max(...values, 1e-9)
  const width = count * 3
  const svg = (
    <svg className="sparkline" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label={props.label} height={height}>
      {values.map((v, i) => {
        const h = Math.max(1, Math.min(1, v / max) * (height - 2))
        return <rect key={i} x={(count - values.length + i) * 3} y={height - h} width={2} height={h} rx={0.5} className={props.tone ?? 'primary'} />
      })}
    </svg>
  )
  if (!props.caption) return svg
  return (
    <div className="sparkline-wrap">
      <span className="sparkline-caption" aria-hidden>
        {props.caption}
      </span>
      {svg}
    </div>
  )
}

export function BrandMark(props: { size?: number }) {
  const size = props.size ?? 18
  // 로고(assets/brand/icon-16.svg)를 그대로 그린다.
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <rect x="0.5" y="0.5" width="15" height="15" rx="3.5" fill="#0B1120" stroke="#1E293B" strokeWidth="1" />
      <polygon points="8,2.5 13.5,5.6 8,8.7 2.5,5.6" fill="#7DD3FC" />
      <polygon points="2.5,6.3 7.6,9.2 7.6,13.8 2.5,10.9" fill="#172033" />
      <polygon points="13.5,6.3 8.4,9.2 8.4,13.8 13.5,10.9" fill="#0284C7" />
      <path d="M 4.1 8.3 L 6.2 10.1 L 4.1 11" fill="none" stroke="#FFFFFF" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** 엔진 표시(Haven Desktop의 `wslc`·배포판 이름 배지). Docker 엔진을 켰을 때만 보인다. */
export function EngineBadge(props: { engine: string | undefined; show: boolean }) {
  if (!props.show) return null
  return (
    <span className="badge engine" title={props.engine ? `Docker Engine · ${props.engine}` : 'wslc'}>
      {props.engine ?? 'wslc'}
    </span>
  )
}
