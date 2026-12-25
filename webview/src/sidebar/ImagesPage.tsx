import { useMemo, useState } from 'react'
import { Archive, Braces, Brush, CircleArrowUp, Copy, Download, FileInput, Hammer, Layers, LoaderCircle, Play, Save, Tag, Trash2, Upload } from 'lucide-react'
import type { ImageAction, SidebarState } from '../../../src/shared/protocol'
import type { UpdateCheck } from '../../../src/shared/model'
import { fill, tr } from '../../../src/shared/i18n'
import { formatBytes, shortId } from '../../../src/shared/format'
import { Button, EngineBadge, Empty, IconButton, MoreMenu, SearchBox, Spinner } from '../ui/components'
import { displayKey } from '../../../src/shared/engine-keys'
import { send } from '../ui/host'
import { ErrorNotice, SimpleRow } from './common'

/** 새 버전 확인 결과 표시(Haven Desktop image_updates.rs의 문구). */
function UpdateBadge(props: { check: UpdateCheck | undefined; reference: string }) {
  const c = props.check
  if (!c) return null
  switch (c.status) {
    case 'checking':
      return (
        <span className="badge" title={tr('레지스트리에 묻는 중', 'Asking the registry')}>
          <LoaderCircle size={11} className="spin" aria-hidden />
        </span>
      )
    case 'newVersion':
      return (
        <button
          type="button"
          className="badge update"
          title={tr(`레지스트리의 태그가 다른 내용을 가리킵니다(${c.remote.slice(0, 19)}…). 누르면 받습니다.`, `The registry tag points to different content (${c.remote.slice(0, 19)}…). Click to pull.`)}
          onClick={(e) => {
            e.stopPropagation()
            act('pull', props.reference)
          }}
        >
          <CircleArrowUp size={11} aria-hidden /> {tr('새 버전', 'update')}
        </button>
      )
    case 'upToDate':
      return <span className="badge ok">{tr('최신', 'latest')}</span>
    case 'notFromRegistry':
      return <span className="badge" title={tr('이 이름으로 받아 온 기록이 없습니다(이 PC에서 빌드·불러왔거나 이름만 붙인 이미지).', "Not pulled under this name (built or loaded here, or only tagged).")}>{tr('로컬', 'local')}</span>
    case 'notCheckable':
      return null
    case 'needsLogin':
      return <span className="badge" title={tr('로그인이 필요한 레지스트리입니다. 공개 이미지만 확인합니다.', 'The registry needs a login. Only public images are checked.')}>{tr('비공개', 'private')}</span>
    case 'tagGone':
      return <span className="badge error" title={tr('레지스트리에 이 태그가 없습니다.', "The registry doesn't have this tag.")}>{tr('태그 없음', 'tag gone')}</span>
    case 'failed':
      return <span className="badge error" title={c.message}>{tr('확인 실패', 'check failed')}</span>
  }
}

function act(action: ImageAction, ref: string) {
  send({ type: 'image', action, ref })
}

export function ImagesPage(props: { state: SidebarState; onPull: () => void; onRun: (ref: string) => void }) {
  const { state } = props
  const [query, setQuery] = useState('')
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? state.images.filter((i) => [i.reference, i.id].some((v) => v.toLowerCase().includes(q))) : state.images
  }, [state.images, query])
  const total = state.images.reduce((n, i) => n + (i.sizeBytes ?? 0), 0)
  const unused = state.images.filter((i) => i.containers === 0).length

  if (!state.loaded.images) return <Spinner label={tr('이미지를 읽는 중…', 'Loading images…')} />

  return (
    <>
      <div className="toolbar">
        <SearchBox value={query} onChange={setQuery} placeholder={tr('이미지 찾기(이름·태그·ID)', 'Search images (name, tag, ID)')} />
        <Button variant="primary" small icon={Download} onClick={props.onPull}>
          {tr('받기', 'Pull')}
        </Button>
      </div>
      <div className="toolbar wrap">
        <span className="muted">
          {fill(tr('{n}개 · {size}', '{n} images · {size}'), { n: state.images.length, size: formatBytes(total) })}
        </span>
        <span className="spacer" />
        <IconButton
          icon={CircleArrowUp}
          label={tr('새 버전 확인(공개 이미지의 레지스트리에 묻습니다)', 'Check for newer versions (asks the registries of public images)')}
          outlined
          onClick={() => send({ type: 'command', command: 'checkUpdates' })}
        />
        <IconButton icon={Hammer} label={tr('Dockerfile로 빌드', 'Build from a Dockerfile')} outlined onClick={() => send({ type: 'command', command: 'buildImage' })} />
        <IconButton icon={FileInput} label={tr('이미지 tar 불러오기(저장으로 만든 것)', 'Load an image tar (made with Save)')} outlined onClick={() => send({ type: 'command', command: 'loadImage' })} />
        <IconButton icon={Archive} label={tr('파일 시스템 tar 가져오기(내보내기로 만든 것)', 'Import a filesystem tar (made with Export)')} outlined onClick={() => send({ type: 'command', command: 'importImage' })} />
        <Button small icon={Brush} disabled={unused === 0} onClick={() => send({ type: 'command', command: 'pruneImages' })}>
          {tr('정리', 'Prune')}
        </Button>
      </div>
      <ErrorNotice message={state.errors.images} />
      {state.images.length === 0 ? (
        <Empty icon={Layers} action={<Button variant="primary" icon={Download} onClick={props.onPull}>{tr('이미지 받기', 'Pull an image')}</Button>}>
          {tr('이미지가 없습니다.', 'No images yet.')}
        </Empty>
      ) : filtered.length === 0 ? (
        <Empty icon={Layers}>{tr('찾는 이미지가 없습니다.', 'No images match.')}</Empty>
      ) : (
        <div className="list" role="list">
          {filtered.map((image) => (
            <SimpleRow
              key={`${image.id}-${image.reference}`}
              title={image.dangling ? `<none> ${shortId(displayKey(image.id))}` : displayKey(image.reference)}
              tooltip={`${image.reference}\n${image.id}\n${image.createdAt}`}
              badges={
                <>
                  <EngineBadge engine={image.engine} show={state.engines.length > 0} />
                  <UpdateBadge check={state.updates[image.reference]} reference={image.reference} />
                  {image.containers > 0 && <span className="badge ok">{fill(tr('{n}개가 사용', 'used by {n}'), { n: image.containers })}</span>}
                </>
              }
              sub={
                <>
                  <span className="mono muted">{shortId(displayKey(image.id))}</span>
                  <span className="muted">·</span>
                  <span className="muted">{image.sizeBytes !== undefined ? formatBytes(image.sizeBytes) : image.size}</span>
                  <span className="muted ellipsis">· {image.createdSince}</span>
                </>
              }
              actions={
                <>
                  <IconButton icon={Play} label={tr('이 이미지로 실행', 'Run this image')} onClick={() => props.onRun(image.reference)} />
                  <IconButton icon={Trash2} danger label={tr('삭제', 'Remove')} onClick={() => act('remove', image.reference)} />
                  <MoreMenu
                    items={[
                      { label: tr('새 버전 확인', 'Check for a newer version'), icon: CircleArrowUp, disabled: image.dangling, onClick: () => act('checkUpdate', image.reference) },
                      { label: tr('다시 받기(pull)', 'Pull again'), icon: Download, disabled: image.dangling, onClick: () => act('pull', image.reference) },
                      { label: tr('태그 붙이기…', 'Tag…'), icon: Tag, onClick: () => act('tag', image.reference) },
                      { label: tr('올리기(push)', 'Push'), icon: Upload, disabled: image.dangling, onClick: () => act('push', image.reference) },
                      { label: tr('tar로 저장…', 'Save as tar…'), icon: Save, onClick: () => act('save', image.reference) },
                      { label: tr('검사(JSON)', 'Inspect (JSON)'), icon: Braces, onClick: () => act('inspect', image.reference) },
                      { label: tr('이름 복사', 'Copy name'), icon: Copy, onClick: () => act('copy', image.reference) },
                    ]}
                  />
                </>
              }
              onOpen={() => act('inspect', image.reference)}
            />
          ))}
        </div>
      )}
    </>
  )
}
