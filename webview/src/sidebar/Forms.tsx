import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Download, FolderOpen, Hammer, HardDrive, Network, Play, X } from 'lucide-react'
import type { ImageSummary, NetworkSummary } from '../../../src/shared/model'
import {
  ADVANCED_TEXT_FIELDS,
  RESTART_POLICIES,
  type AdvancedValues,
  type BrowsePurpose,
  type FormKind,
  type FormSubmission,
  type RestartPolicy,
} from '../../../src/shared/protocol'
import { ALL_RESTART_POLICIES_SINCE, wslcSupportsRestart } from '../../../src/shared/capabilities'
import { tr } from '../../../src/shared/i18n'
import { Button, IconButton } from '../ui/components'
import { send, useHostMessages } from '../ui/host'
import { displayKey, distroOf } from '../../../src/shared/engine-keys'
import { ComposeSheet, type ComposeState } from './ComposeSheet'

export interface FormRequest {
  kind: FormKind
  image?: string
  values?: Record<string, string>
}

let nextToken = 1

/**
 * 사이드바 위에 겹쳐 뜨는 양식(Haven Desktop의 실행·받기·만들기 대화 상자).
 * 값 검사는 확장이 한다(wslc 인자를 만드는 곳과 같은 규칙). 틀리면 그 칸 아래에 사유를 보인다.
 */
export function FormPanel(props: {
  request: FormRequest
  images: ImageSummary[]
  networks: NetworkSummary[]
  engines: string[]
  wslcVersion: string | undefined
  compose: ComposeState
  onClose: () => void
}) {
  const [engine, setEngine] = useState(() => (props.request.image ? (distroOf(props.request.image) ?? '') : ''))
  const { request } = props
  const [pending, setPending] = useState<number | undefined>()
  const [error, setError] = useState<{ field?: string; message: string } | undefined>()
  const panelRef = useRef<HTMLDivElement>(null)

  useHostMessages((message) => {
    if (message.type !== 'formResult' || message.token !== pending) return
    setPending(undefined)
    if (message.ok) props.onClose()
    else setError({ ...(message.field ? { field: message.field } : {}), message: message.message ?? tr('실패했습니다.', 'Failed.') })
  })

  useEffect(() => {
    panelRef.current?.querySelector<HTMLElement>('input, textarea, select')?.focus()
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [request.kind])

  const submit = (form: FormSubmission) => {
    if (form.kind !== 'wslcSettings') form = { ...form, engine }
    const token = nextToken++
    setPending(token)
    setError(undefined)
    send({ type: 'submit', token, form })
  }

  const title = {
    run: tr('컨테이너 실행', 'Run a container'),
    pull: tr('이미지 받기', 'Pull an image'),
    volume: tr('볼륨 만들기', 'Create a volume'),
    network: tr('네트워크 만들기', 'Create a network'),
    build: tr('이미지 빌드', 'Build an image'),
    compose: tr('Compose 올리기', 'Compose up'),
  }[request.kind]

  return (
    <div className="overlay" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title} ref={panelRef}>
        <div className="sheet-header">
          <h2>{title}</h2>
          <IconButton icon={X} label={tr('닫기', 'Close')} onClick={props.onClose} />
        </div>
        {props.engines.length > 0 && (
          <label className="engine-pick">
            <span className="muted">{tr('만들 곳', 'Create in')}</span>
            <select className="select" value={engine} onChange={(e) => setEngine(e.target.value)}>
              <option value="">wslc</option>
              {props.engines.map((d) => (
                <option key={d} value={d}>
                  Docker · {d}
                </option>
              ))}
            </select>
          </label>
        )}
        {request.kind === 'run' && <RunForm image={displayKey(request.image ?? '')} images={props.images.filter((i) => (i.engine ?? '') === engine)} networks={props.networks.filter((n) => (n.engine ?? '') === engine)} allows={(p) => engine !== '' || wslcSupportsRestart(p, props.wslcVersion)} busy={pending !== undefined} error={error} onSubmit={submit} onCancel={props.onClose} />}
        {request.kind === 'pull' && <PullForm busy={pending !== undefined} error={error} onSubmit={submit} onCancel={props.onClose} />}
        {request.kind === 'volume' && <VolumeForm busy={pending !== undefined} error={error} onSubmit={submit} onCancel={props.onClose} />}
        {request.kind === 'network' && <NetworkForm busy={pending !== undefined} error={error} onSubmit={submit} onCancel={props.onClose} />}
        {request.kind === 'compose' && <ComposeSheet engine={engine} compose={props.compose} onClose={props.onClose} />}
        {request.kind === 'build' && <BuildForm values={request.values ?? {}} busy={pending !== undefined} error={error} onSubmit={submit} onCancel={props.onClose} />}
      </div>
    </div>
  )
}

interface FormProps {
  busy: boolean
  error: { field?: string; message: string } | undefined
  onSubmit: (form: FormSubmission) => void
  onCancel: () => void
}

function Field(props: { label: string; hint?: string; field: string; error: FormProps['error']; children: (id: string, invalid: boolean) => ReactNode }) {
  const id = useId()
  const invalid = props.error?.field === props.field
  return (
    <div className="field">
      <label htmlFor={id}>{props.label}</label>
      {props.children(id, invalid)}
      {invalid ? (
        <div className="field-error" role="alert">
          {props.error?.message}
        </div>
      ) : (
        props.hint && <div className="field-hint">{props.hint}</div>
      )}
    </div>
  )
}

function Actions(props: { busy: boolean; submit: string; icon: typeof Play; onCancel: () => void; error: FormProps['error']; fields: string[] }) {
  // 어느 칸에도 속하지 않는 오류(wslc 실행 실패 등)는 단추 위에 보인다.
  const general = props.error && (!props.error.field || !props.fields.includes(props.error.field)) ? props.error.message : undefined
  return (
    <>
      {general && (
        <div className="notice" role="alert">
          <span className="mono">{general}</span>
        </div>
      )}
      <div className="sheet-actions">
        <Button onClick={props.onCancel}>{tr('취소', 'Cancel')}</Button>
        <Button type="submit" variant="primary" icon={props.icon} disabled={props.busy} onClick={() => undefined}>
          {props.busy ? tr('진행 중…', 'Working…') : props.submit}
        </Button>
      </div>
    </>
  )
}

function prevent(handler: () => void) {
  return (e: FormEvent) => {
    e.preventDefault()
    handler()
  }
}

const RUN_TABS = ['basic', 'ports', 'env', 'advanced'] as const
type RunTab = (typeof RUN_TABS)[number]
const TAB_OF_FIELD: Record<string, RunTab> = {
  image: 'basic',
  name: 'basic',
  command: 'basic',
  restart: 'basic',
  ports: 'ports',
  volumes: 'ports',
  env: 'env',
  ...Object.fromEntries(ADVANCED_TEXT_FIELDS.map((f) => [f, 'advanced' as const])),
}

const EMPTY_ADVANCED: AdvancedValues = {
  ...(Object.fromEntries(ADVANCED_TEXT_FIELDS.map((f) => [f, ''])) as Record<(typeof ADVANCED_TEXT_FIELDS)[number], string>),
  gpus: false,
  interactive: false,
}

/** 고른 경로를 칸에 넣는 "찾아보기…" 단추. 대화 상자는 확장이 연다. */
let nextBrowse = 1
function BrowseButton(props: { purpose: BrowsePurpose; onPicked: (path: string) => void }) {
  const token = useRef(0)
  useHostMessages((message) => {
    if (message.type === 'browsed' && message.token === token.current) props.onPicked(message.path)
  })
  return (
    <IconButton
      icon={FolderOpen}
      outlined
      label={tr('찾아보기…', 'Browse…')}
      onClick={() => {
        token.current = nextBrowse++
        send({ type: 'browse', token: token.current, purpose: props.purpose })
      }}
    />
  )
}

function RunForm(props: FormProps & { image: string; images: ImageSummary[]; networks: NetworkSummary[]; allows: (policy: RestartPolicy) => boolean }) {
  const [tab, setTab] = useState<RunTab>('basic')
  const [v, setV] = useState({
    image: props.image,
    name: '',
    ports: '',
    volumes: '',
    env: '',
    restart: 'no' as RestartPolicy,
    removeOnExit: false,
    command: '',
  })
  const [adv, setAdv] = useState<AdvancedValues>(EMPTY_ADVANCED)
  const listId = useId()
  // 오류가 난 칸이 다른 탭에 있으면 그 탭으로 옮긴다.
  useEffect(() => {
    const target = props.error?.field ? TAB_OF_FIELD[props.error.field] : undefined
    if (target) setTab(target)
  }, [props.error])
  const set = <K extends keyof typeof v>(key: K, value: (typeof v)[K]) => setV((old) => ({ ...old, [key]: value }))
  const setA = <K extends keyof AdvancedValues>(key: K, value: AdvancedValues[K]) => setAdv((old) => ({ ...old, [key]: value }))
  // 접힌 채로도 무엇이 켜져 있는지 보이게 값이 있는 고급 옵션 수를 탭에 붙인다(Haven Desktop과 같음).
  const advancedCount = ADVANCED_TEXT_FIELDS.filter((f) => adv[f].trim()).length + Number(adv.gpus) + Number(adv.interactive)
  const tabLabels: Record<RunTab, string> = {
    basic: tr('기본', 'Basics'),
    ports: tr('포트·볼륨', 'Ports & volumes'),
    env: tr('환경 변수', 'Environment'),
    advanced: advancedCount > 0 ? `${tr('고급', 'Advanced')} (${advancedCount})` : tr('고급', 'Advanced'),
  }
  const text = (field: (typeof ADVANCED_TEXT_FIELDS)[number], label: string, hint?: string, mono = true) => (
    <Field label={label} field={field} error={props.error} {...(hint ? { hint } : {})}>
      {(id, invalid) => <input id={id} className={`input${mono ? ' mono' : ''}${invalid ? ' invalid' : ''}`} value={adv[field]} onChange={(e) => setA(field, e.target.value)} spellCheck={false} />}
    </Field>
  )

  return (
    <form onSubmit={prevent(() => props.onSubmit({ kind: 'run', ...v, advanced: adv, engine: '' }))}>
      <div className="segmented" role="tablist">
        {RUN_TABS.map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>
            {tabLabels[t]}
          </button>
        ))}
      </div>
      <div className="form-body" hidden={tab !== 'basic'}>
        <Field label={tr('이미지', 'Image')} field="image" error={props.error} hint={tr('없으면 먼저 받습니다. 예: nginx:1.27', "Pulled first if it isn't here. Example: nginx:1.27")}>
          {(id, invalid) => (
            <>
              <input id={id} className={`input mono${invalid ? ' invalid' : ''}`} list={listId} value={v.image} onChange={(e) => set('image', e.target.value)} required spellCheck={false} />
              <datalist id={listId}>
                {props.images.filter((i) => !i.dangling).map((i) => (
                  <option key={i.reference} value={displayKey(i.reference)} />
                ))}
              </datalist>
            </>
          )}
        </Field>
        <Field label={tr('이름 (선택)', 'Name (optional)')} field="name" error={props.error}>
          {(id, invalid) => <input id={id} className={`input${invalid ? ' invalid' : ''}`} value={v.name} onChange={(e) => set('name', e.target.value)} spellCheck={false} />}
        </Field>
        <Field label={tr('명령 (선택)', 'Command (optional)')} field="command" error={props.error} hint={tr('비우면 이미지의 기본 명령', "Empty uses the image's default")}>
          {(id, invalid) => <input id={id} className={`input mono${invalid ? ' invalid' : ''}`} value={v.command} onChange={(e) => set('command', e.target.value)} spellCheck={false} />}
        </Field>
        <Field
          label={tr('재시작 정책', 'Restart policy')}
          field="restart"
          error={props.error}
          {...(RESTART_POLICIES.every(props.allows)
            ? {}
            : { hint: tr(`on-failure와 unless-stopped는 wslc ${ALL_RESTART_POLICIES_SINCE}부터 쓸 수 있습니다.`, `on-failure and unless-stopped need wslc ${ALL_RESTART_POLICIES_SINCE} or later.`) })}
        >
          {(id) => (
            <select id={id} className="select" value={v.restart} onChange={(e) => set('restart', e.target.value as RestartPolicy)}>
              {RESTART_POLICIES.map((p) => (
                <option key={p} value={p} disabled={!props.allows(p)}>
                  {p}
                </option>
              ))}
            </select>
          )}
        </Field>
        <label className="switch">
          <input type="checkbox" role="switch" checked={v.removeOnExit} onChange={(e) => set('removeOnExit', e.target.checked)} />
          {tr('끝나면 지우기 (--rm)', 'Remove when it exits (--rm)')}
        </label>
      </div>
      <div className="form-body" hidden={tab !== 'ports'}>
        <Field label={tr('포트', 'Ports')} field="ports" error={props.error} hint={tr('한 줄에 하나, 호스트:컨테이너. 예: 8080:80', 'One per line, host:container. Example: 8080:80')}>
          {(id, invalid) => <textarea id={id} className={`textarea${invalid ? ' invalid' : ''}`} value={v.ports} onChange={(e) => set('ports', e.target.value)} rows={3} spellCheck={false} />}
        </Field>
        <Field
          label={tr('볼륨', 'Volumes')}
          field="volumes"
          error={props.error}
          hint={tr('한 줄에 하나, 원본:컨테이너경로[:ro]. 원본은 볼륨 이름이나 Windows 폴더', 'One per line, source:/container/path[:ro]. Source is a volume name or a Windows folder')}
        >
          {(id, invalid) => <textarea id={id} className={`textarea${invalid ? ' invalid' : ''}`} value={v.volumes} onChange={(e) => set('volumes', e.target.value)} rows={3} spellCheck={false} />}
        </Field>
      </div>
      <div className="form-body" hidden={tab !== 'env'}>
        <Field label={tr('환경 변수', 'Environment')} field="env" error={props.error} hint={tr('한 줄에 하나, 이름=값', 'One per line, NAME=value')}>
          {(id, invalid) => <textarea id={id} className={`textarea${invalid ? ' invalid' : ''}`} value={v.env} onChange={(e) => set('env', e.target.value)} rows={6} spellCheck={false} />}
        </Field>
        <Field label={tr('env 파일 (선택)', 'Env file (optional)')} field="envFile" error={props.error} hint={tr('한 줄에 이름=값인 Windows 파일', 'A Windows file with NAME=value lines')}>
          {(id, invalid) => (
            <div className="input-row">
              <input id={id} className={`input mono${invalid ? ' invalid' : ''}`} value={adv.envFile} onChange={(e) => setA('envFile', e.target.value)} spellCheck={false} />
              <BrowseButton purpose="envFile" onPicked={(p) => setA('envFile', p)} />
            </div>
          )}
        </Field>
      </div>
      <div className="form-body" hidden={tab !== 'advanced'}>
        <Field label={tr('네트워크', 'Network')} field="network" error={props.error}>
          {(id) => (
            <select id={id} className="select" value={adv.network} onChange={(e) => setA('network', e.target.value)}>
              <option value="">{tr('(기본)', '(default)')}</option>
              {props.networks.map((n) => (
                <option key={n.name} value={displayKey(n.name)}>
                  {displayKey(n.name)}
                </option>
              ))}
            </select>
          )}
        </Field>
        {text('networkAlias', tr('네트워크 별칭', 'Network alias'), tr('같은 네트워크의 다른 컨테이너가 이 이름으로 찾습니다.', 'Other containers on the network can reach it by this name.'))}
        <div className="field-pair">
          {text('memory', tr('메모리 제한', 'Memory limit'), tr('예: 512m, 2g', 'Example: 512m, 2g'))}
          {text('cpus', tr('CPU 수', 'CPUs'), tr('예: 0.5, 2', 'Example: 0.5, 2'))}
        </div>
        {text('workdir', tr('작업 폴더', 'Working folder'), tr('컨테이너 안 경로. 예: /app', 'Path inside the container. Example: /app'))}
        <div className="field-pair">
          {text('user', tr('사용자', 'User'), tr('이름, uid 또는 uid:gid', 'name, uid or uid:gid'))}
          {text('hostname', tr('호스트 이름', 'Host name'))}
        </div>
        {text('entrypoint', tr('진입점', 'Entrypoint'), tr('이미지의 ENTRYPOINT 대신 쓸 실행 파일', "Executable to use instead of the image's ENTRYPOINT"))}
        <Field label={tr('라벨', 'Labels')} field="labels" error={props.error} hint={tr('한 줄에 하나, 이름=값', 'One per line, name=value')}>
          {(id, invalid) => <textarea id={id} className={`textarea${invalid ? ' invalid' : ''}`} value={adv.labels} onChange={(e) => setA('labels', e.target.value)} rows={2} spellCheck={false} />}
        </Field>
        {text('healthCmd', tr('상태 검사 명령', 'Health check command'), tr('예: curl -f http://localhost/', 'Example: curl -f http://localhost/'))}
        {text('healthInterval', tr('상태 검사 간격', 'Health check interval'), tr('예: 30s, 1m30s', 'Example: 30s, 1m30s'))}
        <label className="switch">
          <input type="checkbox" role="switch" checked={adv.gpus} onChange={(e) => setA('gpus', e.target.checked)} />
          {tr('GPU 모두 쓰기 (--gpus all)', 'Use all GPUs (--gpus all)')}
        </label>
        <label className="switch">
          <input type="checkbox" role="switch" checked={adv.interactive} onChange={(e) => setA('interactive', e.target.checked)} />
          {tr('입력과 터미널 열어 두기 (-it)', 'Keep input and a terminal open (-it)')}
        </label>
        {text('extra', tr('추가 옵션', 'Extra options'), tr('칸이 없는 wslc run 옵션. 예: --shm-size 1g --pull always', 'wslc run options without a field. Example: --shm-size 1g --pull always'))}
      </div>
      <Actions busy={props.busy} submit={tr('실행', 'Run')} icon={Play} onCancel={props.onCancel} error={props.error} fields={Object.keys(TAB_OF_FIELD)} />
    </form>
  )
}

function PullForm(props: FormProps) {
  const [reference, setReference] = useState('')
  return (
    <form onSubmit={prevent(() => props.onSubmit({ kind: 'pull', reference, engine: '' }))}>
      <div className="form-body">
        <Field label={tr('이미지', 'Image')} field="reference" error={props.error} hint={tr('예: nginx:1.27, ghcr.io/owner/app:tag. 진행 상황은 알림에 보입니다.', 'Example: nginx:1.27, ghcr.io/owner/app:tag. Progress shows in a notification.')}>
          {(id, invalid) => <input id={id} className={`input mono${invalid ? ' invalid' : ''}`} value={reference} onChange={(e) => setReference(e.target.value)} required spellCheck={false} />}
        </Field>
      </div>
      <Actions busy={props.busy} submit={tr('받기', 'Pull')} icon={Download} onCancel={props.onCancel} error={props.error} fields={['reference']} />
    </form>
  )
}

function VolumeForm(props: FormProps) {
  const [v, setV] = useState({ name: '', driver: 'guest' as 'guest' | 'vhd', size: '' })
  return (
    <form onSubmit={prevent(() => props.onSubmit({ kind: 'volume', ...v, engine: '' }))}>
      <div className="form-body">
        <Field label={tr('이름 (선택)', 'Name (optional)')} field="name" error={props.error} hint={tr('비우면 wslc가 이름을 짓습니다.', 'Leave empty to let wslc pick a name.')}>
          {(id, invalid) => <input id={id} className={`input${invalid ? ' invalid' : ''}`} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} spellCheck={false} />}
        </Field>
        <Field label={tr('드라이버', 'Driver')} field="driver" error={props.error} hint={v.driver === 'guest' ? tr('세션 디스크 안에 만듭니다.', 'Created inside the session disk.') : tr('크기가 정해진 별도 가상 디스크(VHD)입니다.', 'A separate virtual disk (VHD) with a fixed size.')}>
          {(id) => (
            <select id={id} className="select" value={v.driver} onChange={(e) => setV({ ...v, driver: e.target.value === 'vhd' ? 'vhd' : 'guest' })}>
              <option value="guest">guest</option>
              <option value="vhd">vhd</option>
            </select>
          )}
        </Field>
        {v.driver === 'vhd' && (
          <Field label={tr('크기', 'Size')} field="size" error={props.error} hint={tr('예: 10GB', 'Example: 10GB')}>
            {(id, invalid) => <input id={id} className={`input${invalid ? ' invalid' : ''}`} value={v.size} onChange={(e) => setV({ ...v, size: e.target.value })} required />}
          </Field>
        )}
      </div>
      <Actions busy={props.busy} submit={tr('만들기', 'Create')} icon={HardDrive} onCancel={props.onCancel} error={props.error} fields={['name', 'size']} />
    </form>
  )
}

function NetworkForm(props: FormProps) {
  const [v, setV] = useState({ name: '', subnet: '', gateway: '', internal: false })
  return (
    <form onSubmit={prevent(() => props.onSubmit({ kind: 'network', ...v, engine: '' }))}>
      <div className="form-body">
        <Field label={tr('이름', 'Name')} field="name" error={props.error}>
          {(id, invalid) => <input id={id} className={`input${invalid ? ' invalid' : ''}`} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} required spellCheck={false} />}
        </Field>
        <Field label={tr('서브넷 (선택)', 'Subnet (optional)')} field="subnet" error={props.error} hint={tr('예: 172.30.0.0/16. 비우면 자동', 'Example: 172.30.0.0/16. Empty picks one')}>
          {(id, invalid) => <input id={id} className={`input mono${invalid ? ' invalid' : ''}`} value={v.subnet} onChange={(e) => setV({ ...v, subnet: e.target.value })} spellCheck={false} />}
        </Field>
        <Field label={tr('게이트웨이 (선택)', 'Gateway (optional)')} field="gateway" error={props.error}>
          {(id, invalid) => <input id={id} className={`input mono${invalid ? ' invalid' : ''}`} value={v.gateway} onChange={(e) => setV({ ...v, gateway: e.target.value })} spellCheck={false} />}
        </Field>
        <label className="switch">
          <input type="checkbox" role="switch" checked={v.internal} onChange={(e) => setV({ ...v, internal: e.target.checked })} />
          {tr('내부 전용(바깥 연결 막기)', 'Internal (no outside access)')}
        </label>
      </div>
      <Actions busy={props.busy} submit={tr('만들기', 'Create')} icon={Network} onCancel={props.onCancel} error={props.error} fields={['name', 'subnet', 'gateway']} />
    </form>
  )
}

function BuildForm(props: FormProps & { values: Record<string, string> }) {
  const [v, setV] = useState({
    context: props.values.context ?? '',
    dockerfile: props.values.dockerfile ?? '',
    tag: props.values.tag ?? '',
    buildArgs: '',
    target: '',
    noCache: false,
  })
  const set = <K extends keyof typeof v>(key: K, value: (typeof v)[K]) => setV((old) => ({ ...old, [key]: value }))
  return (
    <form onSubmit={prevent(() => props.onSubmit({ kind: 'build', ...v, engine: '' }))}>
      <div className="form-body">
        <Field label={tr('빌드 컨텍스트 폴더', 'Build context folder')} field="context" error={props.error}>
          {(id, invalid) => (
            <div className="input-row">
              <input id={id} className={`input mono${invalid ? ' invalid' : ''}`} value={v.context} onChange={(e) => set('context', e.target.value)} required spellCheck={false} />
              <BrowseButton purpose="buildContext" onPicked={(p) => set('context', p)} />
            </div>
          )}
        </Field>
        <Field label={tr('Dockerfile (선택)', 'Dockerfile (optional)')} field="dockerfile" error={props.error} hint={tr('비우면 컨텍스트 폴더의 Dockerfile', 'Empty uses the Dockerfile in the context folder')}>
          {(id, invalid) => (
            <div className="input-row">
              <input id={id} className={`input mono${invalid ? ' invalid' : ''}`} value={v.dockerfile} onChange={(e) => set('dockerfile', e.target.value)} spellCheck={false} />
              <BrowseButton purpose="dockerfile" onPicked={(p) => set('dockerfile', p)} />
            </div>
          )}
        </Field>
        <Field label={tr('태그 (선택)', 'Tag (optional)')} field="tag" error={props.error} hint={tr('예: myapp:dev', 'Example: myapp:dev')}>
          {(id, invalid) => <input id={id} className={`input mono${invalid ? ' invalid' : ''}`} value={v.tag} onChange={(e) => set('tag', e.target.value)} spellCheck={false} />}
        </Field>
        <Field label={tr('빌드 인자', 'Build args')} field="buildArgs" error={props.error} hint={tr('한 줄에 하나, 이름=값(--build-arg). 진단 기록에서는 값을 가립니다.', 'One per line, NAME=value (--build-arg). Values are masked in the diagnostic log.')}>
          {(id, invalid) => <textarea id={id} className={`textarea${invalid ? ' invalid' : ''}`} value={v.buildArgs} onChange={(e) => set('buildArgs', e.target.value)} rows={3} spellCheck={false} />}
        </Field>
        <Field label={tr('빌드 단계 (선택)', 'Target stage (optional)')} field="target" error={props.error}>
          {(id, invalid) => <input id={id} className={`input mono${invalid ? ' invalid' : ''}`} value={v.target} onChange={(e) => set('target', e.target.value)} spellCheck={false} />}
        </Field>
        <label className="switch">
          <input type="checkbox" role="switch" checked={v.noCache} onChange={(e) => set('noCache', e.target.checked)} />
          {tr('캐시 쓰지 않기 (--no-cache)', "Don't use the cache (--no-cache)")}
        </label>
      </div>
      <Actions busy={props.busy} submit={tr('빌드', 'Build')} icon={Hammer} onCancel={props.onCancel} error={props.error} fields={['context', 'dockerfile', 'tag', 'buildArgs', 'target']} />
    </form>
  )
}
